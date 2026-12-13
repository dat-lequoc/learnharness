export type LiveAgyProcess = {
	readonly owner: symbol;
	readonly sessionId: string | undefined;
	toolCallIds: string[];
	kill(): void;
};

/**
 * With `timeoutSeconds: 86400` configured in `.agents/mcp_config.json`, `agy`
 * no longer enforces a 3-minute MCP tool-call ceiling. Keep active learning
 * sessions warm in memory for up to 6 hours (with an LRU cap across concurrent
 * sessions) so learners can read, think, and answer into the exact same live
 * `agy` session with native KV prompt-cache hits and zero flattening.
 */
export const AGY_LIVE_PROCESS_IDLE_TIMEOUT_MS = 6 * 60 * 60_000;
export const AGY_MAX_PARKED_PROCESSES = 8;
const AGY_MAX_SAVED_CONVERSATIONS = 64;

/** Test seams for controlling idle timeout and LRU capacity in unit tests. */
export const agyLiveProcessIdleTimeoutMs = { current: AGY_LIVE_PROCESS_IDLE_TIMEOUT_MS };
export const agyMaxParkedProcesses = { current: AGY_MAX_PARKED_PROCESSES };

const liveProcesses = new Map<LiveAgyProcess, NodeJS.Timeout>();

export interface SavedAgyConversation {
	readonly owner: symbol;
	readonly sessionId: string;
	readonly conversationId: string;
	readonly configuration: unknown;
	readonly conversation: unknown[];
}

const savedConversations = new Map<string, SavedAgyConversation>();

function savedKey(owner: symbol, sessionId: string): string {
	return `${String(owner.description ?? "agy")}:${sessionId}`;
}

export function retireLiveAgyProcessesForSession(
	owner: symbol,
	sessionId: string | undefined,
	except?: LiveAgyProcess,
): void {
	if (!sessionId) return;
	for (const proc of [...liveProcesses.keys()]) {
		if (proc !== except && proc.owner === owner && proc.sessionId === sessionId) {
			removeLiveAgyProcess(proc);
			proc.kill();
		}
	}
}

export function addLiveAgyProcess(proc: LiveAgyProcess): void {
	removeLiveAgyProcess(proc);
	retireLiveAgyProcessesForSession(proc.owner, proc.sessionId, proc);

	const maxParked = Math.max(1, agyMaxParkedProcesses.current);
	while (liveProcesses.size >= maxParked) {
		const oldest = liveProcesses.keys().next().value;
		if (!oldest) break;
		removeLiveAgyProcess(oldest);
		oldest.kill();
	}

	const timer = setTimeout(() => {
		removeLiveAgyProcess(proc);
		proc.kill();
	}, agyLiveProcessIdleTimeoutMs.current);
	timer.unref();
	liveProcesses.set(proc, timer);
}

function hasSameIds(ids: string[], otherIds: string[]): boolean {
	return (
		ids.length === otherIds.length &&
		new Set(otherIds).size === otherIds.length &&
		ids.every((id) => otherIds.includes(id))
	);
}

export function getLiveAgyProcess(
	toolCallIds: string[],
	owner: symbol,
	sessionId: string | undefined,
): LiveAgyProcess | null {
	if (!sessionId || toolCallIds.length === 0) return null;
	for (const proc of liveProcesses.keys()) {
		if (proc.owner === owner && proc.sessionId === sessionId && hasSameIds(proc.toolCallIds, toolCallIds)) {
			return proc;
		}
	}
	return null;
}

/** Look up a warm `agy` process parked after a completed (`stop`) assistant turn. */
export function getIdleLiveAgyProcess(
	owner: symbol,
	sessionId: string | undefined,
): LiveAgyProcess | null {
	if (!sessionId) return null;
	for (const proc of liveProcesses.keys()) {
		if (proc.owner === owner && proc.sessionId === sessionId && proc.toolCallIds.length === 0) {
			return proc;
		}
	}
	return null;
}

export function removeLiveAgyProcess(proc: LiveAgyProcess): void {
	clearTimeout(liveProcesses.get(proc));
	liveProcesses.delete(proc);
}

export function retireAllLiveAgyProcesses(): void {
	for (const proc of [...liveProcesses.keys()]) {
		removeLiveAgyProcess(proc);
		proc.kill();
	}
}

export function recordSavedAgyConversation(entry: SavedAgyConversation): void {
	if (!entry.sessionId || !entry.conversationId) return;
	const key = savedKey(entry.owner, entry.sessionId);
	savedConversations.delete(key);
	while (savedConversations.size >= AGY_MAX_SAVED_CONVERSATIONS) {
		const oldestKey = savedConversations.keys().next().value;
		if (!oldestKey) break;
		savedConversations.delete(oldestKey);
	}
	savedConversations.set(key, entry);
}

export function getSavedAgyConversation(
	owner: symbol,
	sessionId: string | undefined,
): SavedAgyConversation | null {
	if (!sessionId) return null;
	const entry = savedConversations.get(savedKey(owner, sessionId));
	if (!entry || entry.owner !== owner) return null;
	return entry;
}

export function clearSavedAgyConversation(owner: symbol, sessionId: string | undefined): void {
	if (!sessionId) return;
	savedConversations.delete(savedKey(owner, sessionId));
}

export function clearAllSavedAgyConversations(): void {
	savedConversations.clear();
}
