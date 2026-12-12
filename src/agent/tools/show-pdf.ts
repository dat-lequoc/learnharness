import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute, type ImageFileResult } from "../tool-execute.ts";
import { renderPdfExcerpt } from "./pdf-figure.ts";
import type { PdfHighlightBox, PdfMaskBox, ShowPdfDetails } from "../../core/contracts.ts";
import type { ChatStore } from "../../core/ports.ts";

/**
 * show_pdf: instant, synchronous PDF visual citation — the PDF twin of
 * `show_image`. Renders one page (or a normalized 0..1 cropped band/region)
 * in-process via Skia, stores the PNG once in `ChatRecord.imageSnapshots`,
 * and renders it inline immediately in the current turn with a page citation
 * badge and optional highlight callout boxes.
 *
 * The model sees only a slim confirmation line (image bytes never enter model
 * context). For pixel-accurate vision-guided cropping and complex arrow
 * annotations on crowded pages, the teacher can still dispatch `visual` with
 * `pdf: { path, page }`.
 */

const MAX_HIGHLIGHTS = 8;
const MAX_MASKS = 16;

const fractionRectSchema = Type.Object(
	{
		x: Type.Number({ minimum: 0, maximum: 1, description: "Left edge as a 0..1 fraction (0 = left, 1 = right)." }),
		y: Type.Number({ minimum: 0, maximum: 1, description: "Top edge as a 0..1 fraction (0 = top, 1 = bottom)." }),
		width: Type.Number({ minimum: 0.02, maximum: 1, description: "Width as a 0..1 fraction." }),
		height: Type.Number({ minimum: 0.02, maximum: 1, description: "Height as a 0..1 fraction." }),
	},
	{
		description:
			"Normalized 0..1 page crop tightly framing the target visual figure, diagram, table, or score (e.g. {x:0.06, y:0.18, width:0.88, height:0.34}, grounded in read's [y=top..bottom] coordinates). Prefer tight visual crops over full-page text dumps so visuals stay crisp on mobile and desktop.",
	},
);

const highlightBoxSchema = Type.Object({
	x: Type.Number({ minimum: 0, maximum: 1, description: "Left edge as a 0..1 fraction of the displayed image (or crop)." }),
	y: Type.Number({ minimum: 0, maximum: 1, description: "Top edge as a 0..1 fraction of the displayed image (or crop)." }),
	width: Type.Number({ minimum: 0.02, maximum: 1, description: "Box width as a 0..1 fraction." }),
	height: Type.Number({ minimum: 0.02, maximum: 1, description: "Box height as a 0..1 fraction." }),
	label: Type.Optional(Type.String({ maxLength: 80, description: "Optional short callout label for this box." })),
});

const maskBoxSchema = Type.Object({
	y: Type.Number({
		minimum: 0,
		maximum: 1,
		description: "Top edge of the band to mask in normalized 0..1 FULL-PAGE coordinates (matching read's [y=top..bottom] output).",
	}),
	yEnd: Type.Optional(
		Type.Number({
			minimum: 0,
			maximum: 1,
			description: "Bottom edge in normalized 0..1 FULL-PAGE coordinates (e.g. for [y=0.25..0.28], pass y: 0.25, yEnd: 0.28 — a small safety margin is added automatically). Provide either yEnd or height.",
		}),
	),
	height: Type.Optional(
		Type.Number({
			minimum: 0.005,
			maximum: 1,
			description: "Band height as a 0..1 fraction of the full page (alternative to yEnd).",
		}),
	),
	x: Type.Optional(
		Type.Number({
			minimum: 0,
			maximum: 1,
			description: "Left edge as a 0..1 fraction of the full page (defaults to 0.05 to cover the full book column).",
		}),
	),
	width: Type.Optional(
		Type.Number({
			minimum: 0.02,
			maximum: 1,
			description: "Width as a 0..1 fraction of the full page (defaults to 0.90).",
		}),
	),
	label: Type.Optional(
		Type.String({
			maxLength: 80,
			description: "Optional short placeholder text inside the mask (defaults to 'Interactive exercise — implement in IPython →').",
		}),
	),
});

const showPdfInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Path to the learner's PDF file (relative or absolute)." }),
	page: Type.Integer({ minimum: 1, description: "1-based page number to display." }),
	crop: Type.Optional(fractionRectSchema),
	masks: Type.Optional(
		Type.Array(maskBoxSchema, {
			maxItems: MAX_MASKS,
			description:
				"Optional surgical opaque redaction bands (normalized 0..1 FULL-PAGE coordinates matching read's [y=top..bottom] blocks) when a cropped figure or table itself contains a spoiler label or answer line that should be hidden.",
		}),
	),
	highlights: Type.Optional(
		Type.Array(highlightBoxSchema, {
			maxItems: MAX_HIGHLIGHTS,
			description: "Optional callout highlight boxes (normalized 0..1 within the displayed page or crop) pointing at the exact region cited.",
		}),
	),
	caption: Type.Optional(Type.String({ description: "Short caption shown under the PDF figure explaining what it shows or cites." })),
});

function sanitizeHighlights(raw: readonly PdfHighlightBox[] | undefined): PdfHighlightBox[] | undefined {
	if (!raw || raw.length === 0) return undefined;
	const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
	const round = (v: number) => Math.round(v * 10_000) / 10_000;
	const out: PdfHighlightBox[] = [];
	for (const box of raw.slice(0, MAX_HIGHLIGHTS)) {
		if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) {
			throw new Error("highlight x, y, width, and height must be finite numbers in 0..1");
		}
		const left = clamp01(box.x);
		const top = clamp01(box.y);
		const right = clamp01(box.x + box.width);
		const bottom = clamp01(box.y + box.height);
		const width = Math.min(round(right), 1) - round(left);
		const height = Math.min(round(bottom), 1) - round(top);
		if (width < 0.01 || height < 0.01) {
			throw new Error("each highlight box must stay inside 0..1 with width and height at least 0.01");
		}
		const label = box.label?.trim();
		out.push({
			x: round(left),
			y: round(top),
			width,
			height,
			...(label ? { label: label.slice(0, 80) } : {}),
		});
	}
	return out;
}

interface RawMaskInput {
	y: number;
	yEnd?: number;
	height?: number;
	x?: number;
	width?: number;
	label?: string;
}

function sanitizeMasks(raw: readonly RawMaskInput[] | undefined): PdfMaskBox[] | undefined {
	if (!raw || raw.length === 0) return undefined;
	const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
	const round = (v: number) => Math.round(v * 10_000) / 10_000;
	const out: PdfMaskBox[] = [];
	for (const box of raw.slice(0, MAX_MASKS)) {
		if (!Number.isFinite(box.y)) {
			throw new Error("each mask requires a finite y in 0..1");
		}
		if (box.yEnd === undefined && box.height === undefined) {
			throw new Error("each mask must specify either yEnd (bottom 0..1 coordinate) or height");
		}
		const rawBottom = box.yEnd !== undefined ? box.yEnd : box.y + (box.height ?? 0);
		if (!Number.isFinite(rawBottom)) {
			throw new Error("mask yEnd / height must be finite numbers");
		}
		// Pad top/bottom slightly (0.5% of page) so glyph ascenders/descenders never peek out
		// when copying [y=top..bottom] verbatim from read's annotated PDF output.
		const pad = 0.005;
		const left = clamp01(box.x ?? 0.05);
		const right = clamp01(left + (box.width ?? 0.9));
		const top = clamp01(Math.min(box.y, rawBottom) - pad);
		const bottom = clamp01(Math.max(box.y, rawBottom) + pad);
		const width = Math.min(round(right), 1) - round(left);
		const height = Math.min(round(bottom), 1) - round(top);
		if (width < 0.02 || height < 0.008) {
			throw new Error("each mask must cover at least 2% width and 0.8% height inside 0..1");
		}
		const label = box.label?.trim();
		out.push({
			x: round(left),
			y: round(top),
			width,
			height,
			...(label ? { label: label.slice(0, 80) } : {}),
		});
	}
	return out;
}

export function createShowPdfTool(ctx: {
	chatId: string;
	chatStore: Pick<ChatStore, "saveImageSnapshot">;
}): AgentTool<typeof showPdfInput> {
	return {
		name: "show_pdf",
		label: "show_pdf",
		description:
			"Show a cropped visual figure, diagram, chart, table, or score (or a full-page visual plate) from a learner's PDF inline in the lesson immediately, with a page citation and optional caption, highlight boxes, or surgical `masks`. " +
			"Instant and synchronous — appears right in the current turn alongside your explanation or right before a quiz/probe/coding_question. " +
			"Pass a tight `crop` (normalized 0..1 x/y/width/height grounded in `read`'s `[y=0.00..1.00]` coordinates) around the specific figure or diagram rather than pasting full-page PDF text/code screenshots (which are tiny on mobile); teach the prose narrative natively in Markdown and crop only the visuals that illuminate it. " +
			"Use optional `highlights` to call out a region inside the crop, or optional `masks` only if a cropped figure itself includes a small spoiler label. " +
			"The result only confirms what was shown — the image is not sent back to you; use `read({ path, offset, limit })` (or the `pdf` vision tool for scanned/diagram-dense pages) first so your page numbers and `crop` coordinates are grounded. " +
			"When a page is crowded and needs pixel-exact figure cropping plus precision arrows/labels, use `visual` with `pdf: { path, page }` instead (in teaching mode). " +
			"Local PDF paths follow File access settings; use `ls` to discover allowed folders.",
		parameters: showPdfInput,
		execute: serverExecute("show_pdf", showPdfInput, async ({ path, page, crop, masks, highlights, caption }, { signal }): Promise<ImageFileResult> => {
			const cleanHighlights = sanitizeHighlights(highlights);
			const cleanMasks = sanitizeMasks(masks);
			const image = await renderPdfExcerpt(path, page, crop, signal, cleanMasks);
			ctx.chatStore.saveImageSnapshot(ctx.chatId, image.snapshotId, image);
			const trimmed = caption?.trim();
			const details: ShowPdfDetails = {
				path: image.path,
				page: image.page,
				...(image.crop ? { crop: image.crop } : {}),
				...(cleanMasks ? { masks: cleanMasks } : {}),
				...(cleanHighlights ? { highlights: cleanHighlights } : {}),
				...(trimmed ? { caption: trimmed } : {}),
				mimeType: image.mimeType,
				snapshotId: image.snapshotId,
				width: image.width,
				height: image.height,
			};
			const parts = [`${image.width}×${image.height}`];
			if (image.crop) parts.push("excerpt");
			if (cleanMasks?.length) parts.push(`${cleanMasks.length} masked band${cleanMasks.length === 1 ? "" : "s"}`);
			if (cleanHighlights?.length) parts.push(`${cleanHighlights.length} highlight${cleanHighlights.length === 1 ? "" : "s"}`);
			return {
				text: `Shown to the learner: ${image.path} p. ${image.page} (${parts.join(", ")}).`,
				details,
			};
		}),
	};
}
