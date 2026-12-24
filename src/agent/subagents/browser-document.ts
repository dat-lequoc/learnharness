import type { Page } from "puppeteer-core";
import type { DemoRunResult, RunDemoOptions } from "./headless.ts";

/** Run the exact Android-compatible document in an opaque-origin frame. */
export async function runBrowserDocumentOnPage(
	page: Page,
	html: string,
	opts: RunDemoOptions,
	load: (page: Page, html: string) => Promise<() => Promise<void>>,
): Promise<DemoRunResult> {
	const consoleErrors: string[] = [], pageErrors: string[] = [], failedRequests: string[] = [];
	const views: NonNullable<DemoRunResult["views"]> = [];
	const originalViewport = page.viewport();
	const timeout = AbortSignal.timeout(15_000);
	const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
	const onAbort = () => { void page.close().catch(() => {}); };
	const onConsole = (message: import("puppeteer-core").ConsoleMessage) => { if (message.type() === "error") consoleErrors.push(message.text()); };
	const onError = (error: unknown) => pageErrors.push(error instanceof Error ? error.message : String(error));
	const onFailed = (request: import("puppeteer-core").HTTPRequest) => failedRequests.push(`${request.url()} (${request.failure()?.errorText ?? "failed"})`);
	signal.throwIfAborted();
	signal.addEventListener("abort", onAbort, { once: true });
	page.on("console", onConsole); page.on("pageerror", onError); page.on("requestfailed", onFailed);
	try {
		for (const viewport of [{ width: 390, height: 760, isMobile: true, hasTouch: true }, { width: 1100, height: 760 }]) {
			signal.throwIfAborted();
			await page.setViewport(viewport);
			const cleanup = await load(page, '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}iframe{border:0;display:block;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>');
			try {
				await page.$eval("iframe", (frame, content) => { (frame as HTMLIFrameElement).srcdoc = content; }, html);
				const iframe = await page.$("iframe");
				const frame = await iframe?.contentFrame();
				if (!frame) throw new Error("The animation frame did not open.");
				await frame.waitForFunction(() => document.readyState === "complete" && !!document.body?.children.length, { timeout: 5000 });
				await new Promise(resolve => setTimeout(resolve, opts.settleMs ?? 200));
				const inspect = () => {
					const style = getComputedStyle(document.body);
					return {
						visible: style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0 &&
							!!(document.body.innerText.trim() || document.querySelector("svg,canvas")),
						overflow: document.documentElement.scrollWidth > innerWidth + 1,
					};
				};
				const before = await frame.evaluate(inspect);
				if (!before.visible || before.overflow) throw new Error(`${viewport.width}px: empty document or horizontal overflow.`);
				const interaction = opts.probe ? await frame.evaluate(opts.probe) : false;
				const after = await frame.evaluate(inspect);
				if (interaction !== true || !after.visible || after.overflow) throw new Error(`${viewport.width}px: the interaction or resulting layout did not pass.`);
				views.push({ width: viewport.width, height: viewport.height, interaction: true, overflow: false });
			} finally { await cleanup(); }
		}
		signal.throwIfAborted();
	} finally {
		signal.removeEventListener("abort", onAbort);
		page.off("console", onConsole); page.off("pageerror", onError); page.off("requestfailed", onFailed);
		if (!page.isClosed()) await page.setViewport(originalViewport);
	}
	return { consoleErrors, pageErrors, failedRequests, views, probeResult: views.length === 2,
		ok: views.length === 2 && !consoleErrors.length && !pageErrors.length && !failedRequests.length };
}
