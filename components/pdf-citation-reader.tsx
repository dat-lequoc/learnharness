"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ExternalLinkIcon, Maximize2Icon, XIcon } from "lucide-react";
import type { PluginSurfaceTarget } from "@/src/core";
import { findSurfaceBoundary, type SurfaceBoundary } from "./plugin-surface-targets";
import { HostDialog } from "./host-dialog";
import { PdfReader, usePdfDocument } from "./pdf-reader";
import { parsePdfCitation } from "./pdf-citation";

type Citation = NonNullable<ReturnType<typeof parsePdfCitation>> & { opener: HTMLAnchorElement };
const tabID = "pdf-citation";
const readingWidth = (available: number) => Math.min(800, Math.floor(available / 2));

function CitationTab({ boundary, citation, close, children }: {
	boundary: SurfaceBoundary;
	citation: Citation;
	close: () => void;
	children: ReactNode;
}) {
	const root = useRef<HTMLDivElement>(null);
	const panel = boundary.rightPanel!;
	const mounts = panel.region.querySelector("[data-right-panel-mounts]")!;
	useLayoutEffect(() => {
		panel.add({
			id: tabID, root: root.current!, title: citation.filename, opener: citation.opener, close,
			defaultWidth: readingWidth,
		});
	}, [citation, close, panel]);
	useLayoutEffect(() => () => panel.remove(tabID, !boundary.signal.aborted), [panel, boundary]);
	return createPortal(
		<div ref={root} data-right-panel-entry="" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none">
			{children}
		</div>,
		mounts,
	);
}

/** Delegate only ordinary clicks on completed Markdown links. The actual href
 * stays available to link copying, modifier clicks and the browser menu. */
export function PdfCitationReader({ target }: { target?: PluginSurfaceTarget }) {
	const [citation, setCitation] = useState<Citation | null>(null);
	const [expanded, setExpanded] = useState(false);
	const [narrow, setNarrow] = useState(false);
	const [page, setPage] = useState(1);
	const closeButton = useRef<HTMLButtonElement>(null);
	const boundary = findSurfaceBoundary(target);
	const pdf = usePdfDocument(citation?.url);
	const close = useCallback(() => setCitation(null), []);
	useLayoutEffect(() => {
		if (!boundary || !citation) return;
		const measure = () => setNarrow(boundary.frame.clientWidth < 760);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(boundary.frame);
		return () => observer.disconnect();
	}, [boundary, citation]);
	useEffect(() => {
		if (!boundary) return;
		const follow = (event: MouseEvent) => {
			if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
			const opener = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[data-streamdown="link"]') : null;
			if (!opener || opener.hasAttribute("download") || opener.dataset.incomplete === "true") return;
			const link = parsePdfCitation(opener.getAttribute("href") ?? "");
			if (!link || !boundary.controller.isElementEligible(opener)) return;
			event.preventDefault();
			setExpanded(false);
			setNarrow(boundary.frame.clientWidth < 760);
			setPage(link.page);
			setCitation({ ...link, opener });
		};
		boundary.body.addEventListener("click", follow);
		return () => boundary.body.removeEventListener("click", follow);
	}, [boundary]);
	if (!boundary || !citation) return null;
	const canDock = !narrow && !!boundary.rightPanel?.canPresentPin(boundary.signal);
	const collapse = () => canDock ? setExpanded(false) : close();
	const viewer = <PdfReader key={citation.url} pdf={pdf} page={page} setPage={setPage}>
		<a href={citation.url + "#page=" + page} target="_blank" rel="noopener noreferrer"
			aria-label="Open original PDF in a new tab" title="Open original PDF in a new tab">
			<ExternalLinkIcon />
		</a>
		{expanded || !canDock
			? <button ref={closeButton} type="button" aria-label="Close full page" title="Close full page" onClick={collapse}><XIcon /></button>
			: <button type="button" aria-label="Expand PDF" title="Expand PDF" onClick={() => setExpanded(true)}><Maximize2Icon /></button>}
	</PdfReader>;
	if (expanded || !canDock) {
		return <HostDialog open aria-label={citation.filename} initialFocusRef={closeButton}
			onClose={() => { collapse(); return "closed"; }}
			backdropProps={{ className: "fixed inset-0 flex justify-center bg-background/90" }}
			frame={<div className="flex h-dvh w-full max-w-5xl flex-col bg-background shadow-xl" />}>
			{viewer}
		</HostDialog>;
	}
	return <CitationTab boundary={boundary} citation={citation} close={close}>{viewer}</CitationTab>;
}
