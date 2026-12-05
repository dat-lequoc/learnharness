export type LiveAgyProcess = {
	readonly owner: symbol;
	readonly sessionId: string | undefined;
	toolCallIds: string[];
	kill(): void;
};

// Keep parked `agy` processes alive while waiting on a learner answer (question tool),
// matching Claude Code's 10-minute idle bound before falling back to transcript replay.
export const AGY_LIVE_PROCESS_IDLE_TIMEOUT_MS = 10 * 60_000;

/** Test seam for controlling idle timeout in unit tests. */
export const agyLiveProcessIdleTimeoutMs = { current: AGY_LIVE_PROCESS_IDLE_TIMEOUT_MS };

const liveProcesses = new Map<LiveAgyProcess, NodeJS.Timeout>();

export function addLiveAgyProcess(proc: LiveAgyProcess): void {
	removeLiveAgyProcess(proc);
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

export function removeLiveAgyProcess(proc: LiveAgyProcess): void {
	clearTimeout(liveProcesses.get(proc));
	liveProcesses.delete(proc);
}
