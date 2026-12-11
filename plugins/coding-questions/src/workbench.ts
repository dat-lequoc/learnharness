import { indentLess, indentMore, insertNewlineAndIndent } from "@codemirror/commands";
import type {
  PluginFrontendContext,
  PluginProblemEditorHandle,
  PluginProblemEditorProps,
  PluginQuestionAnswerState,
  PluginQuestionEditorHandle,
  PluginQuestionEditorProps,
} from "learnharness-plugin-api";
import {
  isPythonLanguage,
  isReady,
  normalizeLineEndings,
  type CodingPayload,
  type CodingQuestionPayload,
} from "./contract.ts";
import { createCodeView } from "./editor.ts";

interface TensorMetaUI {
  kind: "tensor" | "ndarray" | "scalar";
  lib?: "torch" | "numpy";
  type: string;
  dtype?: string;
  shape?: number[];
  device?: string;
  requiresGrad?: boolean;
  stats?: { min: number; max: number; mean: number; nanCount: number } | null;
  shapeOrLen?: string | null;
}

interface NamespaceItemUI {
  name: string;
  type: string;
  shapeOrLen?: string | null;
  preview: string;
}

interface ExecResponseUI {
  status: "ok" | "error" | "interrupted" | "timeout";
  executionCount: number;
  stdout: string;
  stderr: string;
  outRepr: string | null;
  outMeta: TensorMetaUI | null;
  error: { errorType: string; message: string; line: number | null; traceback: string } | null;
  figures: string[];
  globals: NamespaceItemUI[];
  durationMs: number;
  replayedCells?: number;
  pythonVersion?: string;
  availablePackages?: string[];
}

interface CheckResponseUI {
  execResult: ExecResponseUI | null;
  checkResult: {
    status: "passed" | "failed" | "error";
    checkStatus: "passed" | "partial" | "failed" | "error";
    items: Array<{ id: string; label: string; passed: boolean; diagnostic?: string }>;
    stdout: string;
    stderr: string;
    error: { errorType: string; message: string; line: number | null; traceback: string } | null;
    durationMs: number;
  };
}

export function canUseIpythonWorkbench(ctx: PluginFrontendContext, language: string): boolean {
  return typeof ctx.call === "function" && isPythonLanguage(language);
}

export function extractReferenceCodeFromMarkdown(markdown?: string): string {
  if (!markdown || typeof markdown !== "string") return "";
  const match = markdown.match(/```(?:python|py)?\s*\n([\s\S]*?)```/i);
  return match && match[1] ? normalizeLineEndings(match[1]).trim() : "";
}

function codeFromAnswerState(answer: PluginQuestionAnswerState): string {
  if (answer.status === "empty") return "";
  if (typeof answer.value !== "string") return "";
  return normalizeLineEndings(answer.value);
}

function preventButtonFocusSteal(btn: HTMLButtonElement): HTMLButtonElement {
  btn.addEventListener("mousedown", (e) => {
    e.preventDefault();
  });
  return btn;
}

function makeButton(
  doc: Document,
  label: string,
  className: string,
  onClick: () => void,
  testId?: string,
): HTMLButtonElement {
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.textContent = label;
  if (testId) btn.dataset.testid = testId;
  preventButtonFocusSteal(btn);
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    onClick();
  });
  return btn;
}

function triggerDownload(doc: Document, filename: string, mime: string, content: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = doc.createElement("a");
  a.href = url;
  a.download = filename;
  doc.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function jumpToEditorLine(editor: ReturnType<typeof createCodeView>, lineNumber: number): void {
  const doc = editor.view.state.doc;
  const clamped = Math.max(1, Math.min(doc.lines, lineNumber));
  const line = doc.line(clamped);
  editor.view.dispatch({
    selection: { anchor: line.from, head: line.to },
    scrollIntoView: true,
  });
  editor.view.focus();
}

export function mountIpythonWorkbench(
  container: HTMLElement,
  ctx: PluginFrontendContext,
  props: {
    chatId: string;
    targetId: string;
    payload: CodingPayload;
    answer: PluginQuestionAnswerState;
    active: boolean;
    signal: AbortSignal;
    onChange: (state: PluginQuestionAnswerState) => void;
  },
): PluginQuestionEditorHandle {
  const doc = container.ownerDocument;
  let disposed = false;
  let active = props.active;
  let running = false;
  let execCount = 0;
  let activeConsoleTab: "output" | "vars" = "output";
  let currentGlobals: NamespaceItemUI[] = [];
  let revealedHints = 0;
  let undoResetCode: string | null = null;
  let undoResetTimer: ReturnType<typeof setTimeout> | null = null;
  const scratchHistory: string[] = [];
  let scratchHistoryIdx = -1;

  const starterCode = normalizeLineEndings(props.payload.starterCode ?? "");
  const initialCode =
    props.answer.status === "empty" ? starterCode : codeFromAnswerState(props.answer);

  const root = doc.createElement("div");
  root.className = "lh-ipy-workbench";
  root.dataset.testid = "ipython-workbench";

  // 1. Kernel Top Status & Utility Bar
  const topBar = doc.createElement("div");
  topBar.className = "lh-ipy-topbar";

  const kernelPill = doc.createElement("span");
  kernelPill.className = "lh-ipy-kernel-pill";
  kernelPill.dataset.testid = "ipython-kernel-pill";
  kernelPill.textContent = "● Python (uv kernel ready)";

  const topActions = doc.createElement("div");
  topActions.className = "lh-ipy-topbar__actions";

  let editorRef!: ReturnType<typeof createCodeView>;

  const publish = (code: string) => {
    if (!disposed && !props.signal.aborted) {
      props.onChange({ status: isReady(code) ? "ready" : "unready", value: code });
    }
  };

  const resetBtn = makeButton(
    doc,
    "↺ Starter",
    "lh-ipy-ghost-btn",
    () => {
      if (!active || running) return;
      if (undoResetCode !== null) {
        const restore = undoResetCode;
        undoResetCode = null;
        resetBtn.textContent = "↺ Starter";
        editorRef.update(restore, active);
        publish(restore);
        editorRef.view.focus();
        return;
      }
      const current = editorRef.view.state.doc.toString();
      if (current === starterCode) return;
      undoResetCode = current;
      resetBtn.textContent = "↶ Undo reset";
      if (undoResetTimer) clearTimeout(undoResetTimer);
      undoResetTimer = setTimeout(() => {
        undoResetCode = null;
        if (!disposed) resetBtn.textContent = "↺ Starter";
      }, 8000);
      editorRef.update(starterCode, active);
      publish(starterCode);
      editorRef.view.focus();
    },
    "ipython-reset-starter",
  );

  const restartKernelBtn = makeButton(
    doc,
    "↻ Kernel",
    "lh-ipy-ghost-btn",
    () => {
      if (running) return;
      kernelPill.textContent = "◌ Restarting kernel…";
      void ctx
        .call("ipython-reset", { chatId: props.chatId, targetId: props.targetId })
        .then((raw) => {
          if (disposed) return;
          const res = raw as { pythonVersion: string; replayedCells: number; globals: NamespaceItemUI[] };
          currentGlobals = res.globals ?? [];
          updateVarsTabLabel();
          renderVariablesPane();
          kernelPill.textContent = `● Py ${res.pythonVersion} · uv${res.replayedCells ? ` (replayed ${res.replayedCells})` : ""}`;
          appendSystemNotice(`Kernel restarted${res.replayedCells ? ` · replayed ${res.replayedCells} prior chapter cell(s)` : ""}.`);
        })
        .catch((err) => {
          if (!disposed) appendErrorBlock("Kernel restart error", String(err), null);
        });
    },
    "ipython-restart-kernel",
  );

  const exportBtn = makeButton(
    doc,
    "⬇ .ipynb",
    "lh-ipy-ghost-btn",
    () => {
      void ctx
        .call("ipython-export", { chatId: props.chatId, format: "ipynb" })
        .then((raw) => {
          if (disposed) return;
          const res = raw as { filename: string; mime: string; content: string; cellCount: number };
          triggerDownload(doc, res.filename, res.mime, res.content);
        })
        .catch(() => {});
    },
    "ipython-export-ipynb",
  );

  topActions.append(resetBtn, restartKernelBtn, exportBtn);
  topBar.append(kernelPill, topActions);
  root.append(topBar);

  // 2. CodeMirror 6 Editor Host
  const editorHost = doc.createElement("div");
  root.append(editorHost);
  editorRef = createCodeView(editorHost, props.payload.language, initialCode, active, (code) => {
    if (active) publish(code);
  });

  // 3. Mobile / Touch Quick-Symbol Bar (visible on mobile viewports via CSS)
  const keyBar = doc.createElement("div");
  keyBar.className = "lh-ipy-keybar";
  keyBar.dataset.testid = "ipython-mobile-keybar";
  const insertSnippet = (snippet: string, cursorBack = 0) => {
    if (!active) return;
    const sel = editorRef.view.state.selection.main;
    const anchor = sel.from + snippet.length - cursorBack;
    editorRef.view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: snippet },
      selection: { anchor },
    });
    editorRef.view.focus();
  };
  const mobileKeys: Array<[string, () => void]> = [
    ["Tab", () => { indentMore(editorRef.view); editorRef.view.focus(); }],
    ["⇧Tab", () => { indentLess(editorRef.view); editorRef.view.focus(); }],
    ["( )", () => insertSnippet("()", 1)],
    ["[ ]", () => insertSnippet("[]", 1)],
    [":", () => insertSnippet(":")],
    ["=", () => insertSnippet(" = ")],
    ["_", () => insertSnippet("_")],
    ["@", () => insertSnippet(" @ ")],
    [".shape", () => insertSnippet(".shape")],
  ];
  for (const [lbl, fn] of mobileKeys) {
    keyBar.append(makeButton(doc, lbl, "lh-ipy-keybar__btn", fn));
  }
  root.append(keyBar);

  // 4. Primary Action Toolbar: [▶ Run (⇧↵)] / [■ Stop], [✓ Check], [💡 Hint]
  const actionBar = doc.createElement("div");
  actionBar.className = "lh-ipy-actions";

  const runBtn = makeButton(
    doc,
    "▶ Run (⇧↵)",
    "lh-ipy-btn lh-ipy-btn--run",
    () => {
      if (running) void interruptExecution();
      else void runCell();
    },
    "ipython-run-button",
  );

  const hasCheckCode =
    Boolean(props.payload.tests?.code) && /\S/.test(props.payload.tests.code);
  const checkBtn = makeButton(
    doc,
    "✓ Check",
    "lh-ipy-btn lh-ipy-btn--secondary",
    () => {
      if (!running && hasCheckCode) void runChecks();
    },
    "ipython-check-button",
  );
  if (!hasCheckCode) checkBtn.hidden = true;

  const hints = Array.isArray(props.payload.hints)
    ? props.payload.hints.filter((h) => typeof h === "string" && /\S/.test(h))
    : [];
  const hintBox = doc.createElement("div");
  hintBox.className = "lh-ipy-hints";
  hintBox.hidden = true;

  const hintBtn = makeButton(
    doc,
    `? Hint (0/${hints.length})`,
    "lh-ipy-btn lh-ipy-btn--secondary",
    () => {
      if (revealedHints >= hints.length) return;
      const text = hints[revealedHints]!;
      revealedHints += 1;
      hintBtn.textContent =
        revealedHints >= hints.length
          ? `? Hints (${revealedHints}/${hints.length})`
          : `? Hint (${revealedHints}/${hints.length})`;
      hintBox.hidden = false;
      const item = doc.createElement("div");
      item.className = "lh-ipy-hint-item";
      item.textContent = `Hint ${revealedHints}: ${text}`;
      hintBox.append(item);
      void ctx.call("ipython-hint-used", { chatId: props.chatId, targetId: props.targetId }).catch(() => {});
    },
    "ipython-hint-button",
  );
  if (hints.length === 0) hintBtn.hidden = true;

  const clearOutBtn = makeButton(
    doc,
    "Clear",
    "lh-ipy-ghost-btn lh-ipy-actions__right",
    () => {
      outputFeed.replaceChildren();
      ensureEmptyHint();
      editorRef.view.focus();
    },
    "ipython-clear-output",
  );

  actionBar.append(runBtn, checkBtn, hintBtn, clearOutBtn);
  root.append(actionBar, hintBox);

  // 5. Console & Namespace Inspector + Pinned `In [n]:` Scratch REPL
  const consoleCard = doc.createElement("div");
  consoleCard.className = "lh-ipy-console";
  consoleCard.dataset.testid = "ipython-console";

  const tabBar = doc.createElement("div");
  tabBar.className = "lh-ipy-tabs";
  const outTabBtn = makeButton(
    doc,
    "IPython Output",
    "lh-ipy-tab is-active",
    () => switchTab("output"),
    "ipython-tab-output",
  );
  const varsTabBtn = makeButton(
    doc,
    "Variables (0)",
    "lh-ipy-tab",
    () => switchTab("vars"),
    "ipython-tab-vars",
  );
  tabBar.append(outTabBtn, varsTabBtn);

  const outputFeed = doc.createElement("div");
  outputFeed.className = "lh-ipy-feed";
  outputFeed.dataset.testid = "ipython-output-feed";

  const varsPane = doc.createElement("div");
  varsPane.className = "lh-ipy-vars";
  varsPane.dataset.testid = "ipython-vars-pane";
  varsPane.hidden = true;

  function ensureEmptyHint() {
    if (outputFeed.childElementCount > 0) return;
    const empty = doc.createElement("div");
    empty.className = "lh-ipy-empty";
    empty.textContent = "Press ⇧Enter (or ▶ Run) to test your Python code live before submitting.";
    outputFeed.append(empty);
  }
  ensureEmptyHint();

  function switchTab(next: "output" | "vars") {
    activeConsoleTab = next;
    outTabBtn.classList.toggle("is-active", next === "output");
    varsTabBtn.classList.toggle("is-active", next === "vars");
    outputFeed.hidden = next !== "output";
    varsPane.hidden = next !== "vars";
  }

  function updateVarsTabLabel() {
    varsTabBtn.textContent = `Variables (${currentGlobals.length})`;
  }

  function renderVariablesPane() {
    varsPane.replaceChildren();
    if (currentGlobals.length === 0) {
      const empty = doc.createElement("div");
      empty.className = "lh-ipy-empty";
      empty.textContent = "No variables in session namespace yet.";
      varsPane.append(empty);
      return;
    }
    const table = doc.createElement("table");
    table.className = "lh-ipy-vars-table";
    const thead = doc.createElement("thead");
    const hr = doc.createElement("tr");
    for (const h of ["Name", "Type / Shape", "Value"]) {
      const th = doc.createElement("th");
      th.textContent = h;
      hr.append(th);
    }
    thead.append(hr);
    const tbody = doc.createElement("tbody");
    for (const item of currentGlobals) {
      const tr = doc.createElement("tr");
      const tdName = doc.createElement("td");
      tdName.className = "lh-ipy-var-name";
      tdName.textContent = item.name;
      const tdType = doc.createElement("td");
      tdType.className = "lh-ipy-var-type";
      tdType.textContent = item.shapeOrLen ? `${item.type} · ${item.shapeOrLen}` : item.type;
      const tdVal = doc.createElement("td");
      tdVal.className = "lh-ipy-var-val";
      tdVal.textContent = item.preview;
      tr.append(tdName, tdType, tdVal);
      tbody.append(tr);
    }
    table.append(thead, tbody);
    varsPane.append(table);
  }

  // Scratch REPL Row (`In [n]:`)
  const scratchRow = doc.createElement("div");
  scratchRow.className = "lh-ipy-scratch";
  const scratchPrompt = doc.createElement("span");
  scratchPrompt.className = "lh-ipy-scratch__prompt";
  scratchPrompt.textContent = "In [*]:";
  const scratchInput = doc.createElement("input");
  scratchInput.type = "text";
  scratchInput.className = "lh-ipy-scratch__input";
  scratchInput.dataset.testid = "ipython-scratch-input";
  scratchInput.placeholder = "Quick REPL probe (e.g. len(vocab), x.shape, %whos)…";
  scratchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void runScratch();
      return;
    }
    if (e.key === "ArrowUp" && scratchHistory.length > 0) {
      e.preventDefault();
      scratchHistoryIdx =
        scratchHistoryIdx <= 0 ? scratchHistory.length - 1 : scratchHistoryIdx - 1;
      scratchInput.value = scratchHistory[scratchHistoryIdx] ?? "";
    } else if (e.key === "ArrowDown" && scratchHistory.length > 0) {
      e.preventDefault();
      scratchHistoryIdx =
        scratchHistoryIdx >= scratchHistory.length - 1 ? 0 : scratchHistoryIdx + 1;
      scratchInput.value = scratchHistory[scratchHistoryIdx] ?? "";
    }
  });
  const scratchRunBtn = makeButton(
    doc,
    "▶",
    "lh-ipy-scratch__btn",
    () => void runScratch(),
    "ipython-scratch-run",
  );
  scratchRow.append(scratchPrompt, scratchInput, scratchRunBtn);

  consoleCard.append(tabBar, outputFeed, varsPane, scratchRow);
  root.append(consoleCard);
  container.append(root);

  function clearEmptyPlaceholder() {
    const empty = outputFeed.querySelector(".lh-ipy-empty");
    if (empty) empty.remove();
  }

  function appendSystemNotice(text: string) {
    clearEmptyPlaceholder();
    const note = doc.createElement("div");
    note.className = "lh-ipy-notice";
    note.textContent = text;
    outputFeed.append(note);
    outputFeed.scrollTop = outputFeed.scrollHeight;
  }

  function appendErrorBlock(title: string, traceback: string, line: number | null) {
    clearEmptyPlaceholder();
    const block = doc.createElement("div");
    block.className = "lh-ipy-entry lh-ipy-entry--error";
    const head = doc.createElement("div");
    head.className = "lh-ipy-entry__head";
    const lbl = doc.createElement("span");
    lbl.textContent = title;
    head.append(lbl);
    if (line !== null && line > 0) {
      const jump = makeButton(doc, `Jump to line ${line}`, "lh-ipy-jump-btn", () =>
        jumpToEditorLine(editorRef, line),
      );
      head.append(jump);
    }
    const pre = doc.createElement("pre");
    pre.className = "lh-ipy-pre lh-ipy-pre--error";
    pre.textContent = traceback;
    block.append(head, pre);
    outputFeed.append(block);
    outputFeed.scrollTop = outputFeed.scrollHeight;
  }

  function renderExecResult(res: ExecResponseUI, sourceExpr?: string) {
    clearEmptyPlaceholder();
    execCount = res.executionCount || execCount + 1;
    scratchPrompt.textContent = `In [${execCount + 1}]:`;
    if (res.pythonVersion) {
      const pkgs = (res.availablePackages ?? [])
        .filter((p) => p === "torch" || p === "tiktoken" || p === "numpy")
        .join("·");
      kernelPill.textContent = `● Py ${res.pythonVersion} · uv${pkgs ? ` (${pkgs})` : ""}`;
    }
    if (res.replayedCells && res.replayedCells > 0) {
      appendSystemNotice(`Restored session kernel (${res.replayedCells} prior chapter cell(s) replayed).`);
    }
    currentGlobals = res.globals ?? [];
    updateVarsTabLabel();
    renderVariablesPane();

    const entry = doc.createElement("div");
    entry.className = `lh-ipy-entry ${res.status === "ok" ? "" : "lh-ipy-entry--error"}`;

    const head = doc.createElement("div");
    head.className = "lh-ipy-entry__head";
    const inTag = doc.createElement("span");
    inTag.className = "lh-ipy-in-tag";
    inTag.textContent = sourceExpr
      ? `In [${execCount}]: ${sourceExpr}`
      : `In [${execCount}] · ${res.durationMs}ms`;
    head.append(inTag);

    if (res.error?.line) {
      const lineNum = res.error.line;
      head.append(
        makeButton(doc, `Jump to line ${lineNum}`, "lh-ipy-jump-btn", () =>
          jumpToEditorLine(editorRef, lineNum),
        ),
      );
    }
    entry.append(head);

    if (res.stdout) {
      const pre = doc.createElement("pre");
      pre.className = "lh-ipy-pre";
      pre.textContent = res.stdout;
      entry.append(pre);
    }
    if (res.stderr) {
      const pre = doc.createElement("pre");
      pre.className = "lh-ipy-pre lh-ipy-pre--stderr";
      pre.textContent = res.stderr;
      entry.append(pre);
    }
    if (res.outMeta && (res.outMeta.kind === "tensor" || res.outMeta.kind === "ndarray")) {
      const pill = doc.createElement("div");
      pill.className = "lh-ipy-tensor-pill";
      pill.dataset.testid = "ipython-tensor-pill";
      const shapeText = res.outMeta.shape ? `(${res.outMeta.shape.join(", ")})` : "";
      const parts = [
        res.outMeta.lib === "torch" ? "Tensor" : "ndarray",
        res.outMeta.dtype,
        shapeText,
        res.outMeta.device,
        res.outMeta.requiresGrad ? "grad" : "",
        res.outMeta.stats
          ? `μ=${res.outMeta.stats.mean} [${res.outMeta.stats.min}..${res.outMeta.stats.max}]${
              res.outMeta.stats.nanCount > 0 ? ` ⚠ NaN:${res.outMeta.stats.nanCount}` : ""
            }`
          : "",
      ].filter(Boolean);
      pill.textContent = parts.join(" · ");
      entry.append(pill);
    }
    if (res.outRepr !== null && res.outRepr !== undefined) {
      const outRow = doc.createElement("div");
      outRow.className = "lh-ipy-out-row";
      const outTag = doc.createElement("span");
      outTag.className = "lh-ipy-out-tag";
      outTag.textContent = `Out[${execCount}]:`;
      const outPre = doc.createElement("pre");
      outPre.className = "lh-ipy-pre lh-ipy-pre--out";
      outPre.textContent = res.outRepr;
      outRow.append(outTag, outPre);
      entry.append(outRow);
    }
    if (res.figures && res.figures.length > 0) {
      for (const src of res.figures) {
        const img = doc.createElement("img");
        img.src = src;
        img.alt = `Out[${execCount}] figure`;
        img.className = "lh-ipy-figure";
        entry.append(img);
      }
    }
    if (res.error) {
      const errPre = doc.createElement("pre");
      errPre.className = "lh-ipy-pre lh-ipy-pre--error";
      errPre.textContent = res.error.traceback;
      entry.append(errPre);
    }
    if (!res.stdout && !res.stderr && res.outRepr === null && !res.error && (!res.figures || res.figures.length === 0)) {
      const ok = doc.createElement("div");
      ok.className = "lh-ipy-ok-quiet";
      ok.textContent = "✓ Executed cleanly (no stdout / return value)";
      entry.append(ok);
    }

    outputFeed.append(entry);
    switchTab("output");
    outputFeed.scrollTop = outputFeed.scrollHeight;
  }

  function renderCheckOutcome(res: CheckResponseUI["checkResult"]) {
    clearEmptyPlaceholder();
    const box = doc.createElement("div");
    box.className = `lh-ipy-checks lh-ipy-checks--${res.status}`;
    box.dataset.testid = "ipython-check-results";

    const passedCount = res.items.filter((i) => i.passed).length;
    const heading = doc.createElement("div");
    heading.className = "lh-ipy-checks__head";
    heading.textContent =
      res.status === "passed"
        ? `✓ All checks passed (${passedCount}/${res.items.length || 1}) · Ready to Submit!`
        : `Checks: ${passedCount}/${res.items.length} passed (${res.durationMs}ms)`;
    box.append(heading);

    for (const item of res.items) {
      const row = doc.createElement("div");
      row.className = `lh-ipy-check-item ${item.passed ? "is-pass" : "is-fail"}`;
      row.textContent = item.passed
        ? `✓ ${item.label}`
        : `✗ ${item.label}${item.diagnostic ? ` — ${item.diagnostic}` : ""}`;
      box.append(row);
    }
    if (res.error && res.items.length === 0) {
      const pre = doc.createElement("pre");
      pre.className = "lh-ipy-pre lh-ipy-pre--error";
      pre.textContent = res.error.traceback;
      box.append(pre);
    }
    outputFeed.append(box);
    switchTab("output");
    outputFeed.scrollTop = outputFeed.scrollHeight;
  }

  function setRunningState(next: boolean) {
    running = next;
    runBtn.textContent = next ? "■ Stop" : "▶ Run (⇧↵)";
    runBtn.classList.toggle("is-running", next);
    checkBtn.disabled = next;
    scratchRunBtn.disabled = next;
  }

  async function runCell() {
    if (disposed || !active || running) return;
    const code = editorRef.view.state.doc.toString();
    if (!/\S/.test(code)) return;
    setRunningState(true);
    try {
      const raw = await ctx.call("ipython-exec", {
        chatId: props.chatId,
        targetId: props.targetId,
        code,
        setupCode: props.payload.setupCode,
        source: "editor",
      });
      if (!disposed) renderExecResult(raw as ExecResponseUI);
    } catch (err) {
      if (!disposed) appendErrorBlock("Execution error", err instanceof Error ? err.message : String(err), null);
    } finally {
      if (!disposed) {
        setRunningState(false);
        editorRef.view.focus();
      }
    }
  }

  async function runScratch() {
    if (disposed || !active || running) return;
    const expr = scratchInput.value.trim();
    if (!expr) return;
    scratchHistory.push(expr);
    scratchHistoryIdx = scratchHistory.length;
    scratchInput.value = "";
    setRunningState(true);
    try {
      const raw = await ctx.call("ipython-exec", {
        chatId: props.chatId,
        targetId: props.targetId,
        code: expr,
        setupCode: props.payload.setupCode,
        source: "scratch",
      });
      if (!disposed) renderExecResult(raw as ExecResponseUI, expr);
    } catch (err) {
      if (!disposed) appendErrorBlock("Scratch REPL error", err instanceof Error ? err.message : String(err), null);
    } finally {
      if (!disposed) {
        setRunningState(false);
        scratchInput.focus();
      }
    }
  }

  async function runChecks() {
    if (disposed || !active || running || !hasCheckCode) return;
    const code = editorRef.view.state.doc.toString();
    setRunningState(true);
    try {
      const raw = (await ctx.call("ipython-check", {
        chatId: props.chatId,
        targetId: props.targetId,
        code,
        checkCode: props.payload.tests.code,
        setupCode: props.payload.setupCode,
        runCodeFirst: true,
      })) as CheckResponseUI;
      if (!disposed) {
        if (raw.execResult) renderExecResult(raw.execResult);
        renderCheckOutcome(raw.checkResult);
      }
    } catch (err) {
      if (!disposed) appendErrorBlock("Check error", err instanceof Error ? err.message : String(err), null);
    } finally {
      if (!disposed) {
        setRunningState(false);
        editorRef.view.focus();
      }
    }
  }

  async function interruptExecution() {
    try {
      await ctx.call("ipython-interrupt", { chatId: props.chatId, targetId: props.targetId });
    } catch {
      // ignore
    }
  }

  // Subscribe to live kernel state on mount (non-blocking)
  void ctx
    .call("ipython-state", { chatId: props.chatId })
    .then((raw) => {
      if (disposed || !raw) return;
      const st = raw as {
        warm: boolean;
        pythonVersion: string | null;
        availablePackages: string[];
        globals: NamespaceItemUI[];
        spineCellCount: number;
      };
      if (st.warm && st.pythonVersion) {
        const pkgs = (st.availablePackages ?? [])
          .filter((p) => p === "torch" || p === "tiktoken" || p === "numpy")
          .join("·");
        kernelPill.textContent = `● Py ${st.pythonVersion} · uv${pkgs ? ` (${pkgs})` : ""}`;
      } else if (st.spineCellCount > 0) {
        kernelPill.textContent = `● Python · uv (${st.spineCellCount} chapter cell(s) saved)`;
      }
      if (Array.isArray(st.globals) && st.globals.length > 0) {
        currentGlobals = st.globals;
        updateVarsTabLabel();
        renderVariablesPane();
      }
    })
    .catch(() => {});

  const offStream =
    typeof ctx.onNotification === "function"
      ? ctx.onNotification((note) => {
          if (note.topic !== "ipython-stream" || !note.data || typeof note.data !== "object") return;
          const d = note.data as { chatId?: string; targetId?: string; text?: string };
          if (d.chatId !== props.chatId || d.targetId !== props.targetId) return;
          // Live final output renders cleanly via renderExecResult on settle.
        })
      : () => {};

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (undoResetTimer) clearTimeout(undoResetTimer);
    offStream();
    props.signal.removeEventListener("abort", dispose);
    editorRef.dispose();
    root.remove();
  };

  if (props.signal.aborted) dispose();
  else {
    props.signal.addEventListener("abort", dispose, { once: true });
    publish(initialCode);
  }

  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      editorRef.update(codeFromAnswerState(next.answer), active);
    },
    focus() {
      if (!disposed && active) editorRef.view.focus();
    },
    handleKeyDown(key) {
      if (disposed || !active || props.signal.aborted) return "pass";
      if (key === "Tab") {
        indentMore(editorRef.view);
        return "handled";
      }
      if (key === "Enter") {
        insertNewlineAndIndent(editorRef.view);
        return "handled";
      }
      if (key === "Shift+Enter") {
        void runCell();
        return "handled";
      }
      return "pass";
    },
    dispose,
  };
}

export function mountIpythonSubmissionWorkbench(
  container: HTMLElement,
  ctx: PluginFrontendContext,
  props: PluginProblemEditorProps<CodingPayload>,
): PluginProblemEditorHandle {
  const handle = mountIpythonWorkbench(container, ctx, {
    chatId: props.chatId,
    targetId: props.problemId,
    payload: props.input.payload,
    answer: props.submission,
    active: props.active,
    signal: props.signal,
    onChange: props.onChange,
  });
  return {
    ...handle,
    update(next) {
      handle.update({ answer: next.submission, active: next.active });
    },
  };
}

/**
 * Post-Submit Best-Practice Comparison + "Choose Which Version Continues in Kernel" Card!
 */
export function mountIpythonAnsweredComparison(
  container: HTMLElement,
  ctx: PluginFrontendContext,
  props: {
    chatId: string;
    questionId: string;
    questionTitle: string;
    payload: CodingQuestionPayload;
    answer: string;
    signal: AbortSignal;
  },
): () => void {
  const doc = container.ownerDocument;
  const learnerCode = normalizeLineEndings(props.answer);
  const referenceCode = extractReferenceCodeFromMarkdown(props.payload.modelSolution);
  const hasDistinctReference =
    Boolean(referenceCode) && referenceCode.trim() !== learnerCode.trim();

  // If no distinct runnable Python fence in modelSolution, mount clean read-only code view + .ipynb export.
  if (!referenceCode) {
    const simpleView = createCodeView(container, props.payload.language, learnerCode, false);
    const disposeSimple = () => {
      props.signal.removeEventListener("abort", disposeSimple);
      simpleView.dispose();
    };
    if (props.signal.aborted) disposeSimple();
    else props.signal.addEventListener("abort", disposeSimple, { once: true });
    return disposeSimple;
  }

  let disposed = false;
  let viewMode: "learner" | "reference" | "compare" = hasDistinctReference ? "compare" : "learner";
  let selectedVersion: "learner" | "reference" = "learner";
  let switching = false;

  const wrapper = doc.createElement("div");
  wrapper.className = "lh-ipy-answered";
  wrapper.dataset.testid = "ipython-answered-comparison";

  if (props.payload.bestPracticeNotes && /\S/.test(props.payload.bestPracticeNotes)) {
    const tip = doc.createElement("div");
    tip.className = "lh-ipy-best-practice-tip";
    tip.textContent = `✦ Best Practice: ${props.payload.bestPracticeNotes}`;
    wrapper.append(tip);
  }

  // Top Control Bar: View Switcher + Active Kernel Version Selector!
  const controlBar = doc.createElement("div");
  controlBar.className = "lh-ipy-compare-bar";

  const viewTabs = doc.createElement("div");
  viewTabs.className = "lh-ipy-compare-tabs";

  const tabLearner = makeButton(
    doc,
    "Your Code",
    "lh-ipy-compare-tab",
    () => setViewMode("learner"),
    "ipython-view-learner",
  );
  const tabRef = makeButton(
    doc,
    "Idiomatic Solution",
    "lh-ipy-compare-tab",
    () => setViewMode("reference"),
    "ipython-view-reference",
  );
  const tabCompare = makeButton(
    doc,
    "Compare Both",
    "lh-ipy-compare-tab",
    () => setViewMode("compare"),
    "ipython-view-compare",
  );
  viewTabs.append(tabLearner, tabRef, tabCompare);

  // Active Kernel Continuation Selector
  const versionGroup = doc.createElement("div");
  versionGroup.className = "lh-ipy-version-picker";
  versionGroup.dataset.testid = "ipython-version-picker";

  const versionLabel = doc.createElement("span");
  versionLabel.className = "lh-ipy-version-picker__label";
  versionLabel.textContent = "Continue chapter with:";

  const useMineBtn = makeButton(
    doc,
    "● My Code",
    "lh-ipy-version-btn is-selected",
    () => void chooseVersion("learner"),
    "ipython-select-learner",
  );
  const useRefBtn = makeButton(
    doc,
    "○ Idiomatic Solution",
    "lh-ipy-version-btn",
    () => void chooseVersion("reference"),
    "ipython-select-reference",
  );
  const versionStatus = doc.createElement("span");
  versionStatus.className = "lh-ipy-version-status";

  versionGroup.append(versionLabel, useMineBtn, useRefBtn, versionStatus);
  controlBar.append(viewTabs, versionGroup);
  wrapper.append(controlBar);

  // Code Panes Grid
  const panesGrid = doc.createElement("div");
  panesGrid.className = "lh-ipy-compare-grid";

  const learnerPane = doc.createElement("div");
  learnerPane.className = "lh-ipy-compare-pane";
  const refPane = doc.createElement("div");
  refPane.className = "lh-ipy-compare-pane";

  const learnerEditor = createCodeView(
    learnerPane,
    props.payload.language,
    learnerCode,
    false,
    undefined,
    (hdr) => {
      hdr.firstElementChild!.textContent = "Your Submitted Code";
    },
  );
  const refEditor = createCodeView(
    refPane,
    props.payload.language,
    referenceCode,
    false,
    undefined,
    (hdr) => {
      hdr.firstElementChild!.textContent = "Idiomatic / Best-Practice Reference";
    },
  );

  panesGrid.append(learnerPane, refPane);
  wrapper.append(panesGrid);
  container.append(wrapper);

  function syncVersionButtons() {
    const mine = selectedVersion === "learner";
    useMineBtn.classList.toggle("is-selected", mine);
    useRefBtn.classList.toggle("is-selected", !mine);
    useMineBtn.textContent = mine ? "● My Code (Active)" : "○ Use My Code";
    useRefBtn.textContent = !mine ? "● Idiomatic Solution (Active)" : "○ Use Idiomatic Solution";
  }

  function setViewMode(mode: "learner" | "reference" | "compare") {
    viewMode = mode;
    tabLearner.classList.toggle("is-active", mode === "learner");
    tabRef.classList.toggle("is-active", mode === "reference");
    tabCompare.classList.toggle("is-active", mode === "compare");
    panesGrid.classList.toggle("is-side-by-side", mode === "compare");
    learnerPane.hidden = mode === "reference";
    refPane.hidden = mode === "learner";
  }

  setViewMode(viewMode);
  syncVersionButtons();

  async function chooseVersion(next: "learner" | "reference") {
    if (disposed || switching || typeof ctx.call !== "function") return;
    switching = true;
    versionStatus.textContent = "Updating kernel…";
    try {
      const res = (await ctx.call("ipython-select-version", {
        chatId: props.chatId,
        questionId: props.questionId,
        version: next,
        learnerCode,
        referenceCode,
        title: props.questionTitle,
      })) as { selectedVersion: "learner" | "reference"; status: string; executionCount: number };
      if (disposed) return;
      selectedVersion = res.selectedVersion;
      syncVersionButtons();
      versionStatus.textContent =
        res.status === "ok"
          ? `✓ Active in kernel (In [${res.executionCount}])`
          : "⚠ Error loading into kernel";
    } catch (err) {
      if (!disposed) versionStatus.textContent = err instanceof Error ? err.message : "Failed";
    } finally {
      switching = false;
    }
  }

  // Hydrate saved version choice if learner toggled earlier in session
  if (typeof ctx.call === "function") {
    void ctx
      .call("ipython-state", { chatId: props.chatId })
      .then((raw) => {
        if (disposed || !raw) return;
        const st = raw as { selectedVersions?: Record<string, "learner" | "reference"> };
        const saved = st.selectedVersions?.[props.questionId];
        if (saved === "learner" || saved === "reference") {
          selectedVersion = saved;
          syncVersionButtons();
        }
      })
      .catch(() => {});
  }

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    learnerEditor.dispose();
    refEditor.dispose();
    wrapper.remove();
  };

  if (props.signal.aborted) dispose();
  else props.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
