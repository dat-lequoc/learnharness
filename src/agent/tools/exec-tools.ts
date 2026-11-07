import { spawn } from "node:child_process";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { PATHS } from "../../../config.ts";
import {
	DEFAULT_ACCESS_MODE,
	isAccessMode,
	isDestructiveCommand,
	type AccessMode,
} from "../../core/access-mode.ts";
import { emit } from "../../core/events.ts";
import { serverExecute, toToolResult } from "../tool-execute.ts";
import { MAX_OUTPUT_BYTES, resolveSourcePath } from "./fs-shared.ts";

// ─── Access mode persistence (data/access-mode.json) ─────────────────────────

function accessModeFile(): string {
	return path.join(PATHS.data, "access-mode.json");
}

export function readAccessMode(): AccessMode {
	try {
		const raw = fsSync.readFileSync(accessModeFile(), "utf-8");
		const parsed = JSON.parse(raw) as { mode?: unknown };
		if (isAccessMode(parsed?.mode)) return parsed.mode;
	} catch {
		/* absent or unreadable -> default */
	}
	return DEFAULT_ACCESS_MODE;
}

export function writeAccessMode(mode: AccessMode): AccessMode {
	const file = accessModeFile();
	fsSync.mkdirSync(path.dirname(file), { recursive: true });
	fsSync.writeFileSync(file, JSON.stringify({ mode }, null, 2), "utf-8");
	return mode;
}

// ─── Pending bash confirmation registry (globalThis-shared across Next routes) ─

export interface PendingBashConfirmation {
	id: string;
	chatId: string;
	command: string;
	workdir: string;
	reason: string;
	createdAt: string;
}

interface InternalBashConfirm extends PendingBashConfirmation {
	resolve: (decision: "allow" | "deny") => void;
}

interface LhBashConfirmGlobal {
	__lhPendingBashConfirms?: Map<string, InternalBashConfirm>;
}

function confirmRegistry(): Map<string, InternalBashConfirm> {
	const g = globalThis as typeof globalThis & LhBashConfirmGlobal;
	return (g.__lhPendingBashConfirms ??= new Map());
}

export function listPendingBashConfirmations(chatId?: string): PendingBashConfirmation[] {
	const out: PendingBashConfirmation[] = [];
	for (const entry of confirmRegistry().values()) {
		if (!chatId || entry.chatId === chatId) {
			out.push({
				id: entry.id,
				chatId: entry.chatId,
				command: entry.command,
				workdir: entry.workdir,
				reason: entry.reason,
				createdAt: entry.createdAt,
			});
		}
	}
	return out;
}

export function resolvePendingBashConfirmation(
	id: string,
	decision: "allow" | "deny",
): boolean {
	const map = confirmRegistry();
	const entry = map.get(id);
	if (!entry) return false;
	map.delete(id);
	entry.resolve(decision);
	emit("jobs-changed", { chatId: entry.chatId });
	return true;
}

function waitForBashConfirmation(
	item: PendingBashConfirmation,
	signal?: AbortSignal,
): Promise<"allow" | "deny"> {
	const map = confirmRegistry();
	return new Promise<"allow" | "deny">((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("Operation aborted"));
			return;
		}
		const onAbort = () => {
			map.delete(item.id);
			emit("jobs-changed", { chatId: item.chatId });
			reject(new Error("Operation aborted"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		map.set(item.id, {
			...item,
			resolve: (decision) => {
				signal?.removeEventListener("abort", onAbort);
				resolve(decision);
			},
		});
		emit("jobs-changed", { chatId: item.chatId });
	});
}

// ─── Workspace boundary check for "workspace-write" mode ─────────────────────

export function isAllowedWritePath(absolutePath: string, mode: AccessMode): boolean {
	if (mode === "full-access") return true;
	if (mode === "read-only") return false;
	const resolved = path.resolve(absolutePath);
	const home = path.resolve(os.homedir());
	const tmp = path.resolve(os.tmpdir());
	return (
		resolved === home ||
		resolved.startsWith(home + path.sep) ||
		resolved === tmp ||
		resolved.startsWith(tmp + path.sep) ||
		resolved.startsWith("/tmp/")
	);
}

// ─── Command runner ──────────────────────────────────────────────────────────

const DEFAULT_BASH_TIMEOUT_MS = 60_000;
const MAX_BASH_TIMEOUT_MS = 300_000;

async function runBashProcess(
	command: string,
	cwd: string,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("Operation aborted"));
			return;
		}
		let child: ReturnType<typeof spawn>;
		try {
			child = spawn("bash", ["-c", command], {
				cwd,
				env: process.env,
				stdio: ["ignore", "pipe", "pipe"],
			});
		} catch (err) {
			resolve(`Failed to spawn bash: ${err instanceof Error ? err.message : String(err)}\n[exit code: 1]`);
			return;
		}

		const chunks: Buffer[] = [];
		let totalBytes = 0;
		let truncated = false;
		let timedOut = false;

		const appendChunk = (chunk: Buffer) => {
			if (totalBytes < MAX_OUTPUT_BYTES) {
				const remaining = MAX_OUTPUT_BYTES - totalBytes;
				chunks.push(chunk.subarray(0, remaining));
				totalBytes += Math.min(chunk.length, remaining);
				if (chunk.length > remaining) truncated = true;
			} else {
				truncated = true;
			}
		};

		child.stdout?.on("data", appendChunk);
		child.stderr?.on("data", appendChunk);

		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, Math.min(Math.max(1000, timeoutMs), MAX_BASH_TIMEOUT_MS));

		const onAbort = () => {
			clearTimeout(timer);
			child.kill("SIGKILL");
			reject(new Error("Operation aborted"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });

		child.on("error", (err) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve(`Command error: ${err.message}\n[exit code: 1]`);
		});

		child.on("close", (code) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			const rawOutput = Buffer.concat(chunks).toString("utf-8").trimEnd();
			const truncNotice = truncated ? "\n[output truncated to 50.0KB]" : "";
			const timeoutNotice = timedOut ? `\n[command timed out after ${Math.round(timeoutMs / 1000)}s]` : "";
			const exitMarker = `\n[exit code: ${code ?? (timedOut ? 124 : 1)}]`;
			resolve(`${rawOutput || "(no output)"}${truncNotice}${timeoutNotice}${exitMarker}`);
		});
	});
}

// ─── Tool schemas & factory ──────────────────────────────────────────────────

const bashInput = Type.Object({
	command: Type.String({ minLength: 1, description: "The bash command to execute (`bash -c`)." }),
	workdir: Type.Optional(
		Type.String({ description: "Working directory for this command (relative to home or absolute). Defaults to home." }),
	),
	timeoutMs: Type.Optional(
		Type.Integer({ minimum: 1000, maximum: MAX_BASH_TIMEOUT_MS, description: "Optional timeout in milliseconds (default 60000)." }),
	),
});

const writeInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Path to the file to create or overwrite (relative to home or absolute)." }),
	content: Type.String({ description: "Full UTF-8 text content to write." }),
});

const editInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Path to the existing UTF-8 text file to edit (relative to home or absolute)." }),
	old_string: Type.String({ minLength: 1, description: "Exact literal text to replace." }),
	new_string: Type.String({ description: "Replacement text." }),
	replace_all: Type.Optional(Type.Boolean({ description: "Replace all occurrences instead of requiring a single match." })),
});

export function createExecTools(opts: {
	chatId: string;
	accessMode?: AccessMode;
}): Record<string, AgentTool<any>> {
	const mode = opts.accessMode;
	if (!mode || mode === "read-only") return {};

	const bashTool: AgentTool<typeof bashInput> = {
		name: "bash",
		label: "bash",
		description:
			"Execute a bash shell command (`bash -c`) and return its stdout/stderr and `[exit code: N]`. " +
			"Destructive commands (`rm`, `sudo rm`, `rmdir`, `git reset --hard`, `git clean -f`) automatically pause " +
			"and ask the user for confirmation in the UI before running.",
		parameters: bashInput,
		execute: async (toolCallId, rawInput, signal) => {
			const input = rawInput as { command: string; workdir?: string; timeoutMs?: number };
			const cwd = resolveSourcePath(input.workdir);
			const check = isDestructiveCommand(input.command);
			if (check.destructive) {
				const decision = await waitForBashConfirmation(
					{
						id: toolCallId,
						chatId: opts.chatId,
						command: input.command,
						workdir: cwd,
						reason: check.reason ?? "destructive command",
						createdAt: new Date().toISOString(),
					},
					signal,
				);
				if (decision === "deny") {
					return toToolResult(
						`Command execution was denied by the user (${check.reason}): ${input.command}\n[exit code: 130]`,
					);
				}
			}
			const output = await runBashProcess(
				input.command,
				cwd,
				input.timeoutMs ?? DEFAULT_BASH_TIMEOUT_MS,
				signal,
			);
			return toToolResult(output);
		},
	};

	const writeTool: AgentTool<typeof writeInput> = {
		name: "write",
		label: "write",
		description: "Create or overwrite a UTF-8 text file on disk, creating parent directories if needed.",
		parameters: writeInput,
		execute: serverExecute("write", writeInput, async ({ path: rawPath, content }) => {
			const absolute = resolveSourcePath(rawPath);
			if (!isAllowedWritePath(absolute, mode)) {
				return `Error: write access to "${absolute}" is denied under Workspace Write mode (only home directory and /tmp are writable; switch to Full access for system paths).`;
			}
			await fs.mkdir(path.dirname(absolute), { recursive: true });
			await fs.writeFile(absolute, content, "utf-8");
			return `Wrote ${Buffer.byteLength(content, "utf-8")} bytes to ${absolute}`;
		}),
	};

	const editTool: AgentTool<typeof editInput> = {
		name: "edit",
		label: "edit",
		description: "Edit an existing UTF-8 text file by replacing exact literal text (`old_string` -> `new_string`).",
		parameters: editInput,
		execute: serverExecute("edit", editInput, async ({ path: rawPath, old_string, new_string, replace_all }) => {
			const absolute = resolveSourcePath(rawPath);
			if (!isAllowedWritePath(absolute, mode)) {
				return `Error: edit access to "${absolute}" is denied under Workspace Write mode (only home directory and /tmp are writable; switch to Full access for system paths).`;
			}
			const current = await fs.readFile(absolute, "utf-8");
			if (!current.includes(old_string)) {
				throw new Error(`old_string not found in ${absolute}`);
			}
			if (!replace_all) {
				const firstIdx = current.indexOf(old_string);
				const secondIdx = current.indexOf(old_string, firstIdx + old_string.length);
				if (secondIdx !== -1) {
					throw new Error(`old_string appears multiple times in ${absolute}; provide more surrounding context or set replace_all: true`);
				}
			}
			const updated = replace_all
				? current.split(old_string).join(new_string)
				: current.replace(old_string, () => new_string);
			await fs.writeFile(absolute, updated, "utf-8");
			return `Updated ${absolute}`;
		}),
	};

	return {
		bash: bashTool,
		write: writeTool,
		edit: editTool,
	};
}
