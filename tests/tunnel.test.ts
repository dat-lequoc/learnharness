import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildTunnelPageUrl } from "../src/core/contracts/tunnel.ts";
import { browserAPIRefusal, browserHostAllowed } from "../src/server/desktop-access.ts";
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

describe("Cloudflared host & TLS-terminated same-origin policy", () => {
	it("rejects trycloudflare hosts unless LH_ALLOW_TUNNEL_HOST=1", () => {
		assert.equal(browserHostAllowed("demo-link.trycloudflare.com", {}), false);
		assert.equal(browserHostAllowed("demo-link.trycloudflare.com", { LH_ALLOW_TUNNEL_HOST: "1" }), true);
		assert.equal(browserHostAllowed("evil.example.com", { LH_ALLOW_TUNNEL_HOST: "1" }), false);
		assert.equal(browserHostAllowed("learn.example.com", { LH_PUBLIC_URL: "https://learn.example.com" }), true);
	});

	it("allows same-origin HTTPS POST behind Cloudflared TLS termination while blocking cross-site writes", () => {
		const env = { LH_ALLOW_TUNNEL_HOST: "1" };
		const sameOriginPost = new Request("http://demo-link.trycloudflare.com/api/chat", {
			method: "POST",
			headers: {
				host: "demo-link.trycloudflare.com",
				"x-forwarded-proto": "https",
				origin: "https://demo-link.trycloudflare.com",
				"sec-fetch-site": "same-origin",
			},
		});
		assert.equal(browserAPIRefusal(sameOriginPost, env), undefined);

		const crossSitePost = new Request("http://demo-link.trycloudflare.com/api/chat", {
			method: "POST",
			headers: {
				host: "demo-link.trycloudflare.com",
				"x-forwarded-proto": "https",
				origin: "https://attacker.example",
				"sec-fetch-site": "cross-site",
			},
		});
		assert.match(browserAPIRefusal(crossSitePost, env) ?? "", /Cross-site/);
	});
});
