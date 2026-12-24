import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { compileBrowserAnimation } from "../src/agent/browser-animation/document.ts";
import { buildBrowserAnimation } from "../src/agent/browser-animation/build.ts";
import { headlessOverride } from "../src/agent/subagents/headless.ts";
import type { DemoToolInput } from "../src/core/contracts.ts";

const input: DemoToolInput = {
	title: "An authored explanation", brief: "Press Add to increase the count.",
	html: '<!doctype html><html><head><style>body{background:#312344;color:#fff}button{min-height:44px}</style></head><body><button id="add">Add</button><output id="n">0</output><script>let n=0;document.getElementById("add").onclick=()=>document.getElementById("n").textContent=String(++n);setInterval(()=>{},60000)</script></body></html>',
	probe: '(()=>{document.getElementById("add").click();return document.getElementById("n").textContent==="1"})()',
};
const views = [{ width: 390, height: 760, interaction: true, overflow: false }, { width: 1100, height: 760, interaction: true, overflow: false }];
afterEach(() => { headlessOverride.current = undefined; });

test("compilation preserves author styling and does not execute supplied code", () => {
	const source = { ...input, html: input.html!.replace("let n=0;", 'throw new Error("must not execute in Node");let n=0;') };
	const compiled = compileBrowserAnimation(source);
	assert.ok(compiled.html.includes("background:#312344"));
	assert.ok(compiled.html.includes("Content-Security-Policy"));
	assert.ok(compiled.html.includes("connect-src 'none'"));
	assert.ok(!compiled.html.includes(input.probe!));
});

test("invalid or incompatible authored inputs are rejected before dispatch", () => {
	for (const source of [
		{ ...input, title: " " },
		{ ...input, html: "<button>Incomplete</button>" },
		{ ...input, html: input.html!.replace("let n=0", "let =") },
		{ ...input, html: input.html!.replace("<script>", '<script src="https://example.invalid/x.js">') },
		{ ...input, html: input.html!.replace("<script>", '<script type="module">') },
		{ ...input, fragment: "<p>conflicting shell</p>" },
		{ ...input, brief: 'lesson:{"kind":"mask"}' },
		{ ...input, probe: "" },
		{ ...input, probe: "return true" },
	]) assert.throws(() => compileBrowserAnimation(source));
});

test("delivery requires both viewport checks and uses no fixed scene shell", async () => {
	let calls = 0;
	headlessOverride.current = {
		available: () => true, unavailableReason: () => null,
		renderSvg: async () => { throw new Error("unexpected SVG renderer"); },
		renderPdfPages: async () => { throw new Error("unexpected PDF renderer"); },
		runDemo: async (html, options) => {
			calls++;
			assert.equal(options?.document, true);
			assert.equal(options?.probe, input.probe);
			assert.ok(html.includes("background:#312344"));
			return { ok: true, probeResult: true, views: calls === 1 ? views.slice(0, 1) : views, pageErrors: [], consoleErrors: [], failedRequests: [] };
		},
	};
	await assert.rejects(buildBrowserAnimation(input, new AbortController().signal), /phone\/desktop/);
	const result = await buildBrowserAnimation(input, new AbortController().signal);
	assert.equal(result.tested, true);
	assert.equal(result.notes, input.brief);
	assert.equal(result.html, compileBrowserAnimation(input).html);
	const controller = new AbortController(); controller.abort();
	await assert.rejects(buildBrowserAnimation(input, controller.signal));
	assert.equal(calls, 2);
});

test("real browser accepts the exact previously rejected slow draft", { skip: !process.env.CHROME_PATH }, async () => {
	const html = readFileSync(new URL("../experiments/video-boilerplate/journey/archive/makemore-v2/slow-draft-retest/index.html", import.meta.url), "utf8");
	const result = await buildBrowserAnimation({ title: "Slow sampling", brief: "Use Step to follow the next row.", html,
		probe: '(()=>{const buttons=[...document.querySelectorAll("button")];const step=buttons.find(b=>/step/i.test(b.textContent||""));if(!step)return false;const before=document.body.innerText;step.click();return document.body.innerText!==before})()' }, new AbortController().signal);
	assert.equal(result.tested, true);
	assert.ok(result.html.includes(html.slice(html.indexOf("<body"))));
});

test("real browser rejects bad layouts and failed controls", { skip: !process.env.CHROME_PATH }, async () => {
	await assert.rejects(buildBrowserAnimation({ ...input, probe: "false" }, new AbortController().signal), /interaction/);
	await assert.rejects(buildBrowserAnimation({ ...input, html: input.html!.replace("<body>", '<body><div style="width:1500px">Too wide</div>') }, new AbortController().signal), /overflow/);
});
