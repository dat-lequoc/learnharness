import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildTunnelPageUrl } from "../src/core/contracts/tunnel.ts";
import { getTunnelStatus } from "../src/server/tunnel.ts";

describe("buildTunnelPageUrl", () => {
	it("combines tunnel origin and chat path cleanly", () => {
		assert.equal(
			buildTunnelPageUrl("https://foo-bar.trycloudflare.com/", "/chat/chat_mxaxwd2f_bff59efa"),
			"https://foo-bar.trycloudflare.com/chat/chat_mxaxwd2f_bff59efa",
		);
	});

	it("strips DSH /ports/p/<port> proxy prefix before joining", () => {
		assert.equal(
			buildTunnelPageUrl("https://foo-bar.trycloudflare.com", "/ports/p/3480/chat/chat_mxaxwd2f_bff59efa"),
			"https://foo-bar.trycloudflare.com/chat/chat_mxaxwd2f_bff59efa",
		);
		assert.equal(
			buildTunnelPageUrl("https://foo-bar.trycloudflare.com", "/ports/p/3480"),
			"https://foo-bar.trycloudflare.com/",
		);
	});
});

describe("getTunnelStatus", () => {
	it("prefers LH_PUBLIC_URL when explicitly configured", async () => {
		const prev = process.env.LH_PUBLIC_URL;
		process.env.LH_PUBLIC_URL = "https://learn.example.com/";
		try {
			const status = await getTunnelStatus();
			assert.equal(status.active, true);
			assert.equal(status.source, "env");
			assert.equal(status.url, "https://learn.example.com");
		} finally {
			if (prev === undefined) delete process.env.LH_PUBLIC_URL;
			else process.env.LH_PUBLIC_URL = prev;
		}
	});
});
