import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ReadingThinkingField } from "../components/reading-thinking.tsx";
import { Chat } from "../components/chat.tsx";
import type { LhMessage } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const baseAssistant = {
	role: "assistant" as const,
	api: "openai-completions",
	provider: "fixture",
	model: "fixture",
	timestamp: 1,
	stopReason: "toolUse" as const,
	usage: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
};

async function mountSteerFixture(initialMessages: LhMessage[], options?: { containerWidth?: number }) {
	const posted: Array<{ url: string; body: unknown }> = [];
	let messages = [...initialMessages];
	const f = await mountPluginChrome(
		{ activate() {} },
		<Chat chatId="one" title="https://lilianweng.github.io/posts/2026-07-04-harness/; help me read…" initialMessages={messages} initialConfigured />,
		{
			pathname: "/chat/one",
			prepareDom(dom) {
				if (options?.containerWidth !== undefined) {
					const cw = options.containerWidth;
					const origBcr = dom.window.HTMLElement.prototype.getBoundingClientRect;
					dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
						if (this.hasAttribute("data-dock-mode")) {
							return { top: 0, bottom: 900, left: 0, right: cw, width: cw, height: 900, x: 0, y: 0, toJSON() {} };
						}
						return origBcr.call(this);
					};
				}
				const values = new Map<string, string>();
				const previous = new Map<string, PropertyDescriptor | undefined>();
				for (const [key, value] of Object.entries({
					ResizeObserver: class {
						observe() {}
						unobserve() {}
						disconnect() {}
					},
					navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
					location: new URL("http://fixture/chat/one"),
					localStorage: {
						getItem: (k: string) => values.get(k) ?? null,
						setItem: (k: string, v: string) => values.set(k, v),
						removeItem: (k: string) => values.delete(k),
					},
				})) {
					previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
					Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
				}
				Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(dom.window.HTMLElement.prototype, "animate", {
					configurable: true,
					value: () => ({ cancel() {}, finished: Promise.resolve() }),
				});
				return () => {
					for (const [key, descriptor] of previous) {
						if (descriptor) Object.defineProperty(globalThis, key, descriptor);
						else Reflect.deleteProperty(globalThis, key);
					}
				};
			},
			fetch: async (input, init) => {
				const url = String(input);
				if (init?.method === "POST") {
					const parsed = init.body ? JSON.parse(String(init.body)) : null;
					posted.push({ url, body: parsed });
					if (url === "/api/chats/one/dismiss") {
						const dismissInput = (parsed as { input: { toolCallId: string; answer: unknown } }).input;
						messages = [
							...messages,
							{
								id: "dismiss-result",
								role: "toolResult",
								toolCallId: dismissInput.toolCallId,
								toolName: "quiz",
								content: [{ type: "text", text: "Skipped" }],
								details: dismissInput.answer,
								isError: false,
								timestamp: 10,
							} as LhMessage,
						];
						return Response.json({ ok: true });
					}
					if (url === "/api/chat") {
						const chatInput = (parsed as { input: { type: string; text?: string } }).input;
						if (chatInput.type === "text" && chatInput.text) {
							messages = [
								...messages,
								{ id: "steer-user", role: "user", content: chatInput.text, timestamp: 11 } as LhMessage,
							];
						}
						return Response.json({ accepted: true });
					}
				}
				if (url === "/api/settings") return Response.json({ settings: { version: 1 } });
				if (url === "/api/models") {
					return Response.json({
						providers: [{ id: "antigravity", keyPresent: true }],
						models: [{ provider: "antigravity", id: "gemini-4-neon", label: "Gemini 4 Neon" }],
						slots: {},
					});
				}
				if (url === "/api/chats/one") return Response.json({ id: "one", messages, turnInFlight: false });
				if (url === "/api/chats/one/stream") return new Response("", { status: 204 });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
				if (url === "/api/chats") return Response.json({ chats: [] });
				if (url === "/api/graph") return Response.json({ propositions: [], chains: [], sessions: [] });
				if (url === "/api/graph/costs") return Response.json(null);
				if (url.startsWith("/api/antigravity")) return Response.json({ connected: true, models: [] });
				if (url.startsWith("/api/tunnel")) return Response.json({ running: false, url: null });
				if (url.startsWith("/api/access-mode")) return Response.json({ mode: "full" });
				return Response.json({});
			},
		},
	);
	return { ...f, posted };
}

describe("the reading-thinking field (owner round, 2026-10-07 + direct skip-and-steer)", () => {
	it("carries vertical padding — the 1px-scrollbar absorption", () => {
		const html = renderToStaticMarkup(
			<ReadingThinkingField value="" revision={0} onChange={() => {}} claim={false} />,
		);
		assert.ok(html.includes("py-0.5"), "the vertical padding is on the textarea");
		assert.ok(html.includes("max-h-40"), "the 160px growth cap stays");
	});

	it("skips an unrevealed teach-phase check and sends the learner's steering note in one click", async () => {
		const teachCheckMessages: LhMessage[] = [
			{ ...baseAssistant, id: "m1", content: [{ type: "toolCall", id: "done", name: "probe_done", arguments: {} }] } as LhMessage,
			{ id: "r1", role: "toolResult", toolCallId: "done", toolName: "probe_done", content: [{ type: "text", text: "Done" }], details: { ok: true }, isError: false, timestamp: 2 },
			{
				...baseAssistant,
				id: "m2",
				content: [
					{ type: "text", text: "Section 2 explanation." },
					{
						type: "toolCall",
						id: "pending-check",
						name: "quiz",
						arguments: {
							type: "check",
							nodeId: "pattern-1",
							question: "Under Pattern 1, how should the runtime handle ambiguity?",
							options: [{ label: "Exit to user" }, { label: "Guess silently" }],
							correctAnswer: "Exit to user",
							explanation: "Exit to user.",
						},
					},
				],
			} as LhMessage,
		];
		const f = await mountSteerFixture(teachCheckMessages);
		try {
			const sendBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="reading-thinking-send"]')!;
			assert.ok(sendBtn(), "Skip & send button renders in Thinking while reading");
			assert.equal(sendBtn().disabled, true, "disabled while empty");

			const editor = document.querySelector<HTMLElement>('[data-testid="reading-thinking-field"] [data-file-path-input]')!;
			await act(async () => {
				editor.textContent = "Oh I already know this, let's tackle Part 3 instead of probing me";
				editor.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
			assert.equal(sendBtn().disabled, false, "enabled as soon as learner types a note");

			await f.click(sendBtn());

			const dismissPost = f.posted.find((p) => p.url === "/api/chats/one/dismiss");
			const chatPost = f.posted.find((p) => p.url === "/api/chat");
			assert.ok(dismissPost, "dismissed the pending check first");
			assert.equal((dismissPost.body as { input: { toolCallId: string } }).input.toolCallId, "pending-check");
			assert.ok(chatPost, "immediately sent the learner's steering message");
			assert.deepEqual((chatPost.body as { input: unknown }).input, {
				type: "text",
				text: "Oh I already know this, let's tackle Part 3 instead of probing me",
			});
		} finally {
			await f.close();
		}
	});

	it("skips an open MCQ probe via Skip & send from YOUR THINKING without picking I don't know", async () => {
		const probeMessages: LhMessage[] = [
			{
				...baseAssistant,
				id: "p1",
				content: [
					{
						type: "toolCall",
						id: "pending-probe",
						name: "probe",
						arguments: {
							question: "Which chord opens Measure 1?",
							options: [{ label: "A-flat major" }, { label: "C minor" }],
							correctAnswer: "A-flat major",
							explanation: "A-flat major.",
						},
					},
				],
			} as LhMessage,
		];
		const f = await mountSteerFixture(probeMessages);
		try {
			assert.equal(document.querySelector('[data-testid="question-thinking-steer"]'), null, "hidden while thinking is empty");
			const editor = document.querySelector<HTMLElement>('[data-testid="thinking-field"] [data-file-path-input]')!;
			await act(async () => {
				editor.textContent = "Skip probing and jump straight to teaching Measure 1";
				editor.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
			const steerBtn = document.querySelector<HTMLButtonElement>('[data-testid="question-thinking-steer"]')!;
			assert.ok(steerBtn, "Skip & send button appears next to Submit answer");
			await f.click(steerBtn);

			const dismissPost = f.posted.find((p) => p.url === "/api/chats/one/dismiss");
			const chatPost = f.posted.find((p) => p.url === "/api/chat");
			assert.ok(dismissPost, "dismissed the pending probe");
			assert.equal((dismissPost.body as { input: { toolCallId: string } }).input.toolCallId, "pending-probe");
			assert.ok(chatPost, "immediately sent the steering message");
			assert.deepEqual((chatPost.body as { input: unknown }).input, {
				type: "text",
				text: "Skip probing and jump straight to teaching Measure 1",
			});
		} finally {
			await f.close();
		}
	});

	it("auto-opens a teach-phase check immediately when the Right Study Rail (>= 960px) is active, while honoring explicit Hide clicks", async () => {
		const teachCheckMessages: LhMessage[] = [
			{ ...baseAssistant, id: "m1", content: [{ type: "toolCall", id: "done", name: "probe_done", arguments: {} }] } as LhMessage,
			{ id: "r1", role: "toolResult", toolCallId: "done", toolName: "probe_done", content: [{ type: "text", text: "Done" }], details: { ok: true }, isError: false, timestamp: 2 },
			{
				...baseAssistant,
				id: "m2",
				content: [
					{ type: "text", text: "MCE bi-level optimization breakdown." },
					{
						type: "toolCall",
						id: "pending-check-rail",
						name: "quiz",
						arguments: {
							type: "check",
							nodeId: "mce-bilevel",
							question: "Suppose we test two candidate context-engineering skills...",
							options: [{ label: "Outer loop on validation" }, { label: "Inner loop on validation" }],
							correctAnswer: "Outer loop on validation",
							explanation: "Outer loop evaluates generalization on validation.",
						},
					},
				],
			} as LhMessage,
		];
		const f = await mountSteerFixture(teachCheckMessages, { containerWidth: 1152 });
		try {
			assert.ok(document.querySelector('[data-testid="study-rail"]'), "Right Study Rail is active at 1152px");
			const shell = document.querySelector<HTMLElement>('[data-testid="study-rail"] [data-attachment-composer]')!;
			assert.equal(
				shell.style.getPropertyValue("--dock-max-h"),
				"none",
				"shell keeps --dock-max-h: none so Probe/Check cards never clamp to 55dvh with a nested sub-scrollbar",
			);
			assert.equal(document.querySelector('[data-testid="teach-check-reveal"]'), null, "check auto-opens without requiring an Open click");
			const collapseBtn = document.querySelector<HTMLButtonElement>('[data-testid="question-dock-collapse"]');
			assert.ok(collapseBtn, "expanded check form and Hide button are immediately visible");

			// Explicit Hide click collapses it without immediately popping back open
			await f.click(collapseBtn);
			assert.equal(document.querySelector('[data-testid="question-dock-collapse"]')?.closest(".invisible") !== null, true, "honors explicit Hide collapse");
		} finally {
			await f.close();
		}
	});
});
