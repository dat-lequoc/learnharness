"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon, MinusIcon, PlusIcon } from "lucide-react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask, TextLayer } from "pdfjs-dist";

type Pdf = { source: string; document?: PDFDocumentProxy; error?: string };

/** Fetch only after the learner follows a link. Keep one document alive as
 * the learner moves between the reading panel and the larger view. */
export function usePdfDocument(url?: string) {
	const [pdf, setPdf] = useState<Pdf>();
	useEffect(() => {
		if (!url) {
			setPdf(undefined);
			return;
		}
		const abort = new AbortController();
		let task: PDFDocumentLoadingTask | undefined;
		async function load(source: string) {
			const pdfjs = await import("pdfjs-dist");
			if (abort.signal.aborted) return;
			// Emit the worker as a browser asset. The server has a separate PDF.js runtime.
			if (typeof window !== "undefined") {
				pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;
			}
			const response = await fetch(source, {
				credentials: "omit", referrerPolicy: "no-referrer",
				signal: AbortSignal.any([abort.signal, AbortSignal.timeout(60_000)]),
			});
			if (!response.ok) throw new Error("Document unavailable");
			const data = await response.arrayBuffer();
			if (abort.signal.aborted) return;
			task = pdfjs.getDocument({ data });
			task.onPassword = () => {
				if (abort.signal.aborted) return;
				setPdf({ source, error: "Open the original PDF to enter its password." });
				abort.abort();
				void task?.destroy();
				task = undefined;
			};
			const document = await task.promise;
			if (!abort.signal.aborted) setPdf({ source, document });
		}
		load(url).catch(() => {
			if (!abort.signal.aborted) setPdf({ source: url, error: "This PDF couldn’t be displayed here." });
		});
		return () => {
			abort.abort();
			void task?.destroy();
		};
	}, [url]);
	return pdf?.source === url ? pdf : undefined;
}

function PdfPage({ pdf, page, zoom }: { pdf: PDFDocumentProxy; page: number; zoom: number }) {
	const container = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
	useEffect(() => {
		const box = container.current!;
		const observer = new ResizeObserver(([entry]) => {
			const size = Math.floor(entry!.contentRect.width);
			if (size > 0) setWidth(size);
		});
		observer.observe(box);
		return () => observer.disconnect();
	}, []);
	useEffect(() => {
		if (!width) return;
		const box = container.current!;
		let cancelled = false;
		let render: RenderTask | undefined;
		let layer: TextLayer | undefined;
		async function paint() {
			const [source, pdfjs] = await Promise.all([pdf.getPage(page), import("pdfjs-dist")]);
			if (cancelled) return;
			const scale = width * zoom / source.getViewport({ scale: 1 }).width;
			const viewport = source.getViewport({ scale });
			const density = Math.min(Math.max(2, window.devicePixelRatio), 4096 / Math.max(viewport.width, viewport.height));
			const sheet = document.createElement("div");
			sheet.className = "relative mx-auto bg-white shadow-sm";
			sheet.style.width = viewport.width + "px";
			sheet.style.height = viewport.height + "px";
			const canvas = document.createElement("canvas");
			canvas.setAttribute("aria-hidden", "true");
			canvas.width = Math.ceil(viewport.width * density);
			canvas.height = Math.ceil(viewport.height * density);
			canvas.style.width = "100%";
			canvas.style.height = "100%";
			sheet.append(canvas);
			render = source.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] });
			await render.promise;
			if (cancelled) return;
			box.replaceChildren(sheet);
			setStatus("ready");
			const scroller = box.parentElement!;
			scroller.scrollLeft = (scroller.scrollWidth - scroller.clientWidth) / 2;
			const text = document.createElement("div");
			text.className = "lh-pdf-text";
			text.style.setProperty("--total-scale-factor", String(scale * source.userUnit));
			sheet.append(text);
			layer = new pdfjs.TextLayer({ container: text, textContentSource: source.streamTextContent(), viewport });
			await layer.render().catch(() => text.remove());
		}
		paint().catch(() => { if (!cancelled) setStatus("error"); });
		return () => {
			cancelled = true;
			render?.cancel();
			layer?.cancel();
		};
	}, [pdf, page, width, zoom]);

	return <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/50 p-2" tabIndex={0}
		role="region" aria-label={"PDF page " + page}>
		<div ref={container} className="mx-auto w-full max-w-[960px]" />
		{status === "loading" && <p className="p-3 text-sm text-muted-foreground" role="status">Loading page {page}…</p>}
		{status === "error" && <p className="p-3 text-sm" role="alert">Couldn’t render page {page}. Open the original PDF to read it.</p>}
	</div>;
}

export function PdfReader({ pdf, page, setPage, children }: {
	pdf?: Pdf; page: number; setPage(page: number): void; children: ReactNode;
}) {
	const [zoom, setZoom] = useState(1);
	const count = pdf?.document?.numPages;
	const outOfRange = count !== undefined && page > count;
	return <>
		<div className="lh-pdf-controls flex shrink-0 flex-wrap items-center justify-between gap-1 border-b bg-background px-2 py-1.5 font-ui text-xs tabular-nums" role="group" aria-label="PDF controls">
			<div className="flex items-center gap-1">
				<button type="button" aria-label="Previous page" title="Previous page" disabled={!count || page <= 1}
					onClick={() => setPage(Math.min(count!, page - 1))}><ChevronLeftIcon /></button>
				<input key={page} className="w-10 rounded border bg-card py-1 text-center" aria-label="Page number" inputMode="numeric"
					defaultValue={page} disabled={!count}
					onFocus={event => event.currentTarget.select()}
					onKeyDown={event => {
						if (event.key === "Enter") {
							event.preventDefault();
							event.stopPropagation();
							event.currentTarget.blur();
						}
						if (event.key === "Escape") {
							event.stopPropagation();
							event.currentTarget.value = String(page);
							event.currentTarget.blur();
						}
					}}
					onBlur={event => {
						const number = Number(event.currentTarget.value);
						if (count && Number.isInteger(number) && number > 0 && number <= count) setPage(number);
						else event.currentTarget.value = String(page);
					}} />
				<span className="text-muted-foreground">/ {count ?? "…"}</span>
				<button type="button" aria-label="Next page" title="Next page" disabled={!count || page >= count}
					onClick={() => setPage(page + 1)}><ChevronRightIcon /></button>
			</div>
			<div className="flex items-center">
				<button type="button" aria-label="Zoom out" title="Zoom out" disabled={zoom <= 1} onClick={() => setZoom(zoom - 0.25)}><MinusIcon /></button>
				<button type="button" aria-label="Fit page width" title="Fit page width" className="min-w-11" onClick={() => setZoom(1)}>{zoom === 1 ? "Fit" : zoom * 100 + "%"}</button>
				<button type="button" aria-label="Zoom in" title="Zoom in" disabled={zoom >= 3} onClick={() => setZoom(zoom + 0.25)}><PlusIcon /></button>
			</div>
			<div className="flex items-center">{children}</div>
		</div>
		{pdf?.document && !outOfRange
			? <PdfPage key={page} pdf={pdf.document} page={page} zoom={zoom} />
			: <div className="p-5 text-sm text-muted-foreground" role="status">
				{pdf?.error ?? (outOfRange ? "Page " + page + " is outside this PDF. Choose a page from 1 to " + count + "." : "Loading page " + page + "…")}
				{pdf?.error && <a className="mt-2 block text-foreground underline" href={pdf.source + "#page=" + page} target="_blank" rel="noopener noreferrer">Open original PDF</a>}
			</div>}
	</>;
}
