import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePdfCitation, matchingPdfLink } from "../components/pdf-citation.ts";

const paper = "https://example.org/papers/intellect-4.pdf?v=2";
const firstPage = paper + "#page=1";

test("a citation selects a one-based PDF page and preserves the document query", () => {
	assert.deepEqual(parsePdfCitation(firstPage), { url: paper, page: 1, filename: "intellect-4.pdf" });
	assert.equal(parsePdfCitation("https://arxiv.org/pdf/1706.03762#page=5")?.page, 5);
	assert.equal(parsePdfCitation("https://example.org/book.PDF#page=17&zoom=150")?.page, 17);
	for (const href of [
		paper, paper + "#page=0", paper + "#page=2.5", paper + "#page=1x", paper + "#page=9007199254740992",
		"https://example.org/blog#page=2", "file:///private.pdf#page=2", "javascript:alert(1)", "not a URL",
	]) assert.equal(parsePdfCitation(href), null, href);
});

test("an existing source label needs one unambiguous document and a matching page", () => {
	const title = "Abstract · p. 1";
	assert.equal(matchingPdfLink(title, [firstPage, firstPage]), firstPage);
	assert.equal(matchingPdfLink("Page 1", [firstPage]), firstPage);
	assert.equal(matchingPdfLink(title, [paper + "#page=2"]), undefined);
	assert.equal(matchingPdfLink(title, [firstPage, "https://example.org/other.pdf#page=1"]), undefined);
	assert.equal(matchingPdfLink("Figure 1", [firstPage]), undefined);
});
