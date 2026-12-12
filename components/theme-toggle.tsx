"use client";

import { useState } from "react";
import { MoonIcon, SunIcon } from "lucide-react";
import { DEFAULT_THEME_ID, type AppearanceSettings, type Theme, type ThemeMode } from "@/src/core";
import { useAppearance } from "@/components/settings/appearance";
import { notifySettingsSaved } from "@/components/settings-signal";
import { Hint } from "@/components/ui/hint";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { cn } from "@/lib/utils";

const LAST_DARK_KEY = "lh:last-dark-theme";
const LAST_LIGHT_KEY = "lh:last-light-theme";
const DEFAULT_LIGHT_THEME_ID = "ivory";

/** Pick the target theme when flipping between dark and light mode, preserving
 *  the user's previously used theme in the opposite mode when still available. */
export function pickOppositeModeTheme(
	currentMode: ThemeMode,
	themes: readonly Theme[],
	preferredOppositeId?: string | null,
): Theme | undefined {
	const targetMode: ThemeMode = currentMode === "dark" ? "light" : "dark";
	const candidates = themes.filter((t) => t.mode === targetMode);
	if (candidates.length === 0) return undefined;
	if (preferredOppositeId) {
		const preferred = candidates.find((t) => t.id === preferredOppositeId);
		if (preferred) return preferred;
	}
	const fallbackId = targetMode === "light" ? DEFAULT_LIGHT_THEME_ID : DEFAULT_THEME_ID;
	return candidates.find((t) => t.id === fallbackId) ?? candidates[0];
}

export function ThemeToggle({ className }: { className?: string }) {
	const { activeTheme, delta, resolvedMode, themes, onAppearanceChange } = useAppearance();
	const [busy, setBusy] = useState(false);

	const isDark = resolvedMode === "dark";
	const label = isDark ? "Switch to light mode" : "Switch to dark mode";

	const handleToggle = (e: React.MouseEvent<HTMLButtonElement>) => {
		blurAfterPointerClick(e);
		if (busy) return;

		try {
			localStorage.setItem(isDark ? LAST_DARK_KEY : LAST_LIGHT_KEY, activeTheme.id);
		} catch {
			// ignore storage unavailability
		}

		let preferred: string | null = null;
		try {
			preferred = localStorage.getItem(isDark ? LAST_LIGHT_KEY : LAST_DARK_KEY);
		} catch {
			// ignore
		}

		const target = pickOppositeModeTheme(resolvedMode, themes, preferred);
		if (!target) return;

		const next: AppearanceSettings = {
			...delta,
			theme: target.id,
		};
		// Apply immediately so the toggle feels instant even on slow mobile links
		onAppearanceChange(next);
		setBusy(true);
		void fetch("/api/settings/appearance", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(next),
		})
			.then(async (res) => {
				if (!res.ok) return;
				const data = (await res.json().catch(() => null)) as { settings?: { appearance?: AppearanceSettings } } | null;
				if (data?.settings && "appearance" in data.settings) {
					onAppearanceChange(data.settings.appearance);
				}
				notifySettingsSaved("appearance");
			})
			.catch(() => {
				// Keep optimistic live change; settings stay editable in Settings dialog
			})
			.finally(() => setBusy(false));
	};

	return (
		<Hint label={label} side="bottom">
			<button
				type="button"
				data-testid="theme-toggle"
				aria-label={label}
				aria-pressed={!isDark}
				disabled={busy}
				onClick={handleToggle}
				className={cn(
					"lh-no-drag flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border/80 text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground disabled:opacity-60 max-sm:border-0",
					className,
				)}
			>
				{isDark ? <SunIcon className="size-3.5" aria-hidden /> : <MoonIcon className="size-3.5" aria-hidden />}
			</button>
		</Hint>
	);
}
