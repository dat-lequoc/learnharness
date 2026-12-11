"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type RefObject } from "react";

/**
 * Container-width responsive layout switch + draggable width controller for the Right Study Rail:
 * - Enters `"rail"` when the session workspace (right of the left sessions
 *   sidebar) is `>= 960px` wide (Desktop + iPad Landscape).
 * - Drops back to `"bottom"` below `928px` (32px hysteresis band prevents
 *   scrollbar-induced oscillation; iPad Portrait + Mobile Phone stay 1-column).
 * - Unmeasured / SSR / jsdom (`width === 0`) resolves to `"bottom"` so all
 *   existing single-column DOM tests run unchanged.
 * - Supports smooth split-line drag resizing clamped between `300px` and
 *   `min(760px, containerWidth - 460px)` so the reading column always keeps
 *   comfortable measure, persisted across sessions in `localStorage`.
 */
export const STUDY_RAIL_ENTER_PX = 960;
export const STUDY_RAIL_EXIT_PX = 928;
export const STUDY_RAIL_MIN_WIDTH_PX = 300;
export const STUDY_RAIL_MAX_WIDTH_PX = 760;
export const STUDY_RAIL_MIN_READING_WIDTH_PX = 460;

const RAIL_PREF_STORAGE_KEY = "lh:study-rail-pref";
const RAIL_WIDTH_STORAGE_KEY = "lh:study-rail-width";

export type StudyDockLayout = "rail" | "bottom";
export type StudyRailPreference = "auto" | "bottom";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function resolveCanUseStudyRail(width: number, currentlyActive: boolean): boolean {
	if (width <= 0) return false;
	return currentlyActive ? width >= STUDY_RAIL_EXIT_PX : width >= STUDY_RAIL_ENTER_PX;
}

export function studyRailWidthBounds(containerWidth: number): { min: number; max: number } {
	const min = STUDY_RAIL_MIN_WIDTH_PX;
	if (containerWidth <= 0) return { min, max: STUDY_RAIL_MAX_WIDTH_PX };
	const max = Math.max(min, Math.min(STUDY_RAIL_MAX_WIDTH_PX, containerWidth - STUDY_RAIL_MIN_READING_WIDTH_PX));
	return { min, max };
}

export function clampStudyRailWidth(requestedWidth: number, containerWidth: number): number {
	const { min, max } = studyRailWidthBounds(containerWidth);
	return Math.round(Math.min(max, Math.max(min, requestedWidth)));
}

export function defaultStudyRailWidth(containerWidth: number, preferWide = false): number {
	if (containerWidth <= 0) return preferWide ? 500 : 380;
	const ideal = preferWide
		? Math.min(600, Math.max(450, Math.round(containerWidth * 0.45)))
		: Math.min(420, Math.max(336, Math.round(containerWidth * 0.33)));
	return clampStudyRailWidth(ideal, containerWidth);
}

export interface StudyRailLayoutState {
	containerWidth: number;
	canUseRail: boolean;
	dockLayout: StudyDockLayout;
	railPref: StudyRailPreference;
	setRailPref: (pref: StudyRailPreference) => void;
	railCollapsed: boolean;
	setRailCollapsed: (collapsed: boolean) => void;
	toggleRail: () => void;
	railWidth: number;
	railWidthBounds: { min: number; max: number };
	setRailWidth: (width: number, persist?: boolean) => void;
	resetRailWidth: () => void;
}

export function useStudyRailLayout(
	containerRef: RefObject<HTMLElement | null>,
	options?: { preferWide?: boolean },
): StudyRailLayoutState {
	const preferWide = options?.preferWide ?? false;
	const [containerWidth, setContainerWidth] = useState(0);
	const [canUseRail, setCanUseRail] = useState(false);
	const [railPref, setRailPrefState] = useState<StudyRailPreference>("auto");
	const [railCollapsed, setRailCollapsed] = useState(false);
	const [customRailWidth, setCustomRailWidth] = useState<number | null>(null);

	useEffect(() => {
		try {
			const stored = window.localStorage.getItem(RAIL_PREF_STORAGE_KEY);
			if (stored === "bottom" || stored === "auto") {
				setRailPrefState(stored);
			}
			const storedWidth = window.localStorage.getItem(RAIL_WIDTH_STORAGE_KEY);
			if (storedWidth !== null) {
				const parsed = Number(storedWidth);
				if (Number.isFinite(parsed) && parsed >= STUDY_RAIL_MIN_WIDTH_PX) {
					setCustomRailWidth(Math.round(parsed));
				}
			}
		} catch {
			// ignore storage restrictions
		}
	}, []);

	const setRailPref = useCallback((next: StudyRailPreference) => {
		setRailPrefState(next);
		try {
			window.localStorage.setItem(RAIL_PREF_STORAGE_KEY, next);
		} catch {
			// ignore
		}
	}, []);

	const setRailWidth = useCallback(
		(nextWidth: number, persist = true) => {
			if (!Number.isFinite(nextWidth)) return;
			const clamped = clampStudyRailWidth(nextWidth, containerWidth);
			setCustomRailWidth(clamped);
			if (persist) {
				try {
					window.localStorage.setItem(RAIL_WIDTH_STORAGE_KEY, String(clamped));
				} catch {
					// ignore
				}
			}
		},
		[containerWidth],
	);

	const resetRailWidth = useCallback(() => {
		setCustomRailWidth(null);
		try {
			window.localStorage.removeItem(RAIL_WIDTH_STORAGE_KEY);
		} catch {
			// ignore
		}
	}, []);

	useIsoLayoutEffect(() => {
		const el = containerRef.current;
		if (!el) return;

		const updateWidth = (rawWidth: number) => {
			const w = Math.round(rawWidth);
			setContainerWidth((prev) => (prev === w ? prev : w));
			setCanUseRail((prev) => resolveCanUseStudyRail(w, prev));
		};

		updateWidth(el.getBoundingClientRect().width);

		if (typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver((entries) => {
			const entry = entries[0];
			const w = entry ? entry.contentRect.width : el.getBoundingClientRect().width;
			updateWidth(w);
		});
		ro.observe(el);
		return () => ro.disconnect();
	}, [containerRef]);

	const toggleRail = useCallback(() => {
		if (railPref === "bottom") {
			setRailPref("auto");
			setRailCollapsed(false);
		} else {
			setRailCollapsed((c) => !c);
		}
	}, [railPref, setRailPref]);

	const railWidthBounds = useMemo(() => studyRailWidthBounds(containerWidth), [containerWidth]);
	const railWidth = useMemo(
		() =>
			customRailWidth !== null
				? clampStudyRailWidth(customRailWidth, containerWidth)
				: defaultStudyRailWidth(containerWidth, preferWide),
		[customRailWidth, containerWidth, preferWide],
	);

	const dockLayout: StudyDockLayout = canUseRail && railPref === "auto" && !railCollapsed ? "rail" : "bottom";

	return {
		containerWidth,
		canUseRail,
		dockLayout,
		railPref,
		setRailPref,
		railCollapsed,
		setRailCollapsed,
		toggleRail,
		railWidth,
		railWidthBounds,
		setRailWidth,
		resetRailWidth,
	};
}
