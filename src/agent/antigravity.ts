/**
 * Google Antigravity provider backed exclusively by the official `agy` CLI
 * (`--output-format stream-json`, `--input-format stream-json`, `agy models`,
 * `agy usage`) and optional `my-agy` VPN profile isolation.
 *
 * No direct Google OAuth flows, token refresh, or direct Cloud Code HTTP calls
 * happen in LearnHarness — authentication, VPN routing, and transport stay
 * inside the official `agy` CLI binary.
 */

export {
	ANTIGRAVITY_CLI_API,
	agyBinaryOverride,
	agyConfigPath,
	antigravityConnected,
	antigravityModel,
	antigravityModels,
	fetchAntigravityQuota,
	getAntigravityStatus,
	getSelectedAntigravityProfile,
	isAntigravityEnabled,
	parseAgyModelsOutput,
	parseAgyUsageOutput,
	refreshAntigravityModels,
	resolveAgyModelFlags,
	resolveDefaultAntigravitySlotIds,
	selectAntigravityProfile,
	setAntigravityEnabled,
	type AgyEffort,
	type DiscoveredAgyModel,
} from "./antigravity/cli-catalog.ts";

export {
	buildAgyEnv,
	cleanCliOutput,
	getAgyBinary,
	getMyAgyBinary,
	parseAgyVersion,
	parseMyAgyList,
	readMyAgyDefaultProfile,
	resolveAgyInvocation,
	resolveEffectiveAntigravityProfile,
	type AgyInvocation,
} from "./antigravity/cli-binary.ts";

export { parseAgyStreamLine, type AgyStreamEvent, type AgyUsage } from "./antigravity/cli-events.ts";
export {
	agyLiveProcessIdleTimeoutMs,
	agyMaxParkedProcesses,
	AGY_LIVE_PROCESS_IDLE_TIMEOUT_MS,
	AGY_MAX_PARKED_PROCESSES,
	clearAllSavedAgyConversations,
	retireAllLiveAgyProcesses,
} from "./antigravity/live-processes.ts";
export {
	AGY_MCP_TIMEOUT_SECONDS,
} from "./antigravity/tool-bridge.ts";
export {
	antigravityStream,
	computeTeachingContinuationEligibility,
	createAgyLauncher,
	createAntigravityStreamFunction,
	isIncompleteTeachingStop,
	toAgyArgs,
	type RunAgy,
	type RunAgyOptions,
	type TeachingContinuationEligibility,
} from "./antigravity/stream.ts";
export {
	AGY_MAX_INLINE_PROMPT_BYTES,
	READ_ATTACHED_IMAGE_TOOL,
	toAgyIncrementalUserInput,
	toAgyInput,
	toAgyStreamJsonInput,
} from "./antigravity/cli-transcript.ts";
