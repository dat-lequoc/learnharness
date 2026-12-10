export interface AgyUsage {
	inputTokens: number;
	outputTokens: number;
	thinkingTokens: number;
	cacheReadTokens: number;
	totalTokens: number;
}

export type AgyStreamEvent =
	| {
			type: "init";
			conversationId: string;
			model?: string;
	  }
	| {
			type: "agentDelta";
			stepIndex: number;
			state: "ACTIVE" | "DONE" | string;
			textDelta: string;
			usage?: AgyUsage;
	  }
	| {
			type: "toolStep";
			stepIndex: number;
			state: "ACTIVE" | "DONE" | string;
			toolName: string;
			mcpServer?: string;
			mcpTool?: string;
			parameters?: Record<string, unknown>;
			errorMessage?: string;
	  }
	| {
			type: "retryDiscard";
			stepIndex: number;
			errorMessage?: string;
	  }
	| {
			type: "result";
			conversationId: string;
			status: string;
			response: string;
			error?: string;
			usage?: AgyUsage;
	  };

function parseUsage(raw: unknown): AgyUsage | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const u = raw as Record<string, unknown>;
	const inputTokens = Number(u.input_tokens ?? 0) || 0;
	const outputTokens = Number(u.output_tokens ?? 0) || 0;
	const thinkingTokens = Number(u.thinking_tokens ?? 0) || 0;
	const cacheReadTokens = Number(u.cache_read_tokens ?? 0) || 0;
	const totalTokens = Number(u.total_tokens ?? 0) || inputTokens + outputTokens;
	if (inputTokens === 0 && outputTokens === 0 && thinkingTokens === 0 && cacheReadTokens === 0 && totalTokens === 0) {
		return undefined;
	}
	return { inputTokens, outputTokens, thinkingTokens, cacheReadTokens, totalTokens };
}

/**
 * Parse a single NDJSON line emitted by `agy --output-format stream-json`.
 * Returns `null` for non-JSON lines or step updates that do not affect the
 * assistant stream (such as `user_input` or `checkpoint`).
 */
export function parseAgyStreamLine(line: string): AgyStreamEvent | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("{")) return null;

	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;

	const obj = parsed as Record<string, unknown>;
	const eventKind = typeof obj.event === "string" ? obj.event : "";

	if (eventKind === "init") {
		const init = (typeof obj.init === "object" && obj.init !== null ? obj.init : {}) as Record<string, unknown>;
		return {
			type: "init",
			conversationId: typeof obj.conversation_id === "string" ? obj.conversation_id : "",
			model: typeof init.model === "string" ? init.model : undefined,
		};
	}

	if (eventKind === "step_update" && typeof obj.step_update === "object" && obj.step_update !== null) {
		const su = obj.step_update as Record<string, unknown>;
		const stepType = typeof su.step_type === "string" ? su.step_type : "";
		const stepIndex = typeof su.step_index === "number" ? su.step_index : -1;
		const state = typeof su.state === "string" ? su.state : "";

		if (stepType === "agent_response") {
			const textDelta = typeof su.text_delta === "string" ? su.text_delta : "";
			const usage = parseUsage(su.usage);
			return {
				type: "agentDelta",
				stepIndex,
				state,
				textDelta,
				usage,
			};
		}

		if (stepType === "tool") {
			const toolName = typeof su.tool_name === "string" ? su.tool_name : "";
			const toolInfo = (typeof su.tool_info === "object" && su.tool_info !== null ? su.tool_info : {}) as Record<string, unknown>;
			const params = (typeof toolInfo.parameters === "object" && toolInfo.parameters !== null ? toolInfo.parameters : {}) as Record<string, unknown>;
			const errObj = (typeof toolInfo.error === "object" && toolInfo.error !== null ? toolInfo.error : null) as Record<string, unknown> | null;
			const mcpServer = typeof params.ServerName === "string" ? params.ServerName : undefined;
			const mcpTool = typeof params.ToolName === "string" ? params.ToolName : undefined;
			const mcpArgs =
				typeof params.Arguments === "object" && params.Arguments !== null && !Array.isArray(params.Arguments)
					? (params.Arguments as Record<string, unknown>)
					: undefined;
			return {
				type: "toolStep",
				stepIndex,
				state,
				toolName: toolName || (typeof toolInfo.name === "string" ? toolInfo.name : "tool"),
				mcpServer,
				mcpTool,
				parameters: mcpArgs ?? params,
				errorMessage: errObj && typeof errObj.message === "string" ? errObj.message : undefined,
			};
		}

		const errorMessage = typeof su.error_message === "string" && su.error_message.trim() ? su.error_message.trim() : undefined;
		if (
			stepType === "error" ||
			stepType === "error_message" ||
			errorMessage !== undefined ||
			state.toUpperCase().includes("ERROR")
		) {
			return {
				type: "retryDiscard",
				stepIndex,
				errorMessage,
			};
		}

		return null;
	}

	if (eventKind === "result" && typeof obj.result === "object" && obj.result !== null) {
		const res = obj.result as Record<string, unknown>;
		return {
			type: "result",
			conversationId: typeof res.conversation_id === "string" ? res.conversation_id : "",
			status: typeof res.status === "string" ? res.status : "ERROR",
			response: typeof res.response === "string" ? res.response : "",
			error: typeof res.error === "string" && res.error.trim() ? res.error.trim() : undefined,
			usage: parseUsage(res.usage),
		};
	}

	// Single-line error envelope without an `event` wrapper (some CLI validation failures)
	if (typeof obj.status === "string" && typeof obj.error === "string") {
		return {
			type: "result",
			conversationId: typeof obj.conversation_id === "string" ? obj.conversation_id : "",
			status: obj.status,
			response: typeof obj.response === "string" ? obj.response : "",
			error: obj.error.trim() || undefined,
			usage: parseUsage(obj.usage),
		};
	}

	return null;
}
