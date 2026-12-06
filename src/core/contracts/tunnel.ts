/** Public remote-access tunnel status (Cloudflare Quick Tunnel or LH_PUBLIC_URL). */
export interface TunnelStatus {
	active: boolean;
	/** Public HTTPS origin without trailing slash, e.g. https://xxxx.trycloudflare.com */
	url: string | null;
	source: "env" | "cloudflared" | "none";
	serviceName: string;
	serviceAvailable: boolean;
	error?: string;
}

export type TunnelAction = "start" | "stop" | "restart";

const DSH_PORT_PROXY_RE = /^\/ports\/p\/\d+(?=\/|$)/;

/** Combine a public tunnel origin with a LearnHarness pathname (stripping any DSH
 *  `/ports/p/<port>` proxy prefix so the tunnel link always targets LearnHarness directly). */
export function buildTunnelPageUrl(baseUrl: string, pathname: string): string {
	const origin = baseUrl.replace(/\/+$/, "");
	const stripped = pathname.replace(DSH_PORT_PROXY_RE, "") || "/";
	const normalizedPath = stripped.startsWith("/") ? stripped : `/${stripped}`;
	return normalizedPath === "/" ? `${origin}/` : `${origin}${normalizedPath}`;
}
