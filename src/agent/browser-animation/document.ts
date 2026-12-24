import { Script } from "node:vm";
import { parseHTML } from "linkedom";
import type { DemoToolInput } from "../../core/contracts.ts";

/** Parse and compile only. Authored code never executes in the Node process. */
export function compileBrowserAnimation(input: DemoToolInput) {
	if (!input.title.trim() || input.title.length > 180) throw new Error("Provide a short animation title.");
	if (typeof input.html !== "string" || Buffer.byteLength(input.html) > 512 * 1024 ||
		!/<html[\s>]/i.test(input.html) || !/<head[\s>]/i.test(input.html) || !/<body[\s>]/i.test(input.html)) {
		throw new Error("Provide a complete self-contained HTML document with html, head and body, at most 512 KiB.");
	}
	if (input.fragment !== undefined || input.brief.trim().startsWith("lesson:")) {
		throw new Error("A complete HTML document owns its layout; omit fragment and lesson specifications.");
	}
	if (!input.probe?.trim() || input.probe.length > 12000) throw new Error("Provide an interaction probe returning true only after a real control works.");
	const { document } = parseHTML(input.html);
	let scripts = 0;
	for (const script of document.querySelectorAll("script")) {
		if (script.hasAttribute("src")) throw new Error("Bundle scripts inline; remote scripts are unavailable in the Android reader.");
		const type = (script.getAttribute("type") ?? "").trim().toLowerCase();
		if (["application/json", "application/ld+json"].includes(type)) { JSON.parse(script.textContent ?? ""); continue; }
		if (!["", "text/javascript", "application/javascript"].includes(type)) throw new Error("Use inline classic JavaScript, without module imports or TypeScript.");
		new Script(script.textContent ?? "", { filename: `animation-${++scripts}.js` });
	}
	if (!scripts) throw new Error("Supply executable interaction or animation code.");
	new Script(`(${input.probe})`, { filename: "animation-probe.js" });
	const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";
	const html = input.html.replace(/<head([^>]*)>/i, `<head$1><meta http-equiv="Content-Security-Policy" content="${policy}">`);
	return { title: input.title.trim(), html, probe: input.probe, notes: input.brief.trim() };
}
