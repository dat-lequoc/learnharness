/**
 * Client-safe contracts for Google Antigravity via the official `agy` CLI
 * (`--output-format stream-json`, `agy models`, `agy usage`, and optional
 * `my-agy` profile isolation).
 *
 * Pure types + constants only (no Node builtins, no IO) so both the core
 * barrel (`@/src/core`) and server/agent modules can share them without
 * violating the hexagonal import law.
 */

export const ANTIGRAVITY_CLI_PROVIDER = "antigravity" as const;
export const ANTIGRAVITY_STRONG_MODEL = "gemini-4-neon" as const;
export const ANTIGRAVITY_CHEAP_MODEL = "gemini-4-carbon" as const;
export const ANTIGRAVITY_VISION_MODEL = "gemini-4-neon" as const;
export const ANTIGRAVITY_DEFAULT_LEVEL = "high" as const;

export interface AntigravityProfileSummary {
	/** Profile identifier ("default" for default `agy` / active `my-agy` profile, or a named `my-agy` profile). */
	id: string;
	/** Display label shown in Settings. */
	label: string;
	/** Account email reported by `my-agy list` (read-only metadata, if available). */
	email?: string;
	/** Gluetun VPN container name (when managed by `my-agy`). */
	container?: string;
	/** Container state reported by `my-agy list` ("up" | "down" | "unknown"). */
	state?: "up" | "down" | "unknown";
	/** True if this is the `my-agy` system default profile. */
	isDefault?: boolean;
	/** True if this profile is currently selected in LearnHarness. */
	active: boolean;
}

export interface AntigravityQuotaBucket {
	id: string;
	label: string;
	window?: string;
	remainingPercent?: number;
	remainingFraction?: number;
	resetLabel?: string;
	resetTime?: string;
	description?: string;
	disabled?: boolean;
}

export interface AntigravityQuotaGroup {
	displayName: string;
	description?: string;
	buckets: AntigravityQuotaBucket[];
}

export interface AntigravityModelQuota {
	id: string;
	name: string;
	remainingPercent?: number;
	remainingFraction?: number;
	resetLabel?: string;
	resetTime?: string;
}

export interface AntigravityQuotaSnapshot {
	accountId?: string;
	planLabel?: string;
	groups: AntigravityQuotaGroup[];
	models: AntigravityModelQuota[];
	fetchedAt: number;
}

export interface AntigravityStatusResponse {
	/** True when `agy` CLI is installed and enabled in LearnHarness. */
	authenticated: boolean;
	/** True when the user enabled the Antigravity CLI provider in LearnHarness. */
	enabled: boolean;
	/** True when an executable `agy` binary is found on the server. */
	cliInstalled: boolean;
	/** Parsed `agy --version` string (e.g. "1.5.25"), or null if unavailable. */
	cliVersion: string | null;
	/** True when `my-agy` VPN profile wrapper is detected on the server. */
	myAgyAvailable: boolean;
	/** Currently selected profile ID ("default" or a named `my-agy` profile). */
	activeProfile: string;
	/** Available profiles (`my-agy` profiles when installed, else a single local `agy` profile). */
	profiles: AntigravityProfileSummary[];
	/** Number of models currently known from `agy models` (or built-in fallback). */
	modelCount: number;
	/** Latest quota snapshot parsed from `agy usage`. */
	quota: AntigravityQuotaSnapshot | null;
	quotaError?: string | null;
	modelsError?: string | null;
}
