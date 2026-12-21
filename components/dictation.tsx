"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Loader2Icon, MicIcon } from "lucide-react";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";
import { DICTATION_SAMPLE_RATE } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { setDictationActive } from "@/components/dictation-state";
import { dispatchFocusedPluginShortcut } from "@/components/plugin-input-focus";
import {
	DICTATION_KEYLESS,
	DictationSetupError,
	DictationTransportError,
	startDictationSession,
	warmDeepgram,
	type DictationSession,
} from "@/components/dictation-engines";
export { isDictationActive } from "@/components/dictation-state";
export { DICTATION_KEYLESS, WARM_TOKEN_TTL_MS, createWarmMinter, type WarmMinter } from "@/components/dictation-engines";

/** Shared recorder: one mic, a fixed destination, meter-only feedback, and
 * one deferred append. Engine sessions own transport and transcription, never
 * the input. The generation guard retires every pending await on cancellation.
 * Preserve the warmed audio graph and the owner's meter tuning. */
const METER_FLOOR_DB = -50;
const METER_CEILING_DB = -10;
export const METER_TICK_MS = 60;
export const METER_CELLS = 48;
export const DEEPGRAM_KEY_ID = "DEEPGRAM_API_KEY";
export const DICTATION_ACTIVE_ELSEWHERE = "Dictation is active elsewhere";

let recordingOwner: symbol | null = null;
let recordingTarget: ((text: string) => unknown) | null = null;
const controllers = new Map<symbol, { primary: boolean; toggle: () => void; cancel: () => void }>();

function toggleGlobalDictation() {
	if (dispatchFocusedPluginShortcut("toggle-dictation")) return;
	for (const controller of controllers.values()) {
		if (controller.primary) {
			controller.toggle();
			return;
		}
	}
}
function cancelGlobalDictation() {
	if (recordingOwner) controllers.get(recordingOwner)?.cancel();
}
function registerController(id: symbol, controller: { primary: boolean; toggle: () => void; cancel: () => void }) {
	if (controllers.size === 0) {
		window.addEventListener("lh:kbd-toggle-dictation", toggleGlobalDictation);
		window.addEventListener("lh:kbd-cancel-dictation", cancelGlobalDictation);
	}
	controllers.set(id, controller);
	return () => {
		controllers.delete(id);
		if (controllers.size === 0) {
			window.removeEventListener("lh:kbd-toggle-dictation", toggleGlobalDictation);
			window.removeEventListener("lh:kbd-cancel-dictation", cancelGlobalDictation);
		}
	};
}

let sharedCtx: AudioContext | null = null;
let workletModule: Promise<void> | null = null;
function ensureAudioGraph(): { ctx: AudioContext; module: Promise<void> } {
	if (!sharedCtx) sharedCtx = new AudioContext({ sampleRate: DICTATION_SAMPLE_RATE });
	if (!workletModule) {
		workletModule = sharedCtx.audioWorklet.addModule("/worklets/pcm-capture.js").catch((error: unknown) => {
			workletModule = null;
			throw error;
		});
	}
	return { ctx: sharedCtx, module: workletModule };
}

export function rmsToMeter(rms: number): number {
	if (rms <= 0) return 0;
	const db = 20 * Math.log10(rms);
	return Math.max(0, Math.min(1, (db - METER_FLOOR_DB) / (METER_CEILING_DB - METER_FLOOR_DB)));
}

export interface DictationTargetOptions {
	/** Stable logical identifier for live capture badges (e.g. "reading-thinking", "plugin-thinking"). */
	id?: string;
	/** Short human-readable destination label shown in DictationBar (e.g. "Reading notes", "Your thinking"). */
	label?: string;
	/** Prose input element ref; when focused, dictation routes directly here while preserving cursor position. */
	elementRef?: { readonly current: HTMLElement | null };
	/** Associated code editor container ref; when focused (simultaneous coding + talking!), speech routes to this thinking target while keyboard focus stays in the code editor. */
	codeScopeRef?: { readonly current: HTMLElement | null };
	/** Keep eligible when explicitly focused even while `claimed` (default target) is false. */
	focusEligible?: boolean;
}

interface RegisteredTarget {
	key: symbol;
	id: string;
	label: string;
	append: (text: string) => void | Promise<void>;
	claimed: boolean;
	focusEligible: boolean;
	elementRef?: { readonly current: HTMLElement | null };
	codeScopeRef?: { readonly current: HTMLElement | null };
	cancelOnRelease: boolean;
}

const registeredTargets = new Map<symbol, RegisteredTarget>();
let lastFocusedTargetKey: symbol | null = null;
let focusTrackerAttached = false;
let composerTarget: ((text: string) => void) | null = null;

function handleGlobalFocusIn(event: FocusEvent) {
	const node = event.target instanceof Node ? event.target : null;
	if (!node) return;
	for (const entry of [...registeredTargets.values()].reverse()) {
		if (!entry.claimed && !entry.focusEligible) continue;
		const el = entry.elementRef?.current;
		if (el && (el === node || el.contains(node))) {
			lastFocusedTargetKey = entry.key;
			return;
		}
		const codeEl = entry.codeScopeRef?.current;
		if (codeEl && (codeEl === node || codeEl.contains(node))) {
			lastFocusedTargetKey = entry.key;
			return;
		}
	}
	const targetEl = node instanceof Element ? node : node.parentElement;
	if (targetEl?.closest('[data-testid="dictation-toggle"], [data-testid="dictation-bar"]')) {
		return;
	}
	lastFocusedTargetKey = null;
}

function syncFocusTracker() {
	if (typeof document === "undefined") return;
	if (registeredTargets.size > 0 && !focusTrackerAttached) {
		document.addEventListener("focusin", handleGlobalFocusIn);
		focusTrackerAttached = true;
	} else if (registeredTargets.size === 0 && focusTrackerAttached) {
		document.removeEventListener("focusin", handleGlobalFocusIn);
		focusTrackerAttached = false;
		lastFocusedTargetKey = null;
	}
}

function resolveQuestionOrFocusedTarget(): {
	id: string;
	label: string;
	append: (text: string) => void | Promise<void>;
} | null {
	const entries = [...registeredTargets.values()];
	if (entries.length === 0) return null;

	const active = typeof document !== "undefined" ? document.activeElement : null;

	// 1. Direct focus inside a registered prose field wins immediately (e.g. cursor in "Thinking while reading" or "Your thinking").
	if (active) {
		for (let i = entries.length - 1; i >= 0; i--) {
			const entry = entries[i]!;
			if (!entry.claimed && !entry.focusEligible) continue;
			const el = entry.elementRef?.current;
			if (el && (el === active || el.contains(active))) {
				lastFocusedTargetKey = entry.key;
				return { id: entry.id, label: entry.label, append: entry.append };
			}
		}
		// 2. Simultaneous Coding + Talking: cursor is inside an associated code editor (CodeMirror / Scratch REPL) -> route voice to its paired "Your thinking" target while keeping cursor in code!
		for (let i = entries.length - 1; i >= 0; i--) {
			const entry = entries[i]!;
			if (!entry.claimed && !entry.focusEligible) continue;
			const codeEl = entry.codeScopeRef?.current;
			if (codeEl && (codeEl === active || codeEl.contains(active))) {
				lastFocusedTargetKey = entry.key;
				return { id: entry.id, label: entry.label, append: entry.append };
			}
		}
	}

	// 3. If focus is on neutral chrome/body, honor the last explicitly focused prose/code target if still mounted & eligible.
	if (lastFocusedTargetKey) {
		const remembered = registeredTargets.get(lastFocusedTargetKey);
		if (
			remembered &&
			(remembered.claimed || remembered.focusEligible) &&
			(!remembered.elementRef || remembered.elementRef.current?.isConnected)
		) {
			return { id: remembered.id, label: remembered.label, append: remembered.append };
		}
	}

	// 4. Fallback to the latest default-claimed target (exact legacy `questionTarget` priority).
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i]!;
		if (entry.claimed) {
			return { id: entry.id, label: entry.label, append: entry.append };
		}
	}
	return null;
}

// ─── Live capture state subscription for target-field badges & streaming previews ───
export interface LiveCaptureSnapshot {
	phase: DictationPhase;
	targetId: string | null;
	targetLabel: string | null;
	liveText: string;
}

let liveCaptureState: LiveCaptureSnapshot = {
	phase: "idle",
	targetId: null,
	targetLabel: null,
	liveText: "",
};
const liveCaptureListeners = new Set<() => void>();

function updateLiveCaptureState(patch: Partial<LiveCaptureSnapshot>) {
	const next: LiveCaptureSnapshot = { ...liveCaptureState, ...patch };
	if (
		next.phase === liveCaptureState.phase &&
		next.targetId === liveCaptureState.targetId &&
		next.targetLabel === liveCaptureState.targetLabel &&
		next.liveText === liveCaptureState.liveText
	) {
		return;
	}
	liveCaptureState = next;
	for (const listener of liveCaptureListeners) listener();
}

function subscribeLiveCapture(listener: () => void): () => void {
	liveCaptureListeners.add(listener);
	return () => {
		liveCaptureListeners.delete(listener);
	};
}

function getLiveCaptureSnapshot(): LiveCaptureSnapshot {
	return liveCaptureState;
}

export function useActiveDictationCapture(targetId: string): {
	capturing: boolean;
	phase: DictationPhase;
	liveText: string;
} {
	const snap = useSyncExternalStore(subscribeLiveCapture, getLiveCaptureSnapshot, getLiveCaptureSnapshot);
	const capturing = snap.phase !== "idle" && snap.targetId === targetId;
	return {
		capturing,
		phase: capturing ? snap.phase : "idle",
		liveText: capturing ? snap.liveText : "",
	};
}

/** File references use the same default destination as dictation. */
export function appendToPrimaryInput(text: string): boolean {
	const resolved = resolveQuestionOrFocusedTarget();
	const target = resolved?.append ?? composerTarget;
	if (!target) return false;
	void target(text);
	return true;
}

let dictationFinisher: (() => Promise<void>) | null = null;
export function finishDictation(): Promise<void> {
	return dictationFinisher ? dictationFinisher() : Promise.resolve();
}
export function joinDictation(current: string, final: string): string {
	return current ? current.replace(/\s+$/, "") + " " + final : final;
}

function useRegisterDictationTarget(
	append: (text: string) => void | Promise<void>,
	claimed: boolean,
	cancelOnRelease: boolean,
	options?: DictationTargetOptions,
) {
	const key = useRef(Symbol("dictation-target")).current;
	const id = options?.id ?? "question";
	const label = options?.label ?? "Your thinking";
	const focusEligible = options?.focusEligible ?? false;
	const elementRef = options?.elementRef;
	const codeScopeRef = options?.codeScopeRef;

	useEffect(() => {
		if (!claimed && !focusEligible) return;
		const entry: RegisteredTarget = {
			key,
			id,
			label,
			append,
			claimed,
			focusEligible,
			elementRef,
			codeScopeRef,
			cancelOnRelease,
		};
		registeredTargets.set(key, entry);
		syncFocusTracker();
		return () => {
			const current = registeredTargets.get(key);
			if (current === entry) {
				if (cancelOnRelease && recordingTarget === append) cancelGlobalDictation();
				registeredTargets.delete(key);
				if (lastFocusedTargetKey === key) lastFocusedTargetKey = null;
				syncFocusTracker();
			}
		};
	}, [key, id, label, append, claimed, focusEligible, elementRef, codeScopeRef, cancelOnRelease]);
}

export function usePluginQuestionDictationTarget(
	append: (text: string) => void | Promise<void>,
	claimed: boolean,
	options?: DictationTargetOptions,
) {
	useRegisterDictationTarget(append, claimed, true, options);
}

export function useDictationTarget(
	append: (text: string) => void,
	claimed: boolean,
	options?: DictationTargetOptions,
) {
	useRegisterDictationTarget(append, claimed, false, options);
}

export type DictationPhase = "idle" | "connecting" | "recording" | "stopping";
export interface DictationDestination {
	id: string;
	label?: string;
	append: (text: string) => void | Promise<void>;
}
export type Dictation = {
	phase: DictationPhase;
	destinationId: string;
	targetLabel?: string | null;
	liveTranscript?: string;
	blocked?: boolean;
	toggleFor: (destination: DictationDestination) => void;
	finishFor: (destinationId: string) => Promise<void>;
	error: string | null;
	/** Settings destination for missing setup, not a transport failure. */
	setupRow?: string | null;
	levelRef: { current: number };
	active: boolean;
	toggle: () => void;
	stop: () => void;
	/** Wait for the final transcript to reach its original destination. */
	finish: () => Promise<void>;
	cancel: () => void;
	clearError: () => void;
};

export function useDictation({
	append,
	destination = "primary",
	disabled = false,
}: {
	append: (text: string) => void;
	destination?: "primary" | "explicit";
	disabled?: boolean;
}): Dictation {
	const primary = destination === "primary";
	const owner = useRef(Symbol("dictation")).current;
	const { confirmRecordingConfig, selectedEngine } = useDictationLanguage();
	const [phase, setPhaseState] = useState<DictationPhase>("idle");
	const phaseRef = useRef<DictationPhase>("idle");
	const setPhase = useCallback((next: DictationPhase) => {
		phaseRef.current = next;
		setPhaseState(next);
		if (next === "idle") {
			updateLiveCaptureState({ phase: "idle", targetId: null, targetLabel: null, liveText: "" });
		} else {
			updateLiveCaptureState({ phase: next });
		}
	}, []);
	const [destinationId, setDestinationId] = useState("main");
	const [targetLabel, setTargetLabel] = useState<string | null>(null);
	const [liveTranscript, setLiveTranscript] = useState("");
	const destinationRef = useRef<DictationDestination | null>(null);
	const disabledRef = useRef(disabled);
	disabledRef.current = disabled;
	const [error, setError] = useState<string | null>(null);
	const [setupRow, setSetupRow] = useState<string | null>(null);
	const levelRef = useRef(0);
	const appendRef = useRef(append);
	appendRef.current = append;
	useEffect(() => {
		if (!primary) return;
		const target = (text: string) => appendRef.current(text);
		composerTarget = target;
		return () => {
			if (composerTarget === target) composerTarget = null;
		};
	}, [primary]);

	const controllerRef = useRef<AbortController | null>(null);
	const sessionRef = useRef<DictationSession | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
	const workletRef = useRef<AudioWorkletNode | null>(null);
	const flushRef = useRef<(() => void) | null>(null);
	const captureFailureRef = useRef<{ error: Error } | undefined>(undefined);
	const genRef = useRef(0);
	const waitersRef = useRef<Array<{ resolve: () => void; reject: (error: unknown) => void }>>([]);
	const appendFailureRef = useRef<{ error: unknown } | null>(null);
	const appendPendingRef = useRef(false);
	const selectedRef = useRef(selectedEngine);
	selectedRef.current = selectedEngine;
	// Warm only the selected streaming engine, not every mounted input.
	useEffect(() => {
		if (selectedEngine === "deepgram") warmDeepgram();
	}, [selectedEngine]);
	useEffect(() => {
		if (phaseRef.current === "idle") {
			setError(null);
			setSetupRow(null);
		}
	}, [selectedEngine]);

	const stopMic = useCallback(() => {
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		sourceRef.current?.disconnect();
		sourceRef.current = null;
	}, []);

	/** Tear down once; preserve finalized streaming words even on failure. */
	const cleanup = useCallback(
		(text = "", failure?: { error: unknown }, warmNext = true) => {
			const endGen = ++genRef.current;
			const wasOwner = recordingOwner === owner;
			controllerRef.current?.abort();
			controllerRef.current = null;
			sessionRef.current?.cancel();
			sessionRef.current = null;
			flushRef.current?.();
			flushRef.current = null;
			captureFailureRef.current = undefined;
			stopMic();
			workletRef.current?.disconnect();
			workletRef.current = null;
			setLiveTranscript("");
			let appended: unknown;
			let deliveryFailure = appendPendingRef.current;
			if (deliveryFailure)
				failure = { error: new DOMException("Dictation transcript delivery canceled", "AbortError") };
			appendPendingRef.current = false;
			if (text && !deliveryFailure) {
				try {
					appended = (destinationRef.current?.append ?? appendRef.current)(text);
				} catch (error) {
					failure = { error };
					deliveryFailure = true;
				}
			}
			const complete = (failed?: { error: unknown }) => {
				if (endGen !== genRef.current) return;
				appendPendingRef.current = false;
				appendFailureRef.current = deliveryFailure && failed ? failed : null;
				if (failed) {
					if (failed.error instanceof DictationSetupError) setSetupRow("dictation");
					setError(failed.error instanceof Error ? failed.error.message : "Dictation failed");
				}
				if (recordingOwner === owner) {
					recordingOwner = null;
					recordingTarget = null;
					setDictationActive(false);
				}
				setTargetLabel(null);
				setPhase("idle");
				for (const waiter of waitersRef.current.splice(0)) {
					if (failed) waiter.reject(failed.error);
					else waiter.resolve();
				}
				if (warmNext && wasOwner && selectedRef.current === "deepgram") warmDeepgram();
			};
			if (appended && typeof (appended as PromiseLike<unknown>).then === "function") {
				appendPendingRef.current = true;
				setPhase("stopping");
				void Promise.resolve(appended).then(
					() => complete(failure),
					(error: unknown) => {
						deliveryFailure = true;
						complete({ error });
					},
				);
			} else complete(failure);
		},
		[owner, setPhase, stopMic],
	);

	const stop = useCallback(() => {
		if (phaseRef.current !== "recording" && phaseRef.current !== "connecting") return;
		setPhase("stopping");
		const gen = genRef.current;
		const session = sessionRef.current;
		const worklet = workletRef.current;
		// A pending permission/setup with no capture graph has no audio to keep.
		if (!session || !worklet) {
			cleanup();
			return;
		}
		// Ask the worklet to drain its final short frame while the source is
		// still live; stopping the track first races the flush handshake. If the
		// acknowledgement never arrives, finish the session with the audio and
		// finalized transcript already received instead of canceling it.
		let finished = false;
		const finish = (incomplete = false) => {
			if (finished) return;
			finished = true;
			flushRef.current = null;
			if (gen !== genRef.current) return;
			// Salvage the captured audio, but don't implicitly submit or leave
			// the draft when the final audio frame may not have arrived.
			if (incomplete) captureFailureRef.current = { error: new Error("Audio capture did not finish. Review the draft before continuing.") };
			stopMic();
			worklet.disconnect();
			if (workletRef.current === worklet) workletRef.current = null;
			session.finish();
		};
		if (typeof worklet.port.postMessage !== "function") { finish(); return; }
		const timer = setTimeout(() => finish(true), 1000);
		flushRef.current = () => { clearTimeout(timer); finish(); };
		try { worklet.port.postMessage({ type: "flush" }); }
		catch { clearTimeout(timer); finish(true); }
	}, [cleanup, setPhase, stopMic]);

	const start = useCallback(
		async (explicitDestination?: DictationDestination) => {
			if (disabledRef.current || phaseRef.current !== "idle") return;
			if (recordingOwner !== null && recordingOwner !== owner) {
				setError(DICTATION_ACTIVE_ELSEWHERE);
				return;
			}
			const resolved = primary ? resolveQuestionOrFocusedTarget() : null;
			const target: DictationDestination =
				explicitDestination ??
				(primary
					? {
							id: "main",
							label: resolved?.label ?? "Message",
							append: resolved?.append ?? appendRef.current,
						}
					: {
							id: "main",
							label: undefined,
							append: (text: string) => appendRef.current(text),
						});
			const logicalTargetId = explicitDestination ? explicitDestination.id : resolved?.id ?? "composer";
			destinationRef.current = target;
			setDestinationId(target.id);
			setTargetLabel(target.label ?? null);
			setLiveTranscript("");
			recordingOwner = owner;
			recordingTarget = target.append;
			setDictationActive(true);
			setError(null);
			setSetupRow(null);
			appendFailureRef.current = null;
			updateLiveCaptureState({
				phase: "connecting",
				targetId: logicalTargetId,
				targetLabel: target.label ?? null,
				liveText: "",
			});
			setPhase("connecting");
			const gen = ++genRef.current;
			const controller = new AbortController();
			controllerRef.current = controller;
			try {
				const config = await confirmRecordingConfig();
				if (gen !== genRef.current) return;
				if (!config) throw new DictationSetupError("Choose a dictation engine in Settings.", "dictation");
				const session = await startDictationSession(
					config,
					{
						ready: () => {
							if (gen === genRef.current && phaseRef.current === "connecting") setPhase("recording");
						},
						limit: () => {
							if (gen === genRef.current) stop();
						},
						transcript: (text) => {
							if (gen === genRef.current) {
								setLiveTranscript(text);
								updateLiveCaptureState({ liveText: text });
							}
						},
					},
					controller.signal,
				);
				if (gen !== genRef.current) {
					session.cancel();
					return;
				}
				sessionRef.current = session;
				void session.result.then(
					(text) => {
						if (gen === genRef.current) cleanup(text, captureFailureRef.current);
					},
					(error) => {
						if (gen === genRef.current)
							cleanup(error instanceof DictationTransportError ? error.transcript : "", { error });
					},
				);
				const stream = await navigator.mediaDevices.getUserMedia({
					audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
				});
				if (gen !== genRef.current) {
					for (const track of stream.getTracks()) track.stop();
					return;
				}
				streamRef.current = stream;
				const { ctx, module } = ensureAudioGraph();
				await module;
				if (ctx.state === "suspended") await ctx.resume();
				if (gen !== genRef.current) return;
				const worklet = new AudioWorkletNode(ctx, "pcm-capture");
				workletRef.current = worklet;
				worklet.port.onmessage = (event) => {
					if (gen !== genRef.current) return;
					const msg = event.data as { type: string; rms?: number; buffer?: Int16Array | ArrayBuffer };
					if (msg.type === "flushed") flushRef.current?.();
					else if (msg.type === "level") levelRef.current = msg.rms ?? 0;
					else if (msg.type === "audio" && msg.buffer)
						session.push(msg.buffer instanceof Int16Array ? msg.buffer : new Int16Array(msg.buffer));
				};
				const source = ctx.createMediaStreamSource(stream);
				sourceRef.current = source;
				source.connect(worklet);
				worklet.connect(ctx.destination);
				session.connect();
			} catch (error) {
				if (gen !== genRef.current) return;
				if (error instanceof DictationSetupError) {
					cleanup("", { error }, false);
					return;
				}
				const message =
					error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError")
						? "Microphone permission denied"
						: error instanceof Error
							? error.message
							: "Dictation unavailable";
				cleanup("", { error: new Error(message) });
			}
		},
		[confirmRecordingConfig, cleanup, owner, primary, setPhase, stop],
	);

	const cancel = useCallback(() => {
		if (phaseRef.current !== "idle") cleanup();
	}, [cleanup]);
	const finishCurrent = useCallback(
		(): Promise<void> =>
			new Promise((resolve, reject) => {
				if (phaseRef.current === "idle") {
					if (appendFailureRef.current) reject(appendFailureRef.current.error);
					else resolve();
					return;
				}
				waitersRef.current.push({ resolve, reject });
				if (phaseRef.current === "recording" || phaseRef.current === "connecting") stop();
			}),
		[stop],
	);
	const finishFor = useCallback(
		(id: string) => (destinationRef.current?.id === id ? finishCurrent() : Promise.resolve()),
		[finishCurrent],
	);
	const finish = useCallback(() => finishFor("main"), [finishFor]);
	useEffect(() => {
		if (!primary) return;
		dictationFinisher = finish;
		return () => {
			if (dictationFinisher === finish) dictationFinisher = null;
		};
	}, [finish, primary]);
	const toggleFor = useCallback(
		(destination?: DictationDestination) => {
			if (phaseRef.current === "idle") void start(destination);
			else if (phaseRef.current === "recording" || phaseRef.current === "connecting") stop();
		},
		[start, stop],
	);
	const toggle = useCallback(() => toggleFor(), [toggleFor]);
	useEffect(() => () => cleanup("", undefined, false), [cleanup]);
	useEffect(() => registerController(owner, { primary, toggle, cancel }), [owner, primary, toggle, cancel]);
	return {
		phase,
		destinationId,
		targetLabel,
		liveTranscript,
		toggleFor,
		finishFor,
		error,
		setupRow,
		levelRef,
		active: phase !== "idle",
		toggle,
		stop,
		finish,
		cancel,
		clearError: () => {
			setError(null);
			setSetupRow(null);
		},
	};
}

/** The meter + destination pill — tapping Dictate/Stop preserves active field cursor via onMouseDown preventDefault. */
export function DictationBar({ dictation, disabled = false }: { dictation: Dictation; disabled?: boolean }) {
	const { phase, error, levelRef, toggle, active, clearError, blocked, setupRow, targetLabel } = dictation;
	const { open: openSettings } = useSettingsDialog();
	const row = setupRow ?? (error === DICTATION_KEYLESS ? "dictation" : null);
	const [levels, setLevels] = useState<number[]>(() => new Array(METER_CELLS).fill(0));
	const [cellCount, setCellCount] = useState(METER_CELLS);
	const meterRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (!active) return;
		setLevels(new Array(METER_CELLS).fill(0));
		const id = setInterval(
			() => setLevels((ring) => [...ring.slice(1), rmsToMeter(levelRef.current)]),
			METER_TICK_MS,
		);
		return () => clearInterval(id);
	}, [active, levelRef]);
	useLayoutEffect(() => {
		if (!active) return;
		const el = meterRef.current;
		if (!el) return;
		const fit = () => setCellCount(Math.max(1, Math.min(METER_CELLS, Math.floor(el.clientWidth / 4))));
		fit();
		const ro = new ResizeObserver(fit);
		ro.observe(el);
		return () => ro.disconnect();
	}, [active]);
	if (!active) {
		return (
			<Hint label={error ?? "Dictate"} action={error ? undefined : "toggle-dictation"} side="top">
				<button
					type="button"
					onMouseDown={(e) => e.preventDefault()}
					onClick={() => {
						if (row) {
							clearError();
							openSettings("keys", row);
						} else toggle();
					}}
					disabled={disabled || blocked}
					aria-label={error ? `Dictation failed: ${error}` : "Start dictation"}
					data-testid="dictation-toggle"
					className={cn(
						"flex h-6 w-full items-center justify-center gap-1 whitespace-nowrap rounded-full border border-border/50 bg-card/55 px-2.5 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent/70 hover:text-foreground",
						"group-data-[compact=true]/stats:px-2",
						"group-data-[ghost=true]/stats:border-0 group-data-[ghost=true]/stats:bg-accent/35 group-data-[ghost=true]/stats:px-1.5 group-data-[ghost=true]/stats:hover:bg-accent/70",
						"max-sm:border-0 max-sm:bg-transparent max-sm:px-1 max-sm:text-[11px]",
						error && "border-destructive/40 text-destructive",
					)}
				>
					<MicIcon className="size-3 shrink-0" />
					<span className={cn("truncate", !error && "group-data-[tight=true]/stats:sr-only")}>{error ?? "Dictate"}</span>
				</button>
			</Hint>
		);
	}
	return (
		<div className="flex w-full min-w-0 items-center gap-1.5" data-testid="dictation-bar">
			<Hint label="Stop dictation (Esc)" side="top">
				<button
					type="button"
					onMouseDown={(e) => e.preventDefault()}
					onClick={toggle}
					disabled={phase === "stopping"}
					aria-label="Stop dictation"
					data-testid="dictation-toggle"
					className="flex h-6 shrink-0 items-center gap-1 rounded-full bg-destructive/10 px-2 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20"
				>
					{phase === "stopping" ? <Loader2Icon className="size-3 animate-spin" /> : <MicIcon className="size-3" />}
					Stop
				</button>
			</Hint>
			<span className="size-1.5 shrink-0 animate-pulse rounded-full bg-destructive" aria-hidden />
			{targetLabel && (
				<span
					data-testid="dictation-target-badge"
					className="hidden shrink-0 truncate rounded bg-accent/80 px-1.5 py-0.5 text-[10.5px] font-medium text-foreground sm:inline-block"
				>
					→ {targetLabel}
				</span>
			)}
			<div ref={meterRef} className="flex h-4 min-w-0 flex-1 items-center gap-[2px]" data-testid="dictation-meter">
				{levels.slice(-cellCount).map((v, i) => (
					<span
						key={i}
						className="min-w-0 flex-1 rounded-full bg-foreground/40"
						style={{ height: `${2 + Math.round(v * 14)}px` }}
					/>
				))}
			</div>
		</div>
	);
}
