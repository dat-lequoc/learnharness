import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Type } from "typebox";
import type { AssistantMessage, JsonObject, Message, Tool } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { createAgyTurnWorkspace } from "../src/agent/antigravity/tool-bridge.ts";
import { SETTINGS_FILE } from "../config.ts";
import {
	ANTIGRAVITY_CHEAP_MODEL,
	ANTIGRAVITY_DEFAULT_LEVEL,
	ANTIGRAVITY_CLI_PROVIDER,
	ANTIGRAVITY_STRONG_MODEL,
	ANTIGRAVITY_VISION_MODEL,
	isChatGPTPlan,
} from "../src/core/index.ts";
import {
	ANTIGRAVITY_DEFAULT_SLOTS,
	antigravityConnected,
	applyAntigravityDefaultSlots,
	modelCatalog,
	setAntigravityEnabled,
	validateModelsSettings,
} from "../src/server/index.ts";
import {
	AGY_LIVE_PROCESS_IDLE_TIMEOUT_MS,
	AGY_MAX_INLINE_PROMPT_BYTES,
	AGY_MCP_TIMEOUT_SECONDS,
	agyBinaryOverride,
	agyLiveProcessIdleTimeoutMs,
	antigravityModel,
	computeTeachingContinuationEligibility,
	createAntigravityStreamFunction,
	isIncompleteTeachingStop,
	parseAgyModelsOutput,
	parseAgyStreamLine,
	parseAgyUsageOutput,
	parseMyAgyList,
	READ_ATTACHED_IMAGE_TOOL,
	readMyAgyDefaultProfile,
	resolveAgyModelFlags,
	resolveEffectiveAntigravityProfile,
	retireAllLiveAgyProcesses,
	selectAntigravityProfile,
	toAgyInput,
	toAgyStreamJsonInput,
} from "../src/agent/antigravity.ts";
import { piEngineForSpec } from "../src/agent/models.ts";

after(() => {
	retireAllLiveAgyProcesses();
});

describe("agy CLI parsers", () => {
	test("parseAgyModelsOutput groups effort variants and strips spinner lines", () => {
		const raw = [
			"\r⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high             Gemini 4 Neon (High)",
			"gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)",
			"gemini-4-neon-medium           Gemini 4 Neon (Medium)",
			"gemini-4-neon-low              Gemini 4 Neon (Low)",
			"gemini-4-carbon-high           Gemini 4 Carbon (High)",
			"gemini-4-carbon-low            Gemini 4 Carbon (Low)",
			"gemini-pro-orchestrator-neon   Orchestrator (Neon)",
			"claude-opus-5-5-high           Claude Opus 5.5 (High)",
			"claude-opus-5-5-low            Claude Opus 5.5 (Low)",
		].join("\n");

		const models = parseAgyModelsOutput(raw);
		assert.deepEqual(
			models.map((m) => m.id),
			["gemini-4-neon", "gemini-4-carbon", "gemini-pro-orchestrator-neon", "claude-opus-5-5"],
		);
		const neon = models[0]!;
		assert.equal(neon.name, "Gemini 4 Neon");
		assert.deepEqual(neon.effortSlugs, {
			high: "gemini-4-neon-high",
			xhigh: "gemini-4-neon-xhigh",
			medium: "gemini-4-neon-medium",
			low: "gemini-4-neon-low",
		});
		assert.equal(models[2]!.rawSlug, "gemini-pro-orchestrator-neon");
		assert.equal(models[3]!.contextWindow, 200_000);

		// Non-TTY TSV format (`slug\tDisplay Name`)
		const tsv = parseAgyModelsOutput(
			"gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\n",
		);
		assert.deepEqual(
			tsv.map((m) => m.id),
			["gemini-4-neon", "gemini-pro-orchestrator"],
		);
		assert.deepEqual(tsv[0]!.effortSlugs, { high: "gemini-4-neon-high", low: "gemini-4-neon-low" });
	});

	test("parseAgyUsageOutput parses Gemini and Claude/GPT quota groups", () => {
		const raw = [
			"\r⠋ Fetching usage...\rQuota:",
			"Gemini Models          Weekly Limit Remaining     44%   2026-12-08 06:04 UTC",
			"Gemini Models          Five Hour Limit Remaining  89%   2026-12-05 15:34 UTC",
			"Claude and GPT models  Weekly Limit Remaining     100%  1970-01-01 00:00 UTC",
			"Claude and GPT models  Five Hour Limit Remaining  100%  1970-01-01 00:00 UTC",
		].join("\n");

		const nowMs = Date.parse("2026-12-05T13:00:00Z");
		const snap = parseAgyUsageOutput(raw, "008", nowMs);
		assert.equal(snap.accountId, "008");
		assert.equal(snap.groups.length, 2);

		const gemini = snap.groups[0]!;
		assert.equal(gemini.displayName, "Gemini Models");
		// 5-hour bucket sorted first
		assert.equal(gemini.buckets[0]!.window, "5h");
		assert.equal(gemini.buckets[0]!.remainingPercent, 89);
		assert.equal(gemini.buckets[0]!.resetLabel, "2h 34m");
		assert.equal(gemini.buckets[1]!.window, "7d");
		assert.equal(gemini.buckets[1]!.remainingPercent, 44);

		const claude = snap.groups[1]!;
		assert.equal(claude.buckets[0]!.resetTime, undefined);
		assert.equal(claude.buckets[0]!.resetLabel, undefined);

		// Non-TTY TSV + ISO-8601 timestamp format
		const tsvSnap = parseAgyUsageOutput(
			[
				"Gemini Models\tWeekly Limit Remaining\t44%\t2026-12-08T06:04:06Z",
				"Gemini Models\tFive Hour Limit Remaining\t89%\t2026-12-05T15:34:03Z",
				"Claude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z",
			].join("\n"),
			"008",
			nowMs,
		);
		assert.equal(tsvSnap.groups.length, 2);
		assert.equal(tsvSnap.groups[0]!.buckets[0]!.remainingPercent, 89);
		assert.equal(tsvSnap.groups[0]!.buckets[0]!.resetLabel, "2h 34m");
		assert.equal(tsvSnap.groups[1]!.buckets[0]!.resetTime, undefined);
	});

	test("parseMyAgyList parses profiles, VPN containers, emails, and active default", () => {
		const raw = [
			"PROFILE                                      CONTAINER              STATE  EMAIL                          APP_DIR",
			"008                                          mullvad-sea1109        up     quocdat250008@gmail.com        ~/.my-agy/profiles/008/gemini/myagy-008 *",
			"clean                                        mullvad-lax1109b       up     quocdat250003@gmail.com        ~/.my-agy/profiles/clean/gemini/myagy-clean",
			"final                                        mullvad-lax3           down   (not signed in)                ~/.my-agy/profiles/final/gemini/myagy-final",
		].join("\n");

		const profiles = parseMyAgyList(raw, "default");
		assert.equal(profiles.length, 3);
		assert.equal(profiles[0]!.id, "008");
		assert.equal(profiles[0]!.email, "quocdat250008@gmail.com");
		assert.equal(profiles[0]!.container, "mullvad-sea1109");
		assert.equal(profiles[0]!.state, "up");
		assert.equal(profiles[0]!.isDefault, true);
		assert.equal(profiles[0]!.active, true);
		assert.equal(profiles[2]!.email, undefined);
		assert.equal(profiles[2]!.state, "down");
	});

	test("parseAgyStreamLine parses init, streaming text_delta, call_mcp_tool, and result events", () => {
		const init = parseAgyStreamLine(
			JSON.stringify({ event: "init", conversation_id: "conv-1", init: { model: "gemini-4-neon-high" } }),
		);
		assert.deepEqual(init, { type: "init", conversationId: "conv-1", model: "gemini-4-neon-high" });

		const delta = parseAgyStreamLine(
			JSON.stringify({
				event: "step_update",
				step_update: {
					step_index: 1,
					state: "DONE",
					step_type: "agent_response",
					text_delta: "Hello!",
					usage: { input_tokens: 100, output_tokens: 20, thinking_tokens: 5, cache_read_tokens: 10, total_tokens: 120 },
				},
			}),
		);
		assert.equal(delta?.type, "agentDelta");
		if (delta?.type === "agentDelta") {
			assert.equal(delta.textDelta, "Hello!");
			assert.equal(delta.usage?.inputTokens, 100);
			assert.equal(delta.usage?.outputTokens, 20);
		}

		const tool = parseAgyStreamLine(
			JSON.stringify({
				event: "step_update",
				step_update: {
					step_index: 2,
					state: "ACTIVE",
					step_type: "tool",
					tool_name: "call_mcp_tool",
					tool_info: {
						name: "call_mcp_tool",
						parameters: { ServerName: "learnharness", ToolName: "quiz", Arguments: { question: "2+2?" } },
					},
				},
			}),
		);
		assert.equal(tool?.type, "toolStep");
		if (tool?.type === "toolStep") {
			assert.equal(tool.mcpServer, "learnharness");
			assert.equal(tool.mcpTool, "quiz");
			assert.deepEqual(tool.parameters, { question: "2+2?" });
		}

		const res = parseAgyStreamLine(
			JSON.stringify({
				event: "result",
				result: { conversation_id: "conv-1", status: "SUCCESS", response: "Hello!", usage: { input_tokens: 100, output_tokens: 20 } },
			}),
		);
		assert.equal(res?.type, "result");
	});

	test("resolveAgyModelFlags maps family + effort to exact slug without conflicting --effort", () => {
		assert.deepEqual(resolveAgyModelFlags("gemini-4-neon", "xhigh"), ["--model", "gemini-4-neon-xhigh"]);
		assert.deepEqual(resolveAgyModelFlags("gemini-4-carbon", "low"), ["--model", "gemini-4-carbon-low"]);
		assert.deepEqual(resolveAgyModelFlags("gemini-4-carbon-high", "low"), ["--model", "gemini-4-carbon-high"]);
	});

	test("toAgyInput indexes attached images for read_attached_image while emitting text-only stream-json", () => {
		const messages: Message[] = [
			{
				role: "user",
				content: [
					{ type: "text", text: "What is in this diagram?" },
					{ type: "image", data: "AAAA", mimeType: "image/png" },
				],
				timestamp: Date.now(),
			},
		];
		const input = toAgyInput(messages);
		assert.equal(input.attachedImages.size, 1);
		assert.ok(input.attachedImages.has("img-1"));
		assert.match(input.promptText, new RegExp(READ_ATTACHED_IMAGE_TOOL));
		const line = JSON.parse(toAgyStreamJsonInput(input.promptText)) as { event: string; message: { content: string } };
		assert.equal(line.event, "user");
		assert.equal(typeof line.message.content, "string");
	});

	test("toAgyInput preserves 14 KB multi-page PDF read results inline across turns without middle truncation while offloading 64 KB dumps", () => {
		const multiPagePdfExtract = Array.from({ length: 10 }, (_, idx) => {
			const pageNum = idx + 31;
			return `--- Page ${pageNum} ---\n` + `Section 1.${idx} mechanism details and latency definitions. `.repeat(24);
		}).join("\n\n");
		assert.ok(Buffer.byteLength(multiPagePdfExtract, "utf8") > 12_000);
		assert.ok(Buffer.byteLength(multiPagePdfExtract, "utf8") < 18_000);

		const hugeDump = "HUGE_TOOL_LINE_PAYLOAD_0123456789ABCDEF\n".repeat(1_800);
		assert.ok(Buffer.byteLength(hugeDump, "utf8") > 64_000);

		const messages: Message[] = [
			{ role: "user", content: "Probe chap 012", timestamp: 1 },
			{
				role: "assistant",
				content: [{ type: "toolCall", id: "read-1", name: "read", arguments: { path: "/tmp/book.pdf", offset: 31, limit: 10 } }],
				api: "antigravity-cli",
				provider: "antigravity",
				model: "gemini-4-neon",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 2,
			},
			{
				role: "toolResult",
				toolCallId: "read-1",
				toolName: "read",
				content: [{ type: "text", text: multiPagePdfExtract }],
				isError: false,
				timestamp: 3,
			},
			{
				role: "assistant",
				content: [{ type: "toolCall", id: "bash-1", name: "bash", arguments: { command: "cat huge.log" } }],
				api: "antigravity-cli",
				provider: "antigravity",
				model: "gemini-4-neon",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 4,
			},
			{
				role: "toolResult",
				toolCallId: "bash-1",
				toolName: "bash",
				content: [{ type: "text", text: hugeDump }],
				isError: false,
				timestamp: 5,
			},
			{ role: "user", content: "Next question", timestamp: 6 },
		];

		const input = toAgyInput(messages);
		// Middle page (Page 36) of the 14 KB PDF read MUST survive verbatim inline!
		assert.ok(input.promptText.includes("--- Page 36 ---"), "middle pages of 14 KB PDF read must not be offloaded/chopped");
		// 64 KB bash dump MUST be offloaded to stagedContextFiles
		assert.equal(input.stagedContextFiles.size, 1);
	});

	test("computeTeachingContinuationEligibility anchors turn boundary on quiz toolResult and detects post-show_pdf empty stops", () => {
		const planTool: Tool = {
			name: "plan_init",
			description: "Initialize plan",
			parameters: Type.Object({ mermaid: Type.String() }),
		};
		const quizTool: Tool = {
			name: "quiz",
			description: "Pose check",
			parameters: Type.Object({ question: Type.String() }),
		};
		const showPdfTool: Tool = {
			name: "show_pdf",
			description: "Show PDF crop",
			parameters: Type.Object({ page: Type.Number() }),
		};
		const stubAssistant = (content: AssistantMessage["content"], ts: number): AssistantMessage => ({
			role: "assistant",
			content,
			api: "antigravity-cli",
			provider: "antigravity",
			model: "gemini-4-neon",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: ts,
		});

		const ctx = normalizeContext({
			messages: [
				{ role: "system", content: "Teacher", toolsAdded: [planTool, quizTool, showPdfTool], timestamp: 1 },
				{ role: "user", content: "Teach me inference", timestamp: 2 },
				stubAssistant([{ type: "toolCall", id: "p1", name: "plan_init", arguments: { mermaid: "graph TD; A-->B" } }], 3),
				{ role: "toolResult", toolCallId: "p1", toolName: "plan_init", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 4 },
				{ role: "user", content: "Probe chap 012", timestamp: 5 },
				stubAssistant([{ type: "toolCall", id: "q1", name: "quiz", arguments: { question: "Q1?" } }], 6),
				{ role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [{ type: "text", text: "{\"answers\":[]}" }], isError: false, timestamp: 7 },
				// No new role="user" message! Next turn is driven by quiz toolResult, then runs show_pdf:
				stubAssistant(
					[
						{ type: "text", text: "Repair explanation before figure." },
						{ type: "toolCall", id: "sp1", name: "show_pdf", arguments: { page: 38 } },
					],
					8,
				),
				{ role: "toolResult", toolCallId: "sp1", toolName: "show_pdf", content: [{ type: "text", text: "Shown p. 38" }], isError: false, timestamp: 9 },
			],
		});

		const elig = computeTeachingContinuationEligibility(ctx.messages);
		assert.equal(elig.isTeacherWithQuestions, true);
		assert.equal(elig.priorPlanExists, true);
		assert.equal(elig.ranPrepToolThisTurn, true);
		assert.equal(elig.calledBackgroundJob, false);
		assert.equal(isIncompleteTeachingStop("", elig), true, "empty stop right after show_pdf must trigger continuation into quiz");
		assert.equal(
			isIncompleteTeachingStop("", { ...elig, ranPrepToolThisTurn: false }),
			false,
			"empty stop with no prep tool must not auto-continue",
		);
	});
});

describe("agy CLI streaming + Unix-socket MCP bridge (synthetic fake CLI)", () => {
	test("streams text deltas, admits MCP tool call, reuses live process on toolResult, and handles internal image tool", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "lh-fake-agy-"));
		const fakeCliPath = path.join(dir, "fake-agy.mjs");

		// Synthetic `agy` CLI speaking `--input-format stream-json --output-format stream-json`
		// AND actually launching the workspace's `.agents/mcp_config.json` stdio MCP server!
		writeFileSync(
			fakeCliPath,
			`
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import * as readline from "node:readline";

const cwd = process.cwd();
const agentMd = fs.readFileSync(path.join(cwd, ".agents", "agents", "learnharness", "agent.md"), "utf8");
const mcpCfg = JSON.parse(fs.readFileSync(path.join(cwd, ".agents", "mcp_config.json"), "utf8"));
const srv = mcpCfg.mcpServers.learnharness;

const mcpProc = spawn(srv.command, srv.args, {
	cwd,
	env: { ...process.env, ...(srv.env || {}) },
	stdio: ["pipe", "pipe", "inherit"],
});

const rpcWaiters = new Map();
let rpcSeq = 1;
const mcpRl = readline.createInterface({ input: mcpProc.stdout });
mcpRl.on("line", (line) => {
	if (!line.trim()) return;
	const msg = JSON.parse(line);
	if (msg.id !== undefined && rpcWaiters.has(msg.id)) {
		const resolve = rpcWaiters.get(msg.id);
		rpcWaiters.delete(msg.id);
		resolve(msg.result);
	}
});

function rpc(method, params) {
	const id = rpcSeq++;
	return new Promise((resolve) => {
		rpcWaiters.set(id, resolve);
		mcpProc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
	});
}

function emit(obj) {
	process.stdout.write(JSON.stringify(obj) + "\\n");
}

const stdinRl = readline.createInterface({ input: process.stdin });
stdinRl.once("line", async () => {
	emit({ event: "init", conversation_id: "fake-conv-1", init: { model: "gemini-4-neon-high", cwd, agent: "learnharness" } });
	await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-agy", version: "1.0.0" } });
	const listed = await rpc("tools/list", {});
	const toolNames = listed.tools.map((t) => t.name);

	// 1) Exercise internal read_attached_image transparently (should NOT pause for Pi)
	let imgMime = "none";
	if (toolNames.includes("read_attached_image")) {
		const imgRes = await rpc("tools/call", { name: "read_attached_image", arguments: { id: "img-1" } });
		const imgBlock = (imgRes.content || []).find((b) => b.type === "image");
		imgMime = imgBlock ? imgBlock.mimeType : "missing";
	}

	// 2) Emit pre-tool text + per-step usage, then invoke LearnHarness MCP tool
	emit({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "Checking " } });
	emit({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "now.", usage: { input_tokens: 42, output_tokens: 11, thinking_tokens: 3, cache_read_tokens: 5, total_tokens: 53 } } });
	emit({ event: "step_update", step_update: { step_index: 2, state: "ACTIVE", step_type: "tool", tool_name: "call_mcp_tool", tool_info: { name: "call_mcp_tool", parameters: { ServerName: "learnharness", ToolName: "lookup_fact", Arguments: { topic: "euler" } } } } });

	const toolRes = await rpc("tools/call", { name: "lookup_fact", arguments: { topic: "euler" }, _meta: { progressToken: "pt-1" } });
	const toolText = (toolRes.content || []).map((c) => c.text || "").join("");

	emit({ event: "step_update", step_update: { step_index: 2, state: "DONE", step_type: "tool", tool_name: "call_mcp_tool" } });
	emit({ event: "step_update", step_update: { step_index: 3, state: "ACTIVE", step_type: "agent_response", text_delta: "Result=" + toolText } });
	emit({ event: "step_update", step_update: { step_index: 3, state: "DONE", step_type: "agent_response", text_delta: " img=" + imgMime + " sys=" + (agentMd.includes("Custom Tutor Prompt") && agentMd.includes('"topic"') ? "ok" : "bad"), usage: { input_tokens: 60, output_tokens: 25, thinking_tokens: 0, cache_read_tokens: 20, total_tokens: 85 } } });
	emit({ event: "result", result: { conversation_id: "fake-conv-1", status: "SUCCESS", response: "Result=" + toolText + " img=" + imgMime + " sys=ok", usage: { input_tokens: 102, output_tokens: 36, total_tokens: 138 } } });
	mcpProc.stdin.end();
	process.exit(0);
});
`,
		);

		let spawnCount = 0;
		const streamFn = createAntigravityStreamFunction(
			(_args, options) => {
				spawnCount++;
				return spawn(process.execPath, [fakeCliPath], { cwd: options.cwd, env: options.env, stdio: "pipe" });
			},
			() => "default",
		);

		const lookupTool: Tool = {
			name: "lookup_fact",
			description: "Look up a math fact",
			parameters: Type.Object({ topic: Type.String() }),
		};

		const model = {
			id: "gemini-4-neon",
			name: "Gemini 4 Neon",
			api: "antigravity-cli" as const,
			provider: "antigravity",
			baseUrl: "",
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 65_536,
		};

		const sysMsg: Message = {
			role: "system",
			content: "Custom Tutor Prompt",
			toolsAdded: [lookupTool],
			timestamp: Date.now(),
		};
		const userMsg: Message = {
			role: "user",
			content: [
				{ type: "text", text: "Look up euler and inspect image." },
				{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
			],
			timestamp: Date.now(),
		};

		try {
			// Turn 1: streams pre-tool text + admits MCP toolCall (`lookup_fact`)
			const stream1 = streamFn(model, normalizeContext({ messages: [sysMsg, userMsg] }), { sessionId: "sess-1", reasoning: "high" });
			const msg1: AssistantMessage = await stream1.result();
			assert.equal(spawnCount, 1);
			assert.equal(msg1.stopReason, "toolUse");
			assert.equal(msg1.usage.input, 42);
			assert.equal(msg1.usage.output, 11);

			const text1 = msg1.content.find((b) => b.type === "text");
			assert.equal(text1?.type === "text" ? text1.text : "", "Checking now.");
			const call1 = msg1.content.find((b) => b.type === "toolCall");
			assert.ok(call1 && call1.type === "toolCall");
			assert.equal(call1.name, "lookup_fact");
			assert.deepEqual(call1.arguments, { topic: "euler" });

			// Turn 2: reuses the SAME live `agy` process (spawnCount stays 1!) and delivers toolResult
			const toolResultMsg: Message = {
				role: "toolResult",
				toolCallId: call1.id,
				toolName: "lookup_fact",
				content: [{ type: "text", text: "e^(i*pi)+1=0" }],
				isError: false,
				timestamp: Date.now(),
			};
			const stream2 = streamFn(
				model,
				normalizeContext({ messages: [sysMsg, userMsg, msg1, toolResultMsg] }),
				{ sessionId: "sess-1", reasoning: "high" },
			);
			const msg2: AssistantMessage = await stream2.result();
			assert.equal(spawnCount, 1, "should reuse parked agy process across tool call");
			assert.equal(msg2.stopReason, "stop");
			assert.equal(msg2.usage.input, 60);
			assert.equal(msg2.usage.output, 25);
			const text2 = msg2.content.find((b) => b.type === "text");
			assert.equal(text2?.type === "text" ? text2.text : "", "Result=e^(i*pi)+1=0 img=image/png sys=ok");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("retires parked process immediately if agy times out a held quiz tool and replays learner answer cleanly on a fresh process", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "lh-fake-agy-timeout-"));
		const fakeCliPath = path.join(dir, "fake-agy-timeout.mjs");

		writeFileSync(
			fakeCliPath,
			`
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import * as readline from "node:readline";

const cwd = process.cwd();
const mcpCfg = JSON.parse(fs.readFileSync(path.join(cwd, ".agents", "mcp_config.json"), "utf8"));
const srv = mcpCfg.mcpServers.learnharness;
const mcpProc = spawn(srv.command, srv.args, { cwd, env: { ...process.env, ...(srv.env || {}) }, stdio: ["pipe", "pipe", "inherit"] });

const rpcWaiters = new Map();
let rpcSeq = 1;
readline.createInterface({ input: mcpProc.stdout }).on("line", (line) => {
	if (!line.trim()) return;
	const msg = JSON.parse(line);
	if (msg.id !== undefined && rpcWaiters.has(msg.id)) {
		const resolve = rpcWaiters.get(msg.id);
		rpcWaiters.delete(msg.id);
		resolve(msg.result);
	}
});
function rpc(method, params) {
	const id = rpcSeq++;
	return new Promise((resolve) => {
		rpcWaiters.set(id, resolve);
		mcpProc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
	});
}
function emit(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }

readline.createInterface({ input: process.stdin }).once("line", async (raw) => {
	const userEvent = JSON.parse(raw);
	const content = String(userEvent?.message?.content || "");
	emit({ event: "init", conversation_id: "conv-timeout", init: { model: "gemini-4-carbon-high", cwd, agent: "learnharness" } });
	await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-agy", version: "1.0.0" } });
	await rpc("tools/list", {});

	if (content.includes("[tool result probe]")) {
		// Fresh replay process receives the learner's real answer!
		const reply = "Replay saw learner answer: " + (content.includes("skip probing") ? "SKIP_PROBING_OK" : "MISSING");
		emit({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", text_delta: reply, usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60 } } });
		emit({ event: "result", result: { conversation_id: "conv-timeout-2", status: "SUCCESS", response: reply } });
		mcpProc.stdin.end();
		process.exit(0);
	}

	// First process poses a quiz (probe), then simulates agy's 3m0s MCP timeout 60ms later!
	emit({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", usage: { input_tokens: 30, output_tokens: 15, total_tokens: 45 } } });
	emit({ event: "step_update", step_update: { step_index: 2, state: "ACTIVE", step_type: "tool", tool_name: "call_mcp_tool", tool_info: { name: "call_mcp_tool", parameters: { ServerName: "learnharness", ToolName: "probe", Arguments: { question: "2+2?" } } } } });
	void rpc("tools/call", { name: "probe", arguments: { question: "2+2?" } });

	setTimeout(() => {
		emit({ event: "step_update", step_update: { step_index: 2, state: "DONE", step_type: "tool", tool_name: "call_mcp_tool", tool_info: { name: "call_mcp_tool", error: { message: "MCP tool call to server \\"learnharness\\" timed out after 3m0s: context deadline exceeded" } } } });
		emit({ event: "step_update", step_update: { step_index: 3, state: "DONE", step_type: "agent_response", text_delta: "The quiz prompt timed out while waiting for a response." } });
		emit({ event: "result", result: { conversation_id: "conv-timeout", status: "SUCCESS", response: "The quiz prompt timed out while waiting for a response." } });
	}, 320);
});
`,
		);

		let spawnCount = 0;
		const streamFn = createAntigravityStreamFunction(
			(_args, options) => {
				spawnCount++;
				return spawn(process.execPath, [fakeCliPath], { cwd: options.cwd, env: options.env, stdio: "pipe" });
			},
			() => "default",
		);
		const probeTool: Tool = {
			name: "probe",
			description: "Pose a quiz",
			parameters: Type.Object({ question: Type.String() }),
		};
		const model = {
			id: "gemini-4-carbon",
			name: "Gemini 4 Carbon",
			api: "antigravity-cli" as const,
			provider: "antigravity",
			baseUrl: "",
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 65_536,
		};
		const sysMsg: Message = { role: "system", content: "Prober prompt", toolsAdded: [probeTool], timestamp: Date.now() };
		const userMsg: Message = { role: "user", content: "Teach me the paper", timestamp: Date.now() };

		try {
			const msg1 = await streamFn(model, normalizeContext({ messages: [sysMsg, userMsg] }), { sessionId: "sess-timeout" }).result();
			assert.equal(spawnCount, 1);
			assert.equal(msg1.stopReason, "toolUse");
			const call = msg1.content.find((b) => b.type === "toolCall");
			assert.ok(call && call.type === "toolCall");

			// Wait longer than the simulated 320ms CLI timeout so the parked child retires itself
			await new Promise((r) => setTimeout(r, 440));

			const learnerAnswer: Message = {
				role: "toolResult",
				toolCallId: call.id,
				toolName: "probe",
				content: [{ type: "text", text: JSON.stringify({ dontKnow: true, thinking: "skip probing" }) }],
				isError: false,
				timestamp: Date.now(),
			};
			const msg2 = await streamFn(
				model,
				normalizeContext({ messages: [sysMsg, userMsg, msg1, learnerAnswer] }),
				{ sessionId: "sess-timeout" },
			).result();
			assert.equal(spawnCount, 2, "stale timed-out agy process must be retired so learner answer replays fresh");
			assert.equal(msg2.stopReason, "stop");
			const text2 = msg2.content.find((b) => b.type === "text");
			assert.equal(text2?.type === "text" ? text2.text : "", "Replay saw learner answer: SKIP_PROBING_OK");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("idle timeout cleanly retires parked process before agy 3m0s deadline and replays on fresh process", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "lh-fake-agy-idle-"));
		const fakeCliPath = path.join(dir, "fake-agy-idle.mjs");
		const prevIdle = agyLiveProcessIdleTimeoutMs.current;
		agyLiveProcessIdleTimeoutMs.current = 80;

		writeFileSync(
			fakeCliPath,
			`
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import * as readline from "node:readline";

const cwd = process.cwd();
const mcpCfg = JSON.parse(fs.readFileSync(path.join(cwd, ".agents", "mcp_config.json"), "utf8"));
const srv = mcpCfg.mcpServers.learnharness;
const mcpProc = spawn(srv.command, srv.args, { cwd, env: { ...process.env, ...(srv.env || {}) }, stdio: ["pipe", "pipe", "inherit"] });
const rpcWaiters = new Map();
let rpcSeq = 1;
readline.createInterface({ input: mcpProc.stdout }).on("line", (line) => {
	if (!line.trim()) return;
	const msg = JSON.parse(line);
	if (msg.id !== undefined && rpcWaiters.has(msg.id)) {
		const resolve = rpcWaiters.get(msg.id);
		rpcWaiters.delete(msg.id);
		resolve(msg.result);
	}
});
function rpc(method, params) {
	const id = rpcSeq++;
	return new Promise((resolve) => {
		rpcWaiters.set(id, resolve);
		mcpProc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
	});
}
function emit(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }

readline.createInterface({ input: process.stdin }).once("line", async (raw) => {
	const content = String(JSON.parse(raw)?.message?.content || "");
	emit({ event: "init", conversation_id: "conv-idle", init: { model: "gemini-4-carbon-high", cwd, agent: "learnharness" } });
	await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-agy", version: "1.0.0" } });
	await rpc("tools/list", {});

	if (content.includes("[tool result probe]")) {
		emit({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "FRESH_REPLAY_OK" } });
		emit({ event: "result", result: { conversation_id: "conv-idle-2", status: "SUCCESS", response: "FRESH_REPLAY_OK" } });
		mcpProc.stdin.end();
		process.exit(0);
	}

	emit({ event: "step_update", step_update: { step_index: 2, state: "ACTIVE", step_type: "tool", tool_name: "call_mcp_tool", tool_info: { name: "call_mcp_tool", parameters: { ServerName: "learnharness", ToolName: "probe", Arguments: { question: "Q?" } } } } });
	await rpc("tools/call", { name: "probe", arguments: { question: "Q?" } });
});
`,
		);

		let spawnCount = 0;
		const streamFn = createAntigravityStreamFunction(
			(_args, options) => {
				spawnCount++;
				return spawn(process.execPath, [fakeCliPath], { cwd: options.cwd, env: options.env, stdio: "pipe" });
			},
			() => "default",
		);
		const probeTool: Tool = { name: "probe", description: "Pose a quiz", parameters: Type.Object({ question: Type.String() }) };
		const model = {
			id: "gemini-4-carbon",
			name: "Gemini 4 Carbon",
			api: "antigravity-cli" as const,
			provider: "antigravity",
			baseUrl: "",
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 65_536,
		};
		const sysMsg: Message = { role: "system", content: "Prober", toolsAdded: [probeTool], timestamp: Date.now() };
		const userMsg: Message = { role: "user", content: "Start", timestamp: Date.now() };

		try {
			const msg1 = await streamFn(model, normalizeContext({ messages: [sysMsg, userMsg] }), { sessionId: "sess-idle" }).result();
			assert.equal(spawnCount, 1);
			const call = msg1.content.find((b) => b.type === "toolCall");
			assert.ok(call && call.type === "toolCall");

			// Wait past the 80ms idle timeout so parked process is cleanly killed
			await new Promise((r) => setTimeout(r, 180));

			const learnerAnswer: Message = {
				role: "toolResult",
				toolCallId: call.id,
				toolName: "probe",
				content: [{ type: "text", text: "my answer" }],
				isError: false,
				timestamp: Date.now(),
			};
			const msg2 = await streamFn(
				model,
				normalizeContext({ messages: [sysMsg, userMsg, msg1, learnerAnswer] }),
				{ sessionId: "sess-idle" },
			).result();
			assert.equal(spawnCount, 2);
			const text2 = msg2.content.find((b) => b.type === "text");
			assert.equal(text2?.type === "text" ? text2.text : "", "FRESH_REPLAY_OK");
		} finally {
			agyLiveProcessIdleTimeoutMs.current = prevIdle;
			rmSync(dir, { recursive: true, force: true });
		}
	});
	test("stages attached images into .lh-images and confines built-in read_file hook strictly to that folder", async () => {
		const messages: Message[] = [
			{
				role: "user",
				content: [
					{ type: "text", text: "Check this page" },
					{ type: "image", data: Buffer.from("fake-png-bytes").toString("base64"), mimeType: "image/png" },
				],
				timestamp: Date.now(),
			},
		];
		const input = toAgyInput(messages);
		const bridge = await createAgyTurnWorkspace({
			systemPrompt: "Vision test",
			tools: [],
			attachedImages: input.attachedImages,
			callbacks: { onCall: () => {}, onError: () => {} },
		});
		try {
			const stagedPath = path.join(bridge.cwd, ".lh-images", "img-1.png");
			assert.equal(existsSync(stagedPath), true, "staged image written to .lh-images/img-1.png");
			const resolvedPrompt = bridge.resolvePromptImages(input.promptText);
			assert.ok(resolvedPrompt.includes(stagedPath), "prompt references real staged image path");

			const guardScript = path.join(bridge.cwd, ".agents", "guard-read-file.mjs");
			const runGuard = (targetPath: string) =>
				JSON.parse(
					spawnSync(process.execPath, [guardScript], {
						input: JSON.stringify({ toolCall: { name: "read_file", args: { Path: targetPath } } }),
						encoding: "utf8",
					}).stdout.trim(),
				) as { decision: string };

			assert.equal(runGuard(stagedPath).decision, "allow", "allows staged image inside .lh-images/");
			assert.equal(runGuard("/etc/hostname").decision, "deny", "denies host paths outside .lh-images/");
			assert.equal(
				runGuard(path.join(bridge.cwd, ".lh-images", "..", ".agents", "hooks.json")).decision,
				"deny",
				"denies parent traversal out of .lh-images/",
			);
		} finally {
			await bridge.close();
		}
	});

	test("offloads bulky historical tool outputs to .lh-context and preserves conversation tail below agy 192KB cliff", async () => {
		const bigDump = "LINE_OF_SCRAPED_BLOG_CONTENT_0123456789\n".repeat(1600); // ~64 KB each
		const makeAssistantToolCall = (id: string, name: string, args: JsonObject): AssistantMessage => ({
			role: "assistant",
			content: [{ type: "toolCall", id, name, arguments: args }],
			api: "antigravity-cli",
			provider: "antigravity",
			model: "gemini-4-neon",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: Date.now(),
		});
		const makeAssistantTextAndQuiz = (text: string, quizId: string, nodeId: string): AssistantMessage => ({
			role: "assistant",
			content: [
				{ type: "text", text },
				{ type: "toolCall", id: quizId, name: "quiz", arguments: { type: "check", nodeId, question: "Check?", options: [{ label: "A", value: "a" }], correctAnswer: "a", explanation: "Why" } },
			],
			api: "antigravity-cli",
			provider: "antigravity",
			model: "gemini-4-neon",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: Date.now(),
		});

		const messages: Message[] = [
			{ role: "system", content: "Teacher prompt", timestamp: Date.now() },
			{ role: "user", content: "GOAL_ANCHOR: Help me read Lilian Weng harness post part by part", timestamp: Date.now() },
			makeAssistantToolCall("c1", "read", { path: "/tmp/post.txt" }),
			{ role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text: bigDump }], isError: false, timestamp: Date.now() },
			makeAssistantToolCall("c2", "bash", { command: "python3 parse.py" }),
			{ role: "toolResult", toolCallId: "c2", toolName: "bash", content: [{ type: "text", text: bigDump }], isError: false, timestamp: Date.now() },
			makeAssistantToolCall("c3", "read", { path: "/tmp/post.md" }),
			{ role: "toolResult", toolCallId: "c3", toolName: "read", content: [{ type: "text", text: bigDump }], isError: false, timestamp: Date.now() },
			makeAssistantToolCall("c4", "probe_done", { assessment: { strands: [{ strand: "RSI", assessment: "PROBE_ASSESSMENT_ANCHOR" }] } }),
			{ role: "toolResult", toolCallId: "c4", toolName: "probe_done", content: [{ type: "text", text: "Assessment recorded" }], isError: false, timestamp: Date.now() },
			makeAssistantToolCall("c5", "plan_init", { mermaid: "graph TD\n  sec-1[Sec 1] --> sec-2[Sec 2]" }),
			{ role: "toolResult", toolCallId: "c5", toolName: "plan_init", content: [{ type: "text", text: "{\"ok\":true}" }], isError: false, timestamp: Date.now() },
			makeAssistantTextAndQuiz("SECTION_1_TEACHING_PROSE", "q1", "sec-1"),
			{ role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [{ type: "text", text: "{\"correct\":true,\"thinking\":\"QUIZ_1_LEARNER_ANSWER\"}" }], isError: false, timestamp: Date.now() },
			makeAssistantTextAndQuiz("SECTION_2_TEACHING_PROSE", "q2", "sec-2"),
			{ role: "toolResult", toolCallId: "q2", toolName: "quiz", content: [{ type: "text", text: "{\"correct\":true,\"thinking\":\"FINAL_QUIZ_2_TAIL_ANSWER_MUST_SURVIVE\"}" }], isError: false, timestamp: Date.now() },
		];

		const input = toAgyInput(messages);
		assert.equal(input.stagedContextFiles.size, 3, "offloaded the 3 historical 64KB read/bash outputs");
		assert.ok(Buffer.byteLength(input.promptText, "utf8") < 40_000, "compacted ~210KB session down under 40KB inline");
		for (const mustHave of [
			"GOAL_ANCHOR",
			"PROBE_ASSESSMENT_ANCHOR",
			"sec-1[Sec 1] --> sec-2[Sec 2]",
			"SECTION_1_TEACHING_PROSE",
			"QUIZ_1_LEARNER_ANSWER",
			"SECTION_2_TEACHING_PROSE",
			"FINAL_QUIZ_2_TAIL_ANSWER_MUST_SURVIVE",
		]) {
			assert.ok(input.promptText.includes(mustHave), `inline prompt preserved ${mustHave}`);
		}

		const bridge = await createAgyTurnWorkspace({
			systemPrompt: "Teacher",
			tools: [],
			attachedImages: input.attachedImages,
			stagedContextFiles: input.stagedContextFiles,
			callbacks: { onCall: () => {}, onError: () => {} },
		});
		try {
			const resolved = bridge.resolvePromptImages(input.promptText);
			assert.ok(!resolved.includes("__LH_STAGED_CONTEXT_"), "all staged context placeholders resolved");
			const stagedFile = path.join(bridge.cwd, ".lh-context", "tool-1-read.txt");
			assert.equal(existsSync(stagedFile), true, "full tool output written to .lh-context/");
			assert.equal(readFileSync(stagedFile, "utf8"), bigDump, "staged file holds byte-identical full output");

			const guardScript = path.join(bridge.cwd, ".agents", "guard-read-file.mjs");
			const decision = JSON.parse(
				spawnSync(process.execPath, [guardScript], {
					input: JSON.stringify({ toolCall: { name: "read_file", args: { Path: stagedFile } } }),
					encoding: "utf8",
				}).stdout.trim(),
			) as { decision: string };
			assert.equal(decision.decision, "allow", "guard allows read_file on .lh-context/ files");
		} finally {
			await bridge.close();
		}

		// Layer 2: Even 350 KB of pure user/assistant prose (zero tool calls) stays <= AGY_MAX_INLINE_PROMPT_BYTES and preserves the tail
		const hugeProseMessages: Message[] = [
			{ role: "user", content: "PURE_PROSE_OPENING_GOAL", timestamp: Date.now() },
		];
		for (let i = 1; i <= 35; i++) {
			hugeProseMessages.push({
				role: "assistant",
				content: [{ type: "text", text: `TURN_${i}_ASSISTANT ` + "prose ".repeat(1800) }],
				api: "antigravity-cli",
				provider: "antigravity",
				model: "gemini-4-neon",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop",
				timestamp: Date.now(),
			});
			hugeProseMessages.push({
				role: "user",
				content: `TURN_${i}_USER_REPLY`,
				timestamp: Date.now(),
			});
		}
		const proseInput = toAgyInput(hugeProseMessages);
		assert.ok(Buffer.byteLength(proseInput.promptText, "utf8") <= AGY_MAX_INLINE_PROMPT_BYTES);
		assert.ok(proseInput.promptText.includes("PURE_PROSE_OPENING_GOAL"), "opening goal pinned at top");
		assert.ok(proseInput.promptText.includes("TURN_35_USER_REPLY"), "latest learner reply preserved at tail");
		assert.equal(proseInput.stagedContextFiles.has("full-transcript"), true, "full transcript staged for read_file lookup");
	});

	test("discards partial text from failed/retried agy agent_response attempts while preserving text across real built-in tool steps", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "lh-fake-agy-retry-"));
		const fakeCliPath = path.join(dir, "fake-agy-retry.mjs");

		writeFileSync(
			fakeCliPath,
			`
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import * as readline from "node:readline";

const cwd = process.cwd();
const mcpCfg = JSON.parse(fs.readFileSync(path.join(cwd, ".agents", "mcp_config.json"), "utf8"));
const srv = mcpCfg.mcpServers.learnharness;
const mcpProc = spawn(srv.command, srv.args, { cwd, env: { ...process.env, ...(srv.env || {}) }, stdio: ["pipe", "pipe", "inherit"] });

const rpcWaiters = new Map();
let rpcSeq = 1;
readline.createInterface({ input: mcpProc.stdout }).on("line", (line) => {
	if (!line.trim()) return;
	const msg = JSON.parse(line);
	if (msg.id !== undefined && rpcWaiters.has(msg.id)) {
		const resolve = rpcWaiters.get(msg.id);
		rpcWaiters.delete(msg.id);
		resolve(msg.result);
	}
});
function rpc(method, params) {
	const id = rpcSeq++;
	return new Promise((resolve) => {
		rpcWaiters.set(id, resolve);
		mcpProc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
	});
}
function emit(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }

readline.createInterface({ input: process.stdin }).once("line", async () => {
	emit({ event: "init", conversation_id: "conv-retry", init: { model: "gemini-4-neon-xhigh", cwd, agent: "learnharness" } });
	await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-agy", version: "1.0.0" } });
	await rpc("tools/list", {});

	// Step 1 -> Step 2 (built-in read_file): Step 1 text MUST be preserved.
	emit({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "Intro kept." } });
	emit({ event: "step_update", step_update: { step_index: 2, state: "DONE", step_type: "tool", tool_name: "read_file", tool_info: { name: "read_file", parameters: { Path: "/tmp/x.png" } } } });

	// Step 17: streams draft prose, then fails with Malformed function call (ERROR + ERROR_MESSAGE).
	emit({ event: "step_update", step_update: { step_index: 17, state: "ACTIVE", step_type: "agent_response", text_delta: "DISCARDED_DRAFT_FROM_FAILED_ATTEMPT" } });
	emit({ event: "step_update", step_update: { step_index: 17, state: "ERROR", step_type: "agent_response", error_message: "Malformed function call" } });
	emit({ event: "step_update", step_update: { step_index: 18, state: "DONE", step_type: "error_message", error_message: "A response attempt was discarded because it contained an improperly formatted function call" } });

	// Step 19: clean retry prose + proper quiz MCP tool call.
	emit({ event: "step_update", step_update: { step_index: 19, state: "ACTIVE", step_type: "agent_response", text_delta: "Clean Section 3 explanation." } });
	emit({ event: "step_update", step_update: { step_index: 19, state: "DONE", step_type: "agent_response", usage: { input_tokens: 100, output_tokens: 45, total_tokens: 145 } } });
	emit({ event: "step_update", step_update: { step_index: 20, state: "ACTIVE", step_type: "tool", tool_name: "call_mcp_tool", tool_info: { name: "call_mcp_tool", parameters: { ServerName: "learnharness", ToolName: "quiz", Arguments: { question: "What closes the loop?" } } } } });
	await rpc("tools/call", { name: "quiz", arguments: { question: "What closes the loop?" } });
	mcpProc.stdin.end();
	process.exit(0);
});
`,
		);

		const streamFn = createAntigravityStreamFunction(
			(_args, options) => spawn(process.execPath, [fakeCliPath], { cwd: options.cwd, env: options.env, stdio: "pipe" }),
			() => "default",
		);
		const quizTool: Tool = {
			name: "quiz",
			description: "Pose a check question",
			parameters: Type.Object({ question: Type.String() }),
		};
		const model = {
			id: "gemini-4-neon",
			name: "Gemini 4 Neon",
			api: "antigravity-cli" as const,
			provider: "antigravity",
			baseUrl: "",
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 65_536,
		};
		const sysMsg: Message = {
			role: "system",
			content: "Tutor prompt",
			toolsAdded: [quizTool],
			timestamp: Date.now(),
		};
		const userMsg: Message = {
			role: "user",
			content: "Teach Section 3",
			timestamp: Date.now(),
		};

		try {
			const stream = streamFn(model, normalizeContext({ messages: [sysMsg, userMsg] }), { reasoning: "xhigh" });
			const msg = await stream.result();
			assert.equal(msg.stopReason, "toolUse");
			const texts = msg.content.filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text").map((b) => b.text);
			assert.deepEqual(texts, ["Intro kept.", "Clean Section 3 explanation."]);
			assert.ok(!texts.join("\n").includes("DISCARDED_DRAFT"), "failed attempt draft must be rolled back on retry");
			const call = msg.content.find((b) => b.type === "toolCall");
			assert.ok(call && call.type === "toolCall");
			assert.equal(call.name, "quiz");
			assert.deepEqual(call.arguments, { question: "What closes the loop?" });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("persists warm agy session across free-text stop turns (timeoutSeconds=86400, 6h window) and resumes via --conversation after idle eviction", async () => {
		assert.equal(AGY_MCP_TIMEOUT_SECONDS, 86_400);
		assert.equal(AGY_LIVE_PROCESS_IDLE_TIMEOUT_MS, 6 * 60 * 60_000);

		const dir = mkdtempSync(path.join(tmpdir(), "lh-fake-agy-persist-"));
		const fakeCliPath = path.join(dir, "fake-agy-persist.mjs");

		writeFileSync(
			fakeCliPath,
			`
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const cwd = process.cwd();
const mcpCfg = JSON.parse(fs.readFileSync(path.join(cwd, ".agents", "mcp_config.json"), "utf8"));
const timeoutSec = mcpCfg.mcpServers.learnharness.timeoutSeconds;
const convIdx = process.argv.indexOf("--conversation");
const resumedConvId = convIdx >= 0 ? process.argv[convIdx + 1] : null;
const convId = resumedConvId || "conv-persist-42";

function emit(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }

let turnNum = 0;
readline.createInterface({ input: process.stdin }).on("line", (raw) => {
	if (!raw.trim()) return;
	turnNum++;
	const ev = JSON.parse(raw);
	const text = String(ev?.message?.content || "");
	if (turnNum === 1) {
		emit({ event: "init", conversation_id: convId, init: { model: "gemini-4-neon-xhigh", cwd, agent: "learnharness" } });
	}
	const reply = \`turn=\${turnNum} resumed=\${resumedConvId || "none"} timeout=\${timeoutSec} msg=\${text}\`;
	emit({ event: "step_update", step_update: { step_index: turnNum * 2, state: "DONE", step_type: "agent_response", text_delta: reply, usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 } } });
	emit({ event: "result", result: { conversation_id: convId, status: "SUCCESS", response: reply } });
});
`,
		);

		let spawnCount = 0;
		const seenArgs: string[][] = [];
		const streamFn = createAntigravityStreamFunction(
			(args, options) => {
				spawnCount++;
				seenArgs.push(args);
				return spawn(process.execPath, [fakeCliPath, ...args], { cwd: options.cwd, env: options.env, stdio: "pipe" });
			},
			() => "default",
		);
		const quizTool: Tool = {
			name: "quiz",
			description: "Pose a check question",
			parameters: Type.Object({ question: Type.String() }),
		};
		const model = {
			id: "gemini-4-neon",
			name: "Gemini 4 Neon",
			api: "antigravity-cli" as const,
			provider: "antigravity",
			baseUrl: "",
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 65_536,
		};
		const sysMsg: Message = {
			role: "system",
			content: "Tutor prompt",
			toolsAdded: [quizTool],
			timestamp: Date.now(),
		};
		const u1: Message = { role: "user", content: "FIRST_MSG", timestamp: Date.now() };

		const prevIdle = agyLiveProcessIdleTimeoutMs.current;
		try {
			// Turn 1: ends with stopReason="stop", parks warm process
			const msg1 = await streamFn(model, normalizeContext({ messages: [sysMsg, u1] }), { sessionId: "persist-sess", reasoning: "xhigh" }).result();
			assert.equal(spawnCount, 1);
			assert.equal(msg1.stopReason, "stop");
			const t1 = msg1.content[0]?.type === "text" ? msg1.content[0].text : "";
			assert.equal(t1, "turn=1 resumed=none timeout=86400 msg=FIRST_MSG");

			// Turn 2: reuses the SAME warm agy process via stdin (spawnCount stays 1!) and sends ONLY incremental message
			agyLiveProcessIdleTimeoutMs.current = 60;
			const u2: Message = { role: "user", content: "SECOND_MSG", timestamp: Date.now() };
			const msg2 = await streamFn(
				model,
				normalizeContext({ messages: [sysMsg, u1, msg1, u2] }),
				{ sessionId: "persist-sess", reasoning: "xhigh" },
			).result();
			assert.equal(spawnCount, 1, "should reuse warm agy process across free-text stop turns");
			const t2 = msg2.content[0]?.type === "text" ? msg2.content[0].text : "";
			assert.equal(t2, "turn=2 resumed=none timeout=86400 msg=SECOND_MSG");

			// Wait for the 60ms test idle eviction to retire the warm process, then verify Turn 3 resumes via --conversation!
			await new Promise((r) => setTimeout(r, 110));
			const u3: Message = { role: "user", content: "THIRD_MSG", timestamp: Date.now() };
			const msg3 = await streamFn(
				model,
				normalizeContext({ messages: [sysMsg, u1, msg1, u2, msg2, u3] }),
				{ sessionId: "persist-sess", reasoning: "xhigh" },
			).result();
			assert.equal(spawnCount, 2, "should spawn once evicted and pass --conversation");
			assert.ok(seenArgs[1]?.includes("--conversation") && seenArgs[1]?.includes("conv-persist-42"));
			const t3 = msg3.content[0]?.type === "text" ? msg3.content[0].text : "";
			assert.equal(t3, "turn=1 resumed=conv-persist-42 timeout=86400 msg=THIRD_MSG");
		} finally {
			agyLiveProcessIdleTimeoutMs.current = prevIdle;
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("auto-continues seamlessly when a Teacher turn prematurely stops right after a [!SOURCE] excerpt without calling a question tool", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "lh-fake-agy-autocont-"));
		const fakeCliPath = path.join(dir, "fake-agy-autocont.mjs");

		writeFileSync(
			fakeCliPath,
			`
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import * as readline from "node:readline";

const cwd = process.cwd();
const mcpCfg = JSON.parse(fs.readFileSync(path.join(cwd, ".agents", "mcp_config.json"), "utf8"));
const srv = mcpCfg.mcpServers.learnharness;
const mcpProc = spawn(srv.command, srv.args, { cwd, env: { ...process.env, ...(srv.env || {}) }, stdio: ["pipe", "pipe", "inherit"] });

let rpcSeq = 1;
function sendRpc(method, params) {
	const id = rpcSeq++;
	mcpProc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
	return id;
}
function emit(obj) {
	process.stdout.write(JSON.stringify(obj) + "\\n");
}

sendRpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-agy", version: "1.0" } });

let stdinTurns = 0;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
	if (!line.trim()) return;
	const parsed = JSON.parse(line);
	if (parsed.event !== "user") return;
	stdinTurns++;
	if (stdinTurns === 1) {
		emit({ event: "init", conversation_id: "conv-autocont-1", init: { model: "gemini-4-carbon-high", cwd, agent: "learnharness" } });
		const sourceQuote = "Jumping ahead to Context Engineering.\\n\\n> [!SOURCE] Lil'Log — Context Engineering\\n> $$\\\\text{Inner: } c_s^* = \\\\arg\\\\max_{c_s} J_{\\\\text{train}}(c_s; s)$$";
		emit({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", text_delta: sourceQuote, usage: { input_tokens: 100, output_tokens: 45, total_tokens: 145 } } });
		// Premature STOP right after [!SOURCE] with zero tool calls!
		emit({ event: "result", result: { conversation_id: "conv-autocont-1", status: "SUCCESS", response: sourceQuote } });
	} else if (stdinTurns === 2) {
		// Runtime continuation nudge received on the SAME warm agy process: emit breakdown + quiz MCP tool call!
		const breakdown = "### Breakdown\\nHere $c_s^*$ optimizes training utility while $s^*$ optimizes validation utility.";
		emit({ event: "step_update", step_update: { step_index: 3, state: "DONE", step_type: "agent_response", text_delta: breakdown, usage: { input_tokens: 150, output_tokens: 35, total_tokens: 185 } } });
		emit({ event: "step_update", step_update: { step_index: 4, state: "ACTIVE", step_type: "tool", tool_name: "call_mcp_tool", mcp_server: "learnharness" } });
		sendRpc("tools/call", {
			name: "quiz",
			arguments: {
				type: "check",
				nodeId: "mce-bilevel",
				question: "Which loop optimizes over skill space S?",
			},
		});
	}
});
`,
		);

		let spawnCount = 0;
		const streamFn = createAntigravityStreamFunction(
			(args, options) => {
				spawnCount++;
				return spawn(process.execPath, [fakeCliPath, ...args], { cwd: options.cwd, env: options.env, stdio: "pipe" });
			},
			() => "default",
		);
		const planTool: Tool = {
			name: "plan_init",
			description: "Initialize plan",
			parameters: Type.Object({ mermaid: Type.String() }),
		};
		const quizTool: Tool = {
			name: "quiz",
			description: "Pose a check question",
			parameters: Type.Object({ type: Type.String(), nodeId: Type.String(), question: Type.String() }),
		};
		const model = {
			id: "gemini-4-carbon",
			name: "Gemini 4 Carbon",
			api: "antigravity-cli" as const,
			provider: "antigravity",
			baseUrl: "",
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 65_536,
		};
		const sysMsg: Message = {
			role: "system",
			content: "Teacher prompt",
			toolsAdded: [planTool, quizTool],
			timestamp: Date.now(),
		};
		const userMsg: Message = {
			role: "user",
			content: "Jump to Context Engineering math",
			timestamp: Date.now(),
		};

		try {
			// Also unit-verify eligibility boundaries (plan presentation without [!SOURCE] or background job turns do NOT auto-continue)
			const initialPlanCtx = normalizeContext({ messages: [sysMsg, userMsg] });
			const initialElig = computeTeachingContinuationEligibility(initialPlanCtx.messages);
			assert.equal(initialElig.isTeacherWithQuestions, true);
			assert.equal(initialElig.priorPlanExists, false);
			assert.equal(isIncompleteTeachingStop("Here is our plan — ready to begin?", initialElig), false);
			assert.equal(isIncompleteTeachingStop("Intro\n\n> [!SOURCE] Section 1\n> Raw quote", initialElig), true);

			// Full stream test: premature [!SOURCE] stop seamlessly continues into breakdown + quiz toolUse in ONE AssistantMessage!
			const finalMsg = await streamFn(model, initialPlanCtx, { sessionId: "autocont-sess", reasoning: "high" }).result();
			assert.equal(spawnCount, 1, "must continue inside the exact same warm agy child without respawning");
			assert.equal(finalMsg.stopReason, "toolUse");
			const combinedText = finalMsg.content
				.flatMap((b) => (b.type === "text" ? [b.text] : []))
				.join("");
			assert.ok(combinedText.includes("> [!SOURCE] Lil'Log — Context Engineering"), "preserves initial [!SOURCE] block");
			assert.ok(combinedText.includes("### Breakdown"), "appends continuation breakdown seamlessly");
			const quizCall = finalMsg.content.find((b) => b.type === "toolCall");
			assert.ok(quizCall && quizCall.type === "toolCall");
			assert.equal(quizCall.name, "quiz");
			assert.equal((quizCall.arguments as { nodeId?: string }).nodeId, "mce-bilevel");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("reuses the same warm agy process when a parked tool call (e.g. pdf_render) is followed by toolResult + trailing image user message", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "lh-fake-agy-pdf-render-"));
		const fakeCliPath = path.join(dir, "fake-agy-pdf-render.mjs");

		writeFileSync(
			fakeCliPath,
			`
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import * as readline from "node:readline";

const cwd = process.cwd();
const mcpCfg = JSON.parse(fs.readFileSync(path.join(cwd, ".agents", "mcp_config.json"), "utf8"));
const srv = mcpCfg.mcpServers.learnharness;
const mcpProc = spawn(srv.command, srv.args, { cwd, env: { ...process.env, ...(srv.env || {}) }, stdio: ["pipe", "pipe", "inherit"] });

let rpcSeq = 1;
let renderCallRpcId = null;
function sendRpc(method, params) {
	const id = rpcSeq++;
	mcpProc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
	return id;
}
function emit(obj) {
	process.stdout.write(JSON.stringify(obj) + "\\n");
}

sendRpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-agy", version: "1.0" } });

readline.createInterface({ input: mcpProc.stdout }).on("line", (line) => {
	if (!line.trim()) return;
	const msg = JSON.parse(line);
	if (msg.id === renderCallRpcId && msg.result) {
		const combined = (msg.result.content || []).map((c) => c.text || "").join("\\n");
		const match = combined.match(/"Path":"([^"]+)"/);
		const exists = match ? fs.existsSync(match[1]) : false;
		const finalBrief = "Brief from warm process: stagedImageExists=" + exists + " hasHeader=" + combined.includes("The rendered page(s)");
		emit({ event: "step_update", step_update: { step_index: 3, state: "DONE", step_type: "agent_response", text_delta: finalBrief, usage: { input_tokens: 180, output_tokens: 25, total_tokens: 205 } } });
		emit({ event: "result", result: { conversation_id: "conv-pdf-warm-1", status: "SUCCESS", response: finalBrief } });
	}
});

readline.createInterface({ input: process.stdin }).on("line", (line) => {
	if (!line.trim()) return;
	const parsed = JSON.parse(line);
	if (parsed.event !== "user") return;
	emit({ event: "init", conversation_id: "conv-pdf-warm-1", init: { model: "gemini-4-neon-high", cwd, agent: "learnharness" } });
	emit({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "call_mcp_tool", tool_info: { parameters: { ServerName: "learnharness", ToolName: "pdf_render", Arguments: { pages: "43-44" } } } } });
	renderCallRpcId = sendRpc("tools/call", { name: "pdf_render", arguments: { pages: "43-44" } });
});
`,
		);

		let spawnCount = 0;
		const streamFn = createAntigravityStreamFunction(
			(args, options) => {
				spawnCount++;
				return spawn(process.execPath, [fakeCliPath, ...args], { cwd: options.cwd, env: options.env, stdio: "pipe" });
			},
			() => "default",
		);
		const renderTool: Tool = {
			name: "pdf_render",
			description: "Render PDF pages",
			parameters: Type.Object({ pages: Type.String() }),
		};
		const model = {
			id: "gemini-4-neon",
			name: "Gemini 4 Neon",
			api: "antigravity-cli" as const,
			provider: "antigravity",
			baseUrl: "",
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 65_536,
		};
		const pngBase64 = Buffer.from([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
			0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
			0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
			0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
			0x42, 0x60, 0x82,
		]).toString("base64");

		try {
			const sysMsg: Message = {
				role: "system",
				content: "PDF reader specialist",
				toolsAdded: [renderTool],
				timestamp: Date.now(),
			};
			const userMsg: Message = {
				role: "user",
				content: "Read pages 43-44",
				timestamp: Date.now(),
			};
			const turn1 = await streamFn(
				model,
				normalizeContext({ messages: [sysMsg, userMsg] }),
				{ sessionId: "pdf-warm-sess", reasoning: "high" },
			).result();
			assert.equal(spawnCount, 1);
			assert.equal(turn1.stopReason, "toolUse");
			const call = turn1.content.find((b) => b.type === "toolCall");
			assert.ok(call && call.type === "toolCall");

			const toolRes: Message = {
				role: "toolResult",
				toolCallId: call.id,
				toolName: "pdf_render",
				content: [{ type: "text", text: "Rendered 2 page(s) at 150 DPI." }],
				isError: false,
				timestamp: Date.now(),
			};
			const trailingImageUser: Message = {
				role: "user",
				content: [
					{ type: "text", text: "The rendered page(s), in order (p43, p44):" },
					{ type: "image", data: pngBase64, mimeType: "image/png" },
				],
				timestamp: Date.now(),
			};
			const turn2 = await streamFn(
				model,
				normalizeContext({ messages: [sysMsg, userMsg, turn1, toolRes, trailingImageUser] }),
				{ sessionId: "pdf-warm-sess", reasoning: "high" },
			).result();
			assert.equal(spawnCount, 1, "must reuse the parked agy process instead of cold-restarting on pdf_render images");
			assert.equal(turn2.stopReason, "stop");
			const textOut = turn2.content.find((b) => b.type === "text");
			assert.equal(textOut?.type === "text" ? textOut.text : "", "Brief from warm process: stagedImageExists=true hasHeader=true");
		} finally {
			retireAllLiveAgyProcesses();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("retires parked process and ignores saved conversation when underlying my-agy default profile changes externally", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "lh-fake-agy-profile-switch-"));
		const fakeCliPath = path.join(dir, "fake-agy-switch.mjs");
		const cfgDir = path.join(dir, "my-agy-cfg");
		writeFileSync(
			fakeCliPath,
			`
import * as readline from "node:readline";
const args = process.argv.slice(2);
const convIdx = args.indexOf("--conversation");
const resumedId = convIdx >= 0 ? args[convIdx + 1] : "";
const profileTag = process.env.FAKE_ACTIVE_PROFILE || "unknown";
function emit(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
readline.createInterface({ input: process.stdin }).on("line", (line) => {
	if (!line.trim()) return;
	const parsed = JSON.parse(line);
	if (parsed.event !== "user") return;
	const reply = "profile=" + profileTag + " resumed=" + (resumedId || "none");
	emit({ event: "init", conversation_id: "conv-" + profileTag, init: { model: "gemini-4-neon-xhigh" } });
	emit({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", text_delta: reply } });
	emit({ event: "result", result: { conversation_id: "conv-" + profileTag, status: "SUCCESS", response: reply } });
});
`,
		);

		let activeDefault = "008";
		let spawnCount = 0;
		const spawnedArgs: string[][] = [];
		const streamFn = createAntigravityStreamFunction(
			(args, options) => {
				spawnCount++;
				spawnedArgs.push(args);
				return spawn(process.execPath, [fakeCliPath, ...args], {
					cwd: options.cwd,
					env: { ...options.env, FAKE_ACTIVE_PROFILE: activeDefault },
					stdio: "pipe",
				});
			},
			() => "default",
			(p) => (p === "default" ? activeDefault : p),
		);
		const model = {
			id: "gemini-4-neon",
			name: "Gemini 4 Neon",
			api: "antigravity-cli" as const,
			provider: "antigravity",
			baseUrl: "",
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 65_536,
		};

		try {
			// Verify helper reads MY_AGY_CONFIG/default cleanly
			const { mkdirSync } = await import("node:fs");
			mkdirSync(cfgDir, { recursive: true });
			writeFileSync(path.join(cfgDir, "default"), "008\n", "utf8");
			assert.equal(readMyAgyDefaultProfile(dir, { MY_AGY_CONFIG: cfgDir }), "008");
			assert.equal(
				resolveEffectiveAntigravityProfile("default", {
					homeDir: dir,
					env: { MY_AGY_CONFIG: cfgDir },
					findMyAgy: () => "/usr/local/bin/my-agy",
				}),
				"008",
			);
			writeFileSync(path.join(cfgDir, "default"), "clean\n", "utf8");
			assert.equal(
				resolveEffectiveAntigravityProfile("default", {
					homeDir: dir,
					env: { MY_AGY_CONFIG: cfgDir },
					findMyAgy: () => "/usr/local/bin/my-agy",
				}),
				"clean",
			);

			const sysMsg: Message = { role: "system", content: "Helper", timestamp: Date.now() };
			const u1: Message = { role: "user", content: "Turn 1", timestamp: Date.now() };
			const a1 = await streamFn(model, normalizeContext({ messages: [sysMsg, u1] }), {
				sessionId: "profile-switch-sess",
				reasoning: "xhigh",
			}).result();
			assert.equal(spawnCount, 1);
			assert.equal(a1.stopReason, "stop");
			assert.equal(a1.content[0]?.type === "text" ? a1.content[0].text : "", "profile=008 resumed=none");

			// Simulate external `my-agy use clean` while Turn 1's 008 process is parked!
			activeDefault = "clean";
			const u2: Message = { role: "user", content: "Turn 2", timestamp: Date.now() };
			const a2 = await streamFn(model, normalizeContext({ messages: [sysMsg, u1, a1, u2] }), {
				sessionId: "profile-switch-sess",
				reasoning: "xhigh",
			}).result();
			assert.equal(spawnCount, 2, "must spawn fresh process instead of reusing 008 parked child");
			assert.equal(
				spawnedArgs[1]!.includes("--conversation"),
				false,
				"must NOT pass old 008 conversation ID to new clean profile",
			);
			assert.equal(a2.stopReason, "stop");
			assert.equal(a2.content[0]?.type === "text" ? a2.content[0].text : "", "profile=clean resumed=none");
		} finally {
			retireAllLiveAgyProcesses();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("recovers transparently when a parked agy process fails pre-output with unknown model key MODEL_PLACEHOLDER_M535", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "lh-fake-agy-m535-"));
		const fakeCliPath = path.join(dir, "fake-agy-m535.mjs");

		writeFileSync(
			fakeCliPath,
			`
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import * as readline from "node:readline";

const cwd = process.cwd();
const spawnNum = Number(process.env.FAKE_SPAWN_NUM || "1");
const mcpCfg = JSON.parse(fs.readFileSync(path.join(cwd, ".agents", "mcp_config.json"), "utf8"));
const srv = mcpCfg.mcpServers.learnharness;
const mcpProc = spawn(srv.command, srv.args, { cwd, env: { ...process.env, ...(srv.env || {}) }, stdio: ["pipe", "pipe", "inherit"] });

let rpcSeq = 1;
let askRpcId = null;
function sendRpc(method, params) {
	const id = rpcSeq++;
	mcpProc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
	return id;
}
function emit(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }

sendRpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-agy", version: "1.0" } });

readline.createInterface({ input: mcpProc.stdout }).on("line", (line) => {
	if (!line.trim()) return;
	const msg = JSON.parse(line);
	if (msg.id === askRpcId && msg.result) {
		// Spawn 1 simulates the stale parked process losing MODEL_PLACEHOLDER_M535 after hours idle
		emit({
			event: "result",
			result: {
				conversation_id: "conv-stale-008",
				status: "ERROR",
				error: "agent executor error: generating and executing: unknown model key MODEL_PLACEHOLDER_M535: model not found",
			},
		});
		setTimeout(() => process.exit(1), 10);
	}
});

readline.createInterface({ input: process.stdin }).on("line", (line) => {
	if (!line.trim()) return;
	const parsed = JSON.parse(line);
	if (parsed.event !== "user") return;
	if (spawnNum === 1) {
		emit({ event: "init", conversation_id: "conv-stale-008", init: { model: "gemini-4-neon-xhigh" } });
		emit({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "call_mcp_tool", tool_info: { parameters: { ServerName: "learnharness", ToolName: "ask_user_question", Arguments: { question: "Mode?" } } } } });
		askRpcId = sendRpc("tools/call", { name: "ask_user_question", arguments: { question: "Mode?" } });
	} else {
		const text = "Recovered cleanly on fresh process (spawn " + spawnNum + ")";
		emit({ event: "init", conversation_id: "conv-fresh-clean", init: { model: "gemini-4-neon-xhigh" } });
		emit({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", text_delta: text } });
		emit({ event: "result", result: { conversation_id: "conv-fresh-clean", status: "SUCCESS", response: text } });
	}
});
`,
		);

		let spawnCount = 0;
		const streamFn = createAntigravityStreamFunction(
			(args, options) => {
				spawnCount++;
				return spawn(process.execPath, [fakeCliPath, ...args], {
					cwd: options.cwd,
					env: { ...options.env, FAKE_SPAWN_NUM: String(spawnCount) },
					stdio: "pipe",
				});
			},
			() => "default",
			() => "clean",
		);
		const askTool: Tool = {
			name: "ask_user_question",
			description: "Ask user",
			parameters: Type.Object({ question: Type.String() }),
		};
		const model = {
			id: "gemini-4-neon",
			name: "Gemini 4 Neon",
			api: "antigravity-cli" as const,
			provider: "antigravity",
			baseUrl: "",
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 65_536,
		};

		try {
			const sysMsg: Message = { role: "system", content: "Tutor", toolsAdded: [askTool], timestamp: Date.now() };
			const u1: Message = { role: "user", content: "Teach me inference engineering", timestamp: Date.now() };
			const t1 = await streamFn(model, normalizeContext({ messages: [sysMsg, u1] }), {
				sessionId: "m535-recover-sess",
				reasoning: "xhigh",
			}).result();
			assert.equal(spawnCount, 1);
			assert.equal(t1.stopReason, "toolUse");
			const call = t1.content.find((b) => b.type === "toolCall");
			assert.ok(call && call.type === "toolCall");

			const tr: Message = {
				role: "toolResult",
				toolCallId: call.id,
				toolName: "ask_user_question",
				content: [{ type: "text", text: "Read offline then probe" }],
				isError: false,
				timestamp: Date.now(),
			};
			const t2 = await streamFn(model, normalizeContext({ messages: [sysMsg, u1, t1, tr] }), {
				sessionId: "m535-recover-sess",
				reasoning: "xhigh",
			}).result();
			assert.equal(spawnCount, 2, "must automatically replay once on a fresh process after M535 stale error");
			assert.equal(t2.stopReason, "stop");
			assert.equal(
				t2.content[0]?.type === "text" ? t2.content[0].text : "",
				"Recovered cleanly on fresh process (spawn 2)",
			);
		} finally {
			retireAllLiveAgyProcesses();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("coalesces multiple parallel probe tool calls in one AssistantMessage and resumes warm process when all answers arrive together", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "lh-fake-agy-multiprobe-"));
		const fakeCliPath = path.join(dir, "fake-agy-multiprobe.mjs");

		writeFileSync(
			fakeCliPath,
			`
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import * as readline from "node:readline";

const cwd = process.cwd();
const mcpCfg = JSON.parse(fs.readFileSync(path.join(cwd, ".agents", "mcp_config.json"), "utf8"));
const srv = mcpCfg.mcpServers.learnharness;
const mcpProc = spawn(srv.command, srv.args, { cwd, env: { ...process.env, ...(srv.env || {}) }, stdio: ["pipe", "pipe", "inherit"] });

const rpcWaiters = new Map();
let rpcSeq = 1;
readline.createInterface({ input: mcpProc.stdout }).on("line", (line) => {
	if (!line.trim()) return;
	const msg = JSON.parse(line);
	if (msg.id !== undefined && rpcWaiters.has(msg.id)) {
		const resolve = rpcWaiters.get(msg.id);
		rpcWaiters.delete(msg.id);
		resolve(msg.result);
	}
});
function rpc(method, params) {
	const id = rpcSeq++;
	return new Promise((resolve) => {
		rpcWaiters.set(id, resolve);
		mcpProc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
	});
}
function emit(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }

readline.createInterface({ input: process.stdin }).once("line", async () => {
	emit({ event: "init", conversation_id: "conv-multiprobe", init: { model: "gemini-4-neon-high" } });
	await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-agy", version: "1.0" } });
	emit({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "Two quick baseline checks:" } });
	emit({ event: "step_update", step_update: { step_index: 2, state: "ACTIVE", step_type: "tool", tool_name: "call_mcp_tool", tool_info: { parameters: { ServerName: "learnharness", ToolName: "probe", Arguments: { question: "Q1?" } } } } });
	emit({ event: "step_update", step_update: { step_index: 3, state: "ACTIVE", step_type: "tool", tool_name: "call_mcp_tool", tool_info: { parameters: { ServerName: "learnharness", ToolName: "probe", Arguments: { question: "Q2?" } } } } });

	// Fire both MCP calls concurrently, exactly like Gemini parallel function calling
	const [r1, r2] = await Promise.all([
		rpc("tools/call", { name: "probe", arguments: { question: "Q1?" } }),
		rpc("tools/call", { name: "probe", arguments: { question: "Q2?" } }),
	]);
	const t1 = (r1.content || []).map((c) => c.text || "").join("");
	const t2 = (r2.content || []).map((c) => c.text || "").join("");
	const summary = "Batch answers: " + t1 + " | " + t2;
	emit({ event: "step_update", step_update: { step_index: 4, state: "DONE", step_type: "agent_response", text_delta: summary } });
	emit({ event: "result", result: { conversation_id: "conv-multiprobe", status: "SUCCESS", response: summary } });
	mcpProc.stdin.end();
	process.exit(0);
});
`,
		);

		let spawnCount = 0;
		const streamFn = createAntigravityStreamFunction(
			(args, options) => {
				spawnCount++;
				return spawn(process.execPath, [fakeCliPath, ...args], { cwd: options.cwd, env: options.env, stdio: "pipe" });
			},
			() => "default",
		);
		const probeTool: Tool = {
			name: "probe",
			description: "Diagnostic probe",
			parameters: Type.Object({ question: Type.String() }),
		};
		const model = {
			id: "gemini-4-neon",
			name: "Gemini 4 Neon",
			api: "antigravity-cli" as const,
			provider: "antigravity",
			baseUrl: "",
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 65_536,
		};

		try {
			const sysMsg: Message = { role: "system", content: "Prober", toolsAdded: [probeTool], timestamp: 1 };
			const u1: Message = { role: "user", content: "Teach me roofline", timestamp: 2 };
			const msg1 = await streamFn(model, normalizeContext({ messages: [sysMsg, u1] }), {
				sessionId: "multiprobe-sess",
				reasoning: "high",
			}).result();
			assert.equal(spawnCount, 1);
			assert.equal(msg1.stopReason, "toolUse");
			const calls = msg1.content.filter((b): b is Extract<typeof b, { type: "toolCall" }> => b.type === "toolCall");
			assert.equal(calls.length, 2, "both parallel probe calls must coalesce into one AssistantMessage");
			assert.deepEqual(
				calls.map((c) => c.arguments),
				[{ question: "Q1?" }, { question: "Q2?" }],
			);

			const tr1: Message = {
				role: "toolResult",
				toolCallId: calls[0]!.id,
				toolName: "probe",
				content: [{ type: "text", text: "ans1=correct" }],
				isError: false,
				timestamp: 3,
			};
			const tr2: Message = {
				role: "toolResult",
				toolCallId: calls[1]!.id,
				toolName: "probe",
				content: [{ type: "text", text: "ans2=idk" }],
				isError: false,
				timestamp: 4,
			};
			const msg2 = await streamFn(model, normalizeContext({ messages: [sysMsg, u1, msg1, tr1, tr2] }), {
				sessionId: "multiprobe-sess",
				reasoning: "high",
			}).result();
			assert.equal(spawnCount, 1, "must reuse warm agy process across multi-question batch");
			assert.equal(msg2.stopReason, "stop");
			assert.equal(
				msg2.content[0]?.type === "text" ? msg2.content[0].text : "",
				"Batch answers: ans1=correct | ans2=idk",
			);
		} finally {
			retireAllLiveAgyProcesses();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("Antigravity CLI catalog & settings integration", () => {
	test("ANTIGRAVITY_DEFAULT_SLOTS pins Strong & Vision to gemini-4-neon (high) and Cheap to gemini-4-carbon (high)", () => {
		assert.deepEqual(ANTIGRAVITY_DEFAULT_SLOTS, {
			strong: {
				model: { provider: ANTIGRAVITY_CLI_PROVIDER, id: ANTIGRAVITY_STRONG_MODEL },
				thinkingLevel: ANTIGRAVITY_DEFAULT_LEVEL,
			},
			cheap: {
				model: { provider: ANTIGRAVITY_CLI_PROVIDER, id: ANTIGRAVITY_CHEAP_MODEL },
				thinkingLevel: ANTIGRAVITY_DEFAULT_LEVEL,
			},
			vision: {
				model: { provider: ANTIGRAVITY_CLI_PROVIDER, id: ANTIGRAVITY_VISION_MODEL },
				thinkingLevel: ANTIGRAVITY_DEFAULT_LEVEL,
			},
		});
		assert.equal(isChatGPTPlan("antigravity:gemini-4-neon"), true);
	});

	test("enabled Antigravity CLI federates models, validates default slots, and defaults thinkingLevel to high", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "lh-antigravity-test-"));
		const prevDataDir = process.env.LH_DATA_DIR;
		const hadSettings = existsSync(SETTINGS_FILE);
		const prevSettings = hadSettings ? readFileSync(SETTINGS_FILE, "utf-8") : null;
		const prevOverride = agyBinaryOverride.current;
		process.env.LH_DATA_DIR = dir;
		agyBinaryOverride.current = () => "/usr/local/bin/agy";
		try {
			// Isolated test dir with no config defaults to disconnected
			assert.equal(antigravityConnected(), false);

			setAntigravityEnabled(true);
			assert.equal(antigravityConnected(), true);

			const applied = applyAntigravityDefaultSlots();
			const verdict = validateModelsSettings(applied);
			assert.deepEqual(verdict, { ok: true });

			const catalog = modelCatalog();
			const providerRow = catalog.providers.find((p) => p.id === "antigravity");
			assert.ok(providerRow?.keyPresent, "antigravity provider should report keyPresent when CLI is enabled");

			const neon = catalog.models.find((m) => m.provider === "antigravity" && m.id === "gemini-4-neon");
			assert.ok(neon, "gemini-4-neon should be present in federated model catalog");
			assert.deepEqual(neon.input, ["text", "image"]);
			assert.deepEqual(neon.supportedLevels, ["low", "medium", "high", "xhigh"]);

			const carbon = catalog.models.find((m) => m.provider === "antigravity" && m.id === "gemini-4-carbon");
			assert.ok(carbon, "gemini-4-carbon should be present in federated model catalog");
			assert.ok(antigravityModel("gemini-4-neon-high"), "explicit effort-suffixed slug resolves cleanly");

			const engine = piEngineForSpec({ provider: "antigravity", id: "gemini-4-neon" });
			assert.equal(engine.level, "high");

			setAntigravityEnabled(false);
			assert.equal(antigravityConnected(), false);

			// selectAntigravityProfile persists profile + resolvedProfile and clears stale quota/models
			selectAntigravityProfile("clean");
			const saved = JSON.parse(readFileSync(path.join(dir, "antigravity-cli.json"), "utf8")) as {
				profile: string;
				resolvedProfile?: string;
				enabled: boolean;
			};
			assert.equal(saved.enabled, true);
			assert.equal(saved.profile, "clean");
			assert.equal(saved.resolvedProfile, "clean");
		} finally {
			agyBinaryOverride.current = prevOverride;
			if (prevSettings !== null) writeFileSync(SETTINGS_FILE, prevSettings, "utf-8");
			else rmSync(SETTINGS_FILE, { force: true });
			if (prevDataDir === undefined) delete process.env.LH_DATA_DIR;
			else process.env.LH_DATA_DIR = prevDataDir;
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("recovers transparently without ENOENT when a parked agy workspace is deleted externally before an image toolResult (view_pdf_images)", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "lh-fake-agy-enoent-"));
		const fakeCliPath = path.join(dir, "fake-agy-enoent.mjs");

		writeFileSync(
			fakeCliPath,
			`
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import * as readline from "node:readline";

const cwd = process.cwd();
const mcpCfgPath = path.join(cwd, ".agents", "mcp_config.json");
const mcpProc = fs.existsSync(mcpCfgPath)
	? (() => {
			const srv = JSON.parse(fs.readFileSync(mcpCfgPath, "utf8")).mcpServers.learnharness;
			const p = spawn(srv.command, srv.args, { cwd, env: { ...process.env, ...(srv.env || {}) }, stdio: ["pipe", "pipe", "inherit"] });
			p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-agy", version: "1.0" } } }) + "\\n");
			return p;
	  })()
	: null;

function emit(obj) {
	process.stdout.write(JSON.stringify(obj) + "\\n");
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
	if (!line.trim()) return;
	const parsed = JSON.parse(line);
	if (parsed.event !== "user") return;
	const prompt = String(parsed.message?.content || "");
	emit({ event: "init", conversation_id: "conv-enoent-1", init: { model: "gemini-4-neon-xhigh", cwd, agent: "learnharness" } });
	if (!prompt.includes("Rendered 2 full page(s)")) {
		emit({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "call_mcp_tool", mcp_server: "learnharness" } });
		mcpProc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "view_pdf_images", arguments: { path: "/tmp/book.pdf", pages: [66, 67] } } }) + "\\n");
	} else {
		const reply = "RECOVERED_AFTER_WORKSPACE_WIPED";
		emit({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", text_delta: reply, usage: { input_tokens: 80, output_tokens: 20, total_tokens: 100 } } });
		emit({ event: "result", result: { conversation_id: "conv-enoent-2", status: "SUCCESS", response: reply } });
	}
});
`,
		);

		const spawnedCwds: string[] = [];
		const streamFn = createAntigravityStreamFunction(
			(args, options) => {
				spawnedCwds.push(options.cwd);
				return spawn(process.execPath, [fakeCliPath, ...args], { cwd: options.cwd, env: options.env, stdio: "pipe" });
			},
			() => "default",
		);
		const viewTool: Tool = {
			name: "view_pdf_images",
			description: "View PDF pages as images",
			parameters: Type.Object({ path: Type.String(), pages: Type.Array(Type.Number()) }),
		};
		const model = {
			id: "gemini-4-neon",
			name: "Gemini 4 Neon",
			api: "antigravity-cli" as const,
			provider: "antigravity",
			baseUrl: "",
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 65_536,
		};
		const sysMsg: Message = { role: "system", content: "Teacher", toolsAdded: [viewTool], timestamp: Date.now() };
		const u1: Message = { role: "user", content: "Continue Chapter 2", timestamp: Date.now() };

		try {
			const step1 = await streamFn(
				model,
				normalizeContext({ messages: [sysMsg, u1] }),
				{ sessionId: "enoent-sess", reasoning: "xhigh" },
			).result();
			assert.equal(step1.stopReason, "toolUse");
			assert.equal(spawnedCwds.length, 1);
			const firstCwd = spawnedCwds[0]!;
			assert.ok(firstCwd.includes(path.join("data", ".agy")), `workspace placed in persistent data/.agy (got ${firstCwd})`);

			const toolCall = step1.content.find((b) => b.type === "toolCall");
			assert.ok(toolCall && toolCall.type === "toolCall");

			// Simulate external disk cleanup deleting the entire parked agy workspace mid-session!
			rmSync(firstCwd, { recursive: true, force: true });

			const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
			const toolRes: Message = {
				role: "toolResult",
				toolCallId: toolCall.id,
				toolName: "view_pdf_images",
				content: [
					{ type: "text", text: "PDF document (370 pages total). Rendered 2 full page(s) in order: p. 66, p. 67." },
					{ type: "image", data: png1x1, mimeType: "image/png" },
					{ type: "image", data: png1x1, mimeType: "image/png" },
				],
				isError: false,
				timestamp: Date.now(),
			};

			const step2 = await streamFn(
				model,
				normalizeContext({ messages: [sysMsg, u1, step1, toolRes] }),
				{ sessionId: "enoent-sess", reasoning: "xhigh" },
			).result();
			assert.equal(step2.stopReason, "stop", `expected clean recovery without ENOENT, got error: ${step2.errorMessage}`);
			assert.equal(spawnedCwds.length, 2, "retired unhealthy workspace and spawned a fresh agy workspace");
			const text2 = step2.content.find((b) => b.type === "text");
			assert.equal(text2?.type === "text" ? text2.text : "", "RECOVERED_AFTER_WORKSPACE_WIPED");
		} finally {
			retireAllLiveAgyProcesses();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
