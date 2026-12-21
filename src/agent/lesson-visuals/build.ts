import { readFile } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "../../../config.ts";
import type { DemoResult } from "../../core/contracts.ts";
import { getHeadless } from "../subagents/headless.ts";
import type { Lesson } from "./spec.ts";

function controlNotes(lesson: Lesson): string {
	switch (lesson.kind) {
		case "custom":
			return lesson.notes;
		case "embedding":
			return "Tap +0.1 to change the second number in a stored pair. Every occurrence of that token reads the updated pair. Reset restores the table.";
		case "mask":
			return "Choose a query row, then compare " +
				(lesson.window ? "Window " + lesson.window : "Causal") + " with Full. Dots are visible keys.";
		case "scores":
			return lesson.operation === "softmax"
				? "Drag Temperature from 0.1 to 5 to see softmax probabilities. It starts at 1."
				: "Choose a reward, then drag its slider. Each bar uses the group mean and population standard deviation.";
		case "waves":
			return "Playback starts automatically. Drag Phase (0–360°) to pause. Tap a colored equation term to remove or restore it. " +
				"Keep at least one term. The Terms slider selects the first N arms. Drag the scene to orbit.";
	}
}

export async function buildLesson(
	title: string,
	lesson: Lesson,
	signal: AbortSignal,
): Promise<DemoResult> {
	const headless = getHeadless();
	const unavailable = headless.unavailableReason();
	if (unavailable) throw new Error(unavailable);

	const file = path.join(ROOT, "public", "lesson-visuals", lesson.kind + ".json");
	const template = JSON.parse(await readFile(file, { encoding: "utf8", signal }));
	// Data lives in an inert script element. Escape its end tag even inside a label.
	const payload = lesson.kind === "custom" ? lesson.fragment : JSON.stringify(lesson).replaceAll("<", "\\u003c");
	const html = template.before + payload + template.after;
	const result = await headless.runDemo(html, {
		probe: lesson.kind === "custom" ? lesson.probe : template.probe,
		settleMs: 350,
		bundledWebGL: lesson.kind === "waves",
	});
	signal.throwIfAborted();
	if (!result.ok || result.probeResult !== true) {
		const issue = result.pageErrors[0] ?? result.consoleErrors[0] ?? result.failedRequests[0];
		throw new Error("Lesson preview failed: " + (issue?.slice(0, 240) || "the controls did not produce the expected result"));
	}
	return { title, html, tested: true, notes: controlNotes(lesson) };
}
