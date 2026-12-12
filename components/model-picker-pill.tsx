"use client";

import type { ComponentProps } from "react";

/** The core and controlled plugin pickers share the very same trigger renderer. */
export function ModelPickerPill({ children, ...props }: ComponentProps<"button">) {
	return <button type="button" {...props}
		className="flex items-center gap-1.5 rounded-full border bg-card/85 px-2.5 py-1 font-ui text-xs shadow-lg backdrop-blur transition-colors hover:border-border hover:bg-muted max-sm:max-w-[6.75rem] max-sm:gap-0.5 max-sm:border-0 max-sm:bg-transparent max-sm:px-1 max-sm:py-0.5 max-sm:text-[11px] max-sm:shadow-none max-sm:backdrop-blur-none max-sm:[&>span:first-child]:truncate">
		<span className="text-card-foreground">{children}</span>
		<span aria-hidden className="text-xs text-muted-foreground">▾</span>
	</button>;
}
