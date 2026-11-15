import { NextResponse } from "next/server";
import { discoverModels } from "@/src/server";

export async function POST(request: Request) {
	const { baseUrl, apiKey } = (await request.json().catch(() => ({}))) as {
		baseUrl?: string;
		apiKey?: string;
	};
	const result = await discoverModels(baseUrl ?? "", apiKey);
	return NextResponse.json(result);
}
