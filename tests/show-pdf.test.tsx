import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Streamdown } from "streamdown";
import { createShowPdfTool } from "../src/agent/tools/show-pdf.ts";
import { renderPdfExcerpt } from "../src/agent/tools/pdf-figure.ts";
import { stripPrivateToolImagesFromMessage } from "../src/core/native-messages.ts";
import type { ImageSnapshot, ShowPdfDetails } from "../src/core/contracts.ts";
import {
	PdfExcerptCard,
	PdfExcerptPresentation,
	pdfExcerptDownloadName,
	pdfExcerptSvgDocument,
} from "../components/artifacts/pdf-excerpt-card.tsx";
import { MarkdownCode } from "../components/md-blocks.tsx";
import { SessionMermaidContext } from "../components/session-overlay.tsx";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-show-pdf-"));

after(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

function writeSamplePdf(name: string): string {
	const file = path.join(scratch, name);
	const bytes = tinyPdf([
		{
			rects: [
				{ x: 40, y: 420, width: 520, height: 300, rgb: [0.2, 0.4, 0.8] },
				{ x: 40, y: 60, width: 520, height: 280, rgb: [0.85, 0.35, 0.2] },
			],
		},
		{
			rects: [{ x: 60, y: 120, width: 480, height: 500, rgb: [0.2, 0.7, 0.4] }],
		},
	]);
	fs.writeFileSync(file, bytes);
	return file;
}

describe("show_pdf tool & renderPdfExcerpt", () => {
	it("renders a full PDF page, stores one snapshot, and returns slim text + ShowPdfDetails", async () => {
		const pdfPath = writeSamplePdf("elements.pdf");
		const saved = new Map<string, ImageSnapshot>();
		const tool = createShowPdfTool({
			chatId: "chat-test",
			chatStore: {
				saveImageSnapshot: (_chatId, id, snap) => {
					saved.set(id, snap);
				},
			},
		});

		const res = await tool.execute!("tc-1", {
			path: pdfPath,
			page: 1,
			caption: "Keyboard overview",
		});
		const text = res.content.find((b) => b.type === "text")?.text ?? "";
		assert.match(text, /elements\.pdf p\. 1/);
		assert.equal(res.content.length, 1, "model receives slim text only — no image bytes");

		const details = res.details as ShowPdfDetails;
		assert.equal(details.page, 1);
		assert.equal(details.caption, "Keyboard overview");
		assert.equal(details.crop, undefined);
		assert.match(details.snapshotId, /^[a-f0-9]{64}$/);
		assert.ok(details.width > 0 && details.height > 0);
		assert.ok(saved.has(details.snapshotId), "snapshot saved to chatStore");
	});

	it("renders a normalized crop band shorter than the full page and validates highlights", async () => {
		const pdfPath = writeSamplePdf("cropped.pdf");
		const full = await renderPdfExcerpt(pdfPath, 1);
		const saved = new Map<string, ImageSnapshot>();
		const tool = createShowPdfTool({
			chatId: "chat-test",
			chatStore: {
				saveImageSnapshot: (_chatId, id, snap) => {
					saved.set(id, snap);
				},
			},
		});

		const res = await tool.execute!("tc-2", {
			path: pdfPath,
			sourceUrl: "https://example.org/book.pdf",
			page: 1,
			crop: { x: 0, y: 0.5, width: 1, height: 0.5 },
			highlights: [{ x: 0.1, y: 0.15, width: 0.6, height: 0.5, label: "D major" }],
			caption: "Lower diagram",
		});
		const details = res.details as ShowPdfDetails;
		assert.ok(details.crop, "crop recorded");
		assert.equal(details.sourceUrl, "https://example.org/book.pdf");
		assert.equal(details.highlights?.length, 1);
		assert.equal(details.highlights?.[0]?.label, "D major");
		assert.ok(details.height < full.height, `cropped height (${details.height}) < full height (${full.height})`);
		assert.ok(saved.has(details.snapshotId));
	});

	it("trims white margins while retaining both the title region and the figure", async () => {
		const pdfPath = writeSamplePdf("reading.pdf");
		const tool = createShowPdfTool({ chatId: "reading", chatStore: { saveImageSnapshot: () => {} } });
		const call = await tool.execute!("page", { path: pdfPath, page: 1, crop: "auto" });
		const result = call.details as ShowPdfDetails;
		assert.equal(call.content[1]?.type, "image");
		const settled = stripPrivateToolImagesFromMessage({ ...call, role: "toolResult", toolName: "show_pdf" });
		assert.equal(settled.content.length, 1);
		assert.equal(settled.details, result);
		// The two rectangles together span 520 × 660 PDF points.
		assert.ok(Math.abs(result.width / result.height - 520 / 660) < 0.015);
		const blank = path.join(scratch, "blank.pdf");
		fs.writeFileSync(blank, tinyPdf([{}]));
		const page = await renderPdfExcerpt(blank, 1, "auto");
		assert.ok(Math.abs(page.width / page.height - 612 / 792) < 0.003);
	});

	it("rejects out-of-range page numbers cleanly", async () => {
		const pdfPath = writeSamplePdf("two-pages.pdf");
		const tool = createShowPdfTool({
			chatId: "chat-test",
			chatStore: { saveImageSnapshot: () => {} },
		});
		await assert.rejects(
			tool.execute!("tc-3", { path: pdfPath, page: 9 }),
			/page 9 does not exist/i,
		);
	});

	it("paints opaque masks over full-page normalized [y..yEnd] bands and badges masked count", async () => {
		const pdfPath = writeSamplePdf("masked.pdf");
		const unmasked = await renderPdfExcerpt(pdfPath, 1);
		const saved = new Map<string, ImageSnapshot>();
		const tool = createShowPdfTool({
			chatId: "chat-test",
			chatStore: {
				saveImageSnapshot: (_chatId, id, snap) => {
					saved.set(id, snap);
				},
			},
		});

		const res = await tool.execute!("tc-4", {
			path: pdfPath,
			page: 1,
			masks: [
				{ y: 0.15, yEnd: 0.35, label: "Step 1 — implement in IPython →" },
				{ y: 0.55, height: 0.2 },
			],
		});
		const text = res.content.find((b) => b.type === "text")?.text ?? "";
		assert.match(text, /2 masked bands/);
		const details = res.details as ShowPdfDetails;
		assert.equal(details.masks?.length, 2);
		assert.notEqual(details.snapshotId, unmasked.snapshotId, "masked PNG pixels must differ from unmasked page");
		const snap = saved.get(details.snapshotId)!;
		assert.ok(snap);

		const html = renderToStaticMarkup(<PdfExcerptPresentation image={snap} details={details} />);
		assert.ok(html.includes("masked.pdf · p. 1 (2 masked)"), "citation badge notes masked count");
	});
});

describe("PdfExcerptCard & PdfExcerptPresentation", () => {
	const fakeImage: ImageSnapshot = {
		mimeType: "image/png",
		data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
		width: 800,
		height: 500,
	};

	it("renders citation badge, caption, and raw img when there are no highlights", () => {
		const html = renderToStaticMarkup(
			<PdfExcerptPresentation
				image={fakeImage}
				details={{
					path: "/home/u/Nahre_Sols_Elements_of_Music.pdf",
					page: 7,
					crop: { x: 0, y: 0.4, width: 1, height: 0.5 },
					caption: "C major scale on piano keys",
					mimeType: "image/png",
				}}
			/>,
		);
		assert.ok(html.includes('data-testid="pdf-excerpt-card"'));
		assert.ok(html.includes("Nahre_Sols_Elements_of_Music.pdf · p. 7 (excerpt)"));
		assert.ok(html.includes("C major scale on piano keys"));
		assert.ok(html.includes("data:image/png;base64,"));
		assert.equal(
			pdfExcerptDownloadName({ path: "/home/u/book.pdf", page: 7, mimeType: "image/png" }),
			"book-p7.png",
		);
	});

	it("keeps the image inline and opens a valid public source at the displayed page", () => {
		const render = (sourceUrl: string) => renderToStaticMarkup(
			<PdfExcerptPresentation
				image={fakeImage}
				details={{ path: "/tmp/book.pdf", page: 7, mimeType: "image/png", sourceUrl }}
			/>,
		);
		const html = render("https://example.org/book.pdf?v=2#page=1");
		assert.match(html, /data:image\/png;base64,/);
		assert.ok(html.includes('data-streamdown="link" href="https://example.org/book.pdf?v=2#page=7"'));
		for (const url of ["javascript:alert(1)", "file:///book.pdf", "https://example.org/blog"]) {
			assert.doesNotMatch(render(url), /href=/);
		}
	});

	it("renders sandboxed SVG image with XML-escaped highlight label when highlights exist", () => {
		const highlights = [{ x: 0.2, y: 0.2, width: 0.5, height: 0.3, label: "F# & C#" }];
		const svg = pdfExcerptSvgDocument(fakeImage, highlights);
		assert.ok(svg.includes("F# &amp; C#"), "label is XML-escaped");
		assert.ok(svg.includes("<rect"), "highlight box rendered");

		const html = renderToStaticMarkup(
			<PdfExcerptPresentation
				image={fakeImage}
				details={{
					path: "/home/u/book.pdf",
					page: 16,
					highlights,
					mimeType: "image/png",
				}}
			/>,
		);
		assert.ok(html.includes("data:image/svg+xml;charset=utf-8,"), "highlighted PDF renders via SvgImage data URI");
		assert.equal(
			pdfExcerptDownloadName({ path: "/home/u/book.pdf", page: 16, mimeType: "image/png", highlights }),
			"book-p16.svg",
		);
	});

	it("falls back to ToolCallCard with path + page headline while pending", () => {
		const html = renderToStaticMarkup(
			<PdfExcerptCard
				part={{
					type: "tool-show_pdf",
					state: "input-available",
					toolCallId: "tc-p",
					input: { path: "~/Nahre_Sols_Elements_of_Music.pdf", page: 7 },
				}}
			/>,
		);
		assert.ok(html.includes('data-testid="tool-call-card"'));
		assert.ok(html.includes("~/Nahre_Sols_Elements_of_Music.pdf p. 7"));
	});
});

describe("md-blocks — inline ```svg visual rendering", () => {
	function renderMd(markdown: string, withOverlay = false) {
		const el = (
			<Streamdown components={{ code: MarkdownCode }}>
				{markdown}
			</Streamdown>
		);
		if (!withOverlay) return renderToStaticMarkup(el);
		return renderToStaticMarkup(
			<SessionMermaidContext.Provider value={{ openMermaid: () => {}, openFigure: () => {} }}>
				{el}
			</SessionMermaidContext.Provider>,
		);
	}

	it("renders complete ```svg fenced blocks safely via SvgImage data URI (never raw inline SVG DOM)", () => {
		const md = [
			"```svg",
			'<svg width="320" height="120" viewBox="0 0 320 120"><rect width="320" height="120" fill="white"/><text x="20" y="60">D Major</text></svg>',
			"```",
		].join("\n");
		const html = renderMd(md, true);
		assert.ok(html.includes('data-testid="md-svg"'), "mounts inline SVG visual block");
		assert.ok(html.includes("data:image/svg+xml;charset=utf-8,"), "renders safely as image data URI");
		assert.ok(!html.includes("<text x="), "raw SVG elements never enter the app DOM");
		assert.ok(html.includes('data-testid="md-svg-expand"'), "fullscreen expand shown in session context");
	});

	it("keeps partial SVG snippets as syntax-highlighted code blocks", () => {
		const md = "```svg\n<circle cx=\"10\" cy=\"10\" r=\"5\"/>\n```";
		const html = renderMd(md);
		assert.ok(html.includes('data-testid="md-code"'), "partial SVG snippet stays a code block");
		assert.ok(!html.includes('data-testid="md-svg"'));
	});
});
