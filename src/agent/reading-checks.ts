import type { AssistantMessage, TranscriptContext } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { explainInputBase, explainInputObject, quizInputBase, quizInputObject } from "../core/question-core.ts";

// A page preview is the one time the teacher can see the plot. Providers
// that emit a single call can write both checks while the image is present.
const readingQuiz = Type.Object({ ...quizInputObject.properties, figureCheck: Type.Optional(quizInputBase) });
const readingExplain = Type.Object({ ...explainInputObject.properties, figureCheck: Type.Optional(explainInputBase) });

export function readingCheckContext(context: TranscriptContext): TranscriptContext {
	const last = context.messages.at(-1);
	if (last?.role !== "toolResult" || last.toolName !== "show_pdf" || last.isError ||
		!last.content.some(part => part.type === "image")) return context;
	const messages = context.messages.map(message => {
		if (message.role !== "system" || !message.toolsAdded) return message;
		const toolsAdded = message.toolsAdded.map(tool => {
			if (tool.name === "quiz") return { ...tool, parameters: readingQuiz };
			if (tool.name === "explain") return { ...tool, parameters: readingExplain };
			return tool;
		});
		return { ...message, toolsAdded };
	});
	return { ...context, messages };
}

/** Expand before normal tool validation. Both checks then use the existing
 * grading, question IDs, answer storage and single-wake batch handling. */
export function expandReadingCheck(message: AssistantMessage): AssistantMessage {
	if (message.stopReason !== "toolUse") return message;
	const calls = message.content.filter(part => part.type === "toolCall");
	const call = calls[0];
	if (calls.length !== 1 || !call || (call.name !== "quiz" && call.name !== "explain")) return message;
	const { figureCheck, ...first } = call.arguments;
	if (first.type !== "check" || typeof first.nodeId !== "string") return message;
	if (!figureCheck || typeof figureCheck !== "object" || !("question" in figureCheck)) return message;
	// Strict providers may pad optional fields with null inside nested calls.
	// Leave required fields to the same validation as standalone questions.
	const second = { ...figureCheck };
	for (const args of [first, second]) {
		if (args.details === null) delete args.details;
		if (args.multiSelect === null) delete args.multiSelect;
	}
	const content = [...message.content];
	content.splice(content.indexOf(call), 1, { ...call, arguments: first }, {
		type: "toolCall",
		name: call.name,
		id: "call_" + crypto.randomUUID().replaceAll("-", ""),
		arguments: { ...second, type: "check", nodeId: first.nodeId },
	});
	return { ...message, content };
}
