import type { ImageContent, Message, TextContent, Tool } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { PRIVATE_EPHEMERAL_IMAGE_TOOLS } from "../../core/native-messages.ts";

export const READ_ATTACHED_IMAGE_TOOL = "read_attached_image" as const;

/**
 * `agy.bin --input-format stream-json` enforces a hard 192,000-byte per-message
 * cap on `event: "user"` content and truncates FROM THE END (`<truncated N bytes>`),
 * which would blind the model to the latest turns and the learner's latest answer
 * whenever a replayed session exceeds 192 KB. Keep inline prompt bytes comfortably
 * below that cliff while staging full offloaded tool outputs / earlier turns into
 * `.lh-context/` (readable on demand via confined `read_file`).
 */
export const AGY_MAX_INLINE_PROMPT_BYTES = 170_000;

const HISTORICAL_TOOL_OFFLOAD_THRESHOLD_BYTES = 18_000;
const CURRENT_TURN_TOOL_OFFLOAD_THRESHOLD_BYTES = 32_000;
const TRAILING_TOOL_OFFLOAD_THRESHOLD_BYTES = 60_000;
const TOOL_PREVIEW_HEAD_CHARS = 1_200;
const TOOL_PREVIEW_TAIL_CHARS = 600;
const PINNED_PREFIX_MAX_BYTES = 28_000;

const NEVER_OFFLOAD_TOOLS = new Set([
	"quiz",
	"probe",
	"explain",
	"recall",
	"ask_user_question",
	"plan_init",
	"probe_done",
	"problem",
	"conclude",
]);

const LEARNER_BOUNDARY_TOOLS = new Set([
	"quiz",
	"probe",
	"explain",
	"recall",
	"ask_user_question",
	"coding_question",
]);

export function attachedImagePlaceholder(id: string): string {
	return `__LH_STAGED_IMAGE_${id}__`;
}

export function stagedContextPlaceholder(id: string): string {
	return `__LH_STAGED_CONTEXT_${id}__`;
}

export interface AgyTurnInput {
	systemPrompt: string;
	tools: Tool[];
	promptText: string;
	attachedImages: Map<string, ImageContent>;
	stagedContextFiles: Map<string, string>;
}

interface RenderedBlock {
	index: number;
	text: string;
	pinned: boolean;
}

function byteLen(text: string): number {
	return Buffer.byteLength(text, "utf8");
}

function sliceTailUtf8Safe(text: string, maxBytes: number): string {
	if (byteLen(text) <= maxBytes) return text;
	// Estimate char start conservatively, then walk forward until <= maxBytes
	let start = Math.max(0, text.length - maxBytes);
	while (start < text.length && byteLen(text.slice(start)) > maxBytes) {
		start += Math.max(256, Math.ceil((byteLen(text.slice(start)) - maxBytes) / 2));
	}
	return text.slice(Math.min(start, text.length));
}

function collectTextAndImages(
	content: string | (TextContent | ImageContent)[],
	attachedImages: Map<string, ImageContent>,
	label?: string,
	recordImages = true,
	imageIdOffset = 0,
): string {
	if (typeof content === "string") {
		return label ? `${label}\n${content}` : content;
	}

	const parts: string[] = [];
	if (label) parts.push(label);

	let previewImgSeq = imageIdOffset + attachedImages.size;
	for (const block of content) {
		if (block.type === "text") {
			if (block.text) parts.push(block.text);
		} else if (block.type === "image") {
			let id: string;
			if (recordImages) {
				id = `img-${imageIdOffset + attachedImages.size + 1}`;
				attachedImages.set(id, block);
			} else {
				previewImgSeq += 1;
				id = `img-${previewImgSeq}`;
			}
			parts.push(
				`[Attached image ${id} (${block.mimeType}) — call \`read_file\` on "${attachedImagePlaceholder(id)}" to inspect this image visually (internal id: ${id}, fallback: ${READ_ATTACHED_IMAGE_TOOL})]`,
			);
		}
	}

	return parts.join("\n");
}

function compactLargeText(
	body: string,
	headChars: number,
	tailChars: number,
	stagedId: string,
	sourceLabel: string,
): string {
	if (body.length <= headChars + tailChars + 200) return body;
	const head = body.slice(0, headChars);
	const tail = body.slice(-tailChars);
	const omitted = body.length - headChars - tailChars;
	const lines = body.split("\n").length;
	return (
		`${head}\n\n` +
		`[... ${omitted} chars omitted inline from ${lines}-line ${sourceLabel} — full untruncated text staged at "${stagedContextPlaceholder(stagedId)}" (call \`read_file\` with StartLine/EndLine on that path only if you need the omitted middle lines) ...]\n\n` +
		tail
	);
}

/**
 * Convert LearnHarness Pi transcript messages into the inputs for a fresh `agy`
 * `--input-format stream-json` process.
 *
 * - Indexes attached images into `attachedImages` (staged under `.lh-images/`).
 * - Offloads bulky historical `read`/`bash`/`grep` tool outputs (> 4 KB) into
 *   `.lh-context/` files while keeping head + tail previews inline.
 * - Guarantees `Buffer.byteLength(promptText, "utf8") <= AGY_MAX_INLINE_PROMPT_BYTES`
 *   by preserving session anchors (opening goal, `probe_done`, latest `plan_init`)
 *   plus the MOST RECENT turns verbatim at the tail — never letting `agy.bin`'s
 *   192 KB single-message cap chop off the tail of the conversation.
 */
export function toAgyInput(messages: Message[]): AgyTurnInput {
	const conversation = messages.filter((m) => m.role !== "system");
	const attachedImages = new Map<string, ImageContent>();
	const stagedContextFiles = new Map<string, string>();

	if (conversation.length === 1 && conversation[0]?.role === "user") {
		let promptText = collectTextAndImages(conversation[0].content, attachedImages);
		if (byteLen(promptText) > AGY_MAX_INLINE_PROMPT_BYTES) {
			stagedContextFiles.set("user-input-1", promptText);
			promptText = compactLargeText(promptText, 35_000, 95_000, "user-input-1", "user message");
		}
		return {
			systemPrompt: getCurrentSystemPrompt(messages),
			tools: getCurrentTools(messages),
			promptText: promptText || "Continue.",
			attachedImages,
			stagedContextFiles,
		};
	}

	// Trailing toolResults belong to the most recent assistant step that just woke this turn.
	let lastNonToolIdx = -1;
	for (let i = conversation.length - 1; i >= 0; i--) {
		if (conversation[i]?.role !== "toolResult") {
			lastNonToolIdx = i;
			break;
		}
	}
	const firstUserMsgIdx = conversation.findIndex((m) => m.role === "user");
	const lastUserMsgIdx = conversation.findLastIndex((m) => m.role === "user");
	const lastTurnBoundaryIdx = conversation.findLastIndex(
		(m) =>
			m.role === "user" ||
			(m.role === "toolResult" && LEARNER_BOUNDARY_TOOLS.has(m.toolName)),
	);

	const fullTranscriptParts: string[] = [];
	const blocks: RenderedBlock[] = [];
	let blockSeq = 0;
	let lastPlanInitBlockIdx = -1;

	for (let msgIdx = 0; msgIdx < conversation.length; msgIdx++) {
		const message = conversation[msgIdx]!;
		const isTrailingTool = message.role === "toolResult" && msgIdx > lastNonToolIdx;

		switch (message.role) {
			case "user": {
				const full = collectTextAndImages(message.content, attachedImages, "[user]");
				if (!full) break;
				fullTranscriptParts.push(full);
				blocks.push({
					index: blockSeq++,
					text: msgIdx === firstUserMsgIdx && full.length > 10_000 ? `${full.slice(0, 10_000)}\n[... opening message continues in full transcript ...]` : full,
					pinned: msgIdx === firstUserMsgIdx,
				});
				break;
			}

			case "assistant": {
				for (const block of message.content) {
					if (block.type === "text" && block.text) {
						const full = `[assistant]\n${block.text}`;
						fullTranscriptParts.push(full);
						blocks.push({ index: blockSeq++, text: full, pinned: false });
					} else if (block.type === "toolCall") {
						const full = `[tool call ${block.name}] ${JSON.stringify(block.arguments)}`;
						fullTranscriptParts.push(full);
						const idx = blockSeq++;
						if (block.name === "plan_init") lastPlanInitBlockIdx = idx;
						blocks.push({
							index: idx,
							text: full,
							pinned: block.name === "probe_done",
						});
					}
				}
				break;
			}

			case "toolResult": {
				const label = message.isError
					? `[tool result ${message.toolName} error]`
					: `[tool result ${message.toolName}]`;
				const isCurrentActiveTurnTool =
					isTrailingTool || (lastTurnBoundaryIdx >= 0 && msgIdx > lastTurnBoundaryIdx);
				const shouldStageToolImages =
					isCurrentActiveTurnTool || !PRIVATE_EPHEMERAL_IMAGE_TOOLS.has(message.toolName);
				const body = collectTextAndImages(
					shouldStageToolImages
						? message.content
						: Array.isArray(message.content)
							? message.content.filter((b) => b.type !== "image")
							: message.content,
					attachedImages,
				);
				const full = body ? `${label}\n${body}` : label;
				fullTranscriptParts.push(full);

				const isCurrentUserTurnTool = lastUserMsgIdx >= 0 && msgIdx > lastUserMsgIdx;
				const threshold = isTrailingTool
					? TRAILING_TOOL_OFFLOAD_THRESHOLD_BYTES
					: isCurrentUserTurnTool
						? CURRENT_TURN_TOOL_OFFLOAD_THRESHOLD_BYTES
						: HISTORICAL_TOOL_OFFLOAD_THRESHOLD_BYTES;
				if (!NEVER_OFFLOAD_TOOLS.has(message.toolName) && byteLen(body) > threshold) {
					const safeTool = message.toolName.replace(/[^a-zA-Z0-9_-]/g, "_") || "tool";
					const stagedId = `tool-${stagedContextFiles.size + 1}-${safeTool}`;
					stagedContextFiles.set(stagedId, body);
					const preview = compactLargeText(
						body,
						TOOL_PREVIEW_HEAD_CHARS,
						TOOL_PREVIEW_TAIL_CHARS,
						stagedId,
						`${message.toolName} tool output`,
					);
					blocks.push({ index: blockSeq++, text: `${label}\n${preview}`, pinned: false });
				} else {
					blocks.push({ index: blockSeq++, text: full, pinned: false });
				}
				break;
			}
		}
	}

	if (lastPlanInitBlockIdx >= 0) {
		const planBlock = blocks.find((b) => b.index === lastPlanInitBlockIdx);
		if (planBlock) planBlock.pinned = true;
	}

	let promptText = blocks.map((b) => b.text).join("\n\n");

	// Layer 2: Even if pure prose turns grow past 170 KB, NEVER let agy.bin chop off the tail.
	if (byteLen(promptText) > AGY_MAX_INLINE_PROMPT_BYTES) {
		const fullTranscript = fullTranscriptParts.join("\n\n");
		stagedContextFiles.set("full-transcript", fullTranscript);
		const totalLines = fullTranscript.split("\n").length;
		const banner =
			`[Earlier middle turns omitted inline to stay within agy's single-message limit — ` +
			`the complete untruncated ${totalLines}-line session transcript is staged at "${stagedContextPlaceholder("full-transcript")}" ` +
			`(call \`read_file\` with StartLine/EndLine if you need any earlier turn verbatim). ` +
			`The most recent conversation turns follow verbatim:]`;

		const pinnedCandidates = blocks.filter((b) => b.pinned);
		const chosenPinned: RenderedBlock[] = [];
		let pinnedBytes = 0;
		for (const b of pinnedCandidates) {
			const cost = byteLen(b.text) + 2;
			if (pinnedBytes + cost <= PINNED_PREFIX_MAX_BYTES) {
				chosenPinned.push(b);
				pinnedBytes += cost;
			}
		}

		const tailBudget = Math.max(64_000, AGY_MAX_INLINE_PROMPT_BYTES - pinnedBytes - byteLen(banner) - 16);
		const tailBlocks: RenderedBlock[] = [];
		let usedTailBytes = 0;

		for (let i = blocks.length - 1; i >= 0; i--) {
			const b = blocks[i]!;
			const cost = byteLen(b.text) + (tailBlocks.length > 0 ? 2 : 0);
			if (usedTailBytes + cost > tailBudget) {
				if (tailBlocks.length === 0) {
					// Even the single final block exceeds tailBudget: preserve its tail bytes so the end survives.
					tailBlocks.unshift({
						index: b.index,
						text: `[... earlier part of final block in "${stagedContextPlaceholder("full-transcript")}" ...]\n` + sliceTailUtf8Safe(b.text, tailBudget - 160),
						pinned: false,
					});
				}
				break;
			}
			tailBlocks.unshift(b);
			usedTailBytes += cost;
		}

		const tailIndices = new Set(tailBlocks.map((b) => b.index));
		const dedupedPrefix = chosenPinned.filter((b) => !tailIndices.has(b.index)).map((b) => b.text);
		promptText = [...dedupedPrefix, banner, ...tailBlocks.map((b) => b.text)].join("\n\n");
	}

	return {
		systemPrompt: getCurrentSystemPrompt(messages),
		tools: getCurrentTools(messages),
		promptText: promptText || "Continue.",
		attachedImages,
		stagedContextFiles,
	};
}

/**
 * Format only the newly appended trailing `user` message(s) for continuing an
 * already-warm `agy` process over `stdin` or resuming a saved `agy` conversation
 * via `--conversation <id>` without re-flattening prior turns.
 */
export function toAgyIncrementalUserInput(
	allMessages: Message[],
	trailingUserMessages: Message[],
	imageIdOffset = 0,
): AgyTurnInput {
	const attachedImages = new Map<string, ImageContent>();
	const stagedContextFiles = new Map<string, string>();
	const parts: string[] = [];

	for (const msg of trailingUserMessages) {
		if (msg.role !== "user") continue;
		const text = collectTextAndImages(
			msg.content,
			attachedImages,
			trailingUserMessages.length > 1 ? "[user]" : undefined,
			true,
			imageIdOffset,
		);
		if (text) parts.push(text);
	}

	let promptText = parts.join("\n\n");
	if (byteLen(promptText) > AGY_MAX_INLINE_PROMPT_BYTES) {
		const stagedId = `user-input-${imageIdOffset + 1}`;
		stagedContextFiles.set(stagedId, promptText);
		promptText = compactLargeText(promptText, 35_000, 95_000, stagedId, "user message");
	}

	return {
		systemPrompt: getCurrentSystemPrompt(allMessages),
		tools: getCurrentTools(allMessages),
		promptText: promptText || "Continue.",
		attachedImages,
		stagedContextFiles,
	};
}

/** Format one user turn for `agy --input-format stream-json`. */
export function toAgyStreamJsonInput(promptText: string): string {
	return JSON.stringify({
		event: "user",
		message: { content: promptText },
	});
}
