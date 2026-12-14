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
import {
  acceptEditorCompletion,
  closeEditorCompletion,
  createCodeView,
} from "./editor.ts";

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
  if (match && match[1]) return normalizeLineEndings(match[1]).trim();
  const anyFence = markdown.match(/```[^\n]*\n([\s\S]*?)```/);
  if (anyFence && anyFence[1]) return normalizeLineEndings(anyFence[1]).trim();
  return normalizeLineEndings(markdown).trim();
}

export function extractPendingTestLabels(testCode?: string): string[] {
  if (!testCode || typeof testCode !== "string") return [];
  const lines = normalizeLineEndings(testCode).split("\n");
  const labels: string[] = [];
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^assert\b/.test(trimmed)) {
      const body =
        trimmed
          .replace(/^assert\s+/, "")
          .split(/\s*,\s*(?:[fFrRbBuU]{0,2}["']|\()/)[0]
          ?.trim() ?? trimmed;
      labels.push(body.length > 88 ? `${body.slice(0, 85)}…` : body);
    } else if (/^def\s+test_[A-Za-z0-9_]+/.test(trimmed)) {
      const fn = trimmed.match(/^def\s+(test_[A-Za-z0-9_]+)/)?.[1] ?? trimmed;
      labels.push(fn);
    }
  }
  return labels.length > 0 ? labels : ["Run verification assertions"];
}

export function computeDiffLineNumbers(
  leftText: string,
  rightText: string,
): { leftChangedLines: number[]; rightChangedLines: number[] } {
  const leftLines = normalizeLineEndings(leftText).split("\n");
  const rightLines = normalizeLineEndings(rightText).split("\n");
  const norm = (s: string) => s.trimEnd();
  const n = leftLines.length;
  const m = rightLines.length;

  if (n * m > 360_000) {
    const leftSet = new Set(leftLines.map(norm).filter(Boolean));
    const rightSet = new Set(rightLines.map(norm).filter(Boolean));
    const leftChangedLines: number[] = [];
    const rightChangedLines: number[] = [];
    leftLines.forEach((l, idx) => {
      if (norm(l) && !rightSet.has(norm(l))) leftChangedLines.push(idx + 1);
    });
    rightLines.forEach((r, idx) => {
      if (norm(r) && !leftSet.has(norm(r))) rightChangedLines.push(idx + 1);
    });
    return { leftChangedLines, rightChangedLines };
  }

  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    const li = norm(leftLines[i]!);
    for (let j = m - 1; j >= 0; j--) {
      if (li === norm(rightLines[j]!)) {
        dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      } else {
        const a = dp[i + 1]![j]!;
        const b = dp[i]![j + 1]!;
        dp[i]![j] = a >= b ? a : b;
      }
    }
  }

  const leftMatched = new Uint8Array(n);
  const rightMatched = new Uint8Array(m);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (norm(leftLines[i]!) === norm(rightLines[j]!)) {
      leftMatched[i] = 1;
      rightMatched[j] = 1;
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      i++;
    } else {
      j++;
    }
  }

  const leftChangedLines: number[] = [];
  const rightChangedLines: number[] = [];
  for (let li = 0; li < n; li++) {
    if (!leftMatched[li] && norm(leftLines[li]!).length > 0) {
      leftChangedLines.push(li + 1);
    }
  }
  for (let rj = 0; rj < m; rj++) {
    if (!rightMatched[rj] && norm(rightLines[rj]!).length > 0) {
      rightChangedLines.push(rj + 1);
    }
  }
  return { leftChangedLines, rightChangedLines };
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
    modelSolution?: string;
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
  let isFullscreen = false;
  let lastCheckedCode: string | null = null;
  let lastCheckStatus: "unrun" | "passed" | "failed" | "error" = "unrun";
  let solutionEditorRef: ReturnType<typeof createCodeView> | null = null;
  const scratchHistory: string[] = [];
  let scratchHistoryIdx = -1;
  const win = doc.defaultView;

  const starterCode = normalizeLineEndings(props.payload.starterCode ?? "");
  const referenceSolutionCode = extractReferenceCodeFromMarkdown(props.modelSolution);
  const initialCode =
    props.answer.status === "empty" ? starterCode : codeFromAnswerState(props.answer);

  const root = doc.createElement("div");
  root.className = "lh-ipy-workbench";
  root.dataset.testid = "ipython-workbench";
  root.dataset.ipythonWorkbench = "true";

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

  const onFullscreenKeyDown = (e: KeyboardEvent) => {
    if (!isFullscreen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      setFullscreen(false);
    }
  };

  function setFullscreen(next: boolean) {
    if (isFullscreen === next) return;
    isFullscreen = next;
    root.classList.toggle("is-fullscreen", isFullscreen);
    fullscreenBtn.classList.toggle("is-active", isFullscreen);
    fullscreenBtn.textContent = isFullscreen ? "⤡ Exit Notebook (Esc)" : "⛶ Notebook";
    fullscreenBtn.title = isFullscreen
      ? "Exit fullscreen Jupyter notebook mode (Esc)"
      : "Open fullscreen Jupyter notebook mode";
    if (win) {
      if (isFullscreen) win.addEventListener("keydown", onFullscreenKeyDown, true);
      else win.removeEventListener("keydown", onFullscreenKeyDown, true);
    }
    if (!disposed && active) editorRef?.view.focus();
  }

  const fullscreenBtn = makeButton(
    doc,
    "⛶ Notebook",
    "lh-ipy-ghost-btn lh-ipy-fullscreen-btn",
    () => setFullscreen(!isFullscreen),
    "ipython-fullscreen-toggle",
  );
  fullscreenBtn.title = "Open fullscreen Jupyter notebook mode";

  topActions.append(resetBtn, restartKernelBtn, exportBtn, fullscreenBtn);
  topBar.append(kernelPill, topActions);
  root.append(topBar);

  const panes = doc.createElement("div");
  panes.className = "lh-ipy-panes";
  try {
    const savedSplit = win?.localStorage.getItem("lh:ipy-fs-split");
    if (savedSplit !== null && savedSplit !== undefined) {
      const pct = Number(savedSplit);
      if (Number.isFinite(pct) && pct >= 28 && pct <= 76) {
        panes.style.setProperty("--lh-ipy-fs-split", `${pct}%`);
      }
    }
  } catch {
    // ignore
  }

  const codePane = doc.createElement("div");
  codePane.className = "lh-ipy-code-pane";

  // 2. CodeMirror 6 Editor Host + Vertical Drag Resizer
  const editorHost = doc.createElement("div");
  editorHost.className = "lh-ipy-editor-host";
  try {
    const savedEditorH = win?.localStorage.getItem("lh:ipy-editor-h");
    if (savedEditorH !== null && savedEditorH !== undefined) {
      const px = Number(savedEditorH);
      if (Number.isFinite(px) && px >= 100) {
        editorHost.classList.add("has-custom-height");
        editorHost.style.setProperty("--lh-ipy-editor-h", `${Math.round(px)}px`);
      }
    }
  } catch {
    // ignore
  }
  editorRef = createCodeView(
    editorHost,
    props.payload.language,
    initialCode,
    active,
    (code) => {
      if (active) publish(code);
    },
    undefined,
    {
      dynamicCompletions: () =>
        currentGlobals.map((item) => ({
          label: item.name,
          type: item.type === "function" || item.type === "type" ? item.type : "variable",
          detail: item.shapeOrLen ? `${item.type} · ${item.shapeOrLen}` : item.type,
        })),
    },
  );

  function attachVerticalResizer(
    handle: HTMLElement,
    getTargetEl: () => HTMLElement | null,
    hostEl: HTMLElement,
    cssVar: string,
    storageKey: string,
    minPx: number,
  ) {
    handle.addEventListener("dblclick", (e) => {
      e.preventDefault();
      hostEl.classList.remove("has-custom-height");
      hostEl.style.removeProperty(cssVar);
      try {
        win?.localStorage.removeItem(storageKey);
      } catch {
        // ignore
      }
    });
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      const targetEl = getTargetEl();
      if (!targetEl || !win) return;
      e.preventDefault();
      try {
        handle.setPointerCapture(e.pointerId);
      } catch {
        // ignore synthetic pointerId
      }
      const startY = e.clientY;
      const startH = targetEl.getBoundingClientRect().height;
      const maxH = Math.round((win.innerHeight || 900) * 0.75);
      let latestH = Math.round(startH);
      let moved = false;
      handle.classList.add("is-dragging");
      const prevSelect = doc.body.style.userSelect;
      const prevCursor = doc.body.style.cursor;
      doc.body.style.userSelect = "none";
      doc.body.style.cursor = "row-resize";
      const onMove = (move: PointerEvent) => {
        const dy = move.clientY - startY;
        if (Math.abs(dy) > 1) moved = true;
        if (!moved) return;
        latestH = Math.round(Math.min(maxH, Math.max(minPx, startH + dy)));
        hostEl.classList.add("has-custom-height");
        hostEl.style.setProperty(cssVar, `${latestH}px`);
      };
      const onEnd = () => {
        win.removeEventListener("pointermove", onMove);
        win.removeEventListener("pointerup", onEnd);
        win.removeEventListener("pointercancel", onEnd);
        handle.classList.remove("is-dragging");
        doc.body.style.userSelect = prevSelect;
        doc.body.style.cursor = prevCursor;
        if (moved) {
          try {
            win.localStorage.setItem(storageKey, String(latestH));
          } catch {
            // ignore
          }
        }
      };
      win.addEventListener("pointermove", onMove);
      win.addEventListener("pointerup", onEnd);
      win.addEventListener("pointercancel", onEnd);
    });
  }

  const codeResizer = doc.createElement("div");
  codeResizer.className = "lh-ipy-v-resizer";
  codeResizer.dataset.testid = "ipython-code-resizer";
  codeResizer.title = "Drag to resize code editor · Double-click to reset";
  const codeResizerGrip = doc.createElement("span");
  codeResizerGrip.className = "lh-ipy-v-resizer__grip";
  codeResizer.append(codeResizerGrip);
  attachVerticalResizer(
    codeResizer,
    () => editorHost.querySelector<HTMLElement>(".cm-scroller"),
    editorHost,
    "--lh-ipy-editor-h",
    "lh:ipy-editor-h",
    100,
  );
  codePane.append(editorHost, codeResizer);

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
  codePane.append(keyBar);

  // 4. Primary Action Toolbar: [▶ Run & Test (⇧↵ / ⌘↵)] / [■ Stop], [? Hint]
  const actionBar = doc.createElement("div");
  actionBar.className = "lh-ipy-actions";

  const hasCheckCode =
    Boolean(props.payload.tests?.code) && /\S/.test(props.payload.tests.code);
  const runIdleLabel = hasCheckCode ? "▶ Run & Test (⇧↵)" : "▶ Run (⇧↵)";

  const runBtn = makeButton(
    doc,
    runIdleLabel,
    "lh-ipy-btn lh-ipy-btn--run",
    () => {
      if (running) void interruptExecution();
      else void runPrimary();
    },
    "ipython-run-button",
  );

  const checkBtn = makeButton(
    doc,
    "↻ Run Tests",
    "lh-ipy-ghost-btn lh-ipy-tests-zone__rerun",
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

  actionBar.append(runBtn, hintBtn, clearOutBtn);
  codePane.append(actionBar, hintBox);

  // 4b. Dedicated CUDA-Puzzles-style TESTS Zone (always visible when tests exist)
  const pendingTestLabels = hasCheckCode ? extractPendingTestLabels(props.payload.tests.code) : [];
  const testsZone = doc.createElement("div");
  testsZone.className = "lh-ipy-tests-zone is-pending";
  testsZone.dataset.testid = "ipython-tests-zone";
  testsZone.dataset.status = "pending";
  if (!hasCheckCode) testsZone.hidden = true;

  const testsHead = doc.createElement("div");
  testsHead.className = "lh-ipy-tests-zone__head";
  const testsTitleWrap = doc.createElement("div");
  testsTitleWrap.className = "lh-ipy-tests-zone__title-wrap";
  const testsBadge = doc.createElement("span");
  testsBadge.className = "lh-ipy-tests-zone__badge";
  testsBadge.textContent = "TESTS";
  const testsSummary = doc.createElement("span");
  testsSummary.className = "lh-ipy-tests-zone__summary";
  testsSummary.dataset.testid = "ipython-tests-summary";
  testsSummary.textContent = `0/${pendingTestLabels.length} · Run code to verify`;
  testsTitleWrap.append(testsBadge, testsSummary);
  testsHead.append(testsTitleWrap, checkBtn);

  const allPassedBanner = doc.createElement("div");
  allPassedBanner.className = "lh-ipy-tests-zone__passed-banner";
  allPassedBanner.dataset.testid = "ipython-all-tests-passed";
  allPassedBanner.hidden = true;

  const testsList = doc.createElement("div");
  testsList.className = "lh-ipy-tests-zone__list";
  testsList.dataset.testid = "ipython-tests-list";

  function renderPendingTestsList() {
    testsList.replaceChildren();
    for (const lbl of pendingTestLabels) {
      const row = doc.createElement("div");
      row.className = "lh-ipy-test-row is-pending";
      row.textContent = `○ ${lbl}`;
      testsList.append(row);
    }
  }
  if (hasCheckCode) renderPendingTestsList();
  testsZone.append(testsHead, allPassedBanner, testsList);

  // 4c. Inline Reference Solution Panel (revealed if learner presses Submit before tests pass)
  const inlineSolutionCard = doc.createElement("div");
  inlineSolutionCard.className = "lh-ipy-inline-solution";
  inlineSolutionCard.dataset.testid = "ipython-inline-solution";
  inlineSolutionCard.hidden = true;

  const inlineSolutionHead = doc.createElement("div");
  inlineSolutionHead.className = "lh-ipy-inline-solution__head";
  const inlineSolutionTitle = doc.createElement("div");
  inlineSolutionTitle.className = "lh-ipy-inline-solution__title";
  inlineSolutionTitle.textContent =
    "Tests didn't pass yet — study or copy the Reference Solution below, run until ALL TESTS PASSED, then Submit:";
  const inlineSolutionActions = doc.createElement("div");
  inlineSolutionActions.className = "lh-ipy-inline-solution__actions";

  const copySolutionBtn = makeButton(
    doc,
    "Copy solution",
    "lh-ipy-btn lh-ipy-btn--secondary lh-ipy-inline-solution__btn",
    () => {
      if (!referenceSolutionCode) return;
      void win?.navigator?.clipboard?.writeText?.(referenceSolutionCode).catch(() => {});
      copySolutionBtn.textContent = "✓ Copied";
      setTimeout(() => {
        if (!disposed) copySolutionBtn.textContent = "Copy solution";
      }, 1800);
    },
    "ipython-copy-solution",
  );

  const pasteSolutionBtn = makeButton(
    doc,
    "Apply to editor",
    "lh-ipy-btn lh-ipy-btn--secondary lh-ipy-inline-solution__btn",
    () => {
      if (!referenceSolutionCode || !active || running) return;
      editorRef.update(referenceSolutionCode, active);
      publish(referenceSolutionCode);
      editorRef.view.focus();
    },
    "ipython-apply-solution",
  );

  const hideSolutionBtn = makeButton(
    doc,
    "Hide",
    "lh-ipy-ghost-btn lh-ipy-inline-solution__anyway",
    () => {
      inlineSolutionCard.hidden = true;
    },
    "ipython-hide-solution",
  );

  inlineSolutionActions.append(copySolutionBtn, pasteSolutionBtn, hideSolutionBtn);
  inlineSolutionHead.append(inlineSolutionTitle, inlineSolutionActions);
  const inlineSolutionCodeHost = doc.createElement("div");
  inlineSolutionCodeHost.className = "lh-ipy-inline-solution__code";
  inlineSolutionCard.append(inlineSolutionHead, inlineSolutionCodeHost);

  function revealInlineSolution() {
    if (!referenceSolutionCode) return;
    if (!solutionEditorRef) {
      solutionEditorRef = createCodeView(
        inlineSolutionCodeHost,
        props.payload.language,
        referenceSolutionCode,
        false,
      );
    }
    inlineSolutionTitle.textContent =
      "Tests didn't pass yet — Teacher feedback is streaming in chat, or inspect/copy the Reference Solution below and re-submit:";
    inlineSolutionCard.classList.remove("is-resolved");
    inlineSolutionCard.hidden = false;
    inlineSolutionCard.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }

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
  try {
    const savedConsoleH = win?.localStorage.getItem("lh:ipy-console-h");
    if (savedConsoleH !== null && savedConsoleH !== undefined) {
      const px = Number(savedConsoleH);
      if (Number.isFinite(px) && px >= 80) {
        consoleCard.classList.add("has-custom-height");
        consoleCard.style.setProperty("--lh-ipy-console-h", `${Math.round(px)}px`);
      }
    }
  } catch {
    // ignore
  }

  const consoleResizer = doc.createElement("div");
  consoleResizer.className = "lh-ipy-v-resizer";
  consoleResizer.dataset.testid = "ipython-console-resizer";
  consoleResizer.title = "Drag to resize IPython output height · Double-click to reset";
  const consoleResizerGrip = doc.createElement("span");
  consoleResizerGrip.className = "lh-ipy-v-resizer__grip";
  consoleResizer.append(consoleResizerGrip);
  attachVerticalResizer(
    consoleResizer,
    () => (activeConsoleTab === "vars" ? varsPane : outputFeed),
    consoleCard,
    "--lh-ipy-console-h",
    "lh:ipy-console-h",
    80,
  );

  const outputPane = doc.createElement("div");
  outputPane.className = "lh-ipy-output-pane";
  outputPane.append(testsZone, inlineSolutionCard, consoleCard, consoleResizer);

  // Fullscreen 2-column horizontal split bar (Code Cell ↔ IPython Output)
  const fsSplitter = doc.createElement("div");
  fsSplitter.className = "lh-ipy-fs-splitter";
  fsSplitter.dataset.testid = "ipython-fullscreen-split";
  fsSplitter.title = "Drag to resize code / output split · Double-click to reset";
  const fsSplitterGrip = doc.createElement("span");
  fsSplitterGrip.className = "lh-ipy-fs-splitter__grip";
  fsSplitter.append(fsSplitterGrip);
  fsSplitter.addEventListener("dblclick", (e) => {
    e.preventDefault();
    panes.style.removeProperty("--lh-ipy-fs-split");
    try {
      win?.localStorage.removeItem("lh:ipy-fs-split");
    } catch {
      // ignore
    }
  });
  fsSplitter.addEventListener("pointerdown", (e) => {
    if ((e.button !== 0 && e.pointerType === "mouse") || !win) return;
    e.preventDefault();
    try {
      fsSplitter.setPointerCapture(e.pointerId);
    } catch {
      // ignore synthetic pointerId
    }
    const rect = panes.getBoundingClientRect();
    if (rect.width <= 0) return;
    let latestPct = 54;
    let moved = false;
    fsSplitter.classList.add("is-dragging");
    const prevSelect = doc.body.style.userSelect;
    const prevCursor = doc.body.style.cursor;
    doc.body.style.userSelect = "none";
    doc.body.style.cursor = "col-resize";
    const onMove = (move: PointerEvent) => {
      moved = true;
      const rawPct = ((move.clientX - rect.left) / rect.width) * 100;
      latestPct = Math.round(Math.min(76, Math.max(28, rawPct)) * 10) / 10;
      panes.style.setProperty("--lh-ipy-fs-split", `${latestPct}%`);
    };
    const onEnd = () => {
      win.removeEventListener("pointermove", onMove);
      win.removeEventListener("pointerup", onEnd);
      win.removeEventListener("pointercancel", onEnd);
      fsSplitter.classList.remove("is-dragging");
      doc.body.style.userSelect = prevSelect;
      doc.body.style.cursor = prevCursor;
      if (moved) {
        try {
          win.localStorage.setItem("lh:ipy-fs-split", String(latestPct));
        } catch {
          // ignore
        }
      }
    };
    win.addEventListener("pointermove", onMove);
    win.addEventListener("pointerup", onEnd);
    win.addEventListener("pointercancel", onEnd);
  });

  panes.append(codePane, fsSplitter, outputPane);
  root.append(panes);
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

  function renderCheckOutcome(
    res: CheckResponseUI["checkResult"],
    testedCode: string,
    execErr?: ExecResponseUI["error"] | null,
  ) {
    const cellErrored = Boolean(execErr);
    const effectiveStatus: "passed" | "failed" | "error" = cellErrored ? "error" : res.status;
    lastCheckedCode = testedCode;
    lastCheckStatus = effectiveStatus;

    const totalItems = res.items.length || pendingTestLabels.length || 1;
    const passedCount = cellErrored ? 0 : res.items.filter((i) => i.passed).length;

    // Update dedicated CUDA-Puzzles TESTS Zone
    testsZone.classList.remove("is-pending", "is-passed", "is-failed");
    testsZone.classList.add(effectiveStatus === "passed" ? "is-passed" : "is-failed");
    testsZone.dataset.status = effectiveStatus;
    testsList.replaceChildren();

    if (effectiveStatus === "passed") {
      testsSummary.textContent = `${passedCount}/${totalItems} passed (${res.durationMs}ms)`;
      allPassedBanner.hidden = false;
      allPassedBanner.textContent = `✓ ALL TESTS PASSED (${passedCount}/${totalItems})`;
      if (!inlineSolutionCard.hidden) {
        inlineSolutionCard.classList.add("is-resolved");
        inlineSolutionTitle.textContent =
          "✓ ALL TESTS PASSED — click Submit answer below to continue!";
      }
    } else {
      allPassedBanner.hidden = true;
      testsSummary.textContent = cellErrored
        ? `Runtime error in cell (${execErr?.errorType ?? "Error"})`
        : `${passedCount}/${totalItems} passed · Fix failing checks`;
    }

    if (cellErrored && execErr) {
      const errRow = doc.createElement("div");
      errRow.className = "lh-ipy-test-row is-fail";
      errRow.textContent = `✗ ${execErr.errorType}: ${execErr.message}`;
      testsList.append(errRow);
    } else {
      for (const item of res.items) {
        const row = doc.createElement("div");
        row.className = `lh-ipy-test-row ${item.passed ? "is-pass" : "is-fail"}`;
        row.textContent = item.passed
          ? `✓ ${item.label}`
          : `✗ ${item.label}${item.diagnostic ? ` — ${item.diagnostic}` : ""}`;
        testsList.append(row);
      }
      if (res.error && res.items.length === 0) {
        const pre = doc.createElement("pre");
        pre.className = "lh-ipy-pre lh-ipy-pre--error";
        pre.textContent = res.error.traceback;
        testsList.append(pre);
      }
    }
  }

  function setRunningState(next: boolean) {
    running = next;
    runBtn.textContent = next ? "■ Stop" : runIdleLabel;
    runBtn.classList.toggle("is-running", next);
    checkBtn.disabled = next;
    scratchRunBtn.disabled = next;
  }

  async function runPrimary() {
    if (hasCheckCode) await runChecks();
    else await runCell();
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
        renderCheckOutcome(raw.checkResult, code, raw.execResult?.error);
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

  root.addEventListener("lh:ipython-run", () => {
    if (!disposed && active && !running) void runPrimary();
  });

  (root as unknown as { __lhBeforeSubmit?: () => Promise<"allow" | "blocked"> }).__lhBeforeSubmit =
    async () => {
      if (disposed || !active || !hasCheckCode) return "allow";
      const currentCode = editorRef.view.state.doc.toString();
      if (lastCheckedCode !== currentCode || lastCheckStatus === "unrun") {
        await runChecks();
      }
      if (lastCheckStatus !== "passed") {
        revealInlineSolution();
      }
      // Always allow submission through to the server: when tests fail, the server
      // keeps this coding_question open & intact in the dock, flushes thinking to
      // the Teacher, and streams instant on-policy feedback in the main chat!
      return "allow";
    };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (isFullscreen) {
      isFullscreen = false;
      win?.removeEventListener("keydown", onFullscreenKeyDown, true);
    }
    if (undoResetTimer) clearTimeout(undoResetTimer);
    offStream();
    props.signal.removeEventListener("abort", dispose);
    solutionEditorRef?.dispose();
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
        if (acceptEditorCompletion(editorRef.view)) return "handled";
        indentMore(editorRef.view);
        return "handled";
      }
      if (key === "Enter") {
        if (acceptEditorCompletion(editorRef.view)) return "handled";
        insertNewlineAndIndent(editorRef.view);
        return "handled";
      }
      if (key === "Shift+Enter") {
        void runPrimary();
        return "handled";
      }
      if (key === "Escape") {
        if (closeEditorCompletion(editorRef.view)) return "handled";
        return "pass";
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
    handleKeyDown(key) {
      if (key === "Escape") return "pass";
      return handle.handleKeyDown ? handle.handleKeyDown(key) : "pass";
    },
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

  const lineDiff = computeDiffLineNumbers(learnerCode, referenceCode);
  const totalDiffLines = lineDiff.leftChangedLines.length + lineDiff.rightChangedLines.length;

  // Top Control Bar: View Switcher + Diff Summary + Active Kernel Version Selector!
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
  const diffBadge = doc.createElement("span");
  diffBadge.className = "lh-ipy-diff-badge";
  diffBadge.dataset.testid = "ipython-diff-badge";
  diffBadge.textContent =
    totalDiffLines > 0
      ? `±${lineDiff.leftChangedLines.length}/${lineDiff.rightChangedLines.length} lines differ`
      : "Identical lines";
  viewTabs.append(diffBadge);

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
    diffBadge.hidden = mode !== "compare";
    if (mode === "compare" && hasDistinctReference) {
      learnerEditor.setDiffLines(lineDiff.leftChangedLines, "learner");
      refEditor.setDiffLines(lineDiff.rightChangedLines, "reference");
    } else {
      learnerEditor.setDiffLines([], "learner");
      refEditor.setDiffLines([], "reference");
    }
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
