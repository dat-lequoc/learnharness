/**
 * The app's ONE mermaid renderer (the chrome-melt wave, 2026-09-19): both the
 * in-chat block (components/md-blocks.tsx) and the session-scoped focus
 * overlay (components/session-overlay.tsx) render charts through this module
 * — one dark-theme config, one plugin instance, unique render ids. This
 * REPLACES streamdown's internal mermaid path entirely: its fullscreen portal
 * was hard-wired `fixed inset-0` (covering the window-drag bar, X landing in
 * drag territory) with no styling hook, which is what drove the custom
 * component in the first place.
 */

import { createMermaidPlugin } from "@streamdown/mermaid";
import katex from "katex";
import type { MermaidConfig } from "mermaid";

/** The chart's base font size (px) — mermaid sizes ALL text relative to
 *  this, so it's the number the display-width cap (md-blocks) divides by:
 *  a chart shown at its natural width renders text at exactly this size.
 *  Pinned explicitly so a mermaid default change can't silently shift the
 *  cap (owner rule, chrome-melt tweaks wave, 2026-09-19: chart text must
 *  never render larger than the session's own text). */
export const MERMAID_FONT_SIZE = 16;

// The app is dark-only (html.dark in the root layout) — diagrams render in
// mermaid's dark theme. (Moved from ai-elements/message.tsx when the
// renderer became app-owned; the old `mermaid` prop wiring is retired.)
export const mermaidTheme: MermaidConfig = {
	fontFamily: "ui-sans-serif, system-ui, sans-serif",
	fontSize: MERMAID_FONT_SIZE,
	securityLevel: "strict",
	theme: "dark",
	flowchart: {
		subGraphTitleMargin: { top: 8, bottom: 14 },
	},
};

export const mermaidLightTheme: MermaidConfig = {
	fontFamily: "ui-sans-serif, system-ui, sans-serif",
	fontSize: MERMAID_FONT_SIZE,
	securityLevel: "strict",
	theme: "base",
	flowchart: {
		subGraphTitleMargin: { top: 8, bottom: 14 },
	},
	themeVariables: {
		background: "transparent",
		mainBkg: "#ffffff",
		primaryColor: "#ffffff",
		primaryTextColor: "#171717",
		primaryBorderColor: "#8c8b85",
		lineColor: "#555550",
		secondaryColor: "#f1f0ec",
		secondaryTextColor: "#171717",
		secondaryBorderColor: "#b8b7b0",
		tertiaryColor: "#f1f0ec",
		tertiaryTextColor: "#171717",
		tertiaryBorderColor: "#b8b7b0",
		clusterBkg: "#f1f0ec",
		clusterBorder: "#c4c3bc",
		titleColor: "#171717",
		edgeLabelBackground: "#f8f7f4",
		nodeTextColor: "#171717",
		textColor: "#171717",
	},
};

const darkPlugin = createMermaidPlugin();
const lightPlugin = createMermaidPlugin();

function stripMermaidLabels(line: string): string {
	return line
		.replace(/"[^"]*"/g, '""')
		.replace(/\[[^\]]*\]/g, "[]")
		.replace(/\([^)]*\)/g, "()");
}

/** Wrap single-line subgraph titles longer than ~40 chars onto multiple lines (`\n`)
 *  when the subgraph is vertical (not `direction LR`/`RL`), so Mermaid does not
 *  post-expand a narrow subgraph's `<rect>` by hundreds of pixels after Dagre layout
 *  and collide into adjacent subgraphs. */
export function wrapLongSubgraphTitles(chart: string, maxCharsPerLine = 40): string {
	return chart.replace(
		/^(\s*subgraph\s+[A-Za-z0-9_.-]+\s*\[\s*")([^"\n]+)("\s*\])(\r?\n\s*direction\s+(?:LR|RL)\b)?/gm,
		(full, prefix: string, title: string, suffix: string, lrLine?: string) => {
			if (lrLine || title.length <= maxCharsPerLine || title.includes("\\n") || /<br\s*\/?>/i.test(title)) {
				return full;
			}
			const words = title.split(/\s+/);
			const lines: string[] = [];
			let cur = "";
			for (const w of words) {
				if (!cur) {
					cur = w;
				} else if (cur.length + 1 + w.length <= maxCharsPerLine) {
					cur += ` ${w}`;
				} else {
					lines.push(cur);
					cur = w;
				}
			}
			if (cur) lines.push(cur);
			return `${prefix}${lines.join("\\n")}${suffix}`;
		},
	);
}

/**
 * When a `flowchart TD` / `graph TD` contains 2+ top-level `subgraph` blocks
 * with no edges connecting one subgraph to another, Mermaid/Dagre lays out
 * each subgraph horizontally AND places all subgraphs side-by-side on one row
 * (producing 4000px+ wide strips with microscopic 4px text).
 *
 * Connecting disconnected top-level subgraphs with invisible vertical links
 * (`SG1 ~~~ SG2`) and setting their internal direction (`direction LR` on
 * desktop, `direction TB` on narrow mobile viewports) stacks the subgraphs
 * vertically at full readable size. Connected subgraphs (where edges cross
 * between subgraphs) are left untouched.
 */
export function normalizeWideSubgraphs(chart: string, narrowViewport = false): string {
	if (!/^\s*(?:flowchart|graph)\s+(?:TD|TB)\b/m.test(chart)) return chart;

	const lines = chart.split("\n");
	interface SubgraphBlock {
		id: string;
		startLine: number;
		endLine: number;
		hasDirection: boolean;
		nodeIds: Set<string>;
	}

	const subgraphs: SubgraphBlock[] = [];
	let current: SubgraphBlock | null = null;
	let depth = 0;
	const outsideLines: string[] = [];

	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i]!;
		const trimmed = raw.trim();
		if (/^subgraph\b/.test(trimmed)) {
			depth++;
			if (depth === 1) {
				const m = /^subgraph\s+([A-Za-z0-9_.-]+)(?:\s*\[.*\]|\s|$)/.exec(trimmed);
				if (m && m[1]) {
					current = {
						id: m[1],
						startLine: i,
						endLine: -1,
						hasDirection: false,
						nodeIds: new Set([m[1]]),
					};
				}
			}
			continue;
		}
		if (/^end\b/.test(trimmed)) {
			if (depth === 1 && current) {
				current.endLine = i;
				subgraphs.push(current);
				current = null;
			}
			depth = Math.max(0, depth - 1);
			continue;
		}
		if (depth === 1 && current) {
			if (/^direction\s+(?:TB|TD|BT|RL|LR)\b/.test(trimmed)) {
				current.hasDirection = true;
			}
			const stripped = stripMermaidLabels(trimmed);
			const tokens = stripped.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g);
			for (const tok of tokens) {
				if (tok[1] && tok[1] !== "direction" && tok[1] !== "subgraph" && tok[1] !== "style" && tok[1] !== "classDef" && tok[1] !== "TB" && tok[1] !== "TD" && tok[1] !== "LR" && tok[1] !== "RL" && tok[1] !== "BT") {
					current.nodeIds.add(tok[1]);
				}
			}
		} else if (depth === 0 && !/^(?:flowchart|graph)\b/.test(trimmed) && trimmed && !trimmed.startsWith("%%")) {
			outsideLines.push(stripMermaidLabels(trimmed));
		}
	}

	if (subgraphs.length < 2) return chart;

	// If any line outside the subgraphs references nodes from any subgraph, they are already linked
	for (const line of outsideLines) {
		for (const sg of subgraphs) {
			for (const nodeId of sg.nodeIds) {
				if (new RegExp(`\\b${nodeId}\\b`).test(line)) {
					return chart;
				}
			}
		}
	}

	// Also check if any subgraph internally references a node from another subgraph
	for (let i = 0; i < subgraphs.length; i++) {
		const sg = subgraphs[i]!;
		const otherNodes = new Set<string>();
		for (let j = 0; j < subgraphs.length; j++) {
			if (i !== j) {
				for (const n of subgraphs[j]!.nodeIds) otherNodes.add(n);
			}
		}
		for (let lineIdx = sg.startLine + 1; lineIdx < sg.endLine; lineIdx++) {
			const line = stripMermaidLabels(lines[lineIdx]!);
			for (const otherId of otherNodes) {
				if (new RegExp(`\\b${otherId}\\b`).test(line)) {
					return chart;
				}
			}
		}
	}

	// Disconnected top-level subgraphs: inject direction and vertical ~~~ stacking links
	const innerDir = narrowViewport ? "TB" : "LR";
	const rebuilt: string[] = [];
	const startLines = new Map(subgraphs.map((sg) => [sg.startLine, sg]));
	for (let i = 0; i < lines.length; i++) {
		rebuilt.push(lines[i]!);
		const sg = startLines.get(i);
		if (sg && !sg.hasDirection) {
			rebuilt.push(`        direction ${innerDir}`);
		}
	}
	for (let i = 0; i + 1 < subgraphs.length; i++) {
		rebuilt.push(`    ${subgraphs[i]!.id} ~~~ ${subgraphs[i + 1]!.id}`);
	}
	return rebuilt.join("\n");
}

function renderKatexInline(tex: string): string {
	try {
		return katex.renderToString(tex, { throwOnError: false, displayMode: false });
	} catch {
		return tex;
	}
}

function fixMathSubscript(sub: string): string {
	return sub.replace(/\*/g, "^*");
}

/** Convert explicit $...$ LaTeX and bare TeX-like math tokens (e.g. r_12^L,
 *  r_{k*}^L, H_{k*}, r^G, p_theta(v), p_phi(v), k*, theta, phi) inside a
 *  plain-text segment of a Mermaid label into KaTeX HTML. Multi-letter
 *  snake_case identifiers like `allow_nan` or `ignore_nan` are left untouched. */
export function renderMathInLabelText(text: string): string {
	const slots: string[] = [];
	const stash = (tex: string): string => {
		const idx = slots.length;
		slots.push(renderKatexInline(tex));
		return `\u0000MATH${idx}\u0000`;
	};

	let out = text;

	// 1. Explicit $$...$$ or $...$ LaTeX
	out = out.replace(/\$\$([^$]+)\$\$/g, (_m, tex: string) => stash(tex));
	out = out.replace(/\$([^$\n]+)\$/g, (_m, tex: string) => stash(tex));

	// 2. p_theta(v), p_phi(v), p_theta, p_phi
	out = out.replace(/\bp_(theta|phi)\s*\(([^)]+)\)/g, (_m, g: string, arg: string) =>
		stash(`p_{\\${g}}(${arg})`),
	);
	out = out.replace(/\bp_(theta|phi)\b/g, (_m, g: string) => stash(`p_{\\${g}}`));

	// 3. Single-letter variable with braced subscript + superscript: r_{k*}^L
	out = out.replace(
		/\b([A-Za-z])_\{([^}]+)\}\^(\{[^}]+\}|[A-Za-z0-9*+-]+)/g,
		(_m, base: string, sub: string, sup: string) =>
			stash(`${base}_{${fixMathSubscript(sub)}}^{${sup.replace(/^\{|\}$/g, "")}}`),
	);

	// 4. Single-letter variable with braced subscript: H_{k*}, h_{1..6}
	out = out.replace(/\b([A-Za-z])_\{([^}]+)\}/g, (_m, base: string, sub: string) =>
		stash(`${base}_{${fixMathSubscript(sub)}}`),
	);

	// 5. Single-letter variable with simple subscript + superscript: r_12^L, r_2^L
	out = out.replace(
		/\b([A-Za-z])_([0-9]+|[A-Za-z])\^([A-Za-z0-9*+-]+)\b/g,
		(_m, base: string, sub: string, sup: string) => stash(`${base}_{${sub}}^{${sup}}`),
	);

	// 6. Single-letter variable with numeric subscript: h_7
	out = out.replace(/\b([A-Za-z])_([0-9]+)\b/g, (_m, base: string, sub: string) =>
		stash(`${base}_{${sub}}`),
	);

	// 7. Single-letter variable with superscript: r^G, x^3
	out = out.replace(/\b([A-Za-z])\^([A-Za-z0-9*+-]+)\b/g, (_m, base: string, sup: string) =>
		stash(`${base}^{${sup}}`),
	);

	// 8. k* = 12 or standalone k*
	out = out.replace(/\bk\*\s*=\s*([0-9]+)\b/g, (_m, num: string) => stash(`k^* = ${num}`));
	out = out.replace(/\bk\*(?![A-Za-z0-9])/g, () => stash("k^*"));

	// 9. Standalone Greek letter names: theta, phi
	out = out.replace(/\b(theta|phi)\b/g, (_m, g: string) => stash(`\\${g}`));

	return out.replace(/\u0000MATH(\d+)\u0000/g, (_m, i: string) => slots[Number(i)] ?? "");
}

/** Post-process `<span class="nodeLabel">...</span>` and `<span class="edgeLabel">...</span>`
 *  inside a rendered Mermaid SVG so mathematical expressions render with KaTeX,
 *  and expand cluster boxes whose titles wrapped onto multiple lines so the
 *  multi-line title never touches the top node inside the subgraph. */
export function renderMathInMermaidSvg(svg: string): string {
	const withMath = svg.replace(
		/(<span class="(?:nodeLabel|edgeLabel)">)([\s\S]*?)(<\/span>)/g,
		(_match, open: string, inner: string, close: string) => {
			// Split on HTML tags (like <p>, </p>, <br>, <br/>) so we only transform text nodes
			const parts = inner.split(/(<[^>]+>)/g);
			const transformed = parts
				.map((part) => (part.startsWith("<") ? part : renderMathInLabelText(part)))
				.join("");
			return `${open}${transformed}${close}`;
		},
	);

	// Expand any <g class="cluster"...> whose .cluster-label contains a <br> line break
	let minYShift = 0;
	const adjusted = withMath.replace(
		/<g class="cluster"[^>]*>[\s\S]*?<\/g>\s*<\/g>/g,
		(clusterBlock) => {
			const brCount = (clusterBlock.match(/<br\s*\/?>/gi) ?? []).length;
			if (brCount === 0) return clusterBlock;
			const extraTop = brCount * 20;
			let updated = clusterBlock.replace(
				/(<rect\b[^>]*?\by=")([-0-9.]+)("[^>]*?\bheight=")([-0-9.]+)(")/,
				(_m, p1: string, yStr: string, p2: string, hStr: string, p3: string) => {
					const newY = Number.parseFloat(yStr) - extraTop;
					const newH = Number.parseFloat(hStr) + extraTop;
					if (newY < minYShift) minYShift = newY;
					return `${p1}${newY}${p2}${newH}${p3}`;
				},
			);
			updated = updated.replace(
				/(<g class="cluster-label"\s+transform="translate\(([-0-9.]+),\s*)([-0-9.]+)(\)")/,
				(_m, p1: string, _xStr: string, yStr: string, p2: string) => {
					const newY = Number.parseFloat(yStr) - extraTop;
					return `${p1}${newY}${p2}`;
				},
			);
			updated = updated.replace(
				/(<foreignObject\b[^>]*?\bheight=")([-0-9.]+)(")/,
				(_m, p1: string, hStr: string, p2: string) => `${p1}${Number.parseFloat(hStr) + extraTop}${p2}`,
			);
			return updated;
		},
	);

	if (minYShift < 0) {
		const padTop = Math.ceil(-minYShift) + 8;
		return adjusted.replace(
			/\bviewBox="([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)"/,
			(_m, vx: string, vy: string, vw: string, vh: string) =>
				`viewBox="${vx} ${Number.parseFloat(vy) - padTop} ${vw} ${Number.parseFloat(vh) + padTop}"`,
		);
	}
	return adjusted;
}

/** Render one chart source to an svg string. The id is unique per call —
 *  mermaid caches rendered ids, and a repeated id across charts/renders
 *  returns the stale svg (the bug streamdown's own id minting avoids). */
export async function renderMermaid(chart: string, mode?: "dark" | "light"): Promise<string> {
	const id = `lh-mermaid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
	const isLight =
		mode === "light" ||
		(mode === undefined && typeof document !== "undefined" && document.documentElement.classList.contains("light"));
	const narrow = typeof window !== "undefined" && window.innerWidth > 0 && window.innerWidth < 640;
	const normalized = wrapLongSubgraphTitles(normalizeWideSubgraphs(chart, narrow));
	const activePlugin = isLight ? lightPlugin : darkPlugin;
	const config = isLight ? mermaidLightTheme : mermaidTheme;
	const { svg } = await activePlugin.getMermaid(config).render(id, normalized);
	return renderMathInMermaidSvg(svg);
}
