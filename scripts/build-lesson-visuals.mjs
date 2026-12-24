// Compile once at build time. The server reads one template per requested lesson.
import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const source = path.join(root, "src/agent/lesson-visuals");
const output = path.join(root, "public/lesson-visuals");
const fontPackage = "@fontsource-variable/dm-sans";
const packages = path.join(root, "node_modules");
const font = await readFile(path.join(packages, fontPackage, "files/dm-sans-latin-wght-normal.woff2"));
const common = await readFile(path.join(source, "style.css"), "utf8");
const probe = await readFile(path.join(source, "probe.js"), "utf8");
const fontLicense = await readFile(path.join(packages, fontPackage, "LICENSE"), "utf8");

function shell(dependencyLicenses = []) {
	const notices = [fontLicense, ...dependencyLicenses];
	return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
		'<meta name="viewport" content="width=device-width,initial-scale=1">' +
		"<!--" + notices.join("\n").replaceAll("--", "—") + "-->" +
		'<title>Interactive lesson</title><style>@font-face{font-family:DM;src:url(data:font/woff2;base64,' +
		font.toString("base64") + ') format("woff2");font-weight:100 1000}' + common;
}

async function bundle(kind, dependencies, styleDir = kind) {
	const { outputFiles } = await build({
		entryPoints: [path.join(source, kind, "main.js")],
		bundle: true,
		minify: true,
		format: "iife",
		target: "es2022",
		write: false,
		legalComments: "inline",
	});
	const script = outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
	const styles = await readFile(path.join(source, styleDir, "style.css"), "utf8");
	const notices = await Promise.all(dependencies.map(
		(name) => readFile(path.join(packages, name, "LICENSE"), "utf8"),
	));
	const before = shell(notices) + styles + '</style></head><body><main></main><script type="application/json" id="spec">';
	const after = "</script><script>" + script + "</script></body></html>";
	await writeFile(path.join(output, kind + ".json"), JSON.stringify({ before, after, probe }));
}

await mkdir(output, { recursive: true });
await writeFile(path.join(output, "custom.json"), JSON.stringify({
	before: shell() + "</style></head><body><main>",
	after: "</main></body></html>",
}));
await Promise.all([
	bundle("embedding", []),
	bundle("mask", []),
	bundle("scores", ["@observablehq/plot"]),
	bundle("waves", ["three"]),
	bundle("descent", ["three"], "spatial"),
	bundle("transform", ["three"], "spatial"),
	bundle("neighbors", ["three"], "spatial"),
	bundle("projection", ["three"], "spatial"),
	bundle("tensor", ["three"], "spatial"),
]);
