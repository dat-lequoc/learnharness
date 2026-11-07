import { isAccessMode } from "@/src/core/access-mode";
import { readAccessMode, writeAccessMode } from "@/src/agent/tools/exec-tools";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ mode: readAccessMode() });
}

export async function PUT(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "body must be JSON" }, { status: 400 });
	}
	const mode = (body as { mode?: unknown } | null)?.mode;
	if (!isAccessMode(mode)) {
		return Response.json(
			{ error: 'mode must be "read-only", "workspace-write", or "full-access"' },
			{ status: 400 },
		);
	}
	return Response.json({ mode: writeAccessMode(mode) });
}
