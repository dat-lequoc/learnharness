/**
 * Pure human-readable display formatter for URL-heavy session titles.
 *
 * Formatting is strictly presentational: non-URL titles pass through verbatim,
 * and click-to-rename always edits the underlying raw session title.
 */

export interface FormattedDisplayTitle {
	display: string;
	host?: string;
	isFormatted: boolean;
}

const URL_TOKEN_RE = /https?:\/\/[^\s;,|]+/i;
const GENERIC_SEGMENTS = new Set([
	"posts",
	"post",
	"blog",
	"articles",
	"article",
	"p",
	"wiki",
	"docs",
	"doc",
	"notes",
	"entries",
	"html",
	"index",
]);
const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "vs", "with"]);

const BOILERPLATE_PROMPT_RE =
	/^(?:please\s+)?(?:can\s+you\s+)?(?:help\s+me\s+(?:read|understand|study|learn|go\s+through)|let'?s\s+(?:read|study|learn|walk\s+through)|read|summarize|explain|walk\s+me\s+through|teach\s+me)(?:\s+(?:this|it|that|the\s+(?:article|post|paper|page|doc|blog)))?(?:[\s,.;:!?…-].*)?$/i;

function trimDelimiters(text: string): string {
	return text.replace(/^[\s;:,|\-–—…]+|[\s;:,|\-–—…]+$/g, "").trim();
}

function smartTitleCase(slug: string): string {
	const words = slug
		.replace(/[-_+]+/g, " ")
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	return words
		.map((word, index) => {
			// Preserve existing acronyms or mixed-case identifiers (e.g. LLM, RLHF, PyTorch)
			if (/[A-Z]/.test(word.slice(1)) || (/^[A-Z0-9]{2,}$/.test(word) && /[A-Z]/.test(word))) {
				return word;
			}
			const lower = word.toLowerCase();
			if (index > 0 && index < words.length - 1 && SMALL_WORDS.has(lower)) {
				return lower;
			}
			return lower.charAt(0).toUpperCase() + lower.slice(1);
		})
		.join(" ");
}

function humanizeUrl(rawUrl: string): { title: string; host?: string } | null {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return null;
	}
	const host = parsed.hostname.replace(/^www\./i, "");
	const segments = parsed.pathname
		.split("/")
		.map((s) => s.trim())
		.filter(Boolean);

	if (host === "github.com" && segments.length >= 2) {
		const repo = `${segments[0]}/${segments[1]!.replace(/\.git$/i, "")}`;
		const tail = segments.length > 4 && (segments[2] === "blob" || segments[2] === "tree") ? segments.at(-1) : undefined;
		const cleanTail = tail ? tail.replace(/\.(md|markdown|txt|rst)$/i, "") : undefined;
		return { title: cleanTail ? `${repo} · ${cleanTail}` : repo, host };
	}

	if (host.endsWith("arxiv.org") && segments.length >= 2 && /^(abs|pdf|html)$/i.test(segments[0]!)) {
		const id = segments[1]!.replace(/\.pdf$/i, "");
		return { title: `arXiv ${id}`, host: "arxiv.org" };
	}

	const meaningful = segments.filter((seg) => !GENERIC_SEGMENTS.has(seg.toLowerCase()));
	const candidate = meaningful.at(-1);
	if (!candidate) {
		return { title: host };
	}

	let decoded = candidate;
	try {
		decoded = decodeURIComponent(candidate);
	} catch {
		// keep raw segment
	}
	const stripped = decoded
		.replace(/\.(html?|md|markdown|pdf|php|aspx?)$/i, "")
		.replace(/^\d{4}[-_]\d{2}[-_]\d{2}[-_]?/, "")
		.replace(/^\d{4}[-_]\d{2}[-_]?/, "")
		.trim();

	if (!stripped) {
		return { title: host };
	}

	return {
		title: smartTitleCase(stripped),
		host,
	};
}

export function formatDisplayTitle(raw: string): FormattedDisplayTitle {
	const match = URL_TOKEN_RE.exec(raw);
	if (!match) {
		return { display: raw, isFormatted: false };
	}

	const rawToken = match[0];
	const cleanedUrl = rawToken.replace(/[.,;:)\]…]+$/, "");
	const humanized = humanizeUrl(cleanedUrl);
	if (!humanized) {
		return { display: raw, isFormatted: false };
	}

	const prefix = trimDelimiters(raw.slice(0, match.index));
	const suffix = trimDelimiters(raw.slice(match.index + rawToken.length));

	const cleanPrefix = prefix && !BOILERPLATE_PROMPT_RE.test(prefix) ? prefix : "";
	const cleanSuffix = suffix && !BOILERPLATE_PROMPT_RE.test(suffix) ? suffix : "";

	let display = humanized.title;
	if (cleanPrefix && cleanSuffix) {
		display = `${cleanPrefix}: ${humanized.title} — ${cleanSuffix}`;
	} else if (cleanPrefix) {
		display = humanized.host ? `${cleanPrefix}: ${humanized.title}` : cleanPrefix;
	} else if (cleanSuffix) {
		display = `${humanized.title} — ${cleanSuffix}`;
	}

	return {
		display,
		...(humanized.host ? { host: humanized.host } : {}),
		isFormatted: true,
	};
}
