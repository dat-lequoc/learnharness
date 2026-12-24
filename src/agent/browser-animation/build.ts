import type { DemoResult, DemoToolInput } from "../../core/contracts.ts";
import { getHeadless } from "../subagents/headless.ts";
import { compileBrowserAnimation } from "./document.ts";

/** Use the normal browser service and job delivery, with no authoring model. */
export async function buildBrowserAnimation(input: DemoToolInput, signal: AbortSignal): Promise<DemoResult> {
	signal.throwIfAborted();
	const compiled = compileBrowserAnimation(input);
	const headless = getHeadless();
	const unavailable = headless.unavailableReason();
	if (unavailable) throw new Error(unavailable);
	const result = await headless.runDemo(compiled.html, { probe: compiled.probe, document: true, signal, settleMs: 200 });
	signal.throwIfAborted();
	if (!result.ok || result.probeResult !== true || result.views?.length !== 2) {
		const issue = [...result.pageErrors, ...result.consoleErrors, ...result.failedRequests][0];
		throw new Error("Animation preview failed: " + (issue?.slice(0, 300) || "phone/desktop display or interaction did not pass"));
	}
	return { title: compiled.title, html: compiled.html, tested: true, notes: compiled.notes };
}
