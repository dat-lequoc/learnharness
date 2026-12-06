import { controlTunnel, getTunnelStatus } from "@/src/server";
import type { TunnelAction } from "@/src/core";

const VALID_ACTIONS = new Set<TunnelAction>(["start", "stop", "restart"]);

export async function GET() {
	const status = await getTunnelStatus();
	return Response.json(status);
}

export async function POST(req: Request) {
	let body: unknown;
	try {
		body = await req.json();
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const action = (body as { action?: unknown } | null)?.action;
	if (typeof action !== "string" || !VALID_ACTIONS.has(action as TunnelAction)) {
		return Response.json({ error: 'Body must be { action: "start" | "stop" | "restart" }' }, { status: 400 });
	}
	const status = await controlTunnel(action as TunnelAction);
	return Response.json(status);
}
