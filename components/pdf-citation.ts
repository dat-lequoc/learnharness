export function parsePdfCitation(href: string) {
	let url: URL;
	try {
		url = new URL(href);
	} catch {
		return null;
	}
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
	const pdf = /\.pdf$/i.test(url.pathname) || (url.hostname === "arxiv.org" && url.pathname.startsWith("/pdf/"));
	if (!pdf) return null;
	const page = new URLSearchParams(url.hash.slice(1)).get("page");
	if (!page || !/^\d+$/.test(page) || !Number.isSafeInteger(Number(page)) || Number(page) < 1) return null;
	url.hash = "";
	const filename = url.pathname.split("/").pop() || url.hostname;
	return { url: url.href, page: Number(page), filename };
}

/** Reuse a page link already present in this answer. An ambiguous source
 * or a different page must never turn into a guessed citation. */
export function matchingPdfLink(title: string, links: Iterable<string>): string | undefined {
	const match = /(?:^|\s)(?:p\.|page)\s*(\d+)\s*$/i.exec(title);
	if (!match) return;
	const page = Number(match[1]);
	let matchUrl: string | undefined;
	for (const href of links) {
		const citation = parsePdfCitation(href);
		if (citation?.page !== page) continue;
		if (matchUrl && matchUrl !== citation.url) return;
		matchUrl = citation.url;
	}
	if (matchUrl) return matchUrl + "#page=" + page;
}
