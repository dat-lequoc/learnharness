import {
	listPendingBashConfirmations,
	resolvePendingBashConfirmation,
} from "@/src/agent/tools/exec-tools";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	const url = new URL(request.url);
	const chatId = url.searchParams.get("chatId") || undefined;
	return Response.json({ pending: listPendingBashConfirmations(chatId) });
}

export async function POST(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "body must be JSON" }, { status: 400 });
	}
	const { id, decision } = (body ?? {}) as { id?: unknown; decision?: unknown };
	if (typeof id !== "string" || !id || (decision !== "allow" && decision !== "deny")) {
		return Response.json(
			{ error: 'body must be { id: string, decision: "allow" | "deny" }' },
			{ status: 400 },
		);
	}
	const ok = resolvePendingBashConfirmation(id, decision);
	return Response.json({ ok, id, decision });
}
