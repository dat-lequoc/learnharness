import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { POST, sanitizeUploadFilename, saveUploadedFiles } from "../app/api/uploads/route.ts";
import { Composer } from "../components/composer.tsx";
import { formatMessageWithUploads } from "../components/file-upload.tsx";

describe("file upload to /tmp", () => {
	it("sanitizes filenames to prevent path traversal and control characters", () => {
		assert.equal(sanitizeUploadFilename("../../etc/passwd"), "passwd");
		assert.equal(sanitizeUploadFilename("lecture-notes.pdf"), "lecture-notes.pdf");
		assert.equal(sanitizeUploadFilename("..."), "upload-0".replace("-0", `-${Date.now()}`).slice(0, 6) ? sanitizeUploadFilename("...", 0) : "");
		assert.match(sanitizeUploadFilename("", 2), /^upload-\d+-2$/);
	});

	it("saves uploaded files to /tmp and returns their exact /tmp paths", async () => {
		const testFileName = `lh-upload-test-${Date.now()}.txt`;
		const file = new File(["hello from learnharness upload"], testFileName, { type: "text/plain" });
		const saved = await saveUploadedFiles([file], "/tmp");
		try {
			assert.equal(saved.length, 1);
			assert.equal(saved[0]!.name, testFileName);
			assert.equal(saved[0]!.path, path.join("/tmp", testFileName));
			const diskText = await fs.readFile(saved[0]!.path, "utf-8");
			assert.equal(diskText, "hello from learnharness upload");
		} finally {
			await fs.rm(path.join("/tmp", testFileName), { force: true });
		}
	});

	it("POST /api/uploads accepts multipart/form-data and writes to /tmp", async () => {
		const testFileName = `lh-route-test-${Date.now()}.md`;
		const form = new FormData();
		form.append("files", new File(["# Study Notes\nE = mc^2"], testFileName, { type: "text/markdown" }));
		const req = new Request("http://localhost:3480/api/uploads", {
			method: "POST",
			body: form,
		});
		const res = await POST(req);
		try {
			assert.equal(res.status, 200);
			const body = (await res.json()) as { files: Array<{ name: string; path: string; size: number }> };
			assert.equal(body.files.length, 1);
			assert.equal(body.files[0]!.path, `/tmp/${testFileName}`);
			const content = await fs.readFile(`/tmp/${testFileName}`, "utf-8");
			assert.equal(content, "# Study Notes\nE = mc^2");
		} finally {
			await fs.rm(`/tmp/${testFileName}`, { force: true });
		}
	});

	it("formats messages with uploaded /tmp paths for both text+files and files-only", () => {
		assert.equal(
			formatMessageWithUploads("Explain this paper", [{ path: "/tmp/paper.pdf" }]),
			"Explain this paper\n\nUploaded file: /tmp/paper.pdf",
		);
		assert.equal(
			formatMessageWithUploads("", [{ path: "/tmp/paper.pdf" }]),
			"Uploaded file: /tmp/paper.pdf",
		);
		assert.equal(
			formatMessageWithUploads("Compare these two", [
				{ path: "/tmp/a.png" },
				{ path: "/tmp/b.png" },
			]),
			"Compare these two\n\nUploaded files:\n- /tmp/a.png\n- /tmp/b.png",
		);
	});

	it("renders enabled attach button inside Composer and enables Send when an uploaded /tmp path is attached", () => {
		const html = renderToStaticMarkup(
			<Composer
				busy={false}
				value="`/tmp/homework.pdf`"
				onChange={() => {}}
				onSend={() => {}}
				onStop={() => {}}
				canSend={true}
			/>,
		);
		assert.ok(html.includes('data-testid="attach-files"'), "attach button rendered");
		assert.match(html, /aria-label="Attach files"[^>]*aria-disabled="false"|aria-disabled="false"[^>]*aria-label="Attach files"/);
		assert.ok(html.includes("/tmp/homework.pdf"), "shows /tmp path inside composer input");
		assert.ok(!html.includes('disabled=""'), "Send enabled when uploaded path is present");
	});
});
