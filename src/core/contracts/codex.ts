/** Client-safe my-codex relay status. No credential material leaves the server. */
export interface CodexRelayStatus {
	connected: boolean;
	profile: string | null;
	endpoint: string | null;
	modelCount: number | null;
	error: string | null;
}
