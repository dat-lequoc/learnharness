import { readFile } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "../../../config.ts";
import type { DemoResult } from "../../core/contracts.ts";
import { getHeadless } from "../subagents/headless.ts";
import type { Lesson } from "./spec.ts";

function controlNotes(lesson: Lesson): string {
	switch (lesson.kind) {
		case "tensor":
			return "Choose the dimension and Slice, Sum or Mean. Tap an output cell to trace its inputs. The index slider picks the gold input. keepdim retains a length-one axis.";
		case "projection":
			return "Move t to slide the gold point along the line. Compare the error length and residual dot product. Closest snaps to the perpendicular projection.";
		case "descent":
			return "Change Learning rate to restart from the same point. Pause, Step or scrub Path to compare the gold path, current loss and per-axis multipliers. Drag to orbit.";
		case "transform":
			return "Scrub Transform from the original unit cube to the matrix image. Tap a basis vector to highlight where it goes. The volume follows the absolute determinant. Drag to orbit.";
		case "neighbors":
			return "Choose the anchor by label. Compare Euclidean distance (shortest wins) and Cosine similarity (largest wins, arrows normalized). Drag to orbit. Gold marks the closest match, including ties.";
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
		bundledWebGL: ["waves", "descent", "transform", "neighbors", "projection", "tensor"].includes(lesson.kind),
	});
	signal.throwIfAborted();
	if (!result.ok || result.probeResult !== true) {
		const issue = result.pageErrors[0] ?? result.consoleErrors[0] ?? result.failedRequests[0];
		throw new Error("Lesson preview failed: " + (issue?.slice(0, 240) || "the controls did not produce the expected result"));
	}
	return { title, html, tested: true, notes: controlNotes(lesson) };
}
