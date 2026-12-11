import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formatDisplayTitle } from "../components/format-display-title.ts";
import {
	clampStudyRailWidth,
	defaultStudyRailWidth,
	resolveCanUseStudyRail,
	STUDY_RAIL_ENTER_PX,
	STUDY_RAIL_EXIT_PX,
	STUDY_RAIL_MAX_WIDTH_PX,
	STUDY_RAIL_MIN_READING_WIDTH_PX,
	STUDY_RAIL_MIN_WIDTH_PX,
	studyRailWidthBounds,
} from "../components/use-study-rail-layout.ts";

describe("formatDisplayTitle", () => {
	test("passes plain non-URL titles through verbatim", () => {
		assert.deepEqual(formatDisplayTitle("Session"), {
			display: "Session",
			isFormatted: false,
		});
		assert.deepEqual(formatDisplayTitle("Transformer Attention Mechanics"), {
			display: "Transformer Attention Mechanics",
			isFormatted: false,
		});
	});

	test("humanizes blog URLs and strips generic reading-opener boilerplate", () => {
		const formatted = formatDisplayTitle(
			"https://lilianweng.github.io/posts/2026-07-04-harness/; help me read…",
		);
		assert.deepEqual(formatted, {
			display: "Harness",
			host: "lilianweng.github.io",
			isFormatted: true,
		});
	});

	test("preserves substantive user instructions alongside humanized URL slugs", () => {
		const formatted = formatDisplayTitle(
			"https://lilianweng.github.io/posts/2026-07-04-agent-harness-design/; focus on evals",
		);
		assert.deepEqual(formatted, {
			display: "Agent Harness Design — focus on evals",
			host: "lilianweng.github.io",
			isFormatted: true,
		});
	});

	test("formats GitHub repositories and arXiv identifiers cleanly", () => {
		assert.deepEqual(formatDisplayTitle("https://github.com/karpathy/autoresearch"), {
			display: "karpathy/autoresearch",
			host: "github.com",
			isFormatted: true,
		});
		assert.deepEqual(formatDisplayTitle("https://arxiv.org/abs/2610.21496; help me understand this paper"), {
			display: "arXiv 2610.21496",
			host: "arxiv.org",
			isFormatted: true,
		});
	});
});

describe("resolveCanUseStudyRail responsive hysteresis", () => {
	test("defaults unmeasured/SSR width (0) and phone/iPad-portrait widths to bottom mode", () => {
		assert.equal(resolveCanUseStudyRail(0, false), false);
		assert.equal(resolveCanUseStudyRail(390, false), false);
		assert.equal(resolveCanUseStudyRail(820, false), false);
	});

	test("activates right study rail on Desktop (1152px/1440px) and iPad Landscape (1024px/1180px)", () => {
		assert.equal(resolveCanUseStudyRail(STUDY_RAIL_ENTER_PX, false), true);
		assert.equal(resolveCanUseStudyRail(1024, false), true);
		assert.equal(resolveCanUseStudyRail(1152, false), true);
		assert.equal(resolveCanUseStudyRail(1180, false), true);
		assert.equal(resolveCanUseStudyRail(1440, false), true);
	});

	test("applies 32px hysteresis band between 928px and 960px to prevent scrollbar oscillation", () => {
		// At 940px: does not enter from bottom mode, but stays active if already in rail mode
		assert.equal(resolveCanUseStudyRail(940, false), false);
		assert.equal(resolveCanUseStudyRail(940, true), true);
		// Below 928px: exits rail mode cleanly
		assert.equal(resolveCanUseStudyRail(STUDY_RAIL_EXIT_PX - 1, true), false);
	});
});

describe("draggable split-line width bounds and clamping", () => {
	test("preserves at least 460px reading width while clamping rail between 300px and 760px", () => {
		assert.deepEqual(studyRailWidthBounds(960), {
			min: STUDY_RAIL_MIN_WIDTH_PX,
			max: 960 - STUDY_RAIL_MIN_READING_WIDTH_PX, // 500
		});
		assert.deepEqual(studyRailWidthBounds(1180), {
			min: STUDY_RAIL_MIN_WIDTH_PX,
			max: 1180 - STUDY_RAIL_MIN_READING_WIDTH_PX, // 720
		});
		assert.deepEqual(studyRailWidthBounds(1600), {
			min: STUDY_RAIL_MIN_WIDTH_PX,
			max: STUDY_RAIL_MAX_WIDTH_PX, // 760
		});
	});

	test("clamps dragged widths and re-clamps wide saved widths when window shrinks", () => {
		assert.equal(clampStudyRailWidth(180, 1152), STUDY_RAIL_MIN_WIDTH_PX);
		assert.equal(clampStudyRailWidth(540, 1152), 540);
		// Saved 680px width on a wide monitor safely re-clamps to 500px on a 960px window
		assert.equal(clampStudyRailWidth(680, 960), 500);
		assert.equal(defaultStudyRailWidth(1152), 380);
	});
});
