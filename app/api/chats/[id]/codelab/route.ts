import { isCodeLabSession, newCodeLabContextMessage, type LhMessage } from "@/src/core";
import { getChat, getPluginHost, isTurnRunning, stores } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const chat = getChat(id);
	if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	if (chat.kind === "practice") {
		return Response.json({ error: "Code Lab mode applies to teaching sessions." }, { status: 400 });
	}
	if (isTurnRunning(id)) {
		return Response.json({ error: "Wait for the current turn to finish before switching Code Lab mode." }, { status: 409 });
	}
	const body = (await req.json().catch(() => ({}))) as { enabled?: unknown } | null;
	const current = isCodeLabSession(chat.messages);
	const nextEnabled = typeof body?.enabled === "boolean" ? body.enabled : !current;

	if (nextEnabled) {
		try {
			const host = await getPluginHost();
			await host.setEnabled("coding-questions", true);
		} catch {
			// ignore
		}
	}

	const marker = newCodeLabContextMessage(nextEnabled);
	const messages: LhMessage[] = [...chat.messages];
	// Place before any trailing assistant message with an open tool call so parked
	// processes keep a clean trailing slice, or update in place at the head if no turns ran yet.
	const existingHeadIdx = messages.findIndex(
		(m) => m.role === "custom" && m.customType === "codelab-context",
	);
	const hasAssistantTurn = messages.some((m) => m.role === "assistant");
	if (!hasAssistantTurn && existingHeadIdx >= 0) {
		messages[existingHeadIdx] = marker;
	} else {
		const lastIdx = messages.length - 1;
		if (lastIdx >= 0 && messages[lastIdx]?.role === "assistant") {
			messages.splice(lastIdx, 0, marker);
		} else {
			messages.push(marker);
		}
	}
	stores.chatStore.saveMessages(id, messages);
	return Response.json({ enabled: nextEnabled });
}
