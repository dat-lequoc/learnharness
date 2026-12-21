/**
 * my-codex ch-relay bridge for the OpenAI Codex route.
 *
 * LearnHarness no longer reads the host Codex CLI login. Requests go to the
 * ch-relay API published by the my-codex shared container (loopback only),
 * authenticated with the default my-codex profile's license key. The profile
 * and license are resolved from ~/.my-codex (or MY_CODEX_STATE); the relay URL
 * defaults to http://127.0.0.1:11506/v1 and can be overridden with
 * LH_CODEX_RELAY_URL. LH_CODEX_RELAY_LICENSE_FILE and
 * LH_CODEX_RELAY_PROFILE override the license source.
 */
import { readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createProvider, type Api, type Model, type Provider } from "@earendil-works/pi-ai";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import type { CodexRelayStatus } from "../core/contracts/codex.ts";

export const CODEX_PROVIDER = "openai-codex";
/** Transient ch-relay upstream/conduit failures are retried this many times. */
export const CODEX_RELAY_MAX_RETRIES = 2;
const DEFAULT_RELAY_URL = "http://127.0.0.1:11506/v1";
const MAX_LICENSE_BYTES = 8 * 1024;
const STATUS_TIMEOUT_MS = 8_000;

interface CodexRelayConfig {
	profile: string;
	endpoint: string;
	licenseFile: string;
}

function nonempty(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function myCodexStateDir(env: NodeJS.ProcessEnv): string {
	return path.resolve(/* turbopackIgnore: true */ env.MY_CODEX_STATE?.trim() || path.join(/* turbopackIgnore: true */ os.homedir(), ".my-codex"));
}

function defaultProfile(env: NodeJS.ProcessEnv): string {
	const explicit = env.LH_CODEX_RELAY_PROFILE?.trim() || env.MY_CODEX_PROFILE?.trim();
	if (explicit) return explicit;
	try {
		const value = readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ myCodexStateDir(env), "default"), "utf8").trim();
		if (nonempty(value)) return value;
	} catch {
		/* no pointer file: fall back to the conventional default profile */
	}
	return "default";
}

export function codexRelayConfig(env: NodeJS.ProcessEnv = process.env): CodexRelayConfig {
	const profile = defaultProfile(env);
	const licenseFile = env.LH_CODEX_RELAY_LICENSE_FILE?.trim()
		? path.resolve(/* turbopackIgnore: true */ env.LH_CODEX_RELAY_LICENSE_FILE.trim())
		: path.join(/* turbopackIgnore: true */ myCodexStateDir(env), "profiles", profile, "home", ".ch-relay", "license.key");
	const endpoint = (env.LH_CODEX_RELAY_URL?.trim() || DEFAULT_RELAY_URL).replace(/\/+$/, "");
	return { profile, endpoint, licenseFile };
}

function readLicenseFile(file: string): string | undefined {
	let text: string;
	try {
		const info = statSync(/* turbopackIgnore: true */ file);
		if (!info.isFile() || info.size > MAX_LICENSE_BYTES) throw new Error("my-codex relay license is not a regular file under 8 KiB.");
		text = readFileSync(/* turbopackIgnore: true */ file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
		if (error instanceof Error && error.message.startsWith("my-codex relay license")) throw error;
		throw new Error(`my-codex relay license could not be read from ${file}.`);
	}
	const license = text.trim();
	if (!license) throw new Error(`my-codex relay license file is empty: ${file}`);
	return license;
}

/** License key read from the active my-codex profile, or undefined when absent. */
export function codexRelayLicense(env: NodeJS.ProcessEnv = process.env): string | undefined {
	return readLicenseFile(codexRelayConfig(env).licenseFile);
}

/** Synchronous availability gate for the model catalog / provider registry. */
export function codexRelayAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
	try {
		return codexRelayLicense(env) !== undefined;
	} catch {
		return false;
	}
}

export async function codexRelayStatus(env: NodeJS.ProcessEnv = process.env): Promise<CodexRelayStatus> {
	let config: CodexRelayConfig;
	try {
		config = codexRelayConfig(env);
	} catch (error) {
		return {
			connected: false,
			profile: null,
			endpoint: null,
			modelCount: null,
			error: error instanceof Error ? error.message : "my-codex relay configuration could not be read.",
		};
	}
	const base = { profile: config.profile, endpoint: config.endpoint };
	let license: string | undefined;
	try {
		license = readLicenseFile(config.licenseFile);
	} catch (error) {
		return { ...base, connected: false, modelCount: null, error: error instanceof Error ? error.message : "my-codex relay license could not be read." };
	}
	if (!license) {
		return {
			...base,
			connected: false,
			modelCount: null,
			error: `No my-codex relay license found at ${config.licenseFile}. Create a my-codex profile or set LH_CODEX_RELAY_LICENSE_FILE.`,
		};
	}
	let response: Response;
	try {
		response = await fetch(`${config.endpoint}/models`, {
			headers: { authorization: `Bearer ${license}`, accept: "application/json" },
			signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
			cache: "no-store",
		});
	} catch {
		return { ...base, connected: false, modelCount: null, error: `Cannot reach my-codex ch-relay at ${config.endpoint}. Start it with my-codex up on the server machine.` };
	}
	if (response.status === 401 || response.status === 403) {
		return { ...base, connected: false, modelCount: null, error: "my-codex ch-relay rejected the license key. Check the profile license and restart the shared container." };
	}
	if (!response.ok) {
		return { ...base, connected: false, modelCount: null, error: `my-codex ch-relay returned HTTP ${response.status}.` };
	}
	try {
		const body: unknown = await response.json();
		const data = (body as { data?: unknown } | null)?.data;
		if (!Array.isArray(data)) throw new Error("missing data array");
		return { ...base, connected: true, modelCount: data.length, error: null };
	} catch {
		return { ...base, connected: false, modelCount: null, error: "my-codex ch-relay returned an invalid model list." };
	}
}

/** pi-ai provider for the Codex models, routed through ch-relay with the license. */
export function createCodexRelayProvider(env: NodeJS.ProcessEnv = process.env): Provider {
	const config = codexRelayConfig(env);
	const models = getBuiltinModels("openai-codex").map((model) => ({
		...model,
		api: "openai-responses" as const,
		provider: CODEX_PROVIDER,
		baseUrl: config.endpoint,
	})) as Model<Api>[];
	return createProvider({
		id: CODEX_PROVIDER,
		name: "OpenAI Codex",
		baseUrl: config.endpoint,
		auth: {
			apiKey: {
				name: "my-codex relay license",
				resolve: async () => {
					const current = codexRelayConfig(env);
					const license = readLicenseFile(current.licenseFile);
					if (!license) throw new Error("No my-codex relay license found. Run my-codex up on the server machine.");
					return { auth: { apiKey: license }, source: "my-codex relay license" };
				},
			},
		},
		models,
		api: openAIResponsesApi(),
	});
}
