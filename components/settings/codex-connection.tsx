"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CodexRelayStatus } from "@/src/core";
import { Button } from "@/components/ui/button";

function isStatus(value: unknown): value is CodexRelayStatus {
	if (!value || typeof value !== "object") return false;
	const status = value as CodexRelayStatus;
	return typeof status.connected === "boolean"
		&& (status.profile === null || typeof status.profile === "string")
		&& (status.endpoint === null || typeof status.endpoint === "string")
		&& (status.modelCount === null || typeof status.modelCount === "number")
		&& (status.error === null || typeof status.error === "string");
}

export function codexConnectionLabel(status: CodexRelayStatus | null, busy = false): string {
	if (busy && !status) return "Checking…";
	if (!status) return "Status unavailable";
	if (!status.connected) return status.error ?? "my-codex relay unavailable — run `my-codex up` on the server machine.";
	const profile = status.profile ?? "default";
	const models = status.modelCount === null ? "" : ` · ${status.modelCount} models`;
	return `Connected via my-codex relay (${profile}${models})`;
}

export function CodexConnectionStatus() {
	const [status, setStatus] = useState<CodexRelayStatus | null>(null);
	const [busy, setBusy] = useState(false);
	const request = useRef<AbortController | null>(null);

	const read = useCallback(async () => {
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		setBusy(true);
		try {
			const response = await fetch("/api/codex", {
				cache: "no-store",
				signal: controller.signal,
				headers: { "x-learnharness-codex": "1" },
			});
			if (!response.ok) throw new Error("status unavailable");
			const value: unknown = await response.json();
			if (!isStatus(value)) throw new Error("invalid status");
			if (!controller.signal.aborted) setStatus(value);
		} catch {
			if (!controller.signal.aborted) setStatus(null);
		} finally {
			if (!controller.signal.aborted) setBusy(false);
		}
	}, []);

	useEffect(() => {
		void read();
		return () => request.current?.abort();
	}, [read]);

	return <div className="space-y-2" data-testid="codex-connection">
		<div className="flex flex-wrap items-center gap-3">
			<span className="font-prose text-(length:--lh-prose-size) text-foreground">OpenAI Codex</span>
			<span role="status" className="min-w-0 break-words text-xs text-muted-foreground">{codexConnectionLabel(status, busy)}</span>
			<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => void read()} data-testid="codex-check-again">Check again</Button>
		</div>
		<p className="text-xs leading-relaxed text-muted-foreground">LearnHarness sends OpenAI Codex requests to the ch-relay API inside my-codex, using the active my-codex profile&apos;s license key. Start or repair it on the server machine with <code className="font-mono">my-codex up</code>; the relay is published on <code className="font-mono">127.0.0.1:11506/v1</code> by default.</p>
	</div>;
}
