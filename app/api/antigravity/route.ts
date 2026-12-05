import {
	antigravityStatus,
	applyAntigravityDefaultSlots,
	selectAntigravityProfile,
	setAntigravityEnabled,
} from "@/src/server";

export async function GET(request: Request) {
	const url = new URL(request.url);
	const refresh = url.searchParams.get("refresh") === "1";
	const status = await antigravityStatus({ refreshQuota: refresh, refreshModels: refresh });
	return Response.json(status, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	let body: Record<string, unknown> = {};
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return Response.json({ error: "Invalid JSON body." }, { status: 400 });
	}

	const action = body.action;
	try {
		let refresh = false;
		switch (action) {
			case "enable": {
				setAntigravityEnabled(true);
				refresh = true;
				break;
			}
			case "disable": {
				setAntigravityEnabled(false);
				break;
			}
			case "select": {
				const profile =
					typeof body.profile === "string"
						? body.profile
						: typeof body.accountId === "string"
							? body.accountId
							: "";
				if (!profile.trim()) {
					return Response.json({ error: "Missing profile." }, { status: 400 });
				}
				selectAntigravityProfile(profile);
				refresh = true;
				break;
			}
			case "refresh": {
				refresh = true;
				break;
			}
			case "apply-defaults": {
				setAntigravityEnabled(true);
				applyAntigravityDefaultSlots();
				break;
			}
			default:
				return Response.json({ error: `Unknown action "${String(action)}".` }, { status: 400 });
		}
		const status = await antigravityStatus({ refreshQuota: refresh, refreshModels: refresh });
		return Response.json(status, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return Response.json({ error: message }, { status: 400 });
	}
}
