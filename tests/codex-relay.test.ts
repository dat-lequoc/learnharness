import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, beforeEach } from "node:test";

const root = mkdtempSync(join(tmpdir(), "lh-codex-relay-"));
const stateDir = join(root, ".my-codex");
const licenseDir = join(stateDir, "profiles", "default", "home", ".ch-relay");
const licenseFile = join(licenseDir, "license.key");
mkdirSync(licenseDir, { recursive: true });
writeFileSync(join(stateDir, "default"), "default\n", { mode: 0o600 });
const previousEnv = {
	MY_CODEX_STATE: process.env.MY_CODEX_STATE,
	LH_CODEX_RELAY_URL: process.env.LH_CODEX_RELAY_URL,
	LH_CODEX_RELAY_LICENSE_FILE: process.env.LH_CODEX_RELAY_LICENSE_FILE,
};
process.env.MY_CODEX_STATE = stateDir;
process.env.LH_CODEX_RELAY_URL = "http://relay.test/v1";
delete process.env.LH_CODEX_RELAY_LICENSE_FILE;

const {
	CODEX_PROVIDER,
	codexRelayAvailable,
	codexRelayConfig,
	codexRelayLicense,
	codexRelayStatus,
	createCodexRelayProvider,
} = await import("../src/agent/codex-relay.ts");
const { codexConnectionResponse } = await import("../src/server/codex.ts");
const { piEngineForSpec } = await import("../src/agent/models.ts");
const { normalizeContext } = await import("@earendil-works/pi-ai");

function writeLicense(key = "lk_test") {
	writeFileSync(licenseFile, key + "\n", { mode: 0o600 });
}

function removeLicense() {
	rmSync(licenseFile, { force: true });
}

after(() => {
	for (const [key, value] of Object.entries(previousEnv)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

beforeEach(removeLicense);

test("resolves the active my-codex profile and license", () => {
	writeLicense();
	assert.equal(codexRelayAvailable(), true);
	assert.equal(codexRelayLicense(), "lk_test");
	const config = codexRelayConfig();
	assert.equal(config.profile, "default");
	assert.equal(config.licenseFile, licenseFile);
	assert.equal(config.endpoint, "http://relay.test/v1");
	removeLicense();
	assert.equal(codexRelayAvailable(), false);
});

test("status accepts the license via the relay model list", async () => {
	writeLicense();
	let seenAuthorization: string | null = null;
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (input, init) => {
		assert.equal(String(input), "http://relay.test/v1/models");
		seenAuthorization = new Headers(init?.headers).get("authorization");
		return Response.json({ object: "list", data: [{ id: "gpt-6.3-astra" }] });
	}) as typeof fetch;
	try {
		assert.deepEqual(await codexRelayStatus(), {
			connected: true,
			profile: "default",
			endpoint: "http://relay.test/v1",
			modelCount: 1,
			error: null,
		});
		assert.equal(seenAuthorization, "Bearer lk_test");
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("status explains missing and rejected licenses", async () => {
	const missing = await codexRelayStatus();
	assert.equal(missing.connected, false);
	assert.match(missing.error ?? "", /No my-codex relay license/);
	writeLicense();
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async () => Response.json({ error: "invalid_token" }, { status: 401 })) as typeof fetch;
	try {
		const rejected = await codexRelayStatus();
		assert.equal(rejected.connected, false);
		assert.match(rejected.error ?? "", /rejected the license/);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("provider uses the relay Responses API and resolves the license", async () => {
	writeLicense();
	const provider = createCodexRelayProvider();
	assert.equal(provider.id, CODEX_PROVIDER);
	const model = provider.getModels().find((entry) => entry.id === "gpt-6.3-astra");
	assert.ok(model);
	assert.equal(model!.api, "openai-responses");
	assert.equal(model!.baseUrl, "http://relay.test/v1");
	const resolve = provider.auth.apiKey?.resolve;
	assert.ok(resolve);
	const resolved = await resolve({ signal: new AbortController().signal } as never);
	assert.equal(resolved?.auth.apiKey, "lk_test");
});

test("status response enforces same-origin and returns relay status without secrets", async () => {
	writeLicense("lk_secret_test");
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async () => Response.json({ data: [{ id: "gpt-6.3-astra" }] })) as typeof fetch;
	try {
		const ok = await codexConnectionResponse(new Request("http://localhost:3000/api/codex", {
			headers: { origin: "http://localhost:3000", "sec-fetch-site": "same-origin", "x-learnharness-codex": "1" },
		}));
		assert.equal(ok.status, 200);
		const body = await ok.json();
		assert.equal(body.connected, true);
		assert(!JSON.stringify(body).includes("lk_secret_test"));
		for (const request of [
			new Request("http://localhost:3000/api/codex"),
			new Request("http://localhost:3000/api/codex", { headers: { origin: "https://other.invalid", "x-learnharness-codex": "1" } }),
			new Request("http://localhost:3000/api/codex", { headers: { "sec-fetch-site": "cross-site", "x-learnharness-codex": "1" } }),
		]) {
			assert.equal((await codexConnectionResponse(request)).status, 403);
		}
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("a transient relay 502 upstream_unreachable is retried", async () => {
	writeLicense();
	let calls = 0;
	const item = {
		type: "message",
		id: "msg_retry",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text: "OK", annotations: [] }],
	};
	const events = [
		{ type: "response.created", response: { id: "resp_retry" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
		{ type: "response.content_part.added", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
		{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "OK" },
		{ type: "response.output_item.done", output_index: 0, item },
		{ type: "response.completed", response: { id: "resp_retry", status: "completed", output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
	];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (input) => {
		calls += 1;
		assert.equal(String(input), "http://relay.test/v1/responses");
		if (calls === 1) {
			return new Response(JSON.stringify({ message: "Upstream unreachable, try again.", type: "upstream_unreachable", code: "upstream_unreachable" }), {
				status: 502,
				headers: { "content-type": "application/json" },
			});
		}
		return new Response(events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join(""), {
			headers: { "content-type": "text/event-stream" },
		});
	}) as typeof fetch;
	try {
		const engine = piEngineForSpec({ provider: CODEX_PROVIDER, id: "gpt-6.3-astra", thinkingLevel: "low" });
		const result = await engine.streamFn(engine.model, normalizeContext({ messages: [{ role: "user", content: "Reply with OK", timestamp: 1 }] }), { timeoutMs: 10_000 }).result();
		assert.equal(calls, 2);
		assert.equal(result.stopReason, "stop");
		assert.ok(result.content.some((part) => part.type === "text" && part.text === "OK"));
	} finally {
		globalThis.fetch = originalFetch;
	}
});
