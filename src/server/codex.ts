import { codexRelayStatus } from "../agent/codex-relay.ts";
import { subscriptionRequestOrigin } from "./desktop-access.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** Read-only my-codex relay status for the Providers page. */
export async function codexConnectionStatus() {
	return codexRelayStatus();
}

/** Same-origin browser intent, not user authentication. No CORS grants. */
export async function codexConnectionResponse(
	request: Request,
	status = codexConnectionStatus,
): Promise<Response> {
	const origin = subscriptionRequestOrigin(request);
	const supplied = request.headers.get("origin");
	if (request.method !== "GET" || !origin
		|| request.headers.get("x-learnharness-codex") !== "1"
		|| request.headers.get("sec-fetch-site") === "cross-site"
		|| (supplied !== null && supplied !== origin)) {
		return Response.json({ error: "Codex status requires a same-origin LearnHarness request." }, { status: 403, headers: HEADERS });
	}
	try {
		return Response.json(await status(), { headers: HEADERS });
	} catch {
		return Response.json({ error: "Codex relay status could not be read." }, { status: 500, headers: HEADERS });
	}
}
