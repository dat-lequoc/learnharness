import type { ImageContent, Message, TextContent, Tool } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";

export const READ_ATTACHED_IMAGE_TOOL = "read_attached_image" as const;

export function attachedImagePlaceholder(id: string): string {
	return `__LH_STAGED_IMAGE_${id}__`;
}

export interface AgyTurnInput {
	systemPrompt: string;
	tools: Tool[];
	promptText: string;
	attachedImages: Map<string, ImageContent>;
}

function collectTextAndImages(
	content: string | (TextContent | ImageContent)[],
	attachedImages: Map<string, ImageContent>,
	label?: string,
): string {
	if (typeof content === "string") {
		return label ? `${label}\n${content}` : content;
	}

	const parts: string[] = [];
	if (label) parts.push(label);

	for (const block of content) {
		if (block.type === "text") {
			if (block.text) parts.push(block.text);
		} else if (block.type === "image") {
			const id = `img-${attachedImages.size + 1}`;
			attachedImages.set(id, block);
			parts.push(
				`[Attached image ${id} (${block.mimeType}) — call \`read_file\` on "${attachedImagePlaceholder(id)}" to inspect this image visually (internal id: ${id}, fallback: ${READ_ATTACHED_IMAGE_TOOL})]`,
			);
		}
	}

	return parts.join("\n");
}

function replayMessage(message: Message, attachedImages: Map<string, ImageContent>): string[] {
	switch (message.role) {
		case "system":
			return [];

		case "user":
			return [collectTextAndImages(message.content, attachedImages, "[user]")];

		case "assistant":
			return message.content.flatMap((block) => {
				if (block.type === "text") return [`[assistant]\n${block.text}`];
				if (block.type === "toolCall") return [`[tool call ${block.name}] ${JSON.stringify(block.arguments)}`];
				return [];
			});

		case "toolResult": {
			const label = message.isError
				? `[tool result ${message.toolName} error]`
				: `[tool result ${message.toolName}]`;
			return [collectTextAndImages(message.content, attachedImages, label)];
		}
	}
}

/**
 * Convert LearnHarness Pi transcript messages into the inputs for a fresh `agy`
 * `--input-format stream-json` process.
 *
 * Because `agy --input-format stream-json` accepts only `text` blocks on stdin,
 * any image blocks in user messages or replayed tool results are indexed into
 * `attachedImages` and exposed via the internal `read_attached_image` MCP tool
 * (which returns native MCP `image` blocks that `agy` forwards directly to Gemini).
 */
export function toAgyInput(messages: Message[]): AgyTurnInput {
	const conversation = messages.filter((m) => m.role !== "system");
	const attachedImages = new Map<string, ImageContent>();

	let promptText: string;
	if (conversation.length === 1 && conversation[0]?.role === "user") {
		promptText = collectTextAndImages(conversation[0].content, attachedImages);
	} else {
		promptText = conversation
			.flatMap((m) => replayMessage(m, attachedImages))
			.filter((s) => s.length > 0)
			.join("\n\n");
	}

	return {
		systemPrompt: getCurrentSystemPrompt(messages),
		tools: getCurrentTools(messages),
		promptText: promptText || "Continue.",
		attachedImages,
	};
}

/** Format one user turn for `agy --input-format stream-json`. */
export function toAgyStreamJsonInput(promptText: string): string {
	return JSON.stringify({
		event: "user",
		message: { content: promptText },
	});
}
