"use client";

import { DownloadIcon, MaximizeIcon } from "lucide-react";
import { useSessionMermaid } from "@/components/session-overlay";
import { parsePdfCitation } from "@/components/pdf-citation";
import { downloadFile } from "@/components/artifacts/download";
import { SvgImage } from "@/components/artifacts/svg-image";
import { ToolCallCard } from "@/components/artifacts/tool-call-card";
import type { ArtifactPartProps, ImageSnapshot, PdfHighlightBox, ShowPdfDetails } from "@/src/core";
import { useImageSnapshot } from "./use-image-snapshot";

function isShowPdfDetails(value: unknown): value is ShowPdfDetails {
	const v = value as Partial<ShowPdfDetails> | null | undefined;
	return (
		typeof v?.snapshotId === "string" &&
		/^[a-f0-9]{64}$/.test(v.snapshotId) &&
		(v.mimeType === "image/png" || v.mimeType === "image/jpeg") &&
		typeof v.path === "string" &&
		typeof v.page === "number" &&
		Number.isInteger(v.page) &&
		v.page >= 1 &&
		typeof v.width === "number" &&
		typeof v.height === "number"
	);
}

function baseName(filePath: string): string {
	return filePath.split(/[\\/]/).pop() || "document.pdf";
}

function escapeXml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

export function pdfExcerptDownloadName(
	details: Pick<ShowPdfDetails, "path" | "page" | "mimeType" | "highlights">,
): string {
	const stem = baseName(details.path).replace(/\.[^.]*$/, "") || "document";
	if (details.highlights && details.highlights.length > 0) {
		return `${stem}-p${details.page}.svg`;
	}
	return `${stem}-p${details.page}.${details.mimeType === "image/png" ? "png" : "jpg"}`;
}

/** Compose a standalone SVG combining the rendered PDF snapshot with any highlight callouts.
 *  Used both for inline highlighted rendering and the fullscreen pan/zoom overlay. */
export function pdfExcerptSvgDocument(
	image: ImageSnapshot,
	highlights?: readonly PdfHighlightBox[],
): string {
	const { width, height } = image;
	const longSide = Math.max(width, height, 1);
	const strokeWidth = Math.max(3, Math.round(longSide * 0.004));
	const radius = Math.max(4, Math.round(strokeWidth * 1.5));
	const fontSize = Math.max(14, Math.round(longSide * 0.018));

	const overlays = (highlights ?? [])
		.map((box) => {
			const hx = Math.round(box.x * width);
			const hy = Math.round(box.y * height);
			const hw = Math.max(4, Math.round(box.width * width));
			const hh = Math.max(4, Math.round(box.height * height));
			const rect =
				`<rect x="${hx}" y="${hy}" width="${hw}" height="${hh}" rx="${radius}" ` +
				`fill="#f59e0b" fill-opacity="0.14" stroke="#d97706" stroke-width="${strokeWidth}"/>`;
			if (!box.label) return rect;
			const padX = Math.round(fontSize * 0.55);
			const pillH = Math.round(fontSize * 1.55);
			const approxTextW = Math.round(box.label.length * fontSize * 0.62);
			const pillW = Math.min(width - 8, approxTextW + padX * 2);
			const pillX = Math.max(4, Math.min(hx, width - pillW - 4));
			const aboveY = hy - pillH - Math.round(strokeWidth * 1.2);
			const pillY = aboveY >= 4 ? aboveY : Math.min(height - pillH - 4, hy + strokeWidth + 4);
			const textY = pillY + Math.round(pillH * 0.7);
			return (
				rect +
				`<rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="${Math.round(pillH * 0.3)}" fill="#d97706"/>` +
				`<text x="${pillX + padX}" y="${textY}" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif" font-size="${fontSize}" font-weight="600">${escapeXml(box.label)}</text>`
			);
		})
		.join("");

	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image href="data:${image.mimeType};base64,${image.data}" width="${width}" height="${height}"/>${overlays}</svg>`;
}

export function PdfExcerptCard({ part }: ArtifactPartProps) {
	if (part.state !== "output-available") return <ToolCallCard part={part} />;
	const details = part.output;
	if (!isShowPdfDetails(details)) {
		return (
			<div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
				PDF excerpt shown, but it could not be displayed.
			</div>
		);
	}
	return <StoredPdfExcerptCard details={details} />;
}

function StoredPdfExcerptCard({ details }: { details: ShowPdfDetails }) {
	const { image, failed } = useImageSnapshot(details.snapshotId);
	if (!image) {
		return (
			<div className="my-4 text-sm text-muted-foreground" role="status">
				{failed ? "PDF excerpt snapshot could not be loaded." : "Loading PDF excerpt…"}
			</div>
		);
	}
	return <PdfExcerptPresentation image={image} details={details} />;
}

export function PdfExcerptPresentation({
	image,
	details,
}: {
	image: ImageSnapshot;
	details: Pick<ShowPdfDetails, "path" | "page" | "crop" | "masks" | "highlights" | "caption" | "mimeType" | "sourceUrl">;
}) {
	const overlay = useSessionMermaid();
	const hasHighlights = Boolean(details.highlights && details.highlights.length > 0);
	const svgDoc = pdfExcerptSvgDocument(image, details.highlights);
	const fileName = baseName(details.path);
	const badgeTags = [
		...(details.crop ? ["excerpt"] : []),
		...(details.masks && details.masks.length > 0
			? [`${details.masks.length} masked`]
			: []),
	];
	const citation = `${fileName} · p. ${details.page}${badgeTags.length > 0 ? ` (${badgeTags.join(", ")})` : ""}`;
	const pageLink = typeof details.sourceUrl === "string"
		? `${details.sourceUrl.split("#")[0]}#page=${details.page}`
		: "";

	const save = () => {
		const filename = pdfExcerptDownloadName(details);
		if (hasHighlights) {
			downloadFile(filename, svgDoc, "image/svg+xml");
			return;
		}
		const bytes = Uint8Array.from(atob(image.data), (c) => c.charCodeAt(0));
		downloadFile(filename, bytes, image.mimeType);
	};

	return (
		<figure className="my-4 mx-auto w-fit max-w-full" data-testid="pdf-excerpt-card">
			<div
				className={
					overlay
						? "w-fit max-w-full cursor-zoom-in overflow-hidden rounded-lg border border-border/60 bg-white"
						: "w-fit max-w-full overflow-hidden rounded-lg border border-border/60 bg-white"
				}
				onClick={overlay ? () => overlay.openFigure(svgDoc, false) : undefined}
			>
				{hasHighlights ? (
					<SvgImage
						svg={svgDoc}
						className={
							details.crop
								? "block h-auto w-auto max-h-[65vh] max-w-full"
								: "block h-auto w-auto max-h-[84vh] max-w-full"
						}
					/>
				) : (
					/* eslint-disable-next-line @next/next/no-img-element */
					<img
						src={`data:${image.mimeType};base64,${image.data}`}
						alt={details.caption ?? citation}
						width={image.width}
						height={image.height}
						className={
							details.crop
								? "block h-auto w-auto max-h-[65vh] max-w-full"
								: "block h-auto w-auto max-h-[84vh] max-w-full"
						}
						draggable={false}
					/>
				)}
			</div>
			<figcaption className="mt-2 flex w-0 min-w-full items-start justify-between gap-2">
				<div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
					<span
						className="min-w-0 max-w-full truncate rounded bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
						title={details.path}
						data-testid="pdf-excerpt-citation"
					>
						{parsePdfCitation(pageLink) ? (
							<a data-streamdown="link" href={pageLink} className="underline underline-offset-2">
								{citation}
							</a>
						) : citation}
					</span>
					{details.caption && (
						<span className="text-sm text-muted-foreground" data-testid="pdf-excerpt-caption">
							{details.caption}
						</span>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-1.5">
					<button
						type="button"
						aria-label="Download PDF excerpt"
						title={hasHighlights ? "Download annotated SVG" : "Download image"}
						onClick={save}
						data-testid="pdf-excerpt-download"
						className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<DownloadIcon className="size-3.5" />
					</button>
					{overlay && (
						<button
							type="button"
							aria-label="Open PDF excerpt fullscreen"
							title="Open fullscreen"
							onClick={() => overlay.openFigure(svgDoc, false)}
							data-testid="pdf-excerpt-open"
							className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<MaximizeIcon className="size-3.5" />
						</button>
					)}
				</div>
			</figcaption>
		</figure>
	);
}
