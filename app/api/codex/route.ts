import { codexConnectionResponse } from "@/src/server";

export async function GET(request: Request) {
	return codexConnectionResponse(request);
}
