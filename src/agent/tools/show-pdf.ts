import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute, type ImageFileResult } from "../tool-execute.ts";
import { renderPdfExcerpt } from "./pdf-figure.ts";
import type { PdfHighlightBox, ShowPdfDetails } from "../../core/contracts.ts";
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

const fractionRectSchema = Type.Object(
	{
		x: Type.Number({ minimum: 0, maximum: 1, description: "Left edge as a 0..1 fraction (0 = left, 1 = right)." }),
		y: Type.Number({ minimum: 0, maximum: 1, description: "Top edge as a 0..1 fraction (0 = top, 1 = bottom)." }),
		width: Type.Number({ minimum: 0.02, maximum: 1, description: "Width as a 0..1 fraction." }),
		height: Type.Number({ minimum: 0.02, maximum: 1, description: "Height as a 0..1 fraction." }),
	},
	{
		description:
			"Optional normalized 0..1 page crop (e.g. top half: {x:0, y:0, width:1, height:0.5}, bottom half: {x:0, y:0.45, width:1, height:0.55}). Omit to show the full page.",
	},
);

const highlightBoxSchema = Type.Object({
	x: Type.Number({ minimum: 0, maximum: 1, description: "Left edge as a 0..1 fraction of the displayed image (or crop)." }),
	y: Type.Number({ minimum: 0, maximum: 1, description: "Top edge as a 0..1 fraction of the displayed image (or crop)." }),
	width: Type.Number({ minimum: 0.02, maximum: 1, description: "Box width as a 0..1 fraction." }),
	height: Type.Number({ minimum: 0.02, maximum: 1, description: "Box height as a 0..1 fraction." }),
	label: Type.Optional(Type.String({ maxLength: 80, description: "Optional short callout label for this box." })),
});

const showPdfInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Path to the learner's PDF file (relative or absolute)." }),
	page: Type.Integer({ minimum: 1, description: "1-based page number to display." }),
	crop: Type.Optional(fractionRectSchema),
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

export function createShowPdfTool(ctx: {
	chatId: string;
	chatStore: Pick<ChatStore, "saveImageSnapshot">;
}): AgentTool<typeof showPdfInput> {
	return {
		name: "show_pdf",
		label: "show_pdf",
		description:
			"Show one page (or a cropped region) of a learner's PDF inline in the lesson immediately, with a page citation and optional caption or highlight boxes. " +
			"Instant and synchronous — appears right in the current turn (even alongside an explanation or right before a quiz/probe). " +
			"Use `crop` (normalized 0..1 x/y/width/height) to zoom into a clear band such as the top, middle, or bottom of a page, and optional `highlights` to frame the exact part you are referencing. " +
			"The result only confirms what was shown — the image is not sent back to you; use `read({ path, offset, limit })` (or the `pdf` vision tool for scanned/diagram-dense pages) first so your page numbers and normalized `[y=top..bottom]` crop coordinates are grounded. " +
			"When a page is crowded and needs pixel-exact figure cropping plus precision arrows/labels, use `visual` with `pdf: { path, page }` instead (in teaching mode). " +
			"Local PDF paths follow File access settings; use `ls` to discover allowed folders.",
		parameters: showPdfInput,
		execute: serverExecute("show_pdf", showPdfInput, async ({ path, page, crop, highlights, caption }, { signal }): Promise<ImageFileResult> => {
			const cleanHighlights = sanitizeHighlights(highlights);
			const image = await renderPdfExcerpt(path, page, crop, signal);
			ctx.chatStore.saveImageSnapshot(ctx.chatId, image.snapshotId, image);
			const trimmed = caption?.trim();
			const details: ShowPdfDetails = {
				path: image.path,
				page: image.page,
				...(image.crop ? { crop: image.crop } : {}),
				...(cleanHighlights ? { highlights: cleanHighlights } : {}),
				...(trimmed ? { caption: trimmed } : {}),
				mimeType: image.mimeType,
				snapshotId: image.snapshotId,
				width: image.width,
				height: image.height,
			};
			const parts = [`${image.width}×${image.height}`];
			if (image.crop) parts.push("excerpt");
			if (cleanHighlights?.length) parts.push(`${cleanHighlights.length} highlight${cleanHighlights.length === 1 ? "" : "s"}`);
			return {
				text: `Shown to the learner: ${image.path} p. ${image.page} (${parts.join(", ")}).`,
				details,
			};
		}),
	};
}
