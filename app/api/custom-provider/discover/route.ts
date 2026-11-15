
import { NextResponse } from "next/server";
import { discoverModels } from "../../../src/server/custom-provider.ts";
import { readSettings } from "../../../src/store/settings.ts";

export async function POST(request: Request) {
    const { baseUrl, apiKey } = await request.json();
    const result = await discoverModels(baseUrl, apiKey);
    return NextResponse.json(result);
}
