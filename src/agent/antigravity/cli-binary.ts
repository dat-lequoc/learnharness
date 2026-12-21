import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { externalCliEnv } from "../../core/auth-env.ts";
import type { AntigravityProfileSummary } from "../../core/contracts/antigravity-cli.ts";

export interface BinaryLookup {
	env: Record<string, string | undefined>;
	platform: NodeJS.Platform;
	homeDir: string;
	cwd?: string;
	isExecutable: (filePath: string) => boolean;
}

export interface AgyInvocation {
	command: string;
	args: string[];
	viaMyAgy: boolean;
}

function isExecutableFile(filePath: string): boolean {
	try {
		fs.accessSync(filePath, fs.constants.X_OK);
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function knownBinaryDirs(env: Record<string, string | undefined>, platform: NodeJS.Platform, homeDir: string): string[] {
	if (platform === "win32") {
		const paths = path.win32;
		const appData = env.APPDATA ?? paths.join(homeDir, "AppData", "Roaming");
		const localAppData = env.LOCALAPPDATA ?? paths.join(homeDir, "AppData", "Local");
		return [
			paths.join(homeDir, ".local", "bin"),
			paths.join(localAppData, "Programs", "antigravity-cli"),
			paths.join(appData, "npm"),
		];
	}
	const paths = path.posix;
	return [
		paths.join(homeDir, ".local", "bin"),
		"/opt/homebrew/bin",
		"/usr/local/bin",
		...(env.USER ? [paths.join("/etc/profiles/per-user", env.USER, "bin")] : []),
		paths.join(homeDir, ".nix-profile", "bin"),
		"/run/current-system/sw/bin",
	];
}

export function resolveExecutable(name: string, lookup: BinaryLookup, envOverrideKey?: string): string | null {
	const paths = lookup.platform === "win32" ? path.win32 : path.posix;
	const cwd = lookup.cwd ?? process.cwd();

	if (envOverrideKey) {
		const explicit = lookup.env[envOverrideKey]?.trim();
		if (explicit) {
			const candidate = paths.resolve(cwd, explicit);
			if (lookup.isExecutable(candidate)) return candidate;
		}
	}

	const names = lookup.platform === "win32" ? [`${name}.exe`] : [name];
	const pathDirs = (lookup.env.PATH ?? "").split(paths.delimiter).filter(Boolean);
	const dirs = [...pathDirs, ...knownBinaryDirs(lookup.env, lookup.platform, lookup.homeDir)];

	for (const exe of names) {
		for (const dir of dirs) {
			const candidate = paths.resolve(cwd, dir, exe);
			if (lookup.isExecutable(candidate)) return candidate;
		}
	}
	return null;
}

export function getAgyBinary(env: Record<string, string | undefined> = process.env): string | null {
	return resolveExecutable(
		"agy",
		{ env, platform: process.platform, homeDir: os.homedir(), isExecutable: isExecutableFile },
		"LH_AGY_BIN",
	);
}

export function getMyAgyBinary(env: Record<string, string | undefined> = process.env): string | null {
	if (process.platform === "win32") return null;
	return resolveExecutable(
		"my-agy",
		{ env, platform: process.platform, homeDir: os.homedir(), isExecutable: isExecutableFile },
		"LH_MY_AGY_BIN",
	);
}

/**
 * Check whether an `agy` executable is the `my-agy` wrapper shim (which sets
 * `--app_data_dir` itself). If it is a small bash shim containing `MY_AGY_SHIM`,
 * avoid appending a duplicate `--app_data_dir`.
 */
export function isMyAgyShim(binaryPath: string): boolean {
	try {
		const st = fs.statSync(binaryPath);
		if (st.size > 4096) return false;
		const raw = fs.readFileSync(binaryPath, "utf8");
		return raw.includes("MY_AGY_SHIM") || raw.includes("my-agy");
	} catch {
		return false;
	}
}

/**
 * Child environment for `agy` / `my-agy`:
 * - Strips LearnHarness's own injected API keys (`externalCliEnv()`).
 * - Removes proxy variables (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`) because
 *   the shipped `agy` binary exits silently when proxy env vars are present.
 * - Preserves `PATH` including `~/.local/bin` so shims/tools resolve cleanly.
 */
export function buildAgyEnv(baseEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = baseEnv ? { ...baseEnv } : { ...externalCliEnv() };
	for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) {
		delete env[key];
	}
	const home = os.homedir();
	const localBin = path.join(home, ".local", "bin");
	const curPath = env.PATH ?? "";
	const parts = curPath.split(path.delimiter).filter(Boolean);
	if (!parts.includes(localBin)) {
		env.PATH = [localBin, ...parts].join(path.delimiter);
	}
	return env;
}

/**
 * Resolve the command and arguments to run `agy` with the given CLI flags.
 * - If a specific `my-agy` profile is requested and `my-agy` is available:
 *   `my-agy run <profile> -- <agyArgs...>`
 * - Otherwise:
 *   `agy [--app_data_dir=<name>] <agyArgs...>`
 */
export function resolveAgyInvocation(
	agyArgs: string[],
	profile: string = "default",
	options: {
		findAgy?: () => string | null;
		findMyAgy?: () => string | null;
		env?: NodeJS.ProcessEnv;
	} = {},
): AgyInvocation | null {
	const findAgy = options.findAgy ?? (() => getAgyBinary(options.env));
	const findMyAgy = options.findMyAgy ?? (() => getMyAgyBinary(options.env));
	const env = options.env ?? process.env;

	const cleanProfile = profile.trim();
	const myAgyBin = findMyAgy();
	if (cleanProfile && cleanProfile !== "default" && myAgyBin) {
		return {
			command: myAgyBin,
			args: ["run", cleanProfile, "--", ...agyArgs],
			viaMyAgy: true,
		};
	}

	const agyBin = findAgy();
	if (!agyBin) return null;

	const extra: string[] = [];
	const explicitAppDir = env.AGY_APP_DATA_DIR?.trim();
	if (explicitAppDir && !isMyAgyShim(agyBin)) {
		const rel = path.isAbsolute(explicitAppDir) ? path.basename(explicitAppDir) : explicitAppDir.replace(/^\/+|\/+$/g, "");
		if (rel) extra.push(`--app_data_dir=${rel}`);
	}

	return {
		command: agyBin,
		args: [...extra, ...agyArgs],
		viaMyAgy: isMyAgyShim(agyBin),
	};
}

/** Strip ANSI escape sequences and spinner carriage-return updates from CLI output. */
export function cleanCliOutput(raw: string): string {
	// Strip ANSI CSI/OSC sequences
	const noAnsi = raw
		.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
		.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "");
	// For each line, if `\r` was used by a spinner, keep only the final segment after the last `\r`
	return noAnsi
		.split("\n")
		.map((line) => {
			const idx = line.lastIndexOf("\r");
			return idx >= 0 ? line.slice(idx + 1) : line;
		})
		.join("\n");
}

export function parseAgyVersion(raw: string): string | null {
	const cleaned = cleanCliOutput(raw).trim();
	const match = cleaned.match(/\b(\d+\.\d+\.\d+)\b/);
	return match?.[1] ?? null;
}

/**
 * Parse `my-agy list` tabular output:
 * ```
 * PROFILE    CONTAINER        STATE  EMAIL                    APP_DIR
 * 008        mullvad-sea1109  up     quocdat250008@gmail.com  ~/.my-agy/profiles/008/gemini/myagy-008 *
 * ```
 */
export function parseMyAgyList(raw: string, activeProfile: string): AntigravityProfileSummary[] {
	const lines = cleanCliOutput(raw)
		.split("\n")
		.map((l) => l.trimEnd())
		.filter((l) => l.trim().length > 0);
	const profiles: AntigravityProfileSummary[] = [];

	for (const line of lines) {
		if (/^PROFILE\s+CONTAINER\s+/i.test(line)) continue;
		const isDefault = /\s\*$/.test(line);
		const trimmed = line.replace(/\s\*$/, "").trim();
		const cols = trimmed.split(/\s{2,}/);
		if (cols.length < 4) continue;
		const [id, container, rawState, emailRaw] = cols;
		if (!id || !/^[a-z0-9][a-z0-9_-]*$/i.test(id)) continue;
		const state: "up" | "down" | "unknown" =
			rawState === "up" ? "up" : rawState === "down" ? "down" : "unknown";
		const email = emailRaw && !emailRaw.startsWith("(") ? emailRaw.trim() : undefined;
		profiles.push({
			id,
			label: email ? `${id} (${email})` : id,
			email,
			container: container || undefined,
			state,
			isDefault,
			active: activeProfile === id || (activeProfile === "default" && isDefault),
		});
	}

	return profiles;
}

/** Read the current `my-agy` default profile name from `~/.config/my-agy/default`, if present. */
export function readMyAgyDefaultProfile(
	homeDir: string = os.homedir(),
	env: Record<string, string | undefined> = process.env,
): string | null {
	const cfgDir = env.MY_AGY_CONFIG?.trim() || path.join(homeDir, ".config", "my-agy");
	try {
		const name = fs.readFileSync(path.join(cfgDir, "default"), "utf8").trim();
		return name || null;
	} catch {
		return null;
	}
}

/**
 * Resolve `"default"` to the underlying `my-agy` default profile name (e.g.
 * `"clean"` or `"008"`) when `my-agy` is present so caches, parked `agy`
 * processes, and saved `--conversation` IDs never leak across external
 * `my-agy use <profile>` switches.
 */
export function resolveEffectiveAntigravityProfile(
	profile: string = "default",
	options: {
		homeDir?: string;
		env?: Record<string, string | undefined>;
		findMyAgy?: () => string | null;
	} = {},
): string {
	const clean = profile.trim() || "default";
	if (clean !== "default") return clean;
	const env = options.env ?? process.env;
	const hasMyAgy = options.findMyAgy ? options.findMyAgy() !== null : getMyAgyBinary(env) !== null;
	if (!hasMyAgy) return "default";
	return readMyAgyDefaultProfile(options.homeDir ?? os.homedir(), env) ?? "default";
}

/** Fast synchronous fallback reading `~/.config/my-agy/profiles/*.env` without spawning a subprocess. */
export function readMyAgyProfilesSync(activeProfile: string, homeDir: string = os.homedir()): AntigravityProfileSummary[] {
	const cfgDir = process.env.MY_AGY_CONFIG?.trim() || path.join(homeDir, ".config", "my-agy");
	const profDir = path.join(cfgDir, "profiles");
	if (!fs.existsSync(profDir)) return [];

	const defaultName = readMyAgyDefaultProfile(homeDir) ?? "";

	const entries: AntigravityProfileSummary[] = [];
	try {
		const files = fs.readdirSync(profDir).filter((f) => f.endsWith(".env")).sort();
		for (const file of files) {
			const id = file.slice(0, -4);
			let container: string | undefined;
			try {
				const raw = fs.readFileSync(path.join(profDir, file), "utf8");
				const m = raw.match(/^\s*AGY_CONTAINER=(?:"([^"]+)"|'([^']+)'|([^\s#]+))/m);
				container = m?.[1] ?? m?.[2] ?? m?.[3];
			} catch {
				// ignore unreadable profile env
			}
			const isDefault = id === defaultName;
			entries.push({
				id,
				label: id,
				container,
				state: "unknown",
				isDefault,
				active: activeProfile === id || (activeProfile === "default" && isDefault),
			});
		}
	} catch {
		return [];
	}
	return entries;
}

export function execAgyCommand(
	invocation: AgyInvocation,
	options: { timeoutMs?: number; maxBuffer?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<{ stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		execFile(
			invocation.command,
			invocation.args,
			{
				cwd: os.tmpdir(),
				env: options.env ?? buildAgyEnv(),
				windowsHide: true,
				timeout: options.timeoutMs ?? 20_000,
				killSignal: "SIGKILL",
				maxBuffer: options.maxBuffer ?? 2 * 1024 * 1024,
			},
			(error, stdout, stderr) => {
				if (error) {
					const detail = cleanCliOutput(stderr || stdout || error.message).trim();
					reject(new Error(detail || error.message));
				} else {
					resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
				}
			},
		);
	});
}

export async function readAgyVersion(profile = "default"): Promise<string | null> {
	const inv = resolveAgyInvocation(["--version"], profile);
	if (!inv) return null;
	try {
		const { stdout, stderr } = await execAgyCommand(inv, { timeoutMs: 8_000 });
		return parseAgyVersion(stdout) ?? parseAgyVersion(stderr);
	} catch {
		return null;
	}
}

export async function listMyAgyProfiles(activeProfile: string): Promise<AntigravityProfileSummary[]> {
	const myAgyBin = getMyAgyBinary();
	if (!myAgyBin) return [];
	try {
		const { stdout } = await execAgyCommand(
			{ command: myAgyBin, args: ["list"], viaMyAgy: true },
			{ timeoutMs: 10_000 },
		);
		const parsed = parseMyAgyList(stdout, activeProfile);
		if (parsed.length > 0) return parsed;
	} catch {
		// fall back to filesystem scan
	}
	return readMyAgyProfilesSync(activeProfile);
}
