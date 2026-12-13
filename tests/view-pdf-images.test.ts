import { describe, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parsePdfPageSpec, viewPdfImagesTool } from "../src/agent/tools/view-pdf-images.ts";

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

	test("renders a batch of whole PDF pages as PNG ImageContent attachments in one call", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-view-pdf-images-"));
		const pdfPath = path.join(dir, "sheet-music.pdf");
		fs.writeFileSync(pdfPath, buildMinimalMultiPagePdf(5));

		try {
			const result = await viewPdfImagesTool.execute!(
				"call-1",
				{ path: pdfPath, pages: "1-4" },
			);
			const images = result.content.filter((b) => b.type === "image");
			const texts = result.content.filter((b) => b.type === "text");
			assert.equal(images.length, 4, "must return 4 whole-page PNG image attachments in one call");
			assert.ok(images.every((img) => img.type === "image" && img.mimeType === "image/png" && img.data.length > 100));
			assert.match(texts[0]?.type === "text" ? texts[0].text : "", /5 pages total.*Rendered 4 full page/);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
