import { execFileSync } from "node:child_process";
import type { TunnelAction, TunnelStatus } from "../core/contracts/tunnel.ts";

const DEFAULT_SERVICE_NAME = "cloudflared-learnharness.service";
const DEFAULT_METRICS_URL = "http://127.0.0.1:3481/quicktunnel";
const TRYCLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/gi;

function serviceName(): string {
	return process.env.LH_CLOUDFLARED_SERVICE?.trim() || DEFAULT_SERVICE_NAME;
}

function metricsUrl(): string {
	return process.env.LH_CLOUDFLARED_METRICS_URL?.trim() || DEFAULT_METRICS_URL;
}

function normalizeOrigin(raw: string): string | null {
	const trimmed = raw.trim().replace(/\/+$/, "");
	if (!trimmed) return null;
	try {
		const u = new URL(trimmed.startsWith("http://") || trimmed.startsWith("https://") ? trimmed : `https://${trimmed}`);
		if (u.protocol !== "https:" && u.protocol !== "http:") return null;
		return u.origin;
	} catch {
		return null;
	}
}

function runSystemctl(args: string[]): { ok: boolean; stdout: string; stderr: string } {
	try {
		const stdout = execFileSync("systemctl", ["--user", ...args], {
			encoding: "utf8",
			timeout: 5_000,
			stdio: ["ignore", "pipe", "pipe"],
		});
		return { ok: true, stdout: stdout.trim(), stderr: "" };
	} catch (err) {
		const e = err as { stdout?: string; stderr?: string; message?: string };
		return {
			ok: false,
			stdout: typeof e.stdout === "string" ? e.stdout.trim() : "",
			stderr: typeof e.stderr === "string" ? e.stderr.trim() : e.message ?? "systemctl failed",
		};
	}
}

function isServiceAvailable(unit: string): boolean {
	return runSystemctl(["cat", unit]).ok;
}

function isServiceActive(unit: string): boolean {
	const res = runSystemctl(["is-active", unit]);
	return res.ok && res.stdout === "active";
}

async function fetchQuickTunnelHostname(): Promise<string | null> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 1500);
	try {
		const res = await fetch(metricsUrl(), { signal: controller.signal, cache: "no-store" });
		if (!res.ok) return null;
		const data = (await res.json()) as { hostname?: unknown };
		if (typeof data.hostname === "string" && data.hostname.trim()) {
			return normalizeOrigin(`https://${data.hostname.trim()}`);
		}
		return null;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

function readTunnelUrlFromJournal(unit: string): string | null {
	try {
		const out = execFileSync("journalctl", ["--user", "-u", unit, "-n", "40", "--no-pager"], {
			encoding: "utf8",
			timeout: 3_000,
			stdio: ["ignore", "pipe", "ignore"],
		});
		const matches = out.match(TRYCLOUDFLARE_RE);
		if (!matches || matches.length === 0) return null;
		return normalizeOrigin(matches[matches.length - 1]!);
	} catch {
		return null;
	}
}

export async function getTunnelStatus(): Promise<TunnelStatus> {
	const unit = serviceName();
	const configured = process.env.LH_PUBLIC_URL?.trim();
	if (configured) {
		const origin = normalizeOrigin(configured);
		if (origin) {
			return {
				active: true,
				url: origin,
				source: "env",
				serviceName: unit,
				serviceAvailable: true,
			};
		}
	}

	const liveFromMetrics = await fetchQuickTunnelHostname();
	if (liveFromMetrics) {
		return {
			active: true,
			url: liveFromMetrics,
			source: "cloudflared",
			serviceName: unit,
			serviceAvailable: isServiceAvailable(unit),
		};
	}

	const available = isServiceAvailable(unit);
	if (available && isServiceActive(unit)) {
		const fromJournal = readTunnelUrlFromJournal(unit);
		return {
			active: Boolean(fromJournal),
			url: fromJournal,
			source: fromJournal ? "cloudflared" : "none",
			serviceName: unit,
			serviceAvailable: true,
			...(fromJournal ? {} : { error: "Tunnel service is starting; try refreshing in a moment." }),
		};
	}

	return {
		active: false,
		url: null,
		source: "none",
		serviceName: unit,
		serviceAvailable: available,
	};
}

export async function controlTunnel(action: TunnelAction): Promise<TunnelStatus> {
	const unit = serviceName();
	if (!isServiceAvailable(unit)) {
		return {
			active: false,
			url: null,
			source: "none",
			serviceName: unit,
			serviceAvailable: false,
			error: `Systemd user unit ${unit} is not installed on this host.`,
		};
	}

	const res = runSystemctl([action, unit]);
	if (!res.ok) {
		return {
			...(await getTunnelStatus()),
			error: res.stderr || `Failed to ${action} ${unit}`,
		};
	}

	if (action === "stop") {
		return {
			active: false,
			url: null,
			source: "none",
			serviceName: unit,
			serviceAvailable: true,
		};
	}

	// Wait up to ~8s for cloudflared to register a quick-tunnel hostname
	const deadline = Date.now() + 8_000;
	while (Date.now() < deadline) {
		const status = await getTunnelStatus();
		if (status.active && status.url) return status;
		await new Promise((r) => setTimeout(r, 400));
	}

	const finalStatus = await getTunnelStatus();
	return {
		...finalStatus,
		...(finalStatus.url ? {} : { error: "Tunnel started but Cloudflare hostname is still initializing — click refresh." }),
	};
}
