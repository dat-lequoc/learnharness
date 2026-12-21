import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type ImageContent,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type StreamFunction,
	type TextContent,
	type ToolCall,
	type ToolResultMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { configurationForReuse, conversationForReuse } from "../claude-code/reuse-context.ts";
import { offerWorkerContinuation } from "../worker-request-admission.ts";
import { buildAgyEnv, cleanCliOutput, resolveAgyInvocation, resolveEffectiveAntigravityProfile } from "./cli-binary.ts";
import { getSelectedAntigravityProfile, resolveAgyModelFlags } from "./cli-catalog.ts";
import { parseAgyStreamLine, type AgyStreamEvent, type AgyUsage } from "./cli-events.ts";
import {
	addLiveAgyProcess,
	clearSavedAgyConversation,
	getIdleLiveAgyProcess,
	getLiveAgyProcess,
	getSavedAgyConversation,
	recordSavedAgyConversation,
	removeLiveAgyProcess,
	retireLiveAgyProcessesForSession,
	type LiveAgyProcess,
} from "./live-processes.ts";
import {
	AGY_AGENT_NAME,
	createAgyTurnWorkspace,
	type AgyToolBridge,
	type PendingAgyToolCall,
} from "./tool-bridge.ts";
import { toAgyIncrementalUserInput, toAgyInput, toAgyStreamJsonInput } from "./cli-transcript.ts";

export interface RunAgyOptions {
	cwd: string;
	env: NodeJS.ProcessEnv;
	profile: string;
	signal?: AbortSignal;
}

export type RunAgy = (
	agyArgs: string[],
	options: RunAgyOptions,
) => ChildProcessWithoutNullStreams | null | Promise<ChildProcessWithoutNullStreams | null>;

const ABORT_MESSAGE = "Request was aborted";
const CLI_NOT_FOUND_MESSAGE = "agy CLI not found. Install Antigravity CLI (or my-agy) on the server.";
const START_FAILED_MESSAGE = "agy CLI failed to start";

const BACKGROUND_JOB_TOOLS = new Set(["research", "pdf", "demo", "visual"]);
const TEACHING_PREP_TOOLS = new Set([
	"plan_init",
	"read",
	"view_pdf_images",
	"bash",
	"grep",
	"ls",
	"find",
	"show_image",
	"show_pdf",
]);
const LEARNER_BOUNDARY_TOOLS = new Set(["quiz", "probe", "explain", "recall", "ask_user_question", "coding_question"]);

const AUTO_CONTINUE_TEACHING_PROMPT =
	"[Runtime continuation: Your previous response stopped before completing the teaching step (no question tool call was emitted). " +
	"Continue seamlessly from the exact point where your text ended — do NOT repeat or summarize anything already written above. " +
	"If you still need to display a cited visual (`show_image` / `show_pdf`), write the breakdown/explanation beneath a `[!SOURCE]` excerpt, " +
	"or pose the step's comprehension check (`quiz` / `explain` / `ask_user_question`), emit those now via `call_mcp_tool`. " +
	"Only if the learner explicitly asked you to stop without a question and your reply above is already complete, output nothing.]";

export interface TeachingContinuationEligibility {
	readonly isTeacherWithQuestions: boolean;
	readonly calledBackgroundJob: boolean;
	readonly priorPlanExists: boolean;
	readonly ranPrepToolThisTurn: boolean;
}

export function computeTeachingContinuationEligibility(messages: Message[]): TeachingContinuationEligibility {
	const tools = getCurrentTools(messages);
	const toolNames = new Set(tools.map((t) => t.name));
	const isTeacherWithQuestions =
		toolNames.has("plan_init") && (toolNames.has("quiz") || toolNames.has("explain"));
	if (!isTeacherWithQuestions) {
		return {
			isTeacherWithQuestions: false,
			calledBackgroundJob: false,
			priorPlanExists: false,
			ranPrepToolThisTurn: false,
		};
	}

	const lastBoundaryIdx = messages.findLastIndex(
		(m) => m.role === "user" || (m.role === "toolResult" && LEARNER_BOUNDARY_TOOLS.has(m.toolName)),
	);
	const lastBoundaryMsg = lastBoundaryIdx >= 0 ? messages[lastBoundaryIdx] : undefined;
	if (
		lastBoundaryMsg?.role === "user" &&
		Array.isArray(lastBoundaryMsg.content) &&
		lastBoundaryMsg.content.some(
			(b) => b.type === "text" && b.text.startsWith("[Coding attempt on open exercise"),
		)
	) {
		return {
			isTeacherWithQuestions: false,
			calledBackgroundJob: false,
			priorPlanExists: false,
			ranPrepToolThisTurn: false,
		};
	}
	let priorPlanExists = false;
	let calledBackgroundJob = false;
	let ranPrepToolThisTurn = false;

	for (let i = 0; i < messages.length; i++) {
		const msg = messages[i];
		if (!msg || msg.role !== "assistant") continue;
		for (const block of msg.content) {
			if (block.type !== "toolCall") continue;
			if (i < lastBoundaryIdx && block.name === "plan_init") {
				priorPlanExists = true;
			}
			if (i > lastBoundaryIdx) {
				if (BACKGROUND_JOB_TOOLS.has(block.name)) calledBackgroundJob = true;
				if (TEACHING_PREP_TOOLS.has(block.name)) ranPrepToolThisTurn = true;
			}
		}
	}

	return {
		isTeacherWithQuestions,
		calledBackgroundJob,
		priorPlanExists,
		ranPrepToolThisTurn,
	};
}

export function isIncompleteTeachingStop(
	streamedText: string,
	eligibility: TeachingContinuationEligibility,
): boolean {
	if (!eligibility.isTeacherWithQuestions || eligibility.calledBackgroundJob) return false;
	const trimmed = streamedText.trim();
	if (trimmed && /^>\s*\[!(?:SOURCE|EXCERPT|QUOTE)\]/im.test(trimmed)) return true;
	if (eligibility.priorPlanExists && eligibility.ranPrepToolThisTurn) return true;
	return false;
}

export function toAgyArgs(
	modelId: string,
	thinkingLevel: SimpleStreamOptions["reasoning"],
	conversationId?: string,
): string[] {
	return [
		"--agent",
		AGY_AGENT_NAME,
		...resolveAgyModelFlags(modelId, thinkingLevel),
		...(conversationId ? ["--conversation", conversationId] : []),
		"--input-format",
		"stream-json",
		"--output-format",
		"stream-json",
		"--disable-slash-commands",
		"--dangerously-skip-permissions",
	];
}

export function createAgyLauncher(spawnProcess: typeof spawn = spawn): RunAgy {
	return (agyArgs, options) => {
		if (options.signal?.aborted) throw new Error(ABORT_MESSAGE);
		const invocation = resolveAgyInvocation(agyArgs, options.profile);
		if (!invocation) return null;
		return spawnProcess(invocation.command, invocation.args, {
			cwd: options.cwd,
			env: options.env,
			stdio: "pipe",
		});
	};
}

function createOutput(model: Model<Api>): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

function isErrorStepState(state: string): boolean {
	const upper = state.toUpperCase();
	return upper.includes("ERROR") || upper.includes("FAIL") || upper.includes("CANCEL");
}

function isDoneStepState(state: string): boolean {
	const upper = state.toUpperCase();
	return upper === "DONE" || upper === "STATE_DONE";
}

function isRecoverableStaleSessionError(message: string): boolean {
	return (
		/unknown model key|model not found/i.test(message) ||
		/conversation\b.*\bnot found/i.test(message) ||
		/trajectory\b.*\bnot found/i.test(message) ||
		/not eligible|PERMISSION_DENIED|SUBSCRIPTION_REQUIRED|unauthenticated|invalid_grant/i.test(message) ||
		/stream input cancelled|process exited|exited with code/i.test(message) ||
		/ENOENT\b.*(?:\.lh-images|\.lh-context|lh-agy-|guard-read-file\.mjs|deny-builtin\.mjs)/i.test(message)
	);
}

class AgyTurn {
	private readonly output: AssistantMessage;
	private textContentIndex: number | null = null;
	private activeStepIndex: number | null = null;
	private activeStepDone = false;
	private lastAgentBlockIndex: number | null = null;
	private sawToolSinceLastAgent = false;
	private sawStepUsage = false;
	started = false;
	finished = false;

	constructor(
		private readonly stream: AssistantMessageEventStream,
		model: Model<Api>,
	) {
		this.output = createOutput(model);
	}

	getMessage(): AssistantMessage {
		return this.output;
	}

	getAccumulatedText(fallbackResponse?: string): string {
		const joined = this.output.content
			.flatMap((b) => (b.type === "text" ? [b.text] : []))
			.join("");
		return joined.length > 0 ? joined : (fallbackResponse ?? "");
	}

	prepareForAutoContinuation(event: Extract<AgyStreamEvent, { type: "result" }>): void {
		if (event.usage) {
			this.applyUsage(event.usage, false);
		}
		const hasText = this.output.content.some((b) => b.type === "text" && b.text.length > 0);
		if (!hasText && event.response) {
			this.appendText(event.response);
		}
		const lastText = [...this.output.content].reverse().find((b) => b.type === "text");
		if (lastText && lastText.type === "text" && lastText.text.length > 0 && !lastText.text.endsWith("\n\n")) {
			this.appendText(lastText.text.endsWith("\n") ? "\n" : "\n\n");
		}
		this.closeTextBlock();
		this.pruneEmptyTextBlocks();
		this.activeStepIndex = null;
		this.activeStepDone = true;
		this.sawToolSinceLastAgent = true;
		this.lastAgentBlockIndex = null;
		this.sawStepUsage = false;
	}

	private ensureStarted(): void {
		if (this.started) return;
		this.started = true;
		this.stream.push({ type: "start", partial: this.output });
	}

	private appendText(delta: string): void {
		if (!delta) return;
		this.ensureStarted();
		if (this.textContentIndex === null) {
			this.textContentIndex = this.output.content.length;
			this.output.content.push({ type: "text", text: "" });
			this.stream.push({ type: "text_start", contentIndex: this.textContentIndex, partial: this.output });
		}
		this.lastAgentBlockIndex = this.textContentIndex;
		const block = this.output.content[this.textContentIndex];
		if (block && block.type === "text") {
			block.text += delta;
			this.stream.push({
				type: "text_delta",
				contentIndex: this.textContentIndex,
				delta,
				partial: this.output,
			});
		}
	}

	private closeTextBlock(): void {
		if (this.textContentIndex === null) return;
		const idx = this.textContentIndex;
		const block = this.output.content[idx];
		this.textContentIndex = null;
		if (block && block.type === "text") {
			this.stream.push({ type: "text_end", contentIndex: idx, content: block.text, partial: this.output });
		}
	}

	private discardLastAgentBlock(): void {
		if (this.lastAgentBlockIndex !== null) {
			const idx = this.lastAgentBlockIndex;
			const block = this.output.content[idx];
			if (block && block.type === "text") {
				block.text = "";
				this.textContentIndex = idx;
				this.stream.push({
					type: "text_delta",
					contentIndex: idx,
					delta: "",
					partial: this.output,
				});
			}
		}
		this.activeStepIndex = null;
		this.activeStepDone = false;
	}

	private pruneEmptyTextBlocks(): void {
		for (let i = this.output.content.length - 1; i >= 0; i--) {
			const block = this.output.content[i];
			if (block && block.type === "text" && block.text.length === 0) {
				this.output.content.splice(i, 1);
			}
		}
	}

	private applyUsage(usage: AgyUsage, fromStep: boolean): void {
		if (fromStep) this.sawStepUsage = true;
		else if (this.sawStepUsage) return;
		this.output.usage.input = usage.inputTokens;
		this.output.usage.output = usage.outputTokens;
		this.output.usage.cacheRead = usage.cacheReadTokens;
		this.output.usage.cacheWrite = 0;
		this.output.usage.totalTokens = usage.totalTokens || usage.inputTokens + usage.outputTokens + usage.cacheReadTokens;
	}

	handleEvent(event: AgyStreamEvent): void {
		if (this.finished) return;

		switch (event.type) {
			case "init":
				return;

			case "agentDelta": {
				if (isErrorStepState(event.state)) {
					if (this.activeStepIndex === null || event.stepIndex === this.activeStepIndex) {
						this.discardLastAgentBlock();
					}
					return;
				}
				if (this.activeStepIndex !== null && event.stepIndex !== this.activeStepIndex) {
					if (!this.activeStepDone || !this.sawToolSinceLastAgent) {
						// Previous agent_response was discarded and retried by `agy` without running a tool.
						this.discardLastAgentBlock();
					} else {
						this.closeTextBlock();
					}
				}
				this.activeStepIndex = event.stepIndex;
				this.activeStepDone = false;
				this.sawToolSinceLastAgent = false;
				if (event.textDelta) {
					this.appendText(event.textDelta);
				}
				if (event.usage) {
					this.applyUsage(event.usage, true);
				}
				if (isDoneStepState(event.state)) {
					this.activeStepDone = true;
					this.closeTextBlock();
				}
				return;
			}

			case "retryDiscard": {
				this.discardLastAgentBlock();
				return;
			}

			case "toolStep": {
				// Close any open text block before tool execution begins.
				this.closeTextBlock();
				this.sawToolSinceLastAgent = true;
				this.activeStepIndex = null;
				this.activeStepDone = true;
				this.lastAgentBlockIndex = null;
				return;
			}

			case "result": {
				this.closeTextBlock();
				this.pruneEmptyTextBlocks();
				if (event.usage) {
					this.applyUsage(event.usage, false);
				}
				if (event.status.toUpperCase() !== "SUCCESS") {
					const msg = event.error || `agy CLI finished with status ${event.status}`;
					this.fail(msg, event.status.toUpperCase() === "CANCELED" ? "aborted" : "error");
					return;
				}
				// If no streaming deltas arrived (e.g., short one-shot response), emit result.response
				const hasText = this.output.content.some((b) => b.type === "text" && b.text.length > 0);
				if (!hasText && event.response) {
					this.appendText(event.response);
					this.closeTextBlock();
				}
				this.ensureStarted();
				this.output.stopReason = "stop";
				this.finished = true;
				this.stream.push({ type: "done", reason: "stop", message: this.output });
				this.stream.end();
				return;
			}
		}
	}

	admitToolCall(call: PendingAgyToolCall): void {
		this.admitToolCalls([call]);
	}

	admitToolCalls(calls: readonly PendingAgyToolCall[]): void {
		if (this.finished || calls.length === 0) return;
		this.closeTextBlock();
		this.pruneEmptyTextBlocks();
		this.ensureStarted();

		for (const call of calls) {
			const toolCall: ToolCall = {
				type: "toolCall",
				id: call.id,
				name: call.name,
				arguments: call.arguments,
			};
			const contentIndex = this.output.content.length;
			this.output.content.push(toolCall);
			this.stream.push({ type: "toolcall_start", contentIndex, partial: this.output });
			this.stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: this.output });
		}

		this.output.stopReason = "toolUse";
		this.finished = true;
		this.stream.push({ type: "done", reason: "toolUse", message: this.output });
		this.stream.end();
	}

	fail(message: string, reason: "aborted" | "error"): void {
		if (this.finished) return;
		this.closeTextBlock();
		this.pruneEmptyTextBlocks();
		this.finished = true;
		this.output.stopReason = reason;
		this.output.errorMessage = message;
		this.stream.push({ type: "error", reason, error: this.output });
		this.stream.end();
	}
}

class AgyProcess implements LiveAgyProcess {
	toolCallIds: string[] = [];
	private stderr = "";
	private closed = false;
	private stopping = false;
	private killTimer: NodeJS.Timeout | undefined;
	private admitTimer: NodeJS.Timeout | undefined;
	private signal: AbortSignal | undefined;
	private workerOwner: AbortSignal | undefined;
	private admitted: PendingAgyToolCall[] = [];
	private queuedCalls: PendingAgyToolCall[] = [];
	private sawToolStepForTurn = false;
	private agyConversationId = "";
	private stagedImageCount: number;
	private turnAutoContinuations = 0;
	private userCycleAutoContinuations = 0;
	private handedOff = false;
	private onRecoverablePreOutputFailure: (() => void) | undefined;

	constructor(
		private readonly child: ChildProcessWithoutNullStreams,
		private readonly bridge: AgyToolBridge,
		private turn: AgyTurn,
		readonly owner: symbol,
		readonly sessionId: string | undefined,
		private readonly configuration: unknown,
		private conversation: unknown[],
		initialStagedImages = 0,
		initialConversationId = "",
		private eligibility: TeachingContinuationEligibility = {
			isTeacherWithQuestions: false,
			calledBackgroundJob: false,
			priorPlanExists: false,
			ranPrepToolThisTurn: false,
		},
		onRecoverablePreOutputFailure?: () => void,
	) {
		this.stagedImageCount = initialStagedImages;
		this.agyConversationId = initialConversationId;
		this.onRecoverablePreOutputFailure = onRecoverablePreOutputFailure;
	}

	isHandedOff(): boolean {
		return this.handedOff;
	}

	private tryRecoverPreOutputFailure(message: string, forceRecoverable = false): boolean {
		if (
			this.handedOff ||
			!this.onRecoverablePreOutputFailure ||
			this.turn.started ||
			this.turn.finished ||
			this.signal?.aborted
		) {
			return false;
		}
		if (!forceRecoverable && !isRecoverableStaleSessionError(message)) {
			return false;
		}
		const retry = this.onRecoverablePreOutputFailure;
		this.onRecoverablePreOutputFailure = undefined;
		this.handedOff = true;
		clearSavedAgyConversation(this.owner, this.sessionId);
		this.kill();
		retry();
		return true;
	}

	start(stdinLine: string, signal: AbortSignal | undefined): void {
		this.child.once("close", (code: number | null) => {
			const detail = cleanCliOutput(this.stderr).trim();
			const fallback = detail
				? `agy CLI exited (${code ?? "signal"}): ${detail.slice(-400)}`
				: `agy CLI exited with code ${code}`;
			this.handleClose(fallback);
		});

		this.child.once("error", (error) => {
			console.error("agy CLI process failed:", error);
			if (this.tryRecoverPreOutputFailure(START_FAILED_MESSAGE, true)) return;
			if (!this.handedOff) this.turn.fail(START_FAILED_MESSAGE, "error");
			this.handleClose(START_FAILED_MESSAGE);
		});

		this.child.stderr.setEncoding("utf8");
		this.child.stderr.on("data", (chunk: string) => {
			this.stderr = (this.stderr + chunk).slice(-65_536);
		});
		this.child.stdin.on("error", () => {
			// Ignore EPIPE when child exits early
		});

		createInterface({ input: this.child.stdout }).on("line", (line) => {
			this.handleLine(line);
		});

		this.setSignal(signal);
		if (!this.stopping) {
			try {
				this.child.stdin.write(`${stdinLine}\n`);
			} catch {
				// handled by close/error listeners
			}
		}
	}

	handleBridgeCall(call: PendingAgyToolCall): void {
		if (this.handedOff || this.stopping || this.closed) return;
		this.queuedCalls.push(call);
		if (this.turn.finished) return;
		this.scheduleFlushQueuedCalls();
	}

	private scheduleFlushQueuedCalls(): void {
		// Coalesce simultaneous parallel MCP tool calls (while keeping turn-handoff
		// latency ~35ms so sequential pre-generated tool batches inside `agy.bin`
		// transition instantaneously in ~0.04s between questions with zero LLM call).
		clearTimeout(this.admitTimer);
		const delayMs = this.sawToolStepForTurn ? 35 : 120;
		this.admitTimer = setTimeout(() => this.flushQueuedCall(), delayMs);
		this.admitTimer.unref();
	}

	private flushQueuedCall(): void {
		clearTimeout(this.admitTimer);
		this.admitTimer = undefined;
		if (this.stopping || this.turn.finished || this.queuedCalls.length === 0) return;
		const calls = this.queuedCalls.splice(0, this.queuedCalls.length);
		this.sawToolStepForTurn = false;
		this.admitted = calls;
		this.toolCallIds = calls.map((c) => c.id);
		this.turn.admitToolCalls(calls);
		this.conversation.push(...structuredClone(conversationForReuse([this.turn.getMessage()])));

		if (this.sessionId) {
			clearSavedAgyConversation(this.owner, this.sessionId);
			addLiveAgyProcess(this);
			const parkedTurn = this.turn;
			const request = this.signal;
			offerWorkerContinuation(request, {
				message: parkedTurn.getMessage(),
				handoff: (owner) => {
					if (this.turn !== parkedTurn || this.signal !== request || this.stopping || this.closed) return;
					this.workerOwner = owner;
					this.setSignal(owner);
					return () => {
						if (this.turn === parkedTurn && this.workerOwner === owner) this.kill();
					};
				},
			});
		} else {
			// No session scope for reuse: return the tool call, then replay cleanly next turn
			this.kill();
		}
	}

	canContinue(
		owner: symbol,
		sessionId: string | undefined,
		configuration: unknown,
		messages: Message[],
		results: ToolResultMessage[],
		trailingUsers: Message[] = [],
	): boolean {
		const conversation = conversationForReuse(messages);
		return (
			!this.stopping &&
			!this.closed &&
			this.bridge.isHealthy() &&
			owner === this.owner &&
			!!sessionId &&
			sessionId === this.sessionId &&
			isDeepStrictEqual(configuration, this.configuration) &&
			isDeepStrictEqual(conversation.slice(0, this.conversation.length), this.conversation) &&
			conversation.length === this.conversation.length + this.admitted.length + trailingUsers.length &&
			trailingUsers.every((m) => m.role === "user") &&
			results.length === this.admitted.length &&
			new Set(results.map((r) => r.toolCallId)).size === results.length &&
			this.admitted.every((call) => results.some((r) => r.toolCallId === call.id && r.toolName === call.name))
		);
	}

	continueTurn(
		turn: AgyTurn,
		messages: Message[],
		results: ToolResultMessage[],
		signal: AbortSignal | undefined,
		trailingUsers: Message[] = [],
		onRecoverablePreOutputFailure?: () => void,
	): void {
		removeLiveAgyProcess(this);
		const admitted = this.admitted;
		this.admitted = [];
		this.toolCallIds = [];
		this.sawToolStepForTurn = false;
		this.turnAutoContinuations = 0;
		if (trailingUsers.length > 0 || results.some((r) => LEARNER_BOUNDARY_TOOLS.has(r.toolName))) {
			this.userCycleAutoContinuations = 0;
		}
		this.eligibility = computeTeachingContinuationEligibility(messages);
		clearTimeout(this.admitTimer);
		this.admitTimer = undefined;
		this.conversation = structuredClone(conversationForReuse(messages));
		this.turn = turn;
		this.onRecoverablePreOutputFailure = onRecoverablePreOutputFailure;
		this.workerOwner = undefined;
		this.setSignal(signal);
		if (this.stopping) return;

		try {
			for (let idx = 0; idx < admitted.length; idx++) {
				const call = admitted[idx]!;
				const result = results.find((candidate) => candidate.toolCallId === call.id);
				if (!result) continue;
				const resolvedResult =
					idx === admitted.length - 1 && trailingUsers.length > 0
						? mergeTrailingUsersIntoResult(result, trailingUsers)
						: result;
				this.bridge.resolveToolCall(call, resolvedResult);
			}
		} catch (error: unknown) {
			const msg = error instanceof Error ? error.message : String(error);
			if (this.tryRecoverPreOutputFailure(msg, true)) {
				return;
			}
			this.turn.fail(msg, "error");
			this.kill();
			return;
		}
		if (this.queuedCalls.length > 0) {
			this.flushQueuedCall();
		}
	}

	canContinueUserTurn(
		owner: symbol,
		sessionId: string | undefined,
		configuration: unknown,
		messages: Message[],
	): Message[] | null {
		if (
			this.stopping ||
			this.closed ||
			!this.bridge.isHealthy() ||
			this.admitted.length > 0 ||
			this.toolCallIds.length > 0 ||
			owner !== this.owner ||
			!sessionId ||
			sessionId !== this.sessionId ||
			!isDeepStrictEqual(configuration, this.configuration)
		) {
			return null;
		}
		const nonSystem = messages.filter((m) => m.role !== "system");
		const conversation = conversationForReuse(messages);
		if (
			conversation.length <= this.conversation.length ||
			!isDeepStrictEqual(conversation.slice(0, this.conversation.length), this.conversation)
		) {
			return null;
		}
		const trailing = nonSystem.slice(this.conversation.length);
		if (trailing.length === 0 || !trailing.every((m) => m.role === "user")) {
			return null;
		}
		return trailing;
	}

	continueUserTurn(
		turn: AgyTurn,
		messages: Message[],
		trailingUserMessages: Message[],
		signal: AbortSignal | undefined,
		onRecoverablePreOutputFailure?: () => void,
	): void {
		removeLiveAgyProcess(this);
		this.admitted = [];
		this.toolCallIds = [];
		this.sawToolStepForTurn = false;
		this.turnAutoContinuations = 0;
		this.userCycleAutoContinuations = 0;
		this.eligibility = computeTeachingContinuationEligibility(messages);
		clearTimeout(this.admitTimer);
		this.admitTimer = undefined;
		this.conversation = structuredClone(conversationForReuse(messages));
		this.turn = turn;
		this.onRecoverablePreOutputFailure = onRecoverablePreOutputFailure;
		this.workerOwner = undefined;
		this.setSignal(signal);
		if (this.stopping || this.closed) return;

		const inc = toAgyIncrementalUserInput(messages, trailingUserMessages, this.stagedImageCount);
		this.stagedImageCount += inc.attachedImages.size;

		const writePrompt = () => {
			if (this.stopping || this.closed) return;
			const resolved = this.bridge.resolvePromptImages(inc.promptText);
			try {
				this.child.stdin.write(`${toAgyStreamJsonInput(resolved)}\n`);
			} catch {
				// handled by close/error listeners
			}
		};

		if (inc.attachedImages.size > 0 || inc.stagedContextFiles.size > 0) {
			this.bridge
				.stageTurnInputs(inc.attachedImages, inc.stagedContextFiles)
				.then(writePrompt)
				.catch((error: unknown) => {
					const msg = error instanceof Error ? error.message : String(error);
					this.turn.fail(msg, "error");
					this.kill();
				});
		} else {
			writePrompt();
		}
	}

	kill(): void {
		this.workerOwner = undefined;
		this.setSignal(undefined);
		this.stopChild();
	}

	private findTargetPids(): number[] {
		const pids = new Set<number>();
		const bridgePid = this.bridge.getAgyPid();
		if (bridgePid && bridgePid !== process.pid) pids.add(bridgePid);
		const childPid = this.child.pid;
		if (childPid) {
			// Under `my-agy`, `this.child` is root-owned `sudo nsenter`, while its
			// direct child `agy.bin` runs as the current user and accepts signals.
			try {
				const raw = fs.readFileSync(`/proc/${childPid}/task/${childPid}/children`, "utf8").trim();
				for (const tok of raw.split(/\s+/)) {
					const n = Number(tok);
					if (Number.isInteger(n) && n > 1 && n !== process.pid) pids.add(n);
				}
			} catch {
				// non-Linux or child already exited
			}
		}
		return [...pids];
	}

	private stopChild(): void {
		removeLiveAgyProcess(this);
		clearTimeout(this.admitTimer);
		this.admitTimer = undefined;
		if (this.stopping || this.closed) return;
		this.stopping = true;
		// Close stdin + Unix-socket MCP bridge immediately so held `tools/call`
		// requests never hang waiting for `agy`'s internal 3m0s timeout.
		try {
			this.child.stdin.end();
		} catch {
			// ignore
		}
		const targetPids = this.findTargetPids();
		this.bridge.close().catch(() => {});
		for (const pid of targetPids) {
			try {
				process.kill(pid, "SIGTERM");
			} catch {
				// ignore ESRCH/EPERM
			}
		}
		try {
			this.child.kill("SIGTERM");
		} catch {
			// ignore EPERM under sudo/nsenter
		}
		this.killTimer = setTimeout(() => {
			for (const pid of targetPids) {
				try {
					process.kill(pid, "SIGKILL");
				} catch {
					// ignore
				}
			}
			try {
				this.child.kill("SIGKILL");
			} catch {
				// ignore
			}
		}, 1000);
		this.killTimer.unref();
	}

	private readonly abort = () => {
		if (this.handedOff) return;
		this.onRecoverablePreOutputFailure = undefined;
		this.turn.fail(ABORT_MESSAGE, "aborted");
		this.kill();
	};

	private setSignal(signal: AbortSignal | undefined): void {
		this.signal?.removeEventListener("abort", this.abort);
		this.signal = signal;
		signal?.addEventListener("abort", this.abort, { once: true });
		if (signal?.aborted) this.abort();
	}

	private handleLine(line: string): void {
		if (this.handedOff || this.stopping || !line.trim()) return;
		const event = parseAgyStreamLine(line);
		if (!event) return;
		if (this.turn.finished) {
			// Parked waiting for Pi's toolResult (e.g. learner answering a quiz).
			// If `agy` timed out the held MCP call or moved on anyway, immediately
			// retire this child so it cannot loop in the background or feed stale
			// output into the learner's next turn (which will cleanly replay fresh).
			if (
				event.type === "agentDelta" ||
				event.type === "result" ||
				(event.type === "toolStep" && !!event.errorMessage)
			) {
				this.kill();
			}
			return;
		}

		if ((event.type === "init" || event.type === "result") && event.conversationId) {
			this.agyConversationId = event.conversationId;
		}
		if (
			event.type === "result" &&
			event.status.toUpperCase() !== "SUCCESS" &&
			event.status.toUpperCase() !== "CANCELED"
		) {
			const msg = event.error || `agy CLI finished with status ${event.status}`;
			if (this.tryRecoverPreOutputFailure(msg)) {
				return;
			}
		}
		if (
			event.type === "result" &&
			event.status.toUpperCase() === "SUCCESS" &&
			this.queuedCalls.length === 0 &&
			this.admitted.length === 0 &&
			this.turnAutoContinuations < 1 &&
			this.userCycleAutoContinuations < 2 &&
			!this.stopping &&
			!this.closed
		) {
			const accumulated = this.turn.getAccumulatedText(event.response);
			if (isIncompleteTeachingStop(accumulated, this.eligibility)) {
				this.turnAutoContinuations++;
				this.userCycleAutoContinuations++;
				this.turn.prepareForAutoContinuation(event);
				try {
					this.child.stdin.write(`${toAgyStreamJsonInput(AUTO_CONTINUE_TEACHING_PROMPT)}\n`);
					return;
				} catch {
					// If stdin already closed, fall through and settle normally
				}
			}
		}
		this.turn.handleEvent(event);
		if (event.type === "toolStep" && event.state === "ACTIVE" && event.mcpServer === "learnharness") {
			this.sawToolStepForTurn = true;
			if (this.queuedCalls.length > 0) {
				this.scheduleFlushQueuedCalls();
				return;
			}
		}
		if (this.turn.finished) {
			const finalMsg = this.turn.getMessage();
			if (finalMsg.stopReason === "stop" && this.sessionId) {
				// Keep the warm `agy --input-format stream-json` process alive for
				// subsequent user turns AND record its `conversationId` so it can be
				// resumed via `--conversation <id>` even if later evicted from RAM.
				this.admitted = [];
				this.toolCallIds = [];
				this.setSignal(undefined);
				this.conversation.push(...structuredClone(conversationForReuse([finalMsg])));
				addLiveAgyProcess(this);
				if (this.agyConversationId) {
					recordSavedAgyConversation({
						owner: this.owner,
						sessionId: this.sessionId,
						conversationId: this.agyConversationId,
						configuration: structuredClone(this.configuration),
						conversation: structuredClone(this.conversation),
					});
				}
			} else {
				if (this.sessionId && finalMsg.stopReason !== "stop") {
					clearSavedAgyConversation(this.owner, this.sessionId);
				}
				this.kill();
			}
		}
	}

	private handleClose(message: string): void {
		if (this.closed) return;
		this.closed = true;
		clearTimeout(this.killTimer);
		clearTimeout(this.admitTimer);
		removeLiveAgyProcess(this);
		const recovered = !this.stopping && this.tryRecoverPreOutputFailure(message, true);
		this.setSignal(undefined);
		if (!recovered && !this.handedOff && !this.turn.finished) {
			this.turn.fail(message, "error");
		}
		this.bridge.close().catch((error: unknown) => {
			console.error("agy CLI cleanup failed:", error);
		});
	}
}

function mergeTrailingUsersIntoResult(
	result: ToolResultMessage,
	trailingUsers: readonly Message[],
): ToolResultMessage {
	const extraBlocks: (TextContent | ImageContent)[] = [];
	for (const msg of trailingUsers) {
		if (msg.role !== "user") continue;
		if (typeof msg.content === "string") {
			if (msg.content.length > 0) {
				extraBlocks.push({ type: "text", text: msg.content });
			}
			continue;
		}
		for (const block of msg.content) {
			if (block.type === "text" || block.type === "image") {
				extraBlocks.push(block);
			}
		}
	}
	if (extraBlocks.length === 0) return result;
	return {
		...result,
		content: [...result.content, ...extraBlocks],
	};
}

function continueLiveProcess(
	turn: AgyTurn,
	owner: symbol,
	sessionId: string | undefined,
	configuration: unknown,
	messages: Message[],
	signal: AbortSignal | undefined,
	onRecoverablePreOutputFailure: () => void,
): boolean {
	const lastNonSystem = messages.findLast((m) => m.role !== "system");
	if (lastNonSystem?.role === "user") {
		const idleProc = getIdleLiveAgyProcess(owner, sessionId);
		if (idleProc instanceof AgyProcess) {
			const trailingUsers = idleProc.canContinueUserTurn(owner, sessionId, configuration, messages);
			if (trailingUsers) {
				idleProc.continueUserTurn(turn, messages, trailingUsers, signal, onRecoverablePreOutputFailure);
				return true;
			}
			idleProc.kill();
			return false;
		}
		// No idle process: fall through in case a parked tool-call process
		// received `[...toolResults, ...trailingUserMessages]` (such as
		// pdf-reader's `pdf_render` or visual-maker's `render_svg` / `crop_page`
		// image-in-the-loop follow-up user message).
	}

	const assistantIndex = messages.findLastIndex((m) => m.role === "assistant");
	const assistant = messages[assistantIndex];
	if (assistant?.role !== "assistant") return false;
	const ids = assistant.content.flatMap((b) => (b.type === "toolCall" ? [b.id] : []));
	const proc = getLiveAgyProcess(ids, owner, sessionId);
	if (!(proc instanceof AgyProcess)) return false;

	const trailing = messages.slice(assistantIndex + 1).filter((m) => m.role !== "system");
	const firstNonResultIdx = trailing.findIndex((m) => m.role !== "toolResult");
	const resultSlice = firstNonResultIdx === -1 ? trailing : trailing.slice(0, firstNonResultIdx);
	const trailingUsers = firstNonResultIdx === -1 ? [] : trailing.slice(firstNonResultIdx);
	const results = resultSlice.filter((m): m is ToolResultMessage => m.role === "toolResult");
	if (
		results.length !== resultSlice.length ||
		!trailingUsers.every((m) => m.role === "user") ||
		!proc.canContinue(owner, sessionId, configuration, messages, results, trailingUsers)
	) {
		proc.kill();
		return false;
	}
	proc.continueTurn(turn, messages, results, signal, trailingUsers, onRecoverablePreOutputFailure);
	return true;
}

function resolveSavedConversationResume(
	owner: symbol,
	sessionId: string | undefined,
	configuration: unknown,
	messages: Message[],
): { conversationId: string; trailingUsers: Message[] } | null {
	const saved = getSavedAgyConversation(owner, sessionId);
	if (!saved || !isDeepStrictEqual(saved.configuration, configuration)) return null;
	const nonSystem = messages.filter((m) => m.role !== "system");
	const conversation = conversationForReuse(messages);
	if (
		conversation.length <= saved.conversation.length ||
		!isDeepStrictEqual(conversation.slice(0, saved.conversation.length), saved.conversation)
	) {
		return null;
	}
	const trailingUsers = nonSystem.slice(saved.conversation.length);
	if (trailingUsers.length === 0 || !trailingUsers.every((m) => m.role === "user")) {
		return null;
	}
	return { conversationId: saved.conversationId, trailingUsers };
}

async function startProcess(
	runAgy: RunAgy,
	turn: AgyTurn,
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	owner: symbol,
	configuration: unknown,
	profile: string,
	allowSavedResume = true,
): Promise<void> {
	if (options?.signal?.aborted) {
		turn.fail(ABORT_MESSAGE, "aborted");
		return;
	}

	// Retire any superseded live process for this session before launching a replacement.
	retireLiveAgyProcessesForSession(owner, options?.sessionId);

	const resumed = allowSavedResume
		? resolveSavedConversationResume(owner, options?.sessionId, configuration, context.messages)
		: null;
	const input = resumed
		? toAgyIncrementalUserInput(context.messages, resumed.trailingUsers)
		: toAgyInput(context.messages);
	let agyProcess: AgyProcess | undefined;

	const bridge = await createAgyTurnWorkspace({
		systemPrompt: input.systemPrompt,
		tools: input.tools,
		attachedImages: input.attachedImages,
		stagedContextFiles: input.stagedContextFiles,
		callbacks: {
			onCall: (call) => agyProcess?.handleBridgeCall(call),
			onError: (err) => {
				if (agyProcess?.isHandedOff()) return;
				turn.fail(err.message, "error");
				agyProcess?.kill();
			},
		},
	});

	if (options?.signal?.aborted) {
		turn.fail(ABORT_MESSAGE, "aborted");
		await bridge.close();
		return;
	}

	let child: ChildProcessWithoutNullStreams | null;
	try {
		const args = toAgyArgs(model.id, options?.reasoning, resumed?.conversationId);
		child = await runAgy(args, {
			cwd: bridge.cwd,
			env: buildAgyEnv(),
			profile,
			signal: options?.signal,
		});
	} catch (error) {
		await bridge.close();
		throw error;
	}

	if (!child) {
		turn.fail(CLI_NOT_FOUND_MESSAGE, "error");
		await bridge.close();
		return;
	}

	const onResumeFailure = resumed
		? () => {
				startProcess(runAgy, turn, model, context, options, owner, configuration, profile, false).catch(
					(error: unknown) => {
						const aborted = options?.signal?.aborted === true;
						const msg = aborted ? ABORT_MESSAGE : error instanceof Error ? error.message : START_FAILED_MESSAGE;
						turn.fail(msg, aborted ? "aborted" : "error");
					},
				);
			}
		: undefined;

	agyProcess = new AgyProcess(
		child,
		bridge,
		turn,
		owner,
		options?.sessionId,
		configuration,
		structuredClone(conversationForReuse(context.messages)),
		input.attachedImages.size,
		resumed?.conversationId ?? "",
		computeTeachingContinuationEligibility(context.messages),
		onResumeFailure,
	);
	agyProcess.start(toAgyStreamJsonInput(bridge.resolvePromptImages(input.promptText)), options?.signal);
}

export function createAntigravityStreamFunction(
	runAgy: RunAgy = createAgyLauncher(),
	getProfile: () => string = getSelectedAntigravityProfile,
	resolveProfileKey: (profile: string) => string = resolveEffectiveAntigravityProfile,
): StreamFunction<Api, SimpleStreamOptions> {
	const owner = Symbol("antigravity agy-cli stream owner");
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const turn = new AgyTurn(stream, model);
		const profile = getProfile();
		const effectiveProfile = resolveProfileKey(profile);
		const effort = options?.reasoning ?? "default";
		const configuration = {
			request: configurationForReuse(model, context, effort),
			profile: effectiveProfile,
		};

		const launchFresh = (allowSavedResume: boolean) => {
			const freshProfile = getProfile();
			const freshConfiguration = {
				request: configuration.request,
				profile: resolveProfileKey(freshProfile),
			};
			startProcess(
				runAgy,
				turn,
				model,
				context,
				options,
				owner,
				freshConfiguration,
				freshProfile,
				allowSavedResume,
			).catch((error: unknown) => {
				const aborted = options?.signal?.aborted === true;
				const msg = aborted ? ABORT_MESSAGE : error instanceof Error ? error.message : START_FAILED_MESSAGE;
				turn.fail(msg, aborted ? "aborted" : "error");
			});
		};

		if (
			continueLiveProcess(turn, owner, options?.sessionId, configuration, context.messages, options?.signal, () => {
				launchFresh(false);
			})
		) {
			return stream;
		}

		launchFresh(true);
		return stream;
	};
}

export const antigravityStream: StreamFunction<Api, SimpleStreamOptions> = createAntigravityStreamFunction();
