import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BUILTIN_THEMES } from "../src/core/themes.ts";
import { pickOppositeModeTheme, ThemeToggle } from "../components/theme-toggle.tsx";
import { SettingsDialogBody } from "../components/settings/settings-dialog.tsx";

describe("ThemeToggle & pickOppositeModeTheme", () => {
	it("flips dark -> ivory light by default and light -> default dark by default", () => {
		const light = pickOppositeModeTheme("dark", BUILTIN_THEMES);
		assert.equal(light?.id, "ivory");
		assert.equal(light?.mode, "light");

		const dark = pickOppositeModeTheme("light", BUILTIN_THEMES);
		assert.equal(dark?.id, "default");
		assert.equal(dark?.mode, "dark");
	});

	it("preserves remembered opposite-mode theme preference when valid", () => {
		const preferredLight = pickOppositeModeTheme("dark", BUILTIN_THEMES, "catppuccin-latte");
		assert.equal(preferredLight?.id, "catppuccin-latte");

		const preferredDark = pickOppositeModeTheme("light", BUILTIN_THEMES, "gruvbox-dark");
		assert.equal(preferredDark?.id, "gruvbox-dark");

		// Ignores preference from the wrong mode
		const wrongMode = pickOppositeModeTheme("dark", BUILTIN_THEMES, "gruvbox-dark");
		assert.equal(wrongMode?.id, "ivory");
	});

	it("renders ThemeToggle button cleanly in SSR", () => {
		const html = renderToStaticMarkup(<ThemeToggle />);
		assert.ok(html.includes('data-testid="theme-toggle"'));
		assert.ok(html.includes('aria-label="Switch to light mode"'));
	});

	it("renders SettingsDialogBody with mobile-responsive stacked nav and header ThemeToggle", () => {
		const html = renderToStaticMarkup(<SettingsDialogBody onClose={() => {}} />);
		assert.ok(html.includes('data-testid="settings-dialog"'));
		assert.ok(html.includes('data-testid="theme-toggle"'), "header includes quick Light/Dark toggle");
		assert.ok(html.includes("flex-col md:flex-row"), "stacks nav above content on mobile");
		assert.ok(html.includes("overflow-x-auto"), "horizontal scroll strip for section tabs on mobile");
	});
});
