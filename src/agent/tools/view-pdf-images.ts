import * as fs from "node:fs/promises";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute, type ImageFileResult } from "../tool-execute.ts";
import { resolveSourcePath } from "./fs-shared.ts";
import { openPdfBytes } from "../subagents/pdf-ops.ts";
import { renderOpenPdfPage } from "../subagents/headless.ts";

/**
 * view_pdf_images: whole-page batch visual PDF reader for multimodal models.
 *
 * Renders up to 16 full PDF pages per call into crisp 1440px WebP (q=90)
 * attachments so the Prober, Teacher, or Practitioner can visually read music
 * scores, scanned documents, equations, code listings, figures, and 2D page
 * layouts directly in one turn without redundant text `read` calls, blind
 * crop boxes, or sub-agent round-trips.
 */

export const DEFAULT_VIEW_PDF_PAGES = 6;
export const MAX_VIEW_PDF_PAGES = 16;
const VIEW_PAGE_LONG_SIDE = 1440;
const VIEW_PAGE_MAX_DPI = 220;
const VIEW_PAGE_WEBP_QUALITY = 90;
const MAX_PDF_BYTES = 64 * 1024 * 1024;

const viewPdfImagesInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Path to the .pdf file (relative or absolute)." }),
	offset: Type.Optional(
		Type.Integer({
			minimum: 1,
			description:
				"1-based start page number for sequential pagination (e.g. offset=65, limit=6 renders pages 65-70). Ignored if `pages` is explicitly provided.",
		}),
	),
	limit: Type.Optional(
		Type.Integer({
			minimum: 1,
			maximum: MAX_VIEW_PDF_PAGES,
			description:
				"Number of consecutive pages to render starting at `offset` (default 6, max 16 per call). Ignored if `pages` is explicitly provided.",
		}),
	),
	pages: Type.Optional(
		Type.String({
			description:
				'Explicit 1-based page numbers and/or ranges to view as full-page images, e.g. "1-8", "63-68", or "1,4,7-10" (max 16 pages per call). Optional alternative to `offset` + `limit`.',
		}),
	),
});

export function parsePdfPageSpec(spec: string | undefined, totalPages: number): number[] {
	if (!spec || !spec.trim()) {
		const count = Math.min(DEFAULT_VIEW_PDF_PAGES, totalPages);
		return Array.from({ length: count }, (_, idx) => idx + 1);
	}
	const chosen = new Set<number>();
	for (const rawPart of spec.split(",")) {
		const part = rawPart.trim();
		if (!part) continue;
		const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part);
		if (rangeMatch) {
			const start = Number(rangeMatch[1]);
			const end = Number(rangeMatch[2]);
			if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
				throw new Error(`Invalid page range "${part}" in pages="${spec}" (use 1-based ascending ranges such as "1-8").`);
			}
			if (start > totalPages) {
				throw new Error(`Page ${start} is beyond end of PDF (${totalPages} pages total).`);
			}
			const clampedEnd = Math.min(end, totalPages);
			for (let p = start; p <= clampedEnd; p++) {
				chosen.add(p);
				if (chosen.size > MAX_VIEW_PDF_PAGES) {
					throw new Error(
						`Requested more than ${MAX_VIEW_PDF_PAGES} pages in one view_pdf_images call ("${spec}"). Request at most ${MAX_VIEW_PDF_PAGES} pages per call (or issue parallel calls for larger spans).`,
					);
				}
			}
			continue;
		}
		if (/^\d+$/.test(part)) {
			const p = Number(part);
			if (!Number.isInteger(p) || p < 1 || p > totalPages) {
				throw new Error(`Page ${p} is out of range (PDF has ${totalPages} pages total).`);
			}
			chosen.add(p);
			if (chosen.size > MAX_VIEW_PDF_PAGES) {
				throw new Error(
					`Requested more than ${MAX_VIEW_PDF_PAGES} pages in one view_pdf_images call ("${spec}"). Request at most ${MAX_VIEW_PDF_PAGES} pages per call.`,
				);
			}
			continue;
		}
		throw new Error(`Invalid page token "${part}" in pages="${spec}" (expected e.g. "1-8" or "2,5,7-9").`);
	}
	if (chosen.size === 0) {
		throw new Error(`No valid page numbers found in pages="${spec}".`);
	}
	return [...chosen].sort((a, b) => a - b);
}

export function resolveViewPdfPages(
	params: { pages?: string; offset?: number; limit?: number },
	totalPages: number,
): number[] {
	if (params.pages && params.pages.trim()) {
		return parsePdfPageSpec(params.pages, totalPages);
	}
	const start = params.offset ?? 1;
	if (!Number.isInteger(start) || start < 1) {
		throw new Error(`Invalid offset=${String(params.offset)} (must be a 1-based page integer >= 1).`);
	}
	if (start > totalPages) {
		throw new Error(`Offset page ${start} is beyond end of PDF (${totalPages} pages total).`);
	}
	const rawLimit = params.limit ?? DEFAULT_VIEW_PDF_PAGES;
	if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_VIEW_PDF_PAGES) {
		throw new Error(`Invalid limit=${String(params.limit)} (must be an integer between 1 and ${MAX_VIEW_PDF_PAGES}).`);
	}
	const count = Math.min(rawLimit, totalPages - start + 1);
	return Array.from({ length: count }, (_, idx) => start + idx);
}

export const viewPdfImagesTool: AgentTool<typeof viewPdfImagesInput> = {
	name: "view_pdf_images",
	label: "view_pdf_images",
	description:
		"Render a batch of whole PDF pages (up to 16 pages per call via `offset` + `limit`, e.g. offset=65, limit=6, or explicit `pages`, e.g. pages=\"65-70\" or \"57,59,62\") as crisp full-page images for your own multimodal visual inspection. " +
		"Preferred single-call reader when teaching from illustrated books, technical/math chapters, scanned PDFs, visual slides, or sheet music scores: you read all prose, code, equations, and figures visually at once and see exact 2D layout coordinates for `show_pdf` crops without needing a separate `read` call. " +
		"Note: these rendered page images are private to you — call `show_pdf` when you want to display a cropped figure or page to the learner.",
	parameters: viewPdfImagesInput,
	execute: serverExecute("view_pdf_images", viewPdfImagesInput, async ({ path: rawPath, offset, limit, pages }, { signal }): Promise<ImageFileResult> => {
		const absolute = resolveSourcePath(rawPath);
		const stat = await fs.stat(absolute);
		if (!stat.isFile()) throw new Error("Path is not a regular file.");
		if (stat.size === 0) throw new Error("PDF file is empty.");
		if (stat.size > MAX_PDF_BYTES) throw new Error("PDF exceeds 64 MiB limit.");

		const buffer = await fs.readFile(absolute, { signal });
		if (buffer.length < 5 || buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
			throw new Error("view_pdf_images requires a .pdf file (use `read` for regular image or text files).");
		}

		const opened = await openPdfBytes(new Uint8Array(buffer), signal);
		try {
			const totalPages = opened.doc.numPages;
			const targetPages = resolveViewPdfPages({ pages, offset, limit }, totalPages);
			const images: Array<{ data: string; mimeType: string }> = [];
			const pageNotes: string[] = [];

			for (const p of targetPages) {
				signal?.throwIfAborted();
				const page = await opened.doc.getPage(p);
				const webpBytes = await renderOpenPdfPage(
					page,
					{
						dpi: VIEW_PAGE_MAX_DPI,
						fitLongSide: VIEW_PAGE_LONG_SIDE,
						format: "webp",
						quality: VIEW_PAGE_WEBP_QUALITY,
					},
					signal,
				);
				images.push({
					data: webpBytes.toString("base64"),
					mimeType: "image/webp",
				});
				pageNotes.push(`p. ${p}`);
			}

			const lastPage = targetPages[targetPages.length - 1]!;
			const continuation =
				lastPage < totalPages
					? ` [Next unread page: offset=${lastPage + 1}]`
					: " [End of document]";

			return {
				text:
					`PDF document (${totalPages} pages total). Rendered ${targetPages.length} full page(s) in order: ${pageNotes.join(", ")}.${continuation} ` +
					`(Private to you — normalized 0..1 page coordinates match show_pdf's crop: { x, y, width, height }.)`,
				images,
			};
		} finally {
			await opened.task.destroy().catch(() => {});
		}
	}),
};
