import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import {
	parsePdfPageSpec,
	resolveViewPdfPages,
	viewPdfImagesTool,
} from "../src/agent/tools/view-pdf-images.ts";
import { openPdfBytes } from "../src/agent/subagents/pdf-ops.ts";
import { renderOpenPdfPage } from "../src/agent/subagents/headless.ts";
import { stripSettledViewPdfImages } from "../src/core/native-messages.ts";
import { conversationForReuse } from "../src/agent/claude-code/reuse-context.ts";
import { toAgyInput } from "../src/agent/antigravity/cli-transcript.ts";

function buildMinimalMultiPagePdf(pageCount: number): Buffer {
	// Valid multi-page PDF 1.4 with distinct page text per page
	const objs: string[] = [];
	// 1: Catalog, 2: Pages
	const kids = Array.from({ length: pageCount }, (_, i) => `${3 + i * 2} 0 R`).join(" ");
	objs.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
	objs.push(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>\nendobj\n`);
	for (let i = 0; i < pageCount; i++) {
		const pageObjId = 3 + i * 2;
		const contentObjId = pageObjId + 1;
		const stream = `BT /F1 24 Tf 72 700 Td (Score Page ${i + 1}) Tj ET`;
		objs.push(
			`${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
		);
		objs.push(`${contentObjId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`);
	}

	let pdf = "%PDF-1.4\n";
	const offsets: number[] = [0];
	for (const obj of objs) {
		offsets.push(Buffer.byteLength(pdf, "latin1"));
		pdf += obj;
	}
	const xrefPos = Buffer.byteLength(pdf, "latin1");
	pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i < offsets.length; i++) {
		pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
	}
	pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
	return Buffer.from(pdf, "latin1");
}

describe("view_pdf_images whole-page batch PDF reader", () => {
	test("parsePdfPageSpec parses defaults, ranges, and comma lists up to 16 pages", () => {
		assert.deepEqual(parsePdfPageSpec(undefined, 4), [1, 2, 3, 4]);
		assert.deepEqual(parsePdfPageSpec(undefined, 20), [1, 2, 3, 4, 5, 6]);
		assert.deepEqual(parsePdfPageSpec("2-5, 8, 3", 12), [2, 3, 4, 5, 8]);
		assert.throws(() => parsePdfPageSpec("1-17", 30), /more than 16 pages/);
		assert.throws(() => parsePdfPageSpec("15", 10), /out of range/);
	});

	test("resolveViewPdfPages supports offset + limit pagination alongside explicit pages", () => {
		assert.deepEqual(resolveViewPdfPages({}, 20), [1, 2, 3, 4, 5, 6]);
		assert.deepEqual(resolveViewPdfPages({ offset: 5, limit: 4 }, 20), [5, 6, 7, 8]);
		assert.deepEqual(resolveViewPdfPages({ offset: 9, limit: 6 }, 10), [9, 10]);
		assert.deepEqual(resolveViewPdfPages({ offset: 3, limit: 2, pages: "7-9" }, 12), [7, 8, 9]);
		assert.throws(() => resolveViewPdfPages({ offset: 11, limit: 2 }, 10), /beyond end of PDF/);
		assert.throws(() => resolveViewPdfPages({ offset: 1, limit: 17 }, 30), /between 1 and 16/);
	});

	test("renders batches of whole PDF pages as WebP (q=90) with offset/limit continuation while default renderOpenPdfPage stays PNG", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-view-pdf-images-"));
		const pdfPath = path.join(dir, "sheet-music.pdf");
		const pdfBytes = buildMinimalMultiPagePdf(7);
		fs.writeFileSync(pdfPath, pdfBytes);

		try {
			const page1To4 = await viewPdfImagesTool.execute!(
				"call-1",
				{ path: pdfPath, offset: 2, limit: 3 },
			);
			const images = page1To4.content.filter((b) => b.type === "image");
			const texts = page1To4.content.filter((b) => b.type === "text");
			assert.equal(images.length, 3, "must return 3 whole-page WebP image attachments in one call");
			for (const img of images) {
				assert.equal(img.type, "image");
				assert.equal(img.mimeType, "image/webp");
				const raw = Buffer.from(img.data, "base64");
				assert.equal(raw.subarray(0, 4).toString("ascii"), "RIFF");
				assert.equal(raw.subarray(8, 12).toString("ascii"), "WEBP");
			}
			const summary = texts[0]?.type === "text" ? texts[0].text : "";
			assert.match(summary, /7 pages total.*Rendered 3 full page\(s\) in order: p\. 2, p\. 3, p\. 4/);
			assert.match(summary, /\[Next unread page: offset=5\]/);

			const tailBatch = await viewPdfImagesTool.execute!(
				"call-2",
				{ path: pdfPath, offset: 5, limit: 6 },
			);
			const tailText = tailBatch.content.find((b) => b.type === "text");
			assert.match(tailText?.type === "text" ? tailText.text : "", /p\. 5, p\. 6, p\. 7.*\[End of document\]/);

			// Ensure show_pdf / pdf-reader default renderOpenPdfPage remains canonical PNG.
			const opened = await openPdfBytes(new Uint8Array(pdfBytes));
			try {
				const page = await opened.doc.getPage(1);
				const defaultPng = await renderOpenPdfPage(page, { dpi: 150 });
				assert.deepEqual([...defaultPng.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
			} finally {
				await opened.task.destroy().catch(() => {});
			}
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	test("stripSettledViewPdfImages drops private PDF blobs without breaking warm conversationForReuse or active-turn toAgyInput", () => {
		const liveMessages: Message[] = [
			{ role: "user", content: "Teach Chapter 2", timestamp: 1 },
			{
				role: "assistant",
				content: [{ type: "toolCall", id: "vp-1", name: "view_pdf_images", arguments: { path: "/tmp/book.pdf", offset: 1, limit: 2 } }],
				api: "openai-completions",
				provider: "antigravity",
				model: "gemini-4-neon",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 2,
			},
			{
				role: "toolResult",
				toolCallId: "vp-1",
				toolName: "view_pdf_images",
				content: [
					{ type: "text", text: "PDF document (10 pages total). Rendered 2 full page(s) in order: p. 1, p. 2." },
					{ type: "image", mimeType: "image/webp", data: "UklGRgAAAABXRUJQ" },
					{ type: "image", mimeType: "image/webp", data: "UklGRgAAAABXRUJQ" },
				],
				isError: false,
				timestamp: 3,
			},
			{
				role: "toolResult",
				toolCallId: "rd-1",
				toolName: "read",
				content: [
					{ type: "text", text: "Read image file [image/png]" },
					{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
				],
				isError: false,
				timestamp: 4,
			},
		];

		// Active turn: view_pdf_images is after the last user boundary -> toAgyInput stages both WebPs + read PNG (3 total).
		const activeAgy = toAgyInput(liveMessages);
		assert.equal(activeAgy.attachedImages.size, 3);

		// Settled turn: stripSettledViewPdfImages removes only view_pdf_images images, preserving read's image and warm reuse equality.
		const settled = stripSettledViewPdfImages(liveMessages);
		const vpSettled = settled[2];
		assert.equal(vpSettled?.role, "toolResult");
		assert.equal(vpSettled.content.some((b) => b.type === "image"), false);
		const rdSettled = settled[3];
		assert.equal(rdSettled?.role, "toolResult");
		assert.equal(rdSettled.content.some((b) => b.type === "image"), true);
		assert.equal(
			isDeepStrictEqual(conversationForReuse(liveMessages), conversationForReuse(settled)),
			true,
			"warm AgyProcess / ClaudeProcess reuse must match before and after persistTurn strips view_pdf_images blobs",
		);

		// Legacy unstripped record after a new user message: historical view_pdf_images images before lastTurnBoundaryIdx are NOT re-staged.
		const nextTurnLegacy: Message[] = [
			...liveMessages,
			{ role: "user", content: "Next section please", timestamp: 5 },
		];
		const nextTurnAgy = toAgyInput(nextTurnLegacy);
		assert.equal(nextTurnAgy.attachedImages.size, 1, "only non-ephemeral read image should remain staged across turns");
	});
});
