"use client";

/**
 * THE NOTIFICATION CHANNEL'S CLIENT HALF (push-architecture slice 3,
 * 2026-10-02): ONE EventSource("/api/events") per open window, held for
 * the window's lifetime — the channel that retires the app's poll
 * lattice. Every server-initiated change arrives as a named SSE frame;
 * consumers respond by fetching truth (notify → fetch, the architecture's
 * whole trick — see src/core/events.ts and server/events-stream.ts).
 *
 * This file is the ONE place in the app that knows EventSource exists.
 * Auto-reconnect is EventSource's own — never fought, always exploited:
 * every (re)open fires the resync callbacks, so a reconnect heals with
 * one ordinary fetch per consumer (a dev-server restart self-heals here).
 *
 * Shape: the provider holds a hub (window-local fan-out — the client twin
 * of the server bus; per-window, NOT globalThis: each window's connection
 * is its own) and wires ONE source into it. The hooks are thin: latest-ref
 * callbacks (events fire between renders — never trust a stale closure)
 * plus hub membership for the component's lifetime.
 *
 * TEST SEAM: `connect` injects the source factory — the hub + wiring are
 * plain functions the tests drive directly (no React, no server); the
 * React glue is an adapter seam like lh:turn-state (untested by
 * precedent, components/session.ts).
 */
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { SERVER_EVENT_TYPES, type ServerEventType, type ServerEvents } from "@/src/core";

/** The minimal source surface the provider consumes — EventSource behind
 *  this in production, fakes in tests. */
export interface NotifySource {
	close(): void;
	onOpen(cb: () => void): void;
	onEvent(name: string, cb: (data: string) => void): void;
}

export function openEventsChannel(): NotifySource {
	const es = new EventSource("/api/events");
	return {
		close: () => es.close(),
		onOpen: (cb) => {
			es.onopen = () => cb();
		},
		onEvent: (name, cb) => {
			es.addEventListener(name, (ev) => cb((ev as MessageEvent).data));
		},
	};
}

/** The per-window fan-out: typed subscriptions over one source. Listener
 *  errors are isolated per the bus's law (one bad consumer never breaks
 *  the window), and dispatch iterates a snapshot (an unsubscribe during
 *  dispatch is safe). */
export function createNotifyHub() {
	const byType = new Map<string, Set<(data: never) => void>>();
	const resyncs = new Set<() => void>();
	return {
		subscribe<K extends ServerEventType>(type: K, cb: (payload: ServerEvents[K]) => void) {
			const set = byType.get(type) ?? new Set<(data: never) => void>();
			byType.set(type, set);
			const slot = cb as unknown as (data: never) => void;
			set.add(slot);
			return () => set.delete(slot);
		},
		/** Resync callbacks: fired on the source's every (re)open — "you may
		 *  have missed events while disconnected; refetch". A consumer that
		 *  mounts while ALREADY open gets no fire (it missed nothing by
		 *  birth); its own mount fetch is its initial truth. */
		onResync(cb: () => void) {
			resyncs.add(cb);
			return () => resyncs.delete(cb);
		},
		/** One named frame arrived: parse, fan out. Unparseable frames are
		 *  dropped loudly — the channel's payloads are tiny and schemaless,
		 *  a bad frame must never half-fire. */
		dispatch(name: string, raw: string) {
			const set = byType.get(name);
			if (!set) return;
			let payload: unknown;
			try {
				payload = JSON.parse(raw);
			} catch (err) {
				console.error(`[events] unparseable frame for ${name}:`, err);
				return;
			}
			for (const cb of [...set]) {
				try {
					(cb as unknown as (data: unknown) => void)(payload);
				} catch (err) {
					console.error(`[events] ${name} handler failed:`, err);
				}
			}
		},
		fireOpen() {
			for (const cb of [...resyncs]) {
				try {
					cb();
				} catch (err) {
					console.error("[events] resync handler failed:", err);
				}
			}
		},
	};
}

/** Wire one source into a hub — the provider's ENTIRE effect body, factored
 *  out so the wiring is testable without React. Returns the disconnect. */
export function wireSource(source: NotifySource, hub: ReturnType<typeof createNotifyHub>): () => void {
	for (const name of SERVER_EVENT_TYPES) source.onEvent(name, (raw) => hub.dispatch(name, raw));
	source.onOpen(() => hub.fireOpen());
	return () => source.close();
}

// ── the React glue ──────────────────────────────────────────────────────────

const EventsContext = createContext<ReturnType<typeof createNotifyHub> | null>(null);

/** Transport adapters may also be mounted in isolation with an injected bridge. */
export function useNotifyHub() { return useContext(EventsContext); }

/** Play a soft two-note completion chime via Web Audio API when a turn or
 *  compaction finishes while the learner is away from the tab/window. */
function playCompletionChime(): void {
	try {
		const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
		if (!Ctx) return;
		const ctx = new Ctx();
		const now = ctx.currentTime;
		const notes = [523.25, 659.25]; // C5 -> E5
		notes.forEach((freq, i) => {
			const osc = ctx.createOscillator();
			const gain = ctx.createGain();
			osc.type = "sine";
			osc.frequency.setValueAtTime(freq, now + i * 0.11);
			gain.gain.setValueAtTime(0.0001, now + i * 0.11);
			gain.gain.exponentialRampToValueAtTime(0.07, now + i * 0.11 + 0.02);
			gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.11 + 0.22);
			osc.connect(gain);
			gain.connect(ctx.destination);
			osc.start(now + i * 0.11);
			osc.stop(now + i * 0.11 + 0.24);
		});
		setTimeout(() => { void ctx.close().catch(() => {}); }, 600);
	} catch {}
}

function notifyBackgroundCompletion(kind: "turn" | "compaction", chatId: string): void {
	if (typeof document === "undefined" || typeof window === "undefined") return;
	const inactive = document.hidden || !document.hasFocus();
	if (!inactive) return;

	// 1. Update document title with a visible "● Ready — " badge until user focuses the tab
	const READY_PREFIX = "● Ready — ";
	if (!document.title.startsWith(READY_PREFIX)) {
		document.title = READY_PREFIX + document.title;
	}

	// 2. Play gentle audio chime
	playCompletionChime();

	// 3. Fire Web Notification if granted
	try {
		if ("Notification" in window && Notification.permission === "granted") {
			const n = new Notification("LearnHarness — Ready", {
				body: kind === "compaction" ? "Context compaction finished." : "Agent finished running — ready for you.",
				icon: "/icon-192.png",
				tag: `lh-done-${chatId}`,
			});
			n.onclick = () => {
				try { window.focus(); } catch {}
				n.close();
			};
		}
	} catch {}
}

export function ServerEventsProvider({ children, connect }: { children: ReactNode; connect?: () => NotifySource }) {
	const hub = useMemo(() => createNotifyHub(), []);
	useEffect(() => wireSource((connect ?? openEventsChannel)(), hub), [hub, connect]);

	useEffect(() => {
		if (typeof window === "undefined" || typeof document === "undefined") return;
		const activeTurns = new Set<string>();
		const activeCompactions = new Set<string>();

		const requestNotifPermissionOnce = () => {
			try {
				if ("Notification" in window && Notification.permission === "default") {
					void Notification.requestPermission().catch(() => {});
				}
			} catch {}
		};
		window.addEventListener("pointerdown", requestNotifPermissionOnce, { once: true });
		window.addEventListener("keydown", requestNotifPermissionOnce, { once: true });

		const clearTitleBadge = () => {
			if (!document.hidden && document.title.startsWith("● Ready — ")) {
				document.title = document.title.slice("● Ready — ".length);
			}
		};
		window.addEventListener("focus", clearTitleBadge);
		document.addEventListener("visibilitychange", clearTitleBadge);

		const offTurn = hub.subscribe("turn-settled", (p: { chatId: string }) => {
			notifyBackgroundCompletion("turn", p.chatId);
		});
		const offCompaction = hub.subscribe("compaction-changed", (p: { chatId: string; running: boolean }) => {
			if (p.running) {
				activeCompactions.add(p.chatId);
			} else if (activeCompactions.has(p.chatId)) {
				activeCompactions.delete(p.chatId);
				notifyBackgroundCompletion("compaction", p.chatId);
			}
		});

		return () => {
			offTurn();
			offCompaction();
			window.removeEventListener("pointerdown", requestNotifPermissionOnce);
			window.removeEventListener("keydown", requestNotifPermissionOnce);
			window.removeEventListener("focus", clearTitleBadge);
			document.removeEventListener("visibilitychange", clearTitleBadge);
		};
	}, [hub]);

	return <EventsContext.Provider value={hub}>{children}</EventsContext.Provider>;
}

/** Subscribe to one event type for this component's lifetime. The callback
 *  is a latest-ref: pass inline closures freely — the freshest render's
 *  closure runs, so state captured at the last completed render is safe to
 *  read (the provider re-stores it every render). */
export function useServerEvent<K extends ServerEventType>(type: K, cb: (payload: ServerEvents[K]) => void): void {
	const hub = useContext(EventsContext);
	if (!hub) throw new Error("useServerEvent requires <ServerEventsProvider>");
	const cbRef = useRef(cb);
	cbRef.current = cb;
	useEffect(() => {
		const off = hub.subscribe(type, (payload) => cbRef.current(payload));
		return () => {
			off();
		};
	}, [hub, type]);
}

/** Refetch truth on every (re)connect of the window's channel — the
 *  self-heal seam for EventSource reconnects and dev-server restarts. */
export function useServerResync(cb: () => void): void {
	const hub = useContext(EventsContext);
	if (!hub) throw new Error("useServerResync requires <ServerEventsProvider>");
	const cbRef = useRef(cb);
	cbRef.current = cb;
	useEffect(() => {
		const off = hub.onResync(() => cbRef.current());
		return () => {
			off();
		};
	}, [hub]);
}
