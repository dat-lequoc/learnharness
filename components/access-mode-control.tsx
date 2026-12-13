"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	CheckIcon,
	FilePenIcon,
	ShieldAlertIcon,
	ShieldCheckIcon,
} from "lucide-react";
import {
	DEFAULT_ACCESS_MODE,
	isAccessMode,
	type AccessMode,
	type PendingBashConfirmation,
} from "@/src/core";
import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";

export const ACCESS_MODE_OPTIONS: ReadonlyArray<{
	value: AccessMode;
	label: string;
	Icon: typeof ShieldCheckIcon;
}> = [
	{ value: "read-only", label: "Read Only", Icon: ShieldCheckIcon },
	{ value: "workspace-write", label: "Workspace Write", Icon: FilePenIcon },
	{ value: "full-access", label: "Full access", Icon: ShieldAlertIcon },
];

// Shared in-memory state across mounted controls in the same tab
let cachedMode: AccessMode = DEFAULT_ACCESS_MODE;
const modeSubscribers = new Set<(m: AccessMode) => void>();

function notifyModeSubscribers(next: AccessMode) {
	cachedMode = next;
	for (const sub of modeSubscribers) sub(next);
}

export function AccessModeControl() {
	const [mode, setMode] = useState<AccessMode>(cachedMode);
	const [open, setOpen] = useState(false);
	const containerRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		modeSubscribers.add(setMode);
		fetch("/api/access-mode")
			.then((r) => r.json() as Promise<{ mode?: unknown }>)
			.then((body) => {
				if (isAccessMode(body?.mode)) {
					notifyModeSubscribers(body.mode);
				}
			})
			.catch(() => {});
		return () => {
			modeSubscribers.delete(setMode);
		};
	}, []);

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (e: PointerEvent) => {
			if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
				setOpen(false);
			}
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				setOpen(false);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [open]);

	const selectMode = (next: AccessMode) => {
		notifyModeSubscribers(next);
		setOpen(false);
		void fetch("/api/access-mode", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ mode: next }),
		}).catch(() => {});
	};

	const active = ACCESS_MODE_OPTIONS.find((o) => o.value === mode) ?? ACCESS_MODE_OPTIONS[2]!;
	const ActiveIcon = active.Icon;

	return (
		<div ref={containerRef} className="relative shrink-0" data-testid="access-mode-control">
			<Hint label={`Permissions: ${active.label}`} side="top">
				<button
					type="button"
					data-testid="access-mode-trigger"
					aria-expanded={open}
					onClick={() => setOpen((o) => !o)}
					className={cn(
						"flex h-6 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full border border-border/50 bg-card/55 px-2 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent/70 hover:text-foreground cursor-pointer",
						"group-data-[compact=true]/stats:w-6 group-data-[compact=true]/stats:px-0",
						"group-data-[ghost=true]/stats:w-5 group-data-[ghost=true]/stats:border-0 group-data-[ghost=true]/stats:bg-transparent group-data-[ghost=true]/stats:px-0 group-data-[ghost=true]/stats:hover:bg-accent/60",
						"max-sm:w-5 max-sm:border-0 max-sm:bg-transparent max-sm:px-0",
					)}
				>
					<ActiveIcon className="size-3.5 shrink-0" />
					<span className="max-sm:sr-only group-data-[compact=true]/stats:sr-only">{active.label}</span>
					<span aria-hidden className="text-xs text-muted-foreground max-sm:hidden group-data-[compact=true]/stats:hidden">▾</span>
				</button>
			</Hint>

			{open && (
				<div
					data-testid="access-mode-menu"
					role="menu"
					className="absolute bottom-full right-0 z-50 mb-1.5 min-w-[11.5rem] rounded-xl border border-border bg-card p-1.5 text-xs shadow-xl"
				>
					{ACCESS_MODE_OPTIONS.map((opt) => {
						const Icon = opt.Icon;
						const selected = opt.value === mode;
						return (
							<button
								key={opt.value}
								type="button"
								role="menuitem"
								data-testid={`access-mode-option-${opt.value}`}
								onClick={() => selectMode(opt.value)}
								className={cn(
									"flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer",
									selected
										? "bg-accent text-foreground font-medium"
										: "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
								)}
							>
								<span className="flex items-center gap-2">
									<Icon className="size-4 shrink-0" />
									<span>{opt.label}</span>
								</span>
								{selected && <CheckIcon className="size-3.5 shrink-0 text-foreground" />}
							</button>
						);
					})}
				</div>
			)}
		</div>
	);
}

export function BashConfirmBanner({
	busy,
	initialPending,
}: {
	busy?: boolean;
	initialPending?: readonly PendingBashConfirmation[];
}) {
	const [pending, setPending] = useState<readonly PendingBashConfirmation[]>(initialPending ?? []);
	const [submittingId, setSubmittingId] = useState<string | null>(null);

	const poll = useCallback(async () => {
		try {
			const res = await fetch("/api/bash-confirm");
			if (!res.ok) return;
			const body = (await res.json()) as { pending?: PendingBashConfirmation[] };
			if (Array.isArray(body.pending)) {
				setPending(body.pending);
			}
		} catch {
			/* ignore transient poll error */
		}
	}, []);

	useEffect(() => {
		void poll();
		if (!busy) return;
		const timer = setInterval(() => {
			void poll();
		}, 600);
		return () => clearInterval(timer);
	}, [busy, poll]);

	const decide = async (id: string, decision: "allow" | "deny") => {
		setSubmittingId(id);
		try {
			await fetch("/api/bash-confirm", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ id, decision }),
			});
			setPending((prev) => prev.filter((p) => p.id !== id));
		} finally {
			setSubmittingId(null);
		}
	};

	const list = initialPending ?? pending;
	if (list.length === 0) return null;

	return (
		<div data-testid="bash-confirm-banner" className="flex flex-col gap-2 px-2.5 pt-2.5 pb-1">
			{list.map((item) => (
				<div
					key={item.id}
					data-testid="bash-confirm-card"
					className="flex flex-col gap-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-foreground"
				>
					<div className="flex items-center justify-between gap-2">
						<span className="flex items-center gap-1.5 font-medium text-warning">
							<ShieldAlertIcon className="size-4 shrink-0" />
							<span>Confirm destructive command ({item.reason})</span>
						</span>
						<span className="truncate max-w-[14rem] font-mono text-[11px] text-muted-foreground">
							{item.workdir}
						</span>
					</div>
					<pre className="overflow-x-auto rounded-lg border border-border/60 bg-background/80 px-2.5 py-1.5 font-mono text-xs text-foreground">
						{item.command}
					</pre>
					<div className="flex items-center justify-end gap-2">
						<button
							type="button"
							data-testid="bash-confirm-deny"
							disabled={submittingId === item.id}
							onClick={() => void decide(item.id, "deny")}
							className="rounded-lg border border-border bg-secondary px-3 py-1.5 font-ui text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50 cursor-pointer"
						>
							Deny
						</button>
						<button
							type="button"
							data-testid="bash-confirm-allow"
							disabled={submittingId === item.id}
							onClick={() => void decide(item.id, "allow")}
							className="rounded-lg bg-warning px-3 py-1.5 font-ui text-xs font-medium text-background transition-colors hover:bg-warning/90 disabled:opacity-50 cursor-pointer"
						>
							Allow & Run
						</button>
					</div>
				</div>
			))}
		</div>
	);
}
