/**
 * Permission modes for agent filesystem & shell execution:
 * - "read-only": only read, ls, find, grep (no bash, write, or edit).
 * - "workspace-write": bash, write, and edit enabled; file writes restricted to
 *   the learner's home directory and /tmp; destructive bash commands require confirmation.
 * - "full-access": bash, write, and edit enabled across the machine; destructive
 *   bash commands (rm, sudo rm, rmdir, git reset --hard, git clean -f, etc.) still
 *   pause and require explicit confirmation from the user.
 */

export const ACCESS_MODES = ["read-only", "workspace-write", "full-access"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

export const DEFAULT_ACCESS_MODE: AccessMode = "full-access";

export function isAccessMode(v: unknown): v is AccessMode {
	return typeof v === "string" && (ACCESS_MODES as readonly string[]).includes(v);
}

export interface DestructiveCheckResult {
	destructive: boolean;
	reason?: string;
}

export interface PendingBashConfirmation {
	id: string;
	chatId: string;
	command: string;
	workdir: string;
	reason: string;
	createdAt: string;
}

/**
 * Detect destructive shell commands that require explicit user confirmation
 * before execution (even in Full access mode).
 * Plain `sudo` (e.g. `sudo apt-get`, `sudo ls`) is allowed without confirmation,
 * whereas `rm`, `sudo rm`, `rmdir`, `unlink`, `shred`, `git reset --hard`,
 * `git clean -f`, `mkfs`, and `dd if=... of=/dev/...` require confirmation.
 */
export function isDestructiveCommand(command: string): DestructiveCheckResult {
	const trimmed = command.trim();
	if (!trimmed) return { destructive: false };

	// Check whole command for multi-token destructive git / disk patterns
	if (/\bgit\s+(?:-[^\s]+\s+)*reset\s+[^\n;|&]*--hard\b/i.test(trimmed)) {
		return { destructive: true, reason: "git reset --hard" };
	}
	if (/\bgit\s+(?:-[^\s]+\s+)*clean\s+[^\n;|&]*(-[a-zA-Z]*f[a-zA-Z]*|--force)\b/i.test(trimmed)) {
		return { destructive: true, reason: "git clean -f" };
	}
	if (/\bmkfs(?:\.[a-z0-9]+)?\b/i.test(trimmed)) {
		return { destructive: true, reason: "mkfs" };
	}

	// Split into sub-commands across shell operators, pipelines, subshells, and newlines
	const segments = trimmed
		.split(/(?:&&|\|\||[;|&`\n]|\$\()/g)
		.map((s) => s.trim())
		.filter(Boolean);

	for (const seg of segments) {
		// Strip leading env assignments (FOO=bar), command wrappers (sudo, env, command, nohup, nice, time, xargs)
		const tokens = seg.split(/\s+/);
		let idx = 0;
		let hadSudo = false;
		while (idx < tokens.length) {
			const tok = tokens[idx]!;
			// Skip closing parens or leading quotes
			const cleanTok = tok.replace(/^[("']+|[)"']+$/g, "");
			if (!cleanTok) {
				idx++;
				continue;
			}
			// Env var assignment like VAR=val
			if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(cleanTok)) {
				idx++;
				continue;
			}
			if (cleanTok === "sudo") {
				hadSudo = true;
				idx++;
				// Skip sudo flags like -u user, -E, -n, -S, -i
				while (idx < tokens.length && tokens[idx]!.startsWith("-")) {
					const flag = tokens[idx]!;
					idx++;
					if ((flag === "-u" || flag === "-g" || flag === "-C") && idx < tokens.length) {
						idx++;
					}
				}
				continue;
			}
			if (["env", "command", "builtin", "nohup", "time", "nice", "xargs"].includes(cleanTok)) {
				idx++;
				while (idx < tokens.length && tokens[idx]!.startsWith("-")) {
					idx++;
				}
				continue;
			}
			break;
		}

		const rawCmd = (tokens[idx] ?? "").replace(/^[\\("']+|[)"']+$/g, "");
		const baseCmd = rawCmd.split("/").pop() ?? rawCmd;

		if (baseCmd === "rm" || baseCmd === "rmdir" || baseCmd === "shred" || baseCmd === "unlink") {
			return {
				destructive: true,
				reason: hadSudo ? `sudo ${baseCmd}` : baseCmd,
			};
		}

		// `find ... -delete` or `find ... -exec rm`
		if (baseCmd === "find" && (/\s-delete\b/.test(seg) || /\s-exec(?:dir)?\s+(?:sudo\s+)?(?:\/bin\/|\/usr\/bin\/)?rm\b/.test(seg))) {
			return {
				destructive: true,
				reason: "find -delete / -exec rm",
			};
		}
	}

	return { destructive: false };
}
