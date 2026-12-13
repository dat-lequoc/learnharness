"use client";

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** The core and controlled plugin pickers share the very same trigger renderer. */
export function ModelPickerPill({ children, className, ...props }: ComponentProps<"button">) {
	return <button type="button" {...props}
		className={cn(
			"flex h-6 items-center gap-1 whitespace-nowrap rounded-full border border-border/50 bg-card/55 px-2 font-ui text-xs transition-colors hover:border-border hover:bg-accent/70",
			"group-data-[ghost=true]/stats:gap-0.5 group-data-[ghost=true]/stats:border-0 group-data-[ghost=true]/stats:bg-transparent group-data-[ghost=true]/stats:px-1 group-data-[ghost=true]/stats:hover:bg-accent/60",
			"max-sm:gap-0.5 max-sm:border-0 max-sm:bg-transparent max-sm:px-1 max-sm:text-[11px]",
			className,
		)}>
		<span className="min-w-0 truncate text-card-foreground">{children}</span>
		<span aria-hidden className="shrink-0 text-xs text-muted-foreground">▾</span>
	</button>;
}
