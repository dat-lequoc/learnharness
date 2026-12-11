import React, { act, useState } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { DictationBar, useDictation, type Dictation } from "../components/dictation.tsx";
import { ReadingThinkingField } from "../components/reading-thinking.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { PluginQuestionDockContent } from "../components/plugin-question-dock.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { createCodeView } from "../plugins/coding-questions/src/editor.ts";
import type { PluginQuestionSnapshot, UserSettings } from "../src/core/index.ts";

class Socket extends EventTarget {
	static CONNECTING = 0;
	static OPEN = 1;
	static all: Socket[] = [];
	readyState = Socket.CONNECTING;
	sent: unknown[] = [];
	constructor(readonly url: string, readonly protocols: string[]) {
		super();
		Socket.all.push(this);
	}
	send(data: unknown) {
		this.sent.push(data);
	}
	close() {
		this.readyState = 3;
	}
	open() {
		this.readyState = Socket.OPEN;
		this.dispatchEvent(new Event("open"));
	}
	end(code = 1000) {
		this.close();
		this.dispatchEvent(Object.assign(new Event("close"), { code }));
	}
	interim(text: string) {
		this.dispatchEvent(
			Object.assign(new Event("message"), {
				data: JSON.stringify({
					type: "Results",
					is_final: false,
					channel: { alternatives: [{ transcript: text }] },
				}),
			}),
		);
	}
	final(text: string) {
		this.dispatchEvent(
			Object.assign(new Event("message"), {
				data: JSON.stringify({
					type: "Results",
					is_final: true,
					channel: { alternatives: [{ transcript: text }] },
				}),
			}),
		);
	}
}

class AudioGraph {
	state = "running";
	destination = {};
	audioWorklet = { addModule: async () => {} };
	createMediaStreamSource() {
		return { connect() {}, disconnect() {} };
	}
}

class Worklet {
	static current: Worklet;
	constructor() {
		Worklet.current = this;
	}
	port = {
		onmessage: (_event: { data: unknown }) => {},
		postMessage: (message: { type: string }) => {
			if (message.type === "flush") {
				this.port.onmessage({ data: { type: "flushed" } });
			}
		},
	};
	connect() {}
	disconnect() {}
}

const globals = globalThis as Record<string, unknown>;
let restore: (() => void) | undefined;
let dispose: (() => Promise<void>) | undefined;

async function setupDom() {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	let focused: HTMLElement = dom.document.body;
	Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => focused });
	const proto = dom.window.HTMLElement.prototype;
	const origFocus = proto.focus;
	const origBlur = proto.blur;
	const origScroll = proto.scrollIntoView;
	proto.focus = function () {
		focused = this;
		const evt = new dom.window.Event("focusin", { bubbles: true });
		this.dispatchEvent(evt);
	};
	proto.blur = function () {
		focused = dom.document.body;
	};
	proto.scrollIntoView = () => {};
	const style = (element: HTMLElement) => ({
		display: element.style?.display || "block",
		visibility: element.style?.visibility || "visible",
		opacity: element.style?.opacity || "1",
		position: element.style?.position || "static",
		overflow: element.style?.overflow || "visible",
		paddingLeft: "0px",
		paddingRight: "0px",
		marginLeft: "0px",
		marginRight: "0px",
		borderLeftWidth: "0px",
		borderRightWidth: "0px",
	});
	const storage = new Map<string, string>();
	const record: UserSettings = { version: 1, dictation: { language: "en" } };
	Socket.all = [];
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React,
		window: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		MutationObserver: dom.window.MutationObserver,
		CustomEvent: dom.window.CustomEvent,
		ResizeObserver: class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
		getComputedStyle: style,
		NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 },
		localStorage: {
			getItem: (k: string) => storage.get(k) ?? null,
			setItem: (k: string, v: string) => storage.set(k, v),
			removeItem: (k: string) => storage.delete(k),
		},
		navigator: {
			userAgent: "Macintosh",
			platform: "MacIntel",
			maxTouchPoints: 0,
			mediaDevices: {
				getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
			},
		},
		WebSocket: Socket,
		AudioContext: AudioGraph,
		AudioWorkletNode: Worklet,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string) => {
			if (url === "/api/stt/token") return Response.json({ token: "test-token" });
			if (url === "/api/stt/local") return Response.json({ model: { state: "ready" } });
			if (url === "/api/keys") return Response.json({ keys: [] });
			if (url === "/api/settings") {
				return Response.json({ settings: record, dictationEngine: "deepgram" });
			}
			return Response.json({});
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const stubSelection = () => ({
		rangeCount: 0,
		anchorNode: null,
		anchorOffset: 0,
		focusNode: null,
		focusOffset: 0,
		removeAllRanges() {},
		addRange() {},
		setBaseAndExtent() {},
	});
	Object.assign(dom.document, {
		getSelection: stubSelection,
		hasFocus: () => true,
	});
	Object.assign(dom.window, {
		getComputedStyle: style,
		innerWidth: 1280,
		localStorage: (globalThis as { localStorage: Storage }).localStorage,
		requestAnimationFrame: () => 0,
		cancelAnimationFrame: () => {},
		getSelection: stubSelection,
	});
	restore = () => {
		proto.focus = origFocus;
		proto.blur = origBlur;
		proto.scrollIntoView = origScroll;
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	};
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.getElementById("root")!);
	dispose = async () => {
		await act(async () => {
			root.unmount();
		});
	};
	return { dom, root };
}

afterEach(async () => {
	await dispose?.();
	dispose = undefined;
	restore?.();
	restore = undefined;
	Socket.all = [];
});

test("tapping Dictate / Stop prevents mousedown focus steal and routes voice to focused ReadingThinkingField vs QuestionDock", async () => {
	const { dom, root } = await setupDom();
	let dictation!: Dictation;
	let readingValue = "";
	const workingRef = { current: "" };
	const composerAppends: string[] = [];

	function StudyRailHarness() {
		const [reading, setReading] = useState("");
		dictation = useDictation({ append: (t) => composerAppends.push(t) });
		return (
			<InteractionLayersProvider>
				<ReadingThinkingField
					value={reading}
					revision={0}
					onChange={(v) => {
						readingValue = v;
						setReading(v);
					}}
					claim={false}
				/>
				<QuestionDock
					toolName="quiz"
					toolCallId="q1"
					input={{
						question: "Which chord opens Measure 1?",
						options: [
							{ label: "A-flat major", value: "ab" },
							{ label: "C minor", value: "cm" },
						],
						correctAnswer: "ab",
						explanation: "A-flat major.",
					}}
					expanded
					reveal={false}
					dictationClaim={true}
					workingRef={workingRef}
					onExpand={() => {}}
					onSubmit={() => {}}
				/>
				<DictationBar dictation={dictation} />
			</InteractionLayersProvider>
		);
	}

	await act(async () => {
		root.render(<StudyRailHarness />);
	});
	await act(async () => {
		notifySettingsSaved("dictation");
	});

	const readingInput = dom.document.querySelector<HTMLElement>(
		'[data-testid="reading-thinking-field"] [data-file-path-input]',
	)!;
	const questionInput = dom.document.querySelector<HTMLElement>(
		'[data-testid="thinking-field"] [data-file-path-input]',
	)!;
	assert.ok(readingInput);
	assert.ok(questionInput);

	// 1. Focus "Thinking while reading" while QuestionDock is auto-open (claim=false on ReadingThinkingField, dictationClaim=true on QuestionDock).
	readingInput.focus();
	assert.equal(dom.document.activeElement, readingInput);

	const startBtn = dom.document.querySelector<HTMLButtonElement>('[data-testid="dictation-toggle"]')!;
	const downStart = new dom.window.Event("mousedown", { bubbles: true, cancelable: true });
	await act(async () => {
		startBtn.dispatchEvent(downStart);
	});
	assert.equal(downStart.defaultPrevented, true, "mousedown on Dictate prevents cursor jump");
	assert.equal(dom.document.activeElement, readingInput, "cursor remains inside Thinking while reading");

	await act(async () => {
		startBtn.click();
	});
	const socket1 = Socket.all[0]!;
	await act(async () => {
		socket1.open();
		socket1.interim("thinking about pattern one");
	});

	assert.ok(
		dom.document.querySelector('[data-testid="reading-thinking-capturing"]'),
		"ReadingThinkingField displays Capturing voice badge",
	);
	assert.equal(
		dom.document.querySelector('[data-testid="dictation-target-badge"]')?.textContent?.trim(),
		"→ Reading notes",
	);
	assert.match(
		dom.document.querySelector('[data-testid="dictation-live-preview"]')?.textContent ?? "",
		/thinking about pattern one/,
	);

	// Tapping Stop also prevents mousedown focus loss.
	const stopBtn = dom.document.querySelector<HTMLButtonElement>('[data-testid="dictation-toggle"]')!;
	const downStop = new dom.window.Event("mousedown", { bubbles: true, cancelable: true });
	await act(async () => {
		stopBtn.dispatchEvent(downStop);
	});
	assert.equal(downStop.defaultPrevented, true, "mousedown on Stop prevents cursor jump");
	assert.equal(dom.document.activeElement, readingInput);

	await act(async () => {
		socket1.final("My reading note");
		stopBtn.click();
		socket1.end();
	});

	assert.equal(readingValue, "My reading note", "speech routed into ReadingThinkingField");
	assert.equal(workingRef.current, "", "QuestionDock thinking untouched");
	assert.deepEqual(composerAppends, []);

	// 2. Now focus QuestionDock's "Your thinking" — speech routes to QuestionDock.
	questionInput.focus();
	assert.equal(dom.document.activeElement, questionInput);

	const startBtn2 = dom.document.querySelector<HTMLButtonElement>('[data-testid="dictation-toggle"]')!;
	await act(async () => {
		startBtn2.click();
	});
	const socket2 = Socket.all[1]!;
	await act(async () => {
		socket2.open();
		socket2.final("Because Beat 1 forms A-flat major");
		dictation.stop();
		socket2.end();
	});

	assert.equal(readingValue, "My reading note", "ReadingThinkingField unchanged");
	assert.equal(workingRef.current, "Because Beat 1 forms A-flat major", "speech routed into QuestionDock Your thinking");
});

test("simultaneous Coding + Talking keeps cursor inside code editor while streaming and appending voice into Your thinking", async () => {
	const { dom, root } = await setupDom();
	let dictation!: Dictation;
	const draft = {
		answer: { status: "ready" as const, value: "tokens = re.split(r'(\\s)', raw)" },
		thinking: "",
		readingThinking: "",
	};
	const snapshot: PluginQuestionSnapshot = {
		protocolVersion: 2,
		pluginId: "coding-questions",
		typeId: "code",
		contractVersion: 1,
		questionId: "q-code-1",
		occurrence: { messageId: "m1", contentIndex: 0, toolCallId: "tc-code-1", toolName: "plugin_coding-questions_code_check" },
		label: "Coding puzzle",
		variant: "teach",
		showThinking: true,
		requiresAnswerRefinement: false,
		questionSchema: {} as never,
		answerSchema: {} as never,
		input: {
			type: "check",
			nodeId: "n1",
			question: "Tokenize raw text while keeping delimiters.",
			payload: { language: "python", starterCode: "tokens = ..." },
		},
	};
	const editorRef: { current: HTMLTextAreaElement | null } = { current: null };
	const registration = {
		pluginId: "coding-questions",
		renderer: {
			id: "code",
			supportedContractVersions: [1],
			mountQuestion() {
				return () => {};
			},
			mountAnswerEditor(container: HTMLElement) {
				const codeArea = container.ownerDocument.createElement("textarea");
				codeArea.setAttribute("data-testid", "mock-codemirror-input");
				container.append(codeArea);
				editorRef.current = codeArea;
				return {
					ready: true,
					update() {},
					focus() {
						codeArea.focus();
					},
					dispose() {},
				};
			},
			mountAnswered() {
				return () => {};
			},
		},
	};

	function CodingHarness() {
		dictation = useDictation({ append: () => {} });
		return (
			<InteractionLayersProvider>
				<PluginQuestionDockContent
					snapshot={snapshot}
					chatId="chat-1"
					draft={draft}
					expanded={true}
					reveal={false}
					onExpand={() => {}}
					ready={true}
					reconciliation="ready"
					available={true}
					readingRef={{ current: null }}
					onMicAvailable={() => {}}
					send={async () => true}
					dismiss={async () => {}}
					registration={registration as never}
				/>
				<DictationBar dictation={dictation} />
			</InteractionLayersProvider>
		);
	}

	await act(async () => {
		root.render(<CodingHarness />);
	});
	await act(async () => {
		notifySettingsSaved("dictation");
	});

	const codeInput = editorRef.current;
	assert.ok(codeInput, "code editor mounted inside PluginQuestionDock");
	codeInput.focus();
	assert.equal(dom.document.activeElement, codeInput, "learner cursor starts inside code editor");

	// Start dictation while typing code!
	await act(async () => {
		dictation.toggle();
	});
	const socket = Socket.all[0]!;
	await act(async () => {
		socket.open();
		socket.interim("I am using a capturing group in re.split so punctuation stays");
	});

	assert.equal(dom.document.activeElement, codeInput, "cursor NEVER leaves the code editor while speaking");
	assert.equal(
		dom.document.querySelector('[data-testid="plugin-thinking-capturing"]')?.textContent?.trim(),
		"Capturing voice while you code",
	);
	assert.match(
		dom.document.querySelector('[data-testid="dictation-live-preview"]')?.textContent ?? "",
		/capturing group in re\.split/,
	);

	await act(async () => {
		socket.final("I used a capturing group in re.split so delimiters stay in the token list.");
		dictation.stop();
		socket.end();
	});

	assert.equal(dom.document.activeElement, codeInput, "cursor still inside code editor after stop");
	assert.equal(
		draft.thinking,
		"I used a capturing group in re.split so delimiters stay in the token list.",
		"voice transcript landed cleanly in Your thinking",
	);
});

test("Cmd+D and Alt+Shift+D (⌥⇧D) call preventDefault() to block macOS Edge Bookmark popup and pass cleanly out of CodeMirror", async () => {
	const { dom, root } = await setupDom();
	const router = {
		bfcacheId: "test",
		back() {},
		forward() {},
		refresh() {},
		push() {},
		replace() {},
		prefetch() {},
	};
	let toggles = 0;
	const onToggle = () => {
		toggles++;
	};
	dom.window.addEventListener("lh:kbd-toggle-dictation", onToggle);

	await act(async () => {
		root.render(
			<AppRouterContext.Provider value={router}>
				<InteractionLayersProvider>
					<KeyboardShortcuts />
				</InteractionLayersProvider>
			</AppRouterContext.Provider>,
		);
	});

	// 1. Cmd+D on macOS Edge sets defaultPrevented === true (suppresses Edge Bookmark dialog) and toggles dictation.
	const cmdD = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), {
		key: "d",
		code: "KeyD",
		metaKey: true,
		ctrlKey: false,
		altKey: false,
		shiftKey: false,
	});
	await act(async () => {
		dom.document.body.dispatchEvent(cmdD);
	});
	assert.equal(cmdD.defaultPrevented, true, "Cmd+D prevents browser Bookmark popup");
	assert.equal(toggles, 1);

	// 2. Option+Shift+D (⌥⇧D on macOS where e.key is 'Î' and code is 'KeyD') also toggles dictation with preventDefault.
	const optShiftD = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), {
		key: "Î",
		code: "KeyD",
		metaKey: false,
		ctrlKey: false,
		altKey: true,
		shiftKey: true,
	});
	await act(async () => {
		dom.document.body.dispatchEvent(optShiftD);
	});
	assert.equal(optShiftD.defaultPrevented, true, "⌥⇧D fallback chord prevents default and fires toggle-dictation");
	assert.equal(toggles, 2);

	// 3. CodeMirror editor reserves Mod-d, Ctrl-d, and Alt-Shift-d so pressing them inside Python code reaches KeyboardShortcuts.
	const host = dom.document.createElement("div");
	dom.document.body.append(host);
	const codeView = createCodeView(host, "python", "x = 42\n", true);
	try {
		const cmContent = host.querySelector<HTMLElement>(".cm-content")!;
		assert.ok(cmContent);
		const cmCmdD = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), {
			key: "d",
			code: "KeyD",
			metaKey: true,
			ctrlKey: false,
			altKey: false,
			shiftKey: false,
		});
		await act(async () => {
			cmContent.dispatchEvent(cmCmdD);
		});
		assert.equal(toggles, 3, "Cmd+D inside CodeMirror bubbles to KeyboardShortcuts and toggles dictation");
		assert.equal(cmCmdD.defaultPrevented, true);
	} finally {
		codeView.dispose();
		dom.window.removeEventListener("lh:kbd-toggle-dictation", onToggle);
	}
});
