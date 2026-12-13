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
 * Renders up to 16 full PDF pages per call into crisp PNG attachments so the
 * Prober, Teacher, or Practitioner can visually read music scores, scanned
 * documents, equations, figures, and page layouts directly in one turn without
 * guessing crop boxes or waiting on a separate sub-agent loop.
 */

export const DEFAULT_VIEW_PDF_PAGES = 6;
export const MAX_VIEW_PDF_PAGES = 16;
const VIEW_PAGE_LONG_SIDE = 1440;
const VIEW_PAGE_MAX_DPI = 220;
const MAX_PDF_BYTES = 64 * 1024 * 1024;

const viewPdfImagesInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Path to the .pdf file (relative or absolute)." }),
	pages: Type.Optional(
		Type.String({
			description:
				'1-based page numbers and/or ranges to view as full-page images, e.g. "1-8", "63-68", or "1,4,7-10" (defaults to "1-6"; max 16 pages per call).',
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

export const viewPdfImagesTool: AgentTool<typeof viewPdfImagesInput> = {
	name: "view_pdf_images",
	label: "view_pdf_images",
	description:
		"Render a batch of whole PDF pages (up to 16 pages per call, e.g. pages=\"1-8\" or \"63-68\") as high-resolution PNG images for your own multimodal visual inspection. " +
		"Ideal for reading sheet music scores, scanned PDFs, visual slides, mathematical equations, and book diagrams/figures directly without blind cropping or sub-agent delay. " +
		"Note: these rendered page images are private to you — call `show_pdf` when you want to display a page or cropped figure to the learner.",
	parameters: viewPdfImagesInput,
	execute: serverExecute("view_pdf_images", viewPdfImagesInput, async ({ path: rawPath, pages }, { signal }): Promise<ImageFileResult> => {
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
			const targetPages = parsePdfPageSpec(pages, totalPages);
			const images: Array<{ data: string; mimeType: string }> = [];
			const pageNotes: string[] = [];

			for (const p of targetPages) {
				signal?.throwIfAborted();
				const page = await opened.doc.getPage(p);
				const pngBytes = await renderOpenPdfPage(
					page,
					{ dpi: VIEW_PAGE_MAX_DPI, fitLongSide: VIEW_PAGE_LONG_SIDE },
					signal,
				);
				images.push({
					data: pngBytes.toString("base64"),
					mimeType: "image/png",
				});
				pageNotes.push(`p. ${p}`);
			}

			return {
				text:
					`PDF document (${totalPages} pages total). Rendered ${targetPages.length} full page(s) in order: ${pageNotes.join(", ")}. ` +
					`(Private to you — use show_pdf to display a page or cropped figure to the learner.)`,
				images,
			};
		} finally {
			await opened.task.destroy().catch(() => {});
		}
	}),
};
