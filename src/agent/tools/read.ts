import * as fs from "node:fs/promises";
import { Type } from "typebox";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { serverExecute, type ImageFileResult } from "../tool-execute.ts";
import { resolveSourcePath } from "./fs-shared.ts";
import { detectSupportedImageMimeTypeFromFile, processImage } from "../image-processing/index.ts";
import { openPdfBytes } from "../subagents/pdf-ops.ts";

/**
 * The read tool — sources v0 (2026-09): a Node port of pi's read semantics
 * for the learner's local files. The flow is learner-owned: he pastes file
 * paths into the chat, the agent reads on its own terms (nothing is
 * auto-injected). Broad local reads remain the scope, except the shared
 * sensitive-location/credential denials and optional folder boundary in fs-shared.ts; this is not a sandbox.
 *
 * Ported behaviors (mirroring pi's dist/core/tools/read.js):
 * - text files: utf-8, offset (1-indexed) / limit slicing, and the
 *   2000-line / 50KB truncation ceiling with actionable "use offset=N"
 *   continuation notices — a huge file never silently floods the context.
 *   If even the first requested line exceeds the byte cap, return its
 *   prefix, note the omitted remainder, and continue at the next line.
 * - image files (jpg/png/gif/webp/bmp): returned as native image content
 *   parts so the vision-capable model actually SEES them (teacher's
 *   glm-5.3-flash accepts image input per pi's zai catalog; tool-execute's
 *   toToolResult maps ImageFileResult to pi's ImageContent).
 * - unreadable/missing files throw — pi turns that into an error tool
 *   result the model sees and recovers from.
 *
 * Usage guidance ships in the description (the self-contained-tools
 * principle, user-decided 2026-09: system prompts reference only
 * always-on tools — read IS always-on, but its doctrine still lives here).
 */

const MAX_LINES = 2000;
const MAX_BYTES = 50 * 1024;
/** Keep PDF text slices below agy CLI's ~10 KB inline MCP tool-result truncation ceiling so middle pages are never clipped. */
const MAX_PDF_BYTES_PER_SLICE = 9_000;
const DEFAULT_PDF_PAGES = 6;
const MAX_PDF_PAGES = 12;
const MAX_PDF_OUTLINE_ITEMS = 80;

const readInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Path to the file to read (relative or absolute)" }),
	offset: Type.Optional(
		Type.Integer({
			minimum: 1,
			description: "Line number to start reading from (1-indexed), or 1-based start page number for .pdf files",
		}),
	),
	limit: Type.Optional(
		Type.Integer({
			minimum: 1,
			description: "Maximum number of lines to read, or page count for .pdf files (default 6, max 12 per call)",
		}),
	),
});

function formatSize(bytes: number): string {
	return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)}KB` : `${bytes}B`;
}

/** Truncate one line to at most `maxBytes` UTF-8 bytes without splitting code points. */
function truncateUtf8Bytes(text: string, maxBytes: number): string {
	if (Buffer.byteLength(text, "utf-8") <= maxBytes) return text;
	let lo = 0;
	let hi = Math.min(text.length, maxBytes);
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (Buffer.byteLength(text.slice(0, mid), "utf-8") <= maxBytes) lo = mid;
		else hi = mid - 1;
	}
	if (lo > 0) {
		const code = text.charCodeAt(lo - 1);
		if (code >= 0xd800 && code <= 0xdbff) lo--;
	}
	return text.slice(0, lo);
}

/** Slice + truncate the text body, pi's continuation-notice style. */
function readTextSlice(text: string, offset: number | undefined, limit: number | undefined): string {
	const allLines = text.split("\n");
	const totalLines = allLines.length;
	const startLine = offset ? Math.max(0, offset - 1) : 0;
	if (startLine >= totalLines) {
		throw new Error(`Offset ${offset} is beyond end of file (${totalLines} lines total)`);
	}
	// honor an explicit limit first (never beyond EOF)
	let selected = allLines.slice(startLine, limit !== undefined ? startLine + limit : totalLines);
	// then the 2000-line ceiling
	let truncatedBy: "lines" | "bytes" | null = null;
	if (selected.length > MAX_LINES) {
		selected = selected.slice(0, MAX_LINES);
		truncatedBy = "lines";
	}
	// then the 50KB ceiling
	if (Buffer.byteLength(selected.join("\n"), "utf-8") > MAX_BYTES) {
		while (selected.length > 0 && Buffer.byteLength(selected.join("\n"), "utf-8") > MAX_BYTES) {
			selected.pop();
		}
		if (selected.length === 0) {
			const head = truncateUtf8Bytes(allLines[startLine]!, MAX_BYTES);
			const nextOffset = startLine + 2;
			const continuation = nextOffset <= totalLines ? ` Use offset=${nextOffset} to continue.` : "";
			return `${head}\n\n[Showing line ${startLine + 1} of ${totalLines} (truncated at ${formatSize(MAX_BYTES)} limit; remainder of line omitted).${continuation}]`;
		}
		truncatedBy = "bytes";
	}
	if (truncatedBy === null) {
		const remaining = totalLines - (startLine + selected.length);
		if (remaining > 0) {
			return `${selected.join("\n")}\n\n[${remaining} more lines in file. Use offset=${startLine + selected.length + 1} to continue.]`;
		}
		return selected.join("\n");
	}
	const endLineDisplay = startLine + selected.length;
	const reason =
		truncatedBy === "lines" ? `${MAX_LINES} line limit` : `${formatSize(MAX_BYTES)} limit`;
	return `${selected.join("\n")}\n\n[Showing lines ${startLine + 1}-${endLineDisplay} of ${totalLines} (${reason}). Use offset=${endLineDisplay + 1} to continue.]`;
}

interface PdfOutlineNode {
	title?: string;
	dest?: unknown;
	items?: PdfOutlineNode[];
}

async function resolveOutlineDestPage(doc: PDFDocumentProxy, dest: unknown): Promise<number | null> {
	try {
		const resolved = typeof dest === "string" ? await doc.getDestination(dest) : Array.isArray(dest) ? dest : null;
		if (!resolved || resolved.length === 0) return null;
		const ref = resolved[0];
		if (typeof ref === "number") return ref + 1;
		if (ref && typeof ref === "object") {
			return (await doc.getPageIndex(ref as never)) + 1;
		}
		return null;
	} catch {
		return null;
	}
}

async function formatPdfOutline(doc: PDFDocumentProxy, signal?: AbortSignal): Promise<string | null> {
	const raw = (await doc.getOutline().catch(() => null)) as PdfOutlineNode[] | null;
	if (!raw || raw.length === 0) return null;
	const lines: string[] = [];
	let totalSeen = 0;
	const walk = async (nodes: readonly PdfOutlineNode[], depth: number): Promise<void> => {
		for (const node of nodes) {
			signal?.throwIfAborted();
			totalSeen++;
			if (lines.length < MAX_PDF_OUTLINE_ITEMS) {
				const title = (node.title ?? "").replace(/\s+/g, " ").trim();
				if (title) {
					const page = await resolveOutlineDestPage(doc, node.dest);
					const indent = "  ".repeat(depth);
					lines.push(`${indent}- ${title}${page !== null ? ` (PDF p. ${page})` : ""}`);
				}
			}
			if (depth < 2 && Array.isArray(node.items) && node.items.length > 0) {
				await walk(node.items, depth + 1);
			}
		}
	};
	await walk(raw, 0);
	if (lines.length === 0) return null;
	const omitted = totalSeen - lines.length;
	if (omitted > 0) {
		lines.push(`  … (${omitted} additional outline entries omitted)`);
	}
	return `Table of Contents (1-based PDF page numbers):\n${lines.join("\n")}`;
}

interface PositionedPdfLine {
	text: string;
	yTop: number;
	yBottom: number;
	size: number;
}

function clamp01(v: number): number {
	return Math.min(1, Math.max(0, v));
}

async function extractAnnotatedPdfPage(page: PDFPageProxy, pageNumber: number, signal?: AbortSignal): Promise<string> {
	signal?.throwIfAborted();
	const viewport = page.getViewport({ scale: 1 });
	const pageHeight = Math.max(viewport.height, 1);
	const content = await page.getTextContent();
	signal?.throwIfAborted();

	interface Glyph {
		str: string;
		vx: number;
		vy: number;
		size: number;
		width: number;
		hasEOL: boolean;
	}

	const glyphs: Glyph[] = [];
	for (const item of content.items) {
		if (!("str" in item)) continue;
		const [a, b, , , x, y] = item.transform.map(Number);
		const [vx, vy] = viewport.convertToViewportPoint(x ?? 0, y ?? 0);
		const size = Math.max(Math.hypot(a ?? 0, b ?? 0), 1);
		glyphs.push({
			str: item.str,
			vx,
			vy,
			size,
			width: item.width,
			hasEOL: item.hasEOL,
		});
	}

	const rawGroups: Glyph[][] = [[]];
	for (const g of glyphs) {
		const current = rawGroups.at(-1)!;
		const prev = current.at(-1);
		if (prev && Math.abs(g.vy - prev.vy) > Math.max(prev.size, g.size) * 0.55) {
			rawGroups.push([g]);
		} else {
			current.push(g);
		}
		if (g.hasEOL) rawGroups.push([]);
	}

	const lines: PositionedPdfLine[] = [];
	for (const group of rawGroups) {
		const visible = group.filter((g) => g.str.trim().length > 0);
		if (visible.length === 0) continue;
		let joined = "";
		let prevEnd: number | null = null;
		for (const g of group) {
			const apart = prevEnd !== null && (g.vx - prevEnd > g.size * 0.25 || g.vx < prevEnd - g.size * 2);
			if (apart && g.str && !/\s$/.test(joined) && !/^\s/.test(g.str)) joined += " ";
			joined += g.str;
			if (g.str) prevEnd = g.vx + g.width;
		}
		const text = joined
			.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
			.replace(/\s+/g, " ")
			.trim();
		if (!text) continue;
		const maxSize = Math.max(...visible.map((g) => g.size));
		const minTopPx = Math.min(...visible.map((g) => g.vy - g.size));
		const maxBottomPx = Math.max(...visible.map((g) => g.vy + g.size * 0.25));
		lines.push({
			text,
			yTop: clamp01(minTopPx / pageHeight),
			yBottom: clamp01(maxBottomPx / pageHeight),
			size: maxSize,
		});
	}

	if (lines.length === 0) {
		return `=== PDF Page ${pageNumber} ===\n(No extractable text on this page — likely a music score, diagram, cover, or scanned page. Call view_pdf_images({ path, pages: "..." }) to view whole pages visually, and show_pdf({ path, page: ${pageNumber} }) to display it to the learner.)`;
	}

	// Group nearby lines into logical blocks annotated with normalized [y=0.xx..0.yy]
	// bands matching show_pdf's `crop: { x: 0, y, width: 1, height }` coordinate space.
	const blocks: { yTop: number; yBottom: number; lines: string[] }[] = [];
	let current: { yTop: number; yBottom: number; lastBottom: number; lastSize: number; lines: string[] } | null = null;

	const startsDistinctRegion = (text: string) =>
		/^(?:Listing|Figure|Table|NOTE|WARNING|TIP|IMPORTANT|Section|\d+\.\d+\b)/i.test(text);

	for (const line of lines) {
		const gapNorm = current ? line.yTop - current.lastBottom : 0;
		const lineHeightNorm = Math.max(line.size / pageHeight, 0.01);
		const sizeChanged = current ? Math.abs(line.size - current.lastSize) >= 1.8 : false;
		if (
			!current ||
			gapNorm > lineHeightNorm * 0.9 ||
			gapNorm < -lineHeightNorm * 0.5 ||
			sizeChanged ||
			current.lines.length >= 8 ||
			startsDistinctRegion(line.text)
		) {
			if (current) blocks.push({ yTop: current.yTop, yBottom: current.yBottom, lines: current.lines });
			current = {
				yTop: line.yTop,
				yBottom: line.yBottom,
				lastBottom: line.yBottom,
				lastSize: line.size,
				lines: [line.text],
			};
		} else {
			current.yTop = Math.min(current.yTop, line.yTop);
			current.yBottom = Math.max(current.yBottom, line.yBottom);
			current.lastBottom = line.yBottom;
			current.lastSize = line.size;
			current.lines.push(line.text);
		}
	}
	if (current) blocks.push({ yTop: current.yTop, yBottom: current.yBottom, lines: current.lines });

	const formattedBlocks = blocks.map(
		(b) => `[y=${b.yTop.toFixed(2)}..${b.yBottom.toFixed(2)}] ${b.lines.join("\n")}`,
	);
	return `=== PDF Page ${pageNumber} ===\n${formattedBlocks.join("\n\n")}`;
}

async function readPdfSlice(
	buffer: Buffer,
	offset: number | undefined,
	limit: number | undefined,
	signal?: AbortSignal,
): Promise<string> {
	const opened = await openPdfBytes(new Uint8Array(buffer), signal);
	try {
		const totalPages = opened.doc.numPages;
		const startPage = offset ?? 1;
		if (startPage > totalPages) {
			throw new Error(`Offset ${startPage} is beyond end of PDF (${totalPages} pages total)`);
		}
		const requestedCount = Math.min(limit ?? DEFAULT_PDF_PAGES, MAX_PDF_PAGES, totalPages - startPage + 1);
		const headerParts: string[] = [`PDF document (${totalPages} pages total).`];
		if (offset === undefined) {
			const outline = await formatPdfOutline(opened.doc, signal);
			if (outline) headerParts.push(outline);
		}

		const sections: string[] = [headerParts.join("\n\n")];
		let lastIncludedPage = startPage - 1;
		let hitByteCap = false;

		for (let p = startPage; p < startPage + requestedCount; p++) {
			signal?.throwIfAborted();
			const page = await opened.doc.getPage(p);
			const section = await extractAnnotatedPdfPage(page, p, signal);
			const candidate = [...sections, section].join("\n\n");
			if (lastIncludedPage >= startPage && Buffer.byteLength(candidate, "utf-8") > MAX_PDF_BYTES_PER_SLICE) {
				hitByteCap = true;
				break;
			}
			sections.push(truncateUtf8Bytes(section, MAX_PDF_BYTES_PER_SLICE));
			lastIncludedPage = p;
		}

		const remaining = totalPages - lastIncludedPage;
		const reason = hitByteCap
			? ` (${formatSize(MAX_PDF_BYTES_PER_SLICE)} per-call slice limit)`
			: limit !== undefined && limit > MAX_PDF_PAGES && remaining > 0
				? ` (${MAX_PDF_PAGES}-page per-call limit)`
				: "";
		const nextHint =
			remaining > 0
				? ` Use offset=${lastIncludedPage + 1}, limit=${DEFAULT_PDF_PAGES} to read further pages.`
				: "";
		sections.push(
			`[Showing PDF pages ${startPage}-${lastIncludedPage} of ${totalPages}${reason}.${nextHint} Vertical [y=top..bottom] coordinates are normalized 0..1 and match show_pdf's crop: { x: 0, y, width: 1, height }.]`,
		);
		return sections.join("\n\n");
	} finally {
		await opened.task.destroy().catch(() => {});
	}
}

/**
 * The read tool, shared verbatim by the prober and the teacher. Sources v1
 * (2026-09-19): the description is pi-verbatim (user: copy tool usage
 * guidance exactly) — the teaching doctrine moved to the shared prompt
 * fragment (prompts/shared/). Relative paths resolve against the
 * learner's home (fs-shared.ts), the harness's anchor.
 */
export type ReadModel = Pick<Model<Api>, "input" | "inputLimits">;

/** One implementation for every learner-file reader. Bind the active model
 * per agent, rather than sharing mutable model state between conversations.
 * Home-relative paths, text slicing and the app's abort guard stay unchanged;
 * image detection/processing and its notes follow native Pi read behavior. */
export function createReadTool(model?: ReadModel): AgentTool<typeof readInput> {
	return {
		name: "read",
		label: "read",
		description: `Read the contents of a file. Supports text files, PDFs (.pdf), and images (jpg, png, gif, webp, bmp). Images are sent as attachments. For PDFs, offset is the 1-based start page and limit is the page count (default 6, max 12 per call), returning the document outline (TOC) plus page text annotated with normalized [y=0.00..1.00] vertical bands matching show_pdf crops. For text files, output is truncated to 2000 lines or 50.0KB (whichever is hit first). Use offset/limit for large files. When you need the full file, continue with offset until complete. File access settings and protected-location denials apply; use ls without a path to discover allowed folders when restricted.`,
		parameters: readInput,
		execute: serverExecute("read", readInput, async ({ path: rawPath, offset, limit }, { signal }): Promise<string | ImageFileResult> => {
			const absolute = resolveSourcePath(rawPath);
			const mime = await detectSupportedImageMimeTypeFromFile(absolute);
			const buffer = await fs.readFile(absolute, { signal });
			if (mime) {
				const processed = await processImage(buffer, mime, { resizeOptions: model?.inputLimits?.images?.resize });
				signal?.throwIfAborted();
				const note = processed.ok
					? [`Read image file [${processed.mimeType}]`, ...processed.hints]
					: [`Read image file [${mime}]`, processed.message];
				if (model && !model.input.includes("image")) {
					note.push("[Current model does not support images. The image will be omitted from this request.]");
				}
				return {
					text: note.join("\n"),
					...(processed.ok ? { images: [{ data: processed.data, mimeType: processed.mimeType }] } : {}),
				};
			}
			if (buffer.length >= 5 && buffer.subarray(0, 5).toString("latin1") === "%PDF-") {
				return readPdfSlice(buffer, offset, limit, signal);
			}
			return readTextSlice(buffer.toString("utf-8"), offset, limit);
		}),
	};
}

export const readTool = createReadTool();
