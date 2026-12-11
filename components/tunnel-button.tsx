"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
	CheckIcon,
	CopyIcon,
	ExternalLinkIcon,
	PlayIcon,
	RefreshCwIcon,
	RotateCwIcon,
	SmartphoneIcon,
	SquareIcon,
} from "lucide-react";
import { buildTunnelPageUrl, type TunnelAction, type TunnelStatus } from "@/src/core";
import { cn } from "@/lib/utils";
import { Hint } from "@/components/ui/hint";
import { MenuShell } from "@/components/menu-shell";
import { blurAfterPointerClick } from "@/components/focus-hygiene";

async function copyUrlToClipboard(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		/* fallback for non-HTTPS origins */
	}
	try {
		const ta = document.createElement("textarea");
		ta.value = text;
		ta.setAttribute("readonly", "");
		ta.style.position = "fixed";
		ta.style.opacity = "0";
		document.body.appendChild(ta);
		ta.select();
		const ok = document.execCommand("copy");
		ta.remove();
		return ok;
	} catch {
		return false;
	}
}

export function TunnelButton({
	chatId,
	variant = "topbar",
}: {
	chatId?: string;
	variant?: "topbar" | "sidebar";
}) {
	const pathname = usePathname() || "/";
	const [open, setOpen] = useState(false);
	const [status, setStatus] = useState<TunnelStatus | null>(null);
	const [loading, setLoading] = useState(false);
	const [acting, setActing] = useState<TunnelAction | null>(null);
	const [copied, setCopied] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const copyTimerRef = useRef<number | undefined>(undefined);

	const refresh = useCallback(async () => {
		setLoading(true);
		try {
			const res = await fetch("/api/tunnel", { cache: "no-store" });
			if (res.ok) {
				setStatus((await res.json()) as TunnelStatus);
			}
		} catch {
			// keep prior status
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void refresh();
		return () => window.clearTimeout(copyTimerRef.current);
	}, [refresh]);

	const runAction = async (action: TunnelAction) => {
		setActing(action);
		try {
			const res = await fetch("/api/tunnel", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action }),
			});
			if (res.ok) {
				setStatus((await res.json()) as TunnelStatus);
			}
		} finally {
			setActing(null);
		}
	};

	const targetPath = chatId ? `/chat/${chatId}` : pathname;
	const fullUrl = status?.url ? buildTunnelPageUrl(status.url, targetPath) : null;

	const handleCopy = () => {
		if (!fullUrl) return;
		void copyUrlToClipboard(fullUrl).then((ok) => {
			if (!ok) return;
			setCopied(true);
			window.clearTimeout(copyTimerRef.current);
			copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
		});
	};

	const toggleOpen = (e: React.MouseEvent<HTMLButtonElement>) => {
		blurAfterPointerClick(e);
		const next = !open;
		setOpen(next);
		if (next) void refresh();
	};

	const active = Boolean(status?.active && fullUrl);

	return (
		<div className="lh-no-drag shrink-0">
			{variant === "topbar" ? (
				<Hint label="Phone / Cloudflared link" side="bottom">
					<button
						ref={triggerRef}
						type="button"
						data-testid="tunnel-button"
						aria-expanded={open}
						onClick={toggleOpen}
						className={cn(
							"flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium uppercase tracking-wide transition-colors",
							open
								? "border-border bg-accent text-foreground"
								: "border-border/80 text-muted-foreground hover:border-border hover:text-foreground",
						)}
					>
						<SmartphoneIcon className="size-3.5" aria-hidden />
						<span className="hidden xl:inline">Phone</span>
						<span
							aria-hidden
							className={cn(
								"size-1.5 rounded-full",
								active ? "bg-success" : "bg-muted-foreground/40",
							)}
						/>
					</button>
				</Hint>
			) : (
				<Hint label="Phone / Cloudflared link" side="right">
					<button
						ref={triggerRef}
						type="button"
						data-testid="tunnel-button-sidebar"
						aria-expanded={open}
						onClick={toggleOpen}
						className="flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<SmartphoneIcon className="size-3" aria-hidden />
						<span>Phone</span>
						<span
							aria-hidden
							className={cn(
								"size-1.5 rounded-full",
								active ? "bg-success" : "bg-muted-foreground/40",
							)}
						/>
					</button>
				</Hint>
			)}

			{open && (
				<MenuShell
					anchorRef={triggerRef}
					testid="tunnel-popover"
					preferredSide={variant === "topbar" ? "down" : "up"}
					align={variant === "topbar" ? "right" : "left"}
					menuClass="w-80 max-w-[calc(100vw-1rem)] rounded-xl border border-border bg-card p-3 text-xs text-card-foreground shadow-xl"
					onClose={() => {
						setOpen(false);
						return "closed";
					}}
				>
					<div className="flex items-center justify-between gap-2">
						<div className="flex items-center gap-1.5 font-medium text-foreground">
							<SmartphoneIcon className="size-3.5 text-primary" aria-hidden />
							<span>Cloudflared Link</span>
						</div>
						<div className="flex items-center gap-1.5">
							<span
								className={cn(
									"rounded-full px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide",
									active ? "bg-success/15 text-success" : "bg-muted text-muted-foreground",
								)}
							>
								{status?.source === "env" ? "Custom URL" : active ? "Live" : "Off"}
							</span>
							<button
								type="button"
								aria-label="Refresh tunnel status"
								title="Refresh"
								disabled={loading || acting !== null}
								onClick={() => void refresh()}
								className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
							>
								<RefreshCwIcon className={cn("size-3", loading && "animate-spin")} />
							</button>
						</div>
					</div>

					{fullUrl ? (
						<>
							<div className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1.5">
								<input
									type="text"
									readOnly
									value={fullUrl}
									aria-label="Public Cloudflared URL"
									data-testid="tunnel-url-input"
									onFocus={(e) => e.currentTarget.select()}
									className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-foreground outline-none"
								/>
							</div>

							<div className="mt-2 flex flex-wrap items-center gap-1.5">
								<button
									type="button"
									data-testid="tunnel-copy"
									onClick={handleCopy}
									className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-primary px-2.5 py-1.5 font-medium text-primary-foreground transition-opacity hover:opacity-90"
								>
									{copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
									<span>{copied ? "Copied!" : chatId ? "Copy chat link" : "Copy link"}</span>
								</button>
								<a
									href={fullUrl}
									target="_blank"
									rel="noreferrer"
									title="Open in new tab"
									className="flex items-center gap-1 rounded-lg border border-border px-2 py-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
								>
									<ExternalLinkIcon className="size-3.5" />
									<span>Open</span>
								</a>
							</div>
						</>
					) : (
						<p className="mt-2 text-muted-foreground">
							{loading
								? "Checking tunnel…"
								: status?.serviceAvailable
									? "Cloudflare tunnel is currently stopped."
									: "No Cloudflared tunnel service detected."}
						</p>
					)}

					{status?.error && (
						<p className="mt-2 text-[11px] text-error" role="alert">
							{status.error}
						</p>
					)}

					{status?.source !== "env" && status?.serviceAvailable && (
						<div className="mt-2.5 flex items-center gap-1.5 border-t border-border/70 pt-2">
							{active ? (
								<>
									<button
										type="button"
										disabled={acting !== null}
										onClick={() => void runAction("restart")}
										className="flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
									>
										<RotateCwIcon className={cn("size-3", acting === "restart" && "animate-spin")} />
										<span>{acting === "restart" ? "Rotating…" : "New URL"}</span>
									</button>
									<button
										type="button"
										disabled={acting !== null}
										onClick={() => void runAction("stop")}
										className="ml-auto flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-error disabled:opacity-50"
									>
										<SquareIcon className="size-3" />
										<span>{acting === "stop" ? "Stopping…" : "Stop"}</span>
									</button>
								</>
							) : (
								<button
									type="button"
									disabled={acting !== null}
									onClick={() => void runAction("start")}
									className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-accent/50 px-2.5 py-1.5 font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
								>
									<PlayIcon className="size-3" />
									<span>{acting === "start" ? "Starting tunnel…" : "Start Cloudflared tunnel"}</span>
								</button>
							)}
						</div>
					)}

					<p className="mt-2 text-[10px] leading-snug text-muted-foreground">
						Stays stable across LearnHarness rebuilds and restarts. Keep this link private.
					</p>
				</MenuShell>
			)}
		</div>
	);
}
