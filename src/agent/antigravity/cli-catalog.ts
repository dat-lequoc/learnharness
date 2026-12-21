import * as fs from "node:fs";
import * as path from "node:path";
import type { Api, Model, ThinkingLevel } from "@earendil-works/pi-ai";
import { PATHS } from "../../../config.ts";
import {
	ANTIGRAVITY_CHEAP_MODEL,
	ANTIGRAVITY_CLI_PROVIDER,
	ANTIGRAVITY_STRONG_MODEL,
	type AntigravityProfileSummary,
	type AntigravityQuotaBucket,
	type AntigravityQuotaGroup,
	type AntigravityQuotaSnapshot,
	type AntigravityStatusResponse,
} from "../../core/contracts/antigravity-cli.ts";
import {
	cleanCliOutput,
	execAgyCommand,
	getAgyBinary,
	getMyAgyBinary,
	listMyAgyProfiles,
	readAgyVersion,
	readMyAgyProfilesSync,
	resolveAgyInvocation,
	resolveEffectiveAntigravityProfile,
} from "./cli-binary.ts";
import { clearAllSavedAgyConversations, retireAllLiveAgyProcesses } from "./live-processes.ts";

export const ANTIGRAVITY_CLI_API = "antigravity-cli" as Api;

export type AgyEffort = "low" | "medium" | "high" | "xhigh" | "max";

const EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh|max)$/i;
const DISPLAY_EFFORT_RE = /\s*\((low|medium|high|xhigh|max)\)\s*$/i;
const ALL_EFFORTS: readonly AgyEffort[] = ["low", "medium", "high", "xhigh", "max"];

export interface DiscoveredAgyModel {
	id: string;
	name: string;
	/** Exact `agy --model` slug per effort level when `agy models` publishes effort variants. */
	effortSlugs?: Partial<Record<AgyEffort, string>>;
	/** Exact `agy --model` slug when the model has no effort variants. */
	rawSlug?: string;
	contextWindow?: number;
	maxTokens?: number;
}

interface PersistedAgyConfig {
	version: 1;
	enabled: boolean;
	profile: string;
	/** Effective `my-agy` profile name when `profile === "default"` (e.g. `"clean"`). */
	resolvedProfile?: string;
	discoveredModels?: DiscoveredAgyModel[];
	modelsFetchedAt?: number;
	quota?: AntigravityQuotaSnapshot | null;
}

const DEFAULT_FALLBACK_MODELS: readonly DiscoveredAgyModel[] = [
	{
		id: "gemini-4-neon",
		name: "Gemini 4 Neon",
		effortSlugs: {
			low: "gemini-4-neon-low",
			medium: "gemini-4-neon-medium",
			high: "gemini-4-neon-high",
			xhigh: "gemini-4-neon-xhigh",
		},
		contextWindow: 1_000_000,
		maxTokens: 65_536,
	},
	{
		id: "gemini-4-carbon",
		name: "Gemini 4 Carbon",
		effortSlugs: {
			low: "gemini-4-carbon-low",
			medium: "gemini-4-carbon-medium",
			high: "gemini-4-carbon-high",
		},
		contextWindow: 1_000_000,
		maxTokens: 65_536,
	},
	{
		id: "gemini-4-hydrogen",
		name: "Gemini 4 Hydrogen",
		effortSlugs: {
			low: "gemini-4-hydrogen-low",
			medium: "gemini-4-hydrogen-medium",
			high: "gemini-4-hydrogen-high",
			xhigh: "gemini-4-hydrogen-xhigh",
		},
		contextWindow: 1_000_000,
		maxTokens: 65_536,
	},
	{
		id: "claude-opus-5-5",
		name: "Claude Opus 5.5",
		effortSlugs: {
			low: "claude-opus-5-5-low",
			medium: "claude-opus-5-5-medium",
			high: "claude-opus-5-5-high",
		},
		contextWindow: 200_000,
		maxTokens: 64_000,
	},
	{
		id: "claude-sonnet-5-5",
		name: "Claude Sonnet 5.5",
		effortSlugs: {
			low: "claude-sonnet-5-5-low",
			medium: "claude-sonnet-5-5-medium",
			high: "claude-sonnet-5-5-high",
		},
		contextWindow: 200_000,
		maxTokens: 64_000,
	},
];

const QUOTA_TTL_MS = 60_000;
const MODELS_TTL_MS = 5 * 60_000;

let cachedQuota: AntigravityQuotaSnapshot | null = null;
let cachedQuotaError: string | null = null;
let cachedModelsError: string | null = null;
let cachedVersion: string | null = null;
let cachedVersionAt = 0;

/** Test seam: override binary lookup in unit tests. */
export const agyBinaryOverride = { current: undefined as (() => string | null) | undefined };

function dataDir(): string {
	return process.env.LH_DATA_DIR || PATHS.data;
}

export function agyConfigPath(): string {
	return path.join(/* turbopackIgnore: true */ dataDir(), "antigravity-cli.json");
}

function readPersistedConfig(): PersistedAgyConfig | null {
	try {
		const raw = fs.readFileSync(agyConfigPath(), "utf8");
		const parsed = JSON.parse(raw) as Partial<PersistedAgyConfig>;
		if (!parsed || typeof parsed !== "object") return null;
		return {
			version: 1,
			enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : true,
			profile: typeof parsed.profile === "string" && parsed.profile.trim() ? parsed.profile.trim() : "default",
			resolvedProfile:
				typeof parsed.resolvedProfile === "string" && parsed.resolvedProfile.trim()
					? parsed.resolvedProfile.trim()
					: undefined,
			discoveredModels: Array.isArray(parsed.discoveredModels) ? parsed.discoveredModels : undefined,
			modelsFetchedAt: typeof parsed.modelsFetchedAt === "number" ? parsed.modelsFetchedAt : undefined,
			quota: parsed.quota ?? null,
		};
	} catch {
		return null;
	}
}

function writePersistedConfig(next: PersistedAgyConfig): void {
	const filePath = agyConfigPath();
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
	fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
	fs.renameSync(tmp, filePath);
}

function updatePersistedConfig(updater: (current: PersistedAgyConfig) => PersistedAgyConfig): PersistedAgyConfig {
	const current = readPersistedConfig() ?? {
		version: 1 as const,
		enabled: isAntigravityEnabled(),
		profile: "default",
	};
	const next = updater(current);
	writePersistedConfig(next);
	return next;
}
function findAgyBinary(): string | null {
	return agyBinaryOverride.current ? agyBinaryOverride.current() : getAgyBinary();
}

export function getSelectedAntigravityProfile(): string {
	return readPersistedConfig()?.profile ?? "default";
}

export function isAntigravityEnabled(): boolean {
	const cfg = readPersistedConfig();
	if (cfg) return cfg.enabled;
	// Auto-enable outside test mode when `agy` CLI is installed; keep isolated
	// `NODE_ENV=test` runs opt-in so upstream catalog tests stay deterministic.
	return process.env.NODE_ENV !== "test";
}

export function antigravityConnected(): boolean {
	return isAntigravityEnabled() && findAgyBinary() !== null;
}

export function setAntigravityEnabled(enabled: boolean): void {
	const current = readPersistedConfig();
	const profile = current?.profile ?? "default";
	if (!enabled) {
		retireAllLiveAgyProcesses();
		clearAllSavedAgyConversations();
	}
	writePersistedConfig({
		version: 1,
		enabled,
		profile,
		resolvedProfile: current?.resolvedProfile ?? resolveEffectiveAntigravityProfile(profile),
		discoveredModels: current?.discoveredModels,
		modelsFetchedAt: current?.modelsFetchedAt,
		quota: current?.quota ?? cachedQuota,
	});
}

export function selectAntigravityProfile(profile: string): void {
	const clean = profile.trim() || "default";
	const resolved = resolveEffectiveAntigravityProfile(clean);
	const current = readPersistedConfig();
	const sameEffectiveProfile =
		!!current &&
		current.profile === clean &&
		(current.resolvedProfile === resolved || (!current.resolvedProfile && resolved === "default"));

	cachedQuota = null;
	cachedQuotaError = null;
	cachedModelsError = null;
	if (!sameEffectiveProfile) {
		retireAllLiveAgyProcesses();
		clearAllSavedAgyConversations();
	}

	writePersistedConfig(
		sameEffectiveProfile
			? {
					...current,
					enabled: true,
					profile: clean,
					resolvedProfile: resolved,
				}
			: {
					version: 1,
					enabled: true,
					profile: clean,
					resolvedProfile: resolved,
					// Reset cached models/quota when switching profile so fresh discovery runs
					discoveredModels: undefined,
					modelsFetchedAt: undefined,
					quota: null,
				},
	);
}

function syncResolvedProfileState(profile: string): { resolved: string; profileChanged: boolean } {
	const resolved = resolveEffectiveAntigravityProfile(profile);
	const cfg = readPersistedConfig();
	const persistedMismatch =
		!!cfg &&
		((cfg.resolvedProfile !== undefined && cfg.resolvedProfile !== resolved) ||
			(cfg.resolvedProfile === undefined &&
				profile === "default" &&
				resolved !== "default" &&
				(cfg.quota?.accountId === "default" || cfg.modelsFetchedAt !== undefined)));
	const memoryQuotaMismatch = !!cachedQuota?.accountId && cachedQuota.accountId !== resolved;
	const profileChanged = persistedMismatch || memoryQuotaMismatch;
	if (profileChanged) {
		cachedQuota = null;
		cachedQuotaError = null;
		cachedModelsError = null;
		retireAllLiveAgyProcesses();
		clearAllSavedAgyConversations();
		if (cfg) {
			writePersistedConfig({
				version: 1,
				enabled: cfg.enabled,
				profile: cfg.profile,
				resolvedProfile: resolved,
				discoveredModels: undefined,
				modelsFetchedAt: undefined,
				quota: null,
			});
		}
	}
	return { resolved, profileChanged };
}

/**
 * Parse `agy models` output into family-grouped `DiscoveredAgyModel[]`.
 *
 * Example input lines:
 * ```
 * gemini-4-neon-high             Gemini 4 Neon (High)
 * gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)
 * gemini-pro-orchestrator-neon   Orchestrator (Neon)
 * claude-opus-5-5-high           Claude Opus 5.5 (High)
 * ```
 */
export function parseAgyModelsOutput(raw: string): DiscoveredAgyModel[] {
	const cleaned = cleanCliOutput(raw);
	const lines = cleaned.split("\n");
	const families = new Map<string, DiscoveredAgyModel>();
	const order: string[] = [];

	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (!line) continue;
		// Supports both non-TTY TSV (`slug\tDisplay Name`) and TTY padded columns (`slug   Display Name`).
		const match = line.match(/^([a-z0-9][a-z0-9._-]+)(?:\t+|\s{2,})(.+)$/i);
		if (!match) continue;
		const slug = match[1]!;
		const displayName = match[2]!.trim();

		const slugEffortMatch = slug.match(EFFORT_SUFFIX_RE);
		const displayEffortMatch = displayName.match(DISPLAY_EFFORT_RE);

		if (slugEffortMatch && displayEffortMatch) {
			const baseId = slugEffortMatch[1]!;
			const effort = slugEffortMatch[2]!.toLowerCase() as AgyEffort;
			const baseName = displayName.replace(DISPLAY_EFFORT_RE, "").trim() || baseId;
			let existing = families.get(baseId);
			if (!existing) {
				existing = {
					id: baseId,
					name: baseName,
					effortSlugs: {},
					contextWindow: /^claude-/i.test(baseId) ? 200_000 : 1_000_000,
					maxTokens: 65_536,
				};
				families.set(baseId, existing);
				order.push(baseId);
			}
			existing.effortSlugs = { ...existing.effortSlugs, [effort]: slug };
		} else {
			if (!families.has(slug)) {
				families.set(slug, {
					id: slug,
					name: displayName,
					rawSlug: slug,
					contextWindow: /^claude-/i.test(slug) ? 200_000 : 1_000_000,
					maxTokens: 65_536,
				});
				order.push(slug);
			}
		}
	}

	return order.map((id) => families.get(id)!);
}

function formatResetCountdown(isoUtc: string, nowMs: number = Date.now()): string | undefined {
	const parsedMs = Date.parse(isoUtc);
	if (!Number.isFinite(parsedMs) || parsedMs <= 86_400_000) return undefined; // ignore 1970 epoch placeholder
	const diffMs = parsedMs - nowMs;
	if (diffMs <= 0) return "now";
	const totalMins = Math.round(diffMs / 60_000);
	const days = Math.floor(totalMins / (60 * 24));
	const hours = Math.floor((totalMins % (60 * 24)) / 60);
	const mins = totalMins % 60;
	if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
	if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
	return `${Math.max(1, mins)}m`;
}

/**
 * Parse `agy usage` output into `AntigravityQuotaSnapshot`.
 *
 * Example input:
 * ```
 * Quota:
 * Gemini Models          Weekly Limit Remaining     44%   2026-12-08 06:04 UTC
 * Gemini Models          Five Hour Limit Remaining  89%   2026-12-05 15:34 UTC
 * Claude and GPT models  Weekly Limit Remaining     100%  1970-01-01 00:00 UTC
 * ```
 */
export function parseAgyUsageOutput(
	raw: string,
	accountId?: string,
	nowMs: number = Date.now(),
): AntigravityQuotaSnapshot {
	const cleaned = cleanCliOutput(raw);
	const groupsMap = new Map<string, AntigravityQuotaGroup>();
	const groupOrder: string[] = [];

	for (const rawLine of cleaned.split("\n")) {
		const line = rawLine.trim();
		if (!line || /^Quota:?$/i.test(line)) continue;
		// Supports both non-TTY TSV (`Group\tBucket\t89%\t2026-12-05T15:34:03Z`)
		// and TTY padded columns (`Group   Bucket   89%   2026-12-05 15:34 UTC`).
		const match = line.match(
			/^(.+?)(?:\t+|\s{2,})(.+?)(?:\t+|\s+)(\d+(?:\.\d+)?)%(?:(?:\t+|\s+)(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z|\s+\d{2}:\d{2}\s+UTC)))?\s*$/i,
		);
		if (!match) continue;
		const groupName = match[1]!.trim();
		const bucketRaw = match[2]!.trim();
		const pct = Number(match[3]);
		const rawTime = match[4]?.trim();

		let isoTime: string | undefined;
		let resetLabel: string | undefined;
		if (rawTime) {
			const normalizedIso = rawTime.includes("T")
				? rawTime
				: rawTime.replace(/\s+UTC$/i, "Z").replace(" ", "T");
			if (!normalizedIso.startsWith("1970-01-01")) {
				isoTime = normalizedIso;
				resetLabel = formatResetCountdown(normalizedIso, nowMs);
			}
		}

		const isFiveHour = /five\s*hour|5\s*h/i.test(bucketRaw);
		const isWeekly = /weekly|7\s*d/i.test(bucketRaw);
		const windowLabel = isFiveHour ? "5h" : isWeekly ? "7d" : undefined;
		const cleanLabel = isFiveHour
			? "5-hour limit"
			: isWeekly
				? "Weekly limit"
				: bucketRaw.replace(/\s+remaining$/i, "");

		const bucket: AntigravityQuotaBucket = {
			id: `${groupName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${windowLabel ?? bucketRaw.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
			label: cleanLabel,
			...(windowLabel ? { window: windowLabel } : {}),
			remainingPercent: pct,
			remainingFraction: Math.max(0, Math.min(1, pct / 100)),
			...(isoTime ? { resetTime: isoTime } : {}),
			...(resetLabel ? { resetLabel } : {}),
		};

		let grp = groupsMap.get(groupName);
		if (!grp) {
			grp = { displayName: groupName, buckets: [] };
			groupsMap.set(groupName, grp);
			groupOrder.push(groupName);
		}
		grp.buckets.push(bucket);
	}

	// Put 5-hour buckets before weekly inside each group for crisp UX
	for (const grp of groupsMap.values()) {
		grp.buckets.sort((a, b) => {
			if (a.window === "5h" && b.window !== "5h") return -1;
			if (b.window === "5h" && a.window !== "5h") return 1;
			return 0;
		});
	}

	return {
		accountId,
		groups: groupOrder.map((name) => groupsMap.get(name)!),
		models: [],
		fetchedAt: nowMs,
	};
}

function toPiModel(entry: DiscoveredAgyModel): Model<Api> {
	const slugs = entry.effortSlugs;
	const hasEfforts = !!slugs && Object.keys(slugs).length > 0;
	const thinkingLevelMap = hasEfforts
		? {
				off: null,
				minimal: null,
				low: slugs.low ? "low" : null,
				medium: slugs.medium ? "medium" : null,
				high: slugs.high ? "high" : null,
				xhigh: slugs.xhigh ? "xhigh" : null,
				max: slugs.max ? "max" : null,
			}
		: undefined;

	return {
		id: entry.id,
		name: entry.name,
		api: ANTIGRAVITY_CLI_API,
		provider: ANTIGRAVITY_CLI_PROVIDER,
		baseUrl: "",
		reasoning: hasEfforts,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: entry.contextWindow ?? 1_000_000,
		maxTokens: entry.maxTokens ?? 65_536,
		...(thinkingLevelMap ? { thinkingLevelMap } : {}),
	};
}

function activeDiscoveredModels(): readonly DiscoveredAgyModel[] {
	const cfg = readPersistedConfig();
	if (cfg?.discoveredModels && cfg.discoveredModels.length > 0) {
		return cfg.discoveredModels;
	}
	return DEFAULT_FALLBACK_MODELS;
}

export function antigravityModels(): Model<Api>[] {
	if (!antigravityConnected()) return [];
	return activeDiscoveredModels().map(toPiModel);
}

export function antigravityModel(id: string): Model<Api> | undefined {
	if (!antigravityConnected()) return undefined;
	const list = activeDiscoveredModels();
	const direct = list.find((m) => m.id === id);
	if (direct) return toPiModel(direct);

	// Also accept explicit effort-suffixed slugs (e.g., "gemini-4-neon-high")
	const suffixMatch = id.match(EFFORT_SUFFIX_RE);
	if (suffixMatch) {
		const baseId = suffixMatch[1]!;
		const effort = suffixMatch[2]!.toLowerCase() as AgyEffort;
		const base = list.find((m) => m.id === baseId);
		if (base?.effortSlugs?.[effort] === id) {
			return toPiModel({ id, name: `${base.name} (${effort})`, rawSlug: id, contextWindow: base.contextWindow, maxTokens: base.maxTokens });
		}
	}

	return undefined;
}

/**
 * Resolve exact `--model` (and optional `--effort`) CLI flags for `agy`.
 * Never passes conflicting `--model <slug>-high --effort low` combinations.
 */
export function resolveAgyModelFlags(modelId: string, thinkingLevel?: ThinkingLevel | "off"): string[] {
	const list = activeDiscoveredModels();
	const entry = list.find((m) => m.id === modelId);
	const requestedEffort: AgyEffort | undefined =
		thinkingLevel && thinkingLevel !== "off"
			? thinkingLevel === "minimal"
				? "low"
				: (thinkingLevel as AgyEffort)
			: undefined;

	if (entry?.effortSlugs) {
		// Pick the exact effort-suffixed slug when available
		if (requestedEffort && entry.effortSlugs[requestedEffort]) {
			return ["--model", entry.effortSlugs[requestedEffort]!];
		}
		// Fallback to nearest available effort slug
		for (const pref of ["high", "medium", "xhigh", "low", "max"] as const) {
			if (entry.effortSlugs[pref]) return ["--model", entry.effortSlugs[pref]!];
		}
	}

	if (entry?.rawSlug) {
		return ["--model", entry.rawSlug];
	}

	// If caller already passed an effort-suffixed slug directly, don't append --effort
	if (EFFORT_SUFFIX_RE.test(modelId)) {
		return ["--model", modelId];
	}

	if (requestedEffort && ALL_EFFORTS.includes(requestedEffort)) {
		return ["--model", modelId, "--effort", requestedEffort];
	}
	return ["--model", modelId];
}

export async function refreshAntigravityModels(options: { force?: boolean } = {}): Promise<DiscoveredAgyModel[]> {
	const profile = getSelectedAntigravityProfile();
	const { resolved, profileChanged } = syncResolvedProfileState(profile);
	const cfg = readPersistedConfig();
	const now = Date.now();
	if (
		!options.force &&
		!profileChanged &&
		cfg?.discoveredModels &&
		cfg.discoveredModels.length > 0 &&
		cfg.modelsFetchedAt &&
		now - cfg.modelsFetchedAt < MODELS_TTL_MS
	) {
		return cfg.discoveredModels;
	}

	const inv = resolveAgyInvocation(["models"], profile);
	if (!inv) return [...activeDiscoveredModels()];

	try {
		const { stdout } = await execAgyCommand(inv, { timeoutMs: 25_000 });
		const parsed = parseAgyModelsOutput(stdout);
		if (parsed.length > 0) {
			cachedModelsError = null;
			updatePersistedConfig((cur) => ({
				...cur,
				profile,
				resolvedProfile: resolved,
				discoveredModels: parsed,
				modelsFetchedAt: now,
			}));
			return parsed;
		}
	} catch (err) {
		cachedModelsError = err instanceof Error ? err.message : String(err);
	}
	return [...activeDiscoveredModels()];
}

export async function fetchAntigravityQuota(options: { force?: boolean } = {}): Promise<AntigravityQuotaSnapshot | null> {
	if (!antigravityConnected()) return null;
	const profile = getSelectedAntigravityProfile();
	const { resolved, profileChanged } = syncResolvedProfileState(profile);
	const cfg = readPersistedConfig();
	const current = cachedQuota ?? cfg?.quota ?? null;
	const now = Date.now();
	if (!options.force && !profileChanged && current && now - current.fetchedAt < QUOTA_TTL_MS) {
		return current;
	}

	const inv = resolveAgyInvocation(["usage"], profile);
	if (!inv) return current;

	try {
		const { stdout } = await execAgyCommand(inv, { timeoutMs: 25_000 });
		const snapshot = parseAgyUsageOutput(stdout, resolved, now);
		if (snapshot.groups.length > 0) {
			cachedQuota = snapshot;
			cachedQuotaError = null;
			updatePersistedConfig((cur) => ({
				...cur,
				profile,
				resolvedProfile: resolved,
				quota: snapshot,
			}));
			return snapshot;
		}
	} catch (err) {
		cachedQuotaError = err instanceof Error ? err.message : String(err);
	}
	return current;
}

/** Pick best default strong/cheap/vision model IDs from the live `agy models` list. */
export function resolveDefaultAntigravitySlotIds(): { strong: string; cheap: string; vision: string } {
	const list = activeDiscoveredModels();
	const ids = new Set(list.map((m) => m.id));
	const strong =
		(ids.has(ANTIGRAVITY_STRONG_MODEL) ? ANTIGRAVITY_STRONG_MODEL : undefined) ??
		list.find((m) => /gemini-4-neon|gemini-4-carbon/i.test(m.id))?.id ??
		list[0]?.id ??
		ANTIGRAVITY_STRONG_MODEL;
	const cheap =
		(ids.has(ANTIGRAVITY_CHEAP_MODEL) ? ANTIGRAVITY_CHEAP_MODEL : undefined) ??
		list.find((m) => /gemini-4-carbon|gemini-4-hydrogen|flash/i.test(m.id))?.id ??
		strong;
	return { strong, cheap, vision: strong };
}

export async function getAntigravityStatus(options: { refreshQuota?: boolean; refreshModels?: boolean } = {}): Promise<AntigravityStatusResponse> {
	const agyBin = findAgyBinary();
	const myAgyBin = getMyAgyBinary();
	const cliInstalled = agyBin !== null;
	const enabled = isAntigravityEnabled();
	const authenticated = cliInstalled && enabled;
	const activeProfile = getSelectedAntigravityProfile();

	let cliVersion = cachedVersion;
	if (cliInstalled && (!cachedVersion || Date.now() - cachedVersionAt > 60_000 || options.refreshQuota)) {
		cliVersion = await readAgyVersion(activeProfile);
		cachedVersion = cliVersion;
		cachedVersionAt = Date.now();
	}

	let profiles: AntigravityProfileSummary[] = [];
	if (myAgyBin) {
		profiles = await listMyAgyProfiles(activeProfile);
		if (profiles.length === 0) profiles = readMyAgyProfilesSync(activeProfile);
	} else if (cliInstalled) {
		profiles = [
			{
				id: "default",
				label: "Local agy CLI",
				isDefault: true,
				active: true,
			},
		];
	}

	const { profileChanged } = authenticated
		? syncResolvedProfileState(activeProfile)
		: { profileChanged: false };

	let quota: AntigravityQuotaSnapshot | null = cachedQuota ?? readPersistedConfig()?.quota ?? null;
	if (authenticated) {
		if (profileChanged || options.refreshModels || options.refreshQuota) {
			await Promise.all([
				refreshAntigravityModels({ force: profileChanged || options.refreshModels || options.refreshQuota }),
				fetchAntigravityQuota({ force: profileChanged || options.refreshQuota }).then((q) => {
					quota = q;
				}),
			]);
		} else {
			// Populate lazily if never fetched yet or past TTL
			const cfg = readPersistedConfig();
			if (!cfg?.discoveredModels?.length) {
				await refreshAntigravityModels({ force: false });
			}
			if (!quota || Date.now() - quota.fetchedAt >= QUOTA_TTL_MS) {
				quota = await fetchAntigravityQuota({ force: false });
			}
		}
	}

	return {
		authenticated,
		enabled,
		cliInstalled,
		cliVersion,
		myAgyAvailable: myAgyBin !== null,
		activeProfile,
		profiles,
		modelCount: authenticated ? activeDiscoveredModels().length : 0,
		quota,
		quotaError: cachedQuotaError,
		modelsError: cachedModelsError,
	};
}
