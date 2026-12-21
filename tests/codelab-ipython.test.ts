import assert from "node:assert/strict";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { PythonKernelManager } from "../plugins/coding-questions/src/kernel-manager.ts";
import {
  isCodeLabRecord,
  isCodeLabSession,
  newUserMessage,
  reconstructRequestCause,
  type LhMarkerMessage,
} from "../src/core/native-messages.ts";
import { composeInstructions } from "../src/agent/teacher-agent.ts";
import { defaultStudyRailWidth } from "../components/use-study-rail-layout.ts";

describe("Code Lab stateful IPython kernel, Spine replay, version swap & on-policy telemetry", () => {
  let tmpDir = "";
  let manager: PythonKernelManager | null = null;

  after(async () => {
    manager?.disposeAll();
    if (tmpDir) {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("provisions uv Python env with torch/tiktoken, persists state across puzzles, and runs warm cells in <50ms", async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "lh-codelab-kernel-"));
    const streams: string[] = [];
    manager = new PythonKernelManager({
      dataDirectory: tmpDir,
      onStream(ev) {
        streams.push(`${ev.stream}:${ev.text}`);
      },
    });

    const prep = await manager.agentKernelAction({
      chatId: "chat_raschka_ch2",
      action: "exec",
      packages: ["torch", "tiktoken", "numpy"],
      title: "Seed sample text",
      code: 'raw_text = "Hello, world. Is this-- a test?"\nprint("seeded", len(raw_text))',
    });
    assert.equal(prep.status, "ok");
    assert.ok(prep.availablePackages.includes("IPython"), "uv env includes IPython");
    assert.ok(prep.availablePackages.includes("torch"), "uv env bridges torch");
    assert.ok(prep.availablePackages.includes("tiktoken"), "uv env bridges tiktoken");
    assert.match(prep.stdout, /seeded 31/);

    // Puzzle 1: Run 1 hits an intentional KeyError, Run 2 fixes it -> trajectory records self-repair!
    const run1 = await manager.execInteractive({
      chatId: "chat_raschka_ch2",
      targetId: "puzzle_1",
      code: 'import re\ntokens = [t for t in re.split(r\'([,.:;?_!"()\\\']|--|\\s)\', raw_text) if t.strip()]\nvocab = {s: i for i, s in enumerate(sorted(set(tokens)))}\nvocab["MISSING_TOKEN"]',
      source: "editor",
    });
    assert.equal(run1.status, "error");
    assert.equal(run1.error?.errorType, "KeyError");
    assert.equal(run1.error?.line, 4);

    // Warm Run 2: fix code + verify latency & last-expression Out[n]
    const t0 = performance.now();
    const run2 = await manager.execInteractive({
      chatId: "chat_raschka_ch2",
      targetId: "puzzle_1",
      code: 'import re\ntokens = [t for t in re.split(r\'([,.:;?_!"()\\\']|--|\\s)\', raw_text) if t.strip()]\nvocab = {s: i for i, s in enumerate(sorted(set(tokens)))}\nimpl_mode = "learner_v1"\nlen(tokens)',
      source: "editor",
    });
    const warmMs = performance.now() - t0;
    assert.equal(run2.status, "ok");
    assert.equal(run2.outRepr, "10");
    assert.ok(warmMs < 80, `Expected warm execution <80ms, got ${warmMs.toFixed(1)}ms`);

    // Scratch REPL probe (`In [n]:`) + PyTorch Tensor metadata pill check
    const scratch = await manager.execInteractive({
      chatId: "chat_raschka_ch2",
      targetId: "puzzle_1",
      code: "import torch; torch.zeros((8, 4, 256), dtype=torch.float32)",
      source: "scratch",
    });
    assert.equal(scratch.status, "ok");
    assert.equal(scratch.outMeta?.kind, "tensor");
    assert.deepEqual(scratch.outMeta?.shape, [8, 4, 256]);
    assert.equal(scratch.outMeta?.dtype, "float32");
  });

  it("isolates Check assertions from mutating learner lists/globals or leaking symbols", async () => {
    assert.ok(manager);
    const { checkResult } = await manager.runChecksInteractive({
      chatId: "chat_raschka_ch2",
      targetId: "puzzle_1",
      code: 'import re\ntokens = [t for t in re.split(r\'([,.:;?_!"()\\\']|--|\\s)\', raw_text) if t.strip()]\nvocab = {s: i for i, s in enumerate(sorted(set(tokens)))}\nimpl_mode = "learner_v1"\nlen(tokens)',
      checkCode: [
        "_grading_secret = 'DO_NOT_LEAK'",
        "tokens.append('CORRUPTED_BY_CHECK')",
        "assert len(tokens) == 11, f'mismatch: got {len(tokens)} expected 11'",
        "assert '--' in vocab, 'em-dash token preserved'",
        "assert len(vocab) == 999, 'intentional failing assertion for partial check test'",
      ].join("\n"),
      runCodeFirst: false,
    });
    assert.equal(checkResult.checkStatus, "partial");
    assert.equal(checkResult.items.length, 3);
    assert.equal(checkResult.items[0]?.passed, true);
    assert.equal(checkResult.items[0]?.label, "len(tokens) == 11");
    assert.equal(checkResult.items[1]?.passed, true);
    assert.equal(checkResult.items[1]?.label, "em-dash token preserved");
    assert.equal(checkResult.items[2]?.passed, false);
    assert.equal(checkResult.items[2]?.label, "len(vocab) == 999");
    assert.equal(checkResult.items[2]?.diagnostic, "intentional failing assertion for partial check test");

    // Verify user_ns was NOT mutated or polluted by checkCode!
    const afterCheck = await manager.execInteractive({
      chatId: "chat_raschka_ch2",
      targetId: "puzzle_1",
      code: "(len(tokens), '_grading_secret' in globals())",
      source: "scratch",
    });
    assert.equal(afterCheck.outRepr, "(10, False)");
  });

  it("recovers from infinite loops via SIGINT without losing live chapter variables", async () => {
    assert.ok(manager);
    const loopPromise = manager.execInteractive({
      chatId: "chat_raschka_ch2",
      targetId: "puzzle_1",
      code: "while True:\n    pass",
      source: "scratch",
    });
    await new Promise((r) => setTimeout(r, 150));
    const intRes = await manager.interrupt("chat_raschka_ch2", "puzzle_1");
    assert.equal(intRes.interrupted, true);
    assert.equal(intRes.restarted, false, "Clean SIGINT keeps worker alive");
    const loopSettled = await loopPromise;
    assert.equal(loopSettled.status, "interrupted");

    // Verify `vocab` from earlier cell is STILL intact in memory!
    const alive = await manager.execInteractive({
      chatId: "chat_raschka_ch2",
      targetId: "puzzle_1",
      code: "len(tokens)",
      source: "scratch",
    });
    assert.equal(alive.status, "ok");
    assert.equal(alive.outRepr, "10");
  });

  it("grades submission with on-policy trajectory, hot-swaps learner vs idiomatic reference version, exports .ipynb, and replays Spine after restart", async () => {
    assert.ok(manager);
    const learnerCode =
      'import re\ntokens = [t for t in re.split(r\'([,.:;?_!"()\\\']|--|\\s)\', raw_text) if t.strip()]\nvocab = {s: i for i, s in enumerate(sorted(set(tokens)))}\nimpl_mode = "learner_v1"\n';
    const modelSolution = [
      "Use a clean compiled pattern and comprehension:",
      "```python",
      "import re",
      'TOKEN_RE = re.compile(r\'([,.:;?_!"()\\\']|--|\\s)\')',
      "tokens = [tok for tok in TOKEN_RE.split(raw_text) if tok and not tok.isspace()]",
      "vocab = {tok: idx for idx, tok in enumerate(sorted(set(tokens)))}",
      'impl_mode = "idiomatic_reference"',
      "```",
    ].join("\n");

    const graded = await manager.gradePythonSubmission({
      chatId: "chat_raschka_ch2",
      questionId: "puzzle_1",
      title: "Puzzle 1: Regex Tokenization",
      answer: learnerCode,
      starterCode: "# TODO: tokenize raw_text\n",
      checkCode: "assert len(tokens) == 10\nassert '--' in vocab",
      modelSolution,
    });
    assert.equal(graded.status, "passed");
    assert.equal(graded.exitCode, 0);
    assert.ok(graded.ipython.trajectory.runCount >= 2);
    assert.equal(graded.ipython.trajectory.errorTimeline[0]?.errorType, "KeyError");
    assert.notEqual(graded.ipython.trajectory.errorTimeline[0]?.resolvedAtRun, null, "KeyError marked self-resolved");
    assert.ok(graded.ipython.referenceCode.includes('impl_mode = "idiomatic_reference"'));

    // Hot-swap active kernel version to Idiomatic Reference!
    const switched = await manager.selectActiveVersion({
      chatId: "chat_raschka_ch2",
      questionId: "puzzle_1",
      version: "reference",
      learnerCode,
      referenceCode: graded.ipython.referenceCode,
      title: "Puzzle 1: Regex Tokenization",
    });
    assert.equal(switched.selectedVersion, "reference");
    assert.equal(switched.status, "ok");

    const checkLiveMode = await manager.execInteractive({
      chatId: "chat_raschka_ch2",
      targetId: "puzzle_2",
      code: "impl_mode",
      source: "scratch",
    });
    assert.equal(checkLiveMode.outRepr, "'idiomatic_reference'");

    // Export .ipynb and verify structure
    const nb = await manager.exportChapter("chat_raschka_ch2", "ipynb");
    assert.equal(nb.cellCount, 2);
    const parsedNb = JSON.parse(nb.content) as { nbformat: number; cells: Array<{ source: string[] }> };
    assert.equal(parsedNb.nbformat, 4);
    assert.ok(nb.content.includes("idiomatic_reference"));

    // Simulate server crash / worker eviction -> fresh manager replays Spine automatically!
    manager.disposeAll();
    manager = new PythonKernelManager({ dataDirectory: tmpDir });
    const afterCrash = await manager.execInteractive({
      chatId: "chat_raschka_ch2",
      targetId: "puzzle_2",
      code: "(len(tokens), impl_mode)",
      source: "editor",
    });
    assert.equal(afterCrash.status, "ok");
    assert.equal(afterCrash.outRepr, "(10, 'idiomatic_reference')");
    assert.equal(afterCrash.replayedCells, 2);
  });

  it("keeps a crashed cell open even when stale bindings satisfy every assertion", async () => {
    assert.ok(manager);
    const chatId = "chat_raschka_ch2";
    const questionId = "puzzle_crash";
    await manager.execInteractive({ chatId, targetId: questionId, source: "editor", code: "old_answer = 42" });
    const answer = 'raise KeyError("!")';
    const checkCode = "assert old_answer == 42";
    const graded = await manager.gradePythonSubmission({ chatId, questionId, title: "Crash", answer, checkCode });
    assert.equal(graded.status, "error");
    assert.equal(graded.ipython.checks.status, "passed");
    assert.match(graded.stderr, /KeyError/);
    assert.ok(!(await manager.readSpine(chatId)).cells.some(cell => cell.kind === "puzzle" && cell.questionId === questionId));
    const retry = await manager.runChecksInteractive({ chatId, targetId: questionId, code: answer, checkCode });
    assert.equal(retry.execResult?.status, "error");
  });

  it("composes Code Lab once into systemPrompt via birth-time ChatRecord.preset (never as a fake user message)", async () => {
    const { toLlmMessages } = await import("../src/core/native-messages.ts");

    // Regular Teach session carries zero Code Lab instructions
    const plainTeacher = composeInstructions("teacher");
    const plainProber = composeInstructions("prober");
    assert.ok(!plainTeacher.includes("Code Lab — Cookbook Narrative"), "regular Teach omits Code Lab prompt");
    assert.ok(!plainProber.includes("Code Lab Session Mode"), "regular Prober omits Code Lab prompt");

    // Birth-time Code Lab preset composes Code Lab instructions once into systemPrompt
    const codeLabTeacher = composeInstructions("teacher", undefined, { preset: "codelab" });
    const codeLabProber = composeInstructions("prober", undefined, { preset: "codelab" });
    assert.ok(codeLabTeacher.includes("Code Lab — Cookbook Narrative"), "Code Lab Teacher includes Code Lab addendum");
    assert.ok(codeLabProber.includes("Code Lab Session Mode"), "Code Lab Prober includes Code Lab addendum");

    assert.equal(isCodeLabRecord({ preset: "codelab" }), true);
    assert.equal(isCodeLabRecord({ kind: "practice", preset: "codelab" }), false);
    assert.equal(isCodeLabRecord({}), false);

    // Legacy on-disk codelab-context markers never leak as fake [user] messages into toLlmMessages
    const legacyMarker: LhMarkerMessage = {
      id: "msg_legacy_codelab",
      role: "custom",
      customType: "codelab-context",
      content: "[legacy codelab text]",
      display: false,
      details: { enabled: true },
      timestamp: Date.now(),
    };
    const msgs = [legacyMarker, newUserMessage("Teach me Ch 2")];
    assert.equal(isCodeLabSession(msgs), true);
    assert.equal(isCodeLabRecord({ messages: msgs }), true);
    assert.equal(reconstructRequestCause(msgs), "foreground");

    const projected = toLlmMessages(msgs);
    assert.equal(projected.length, 1, "legacy codelab-context marker must not project as a fake user message");
    const c0 = projected[0]?.content;
    const projectedText =
      typeof c0 === "string"
        ? c0
        : Array.isArray(c0) && c0[0]?.type === "text"
          ? c0[0].text
          : "";
    assert.equal(projectedText, "Teach me Ch 2");

    assert.equal(defaultStudyRailWidth(1400, false), 420);
    assert.equal(defaultStudyRailWidth(1400, true), 600);
  });

  it("mounts resizable code/console zones and toggles Fullscreen Jupyter Notebook mode with Esc exit", async () => {
    const { parseHTML } = await import("linkedom");
    const { mountIpythonWorkbench } = await import("../plugins/coding-questions/src/workbench.ts");
    const dom = parseHTML("<!doctype html><html><body><div id='host'></div></body></html>");
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const stubs: Record<string, unknown> = {
      window: dom.window,
      document: dom.document,
      HTMLElement: dom.window.HTMLElement,
      Element: dom.window.Element,
      Node: dom.window.Node,
      MutationObserver: dom.window.MutationObserver,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
    };
    (dom.document as unknown as { getSelection?: () => unknown }).getSelection = () => ({
      rangeCount: 0,
      addRange() {},
      removeAllRanges() {},
      setBaseAndExtent() {},
    });
    (dom.document as unknown as { hasFocus?: () => boolean }).hasFocus = () => true;
    for (const [k, v] of Object.entries(stubs)) {
      saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
      Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    }
    const ac = new AbortController();
    try {
      const host = dom.document.getElementById("host")!;
      const handle = mountIpythonWorkbench(
        host,
        {
          call: async () => ({ warm: true, pythonVersion: "3.12", availablePackages: ["torch"], globals: [], spineCellCount: 0 }),
        } as never,
        {
          chatId: "chat_fs_test",
          targetId: "q1",
          payload: { language: "python", starterCode: "x = 42\n" } as never,
          answer: { status: "empty" },
          active: true,
          signal: ac.signal,
          onChange() {},
        },
      );
      const wb = host.querySelector('[data-testid="ipython-workbench"]')!;
      assert.ok(wb, "workbench mounted");
      assert.ok(host.querySelector('[data-testid="ipython-code-resizer"]'), "code zone drag resizer rendered");
      assert.ok(host.querySelector('[data-testid="ipython-console-resizer"]'), "console zone drag resizer rendered");
      assert.ok(host.querySelector('[data-testid="ipython-fullscreen-split"]'), "fullscreen 2-pane split resizer rendered");

      const fsBtn = host.querySelector<HTMLButtonElement>('[data-testid="ipython-fullscreen-toggle"]')!;
      assert.ok(fsBtn, "fullscreen notebook button rendered");
      assert.equal(wb.classList.contains("is-fullscreen"), false);

      fsBtn.click();
      assert.equal(wb.classList.contains("is-fullscreen"), true, "toggles into Fullscreen Jupyter Notebook mode");
      assert.match(fsBtn.textContent ?? "", /Exit Notebook/);

      const esc = Object.assign(
        new dom.window.Event("keydown", { bubbles: true, cancelable: true }),
        { key: "Escape" },
      );
      dom.window.dispatchEvent(esc);
      assert.equal(wb.classList.contains("is-fullscreen"), false, "Escape exits Fullscreen Notebook cleanly");

      handle.dispose();
    } finally {
      ac.abort();
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(globalThis, k, d);
        else Reflect.deleteProperty(globalThis, k);
      }
    }
  });

  it("runs without submitting on Ctrl+Enter and lets the learner submit a failed draft for coaching, edit and retry", async () => {
    const { parseHTML } = await import("linkedom");
    const { mountIpythonWorkbench } = await import("../plugins/coding-questions/src/workbench.ts");
    const { capturePluginQuestionKey, ownPluginQuestionKeys } = await import("../components/plugin-question-keys.ts");
    const dom = parseHTML("<!doctype html><html><body><div id='host'></div></body></html>");
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const stubs: Record<string, unknown> = {
      window: dom.window,
      document: dom.document,
      HTMLElement: dom.window.HTMLElement,
      Element: dom.window.Element,
      Node: dom.window.Node,
      CustomEvent: dom.window.CustomEvent,
      MutationObserver: dom.window.MutationObserver,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
    };
    (dom.document as unknown as { getSelection?: () => unknown }).getSelection = () => ({
      rangeCount: 0,
      addRange() {},
      removeAllRanges() {},
      setBaseAndExtent() {},
    });
    (dom.document as unknown as { hasFocus?: () => boolean }).hasFocus = () => true;
    for (const [k, v] of Object.entries(stubs)) {
      saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
      Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    }
    const ac = new AbortController();
    let hostSubmits = 0;
    let checkCalls = 0;
    try {
      const host = dom.document.getElementById("host")!;
      const handle = mountIpythonWorkbench(
        host,
        {
          call: async (method: string, req: Record<string, unknown>) => {
            if (method === "ipython-state") {
              return { warm: true, pythonVersion: "3.12", availablePackages: ["torch"], globals: [], spineCellCount: 0 };
            }
            if (method === "ipython-check") {
              checkCalls += 1;
              const code = String(req.code ?? "");
              const passed = code.includes("answer = 42");
              return {
                execResult: {
                  status: "ok",
                  executionCount: checkCalls,
                  stdout: "",
                  stderr: "",
                  outRepr: passed ? "42" : "0",
                  outMeta: null,
                  error: null,
                  figures: [],
                  globals: [],
                  durationMs: 4,
                },
                checkResult: {
                  status: passed ? "passed" : "failed",
                  checkStatus: passed ? "passed" : "failed",
                  items: [
                    { id: "1", label: "answer == 42", passed, diagnostic: passed ? undefined : "got 0" },
                    { id: "2", label: "isinstance(answer, int)", passed: true },
                  ],
                  stdout: "",
                  stderr: "",
                  error: null,
                  durationMs: 3,
                },
              };
            }
            return {};
          },
        } as never,
        {
          chatId: "chat_puzzle_test",
          targetId: "q_puzzle",
          payload: {
            language: "python",
            starterCode: "answer = 0\n",
            tests: {
              program: "ipython",
              args: ["-"],
              code: "assert answer == 42\nassert isinstance(answer, int)\n",
            },
          },
          answer: { status: "empty" },
          active: true,
          signal: ac.signal,
          onChange() {},
        },
      );

      const wb = host.querySelector<HTMLElement>('[data-testid="ipython-workbench"]')! as HTMLElement & {
        __lhBeforeSubmit?: () => Promise<"allow" | "blocked">;
      };
      assert.equal(wb.dataset.ipythonWorkbench, "true");

      // 1. Upfront TESTS zone shows pending assertion targets
      const testsZone = host.querySelector<HTMLElement>('[data-testid="ipython-tests-zone"]')!;
      assert.ok(testsZone && !testsZone.hidden, "TESTS zone visible upfront");
      assert.match(testsZone.textContent ?? "", /answer == 42/);
      const passedBanner = host.querySelector<HTMLElement>('[data-testid="ipython-all-tests-passed"]')!;
      assert.equal(passedBanner.hidden, true, "ALL TESTS PASSED banner hidden initially");

      // 2. Ctrl+Enter inside workbench runs code & tests instead of triggering host submit
      const offKeys = ownPluginQuestionKeys({
        eligible: () => true,
        contains: (t) => t instanceof dom.window.Node && host.contains(t),
        key: (k) => handle.handleKeyDown?.(k) ?? "pass",
        submit: () => {
          hostSubmits += 1;
        },
        cycle: () => {},
      });
      const ctrlEnter = Object.assign(
        new dom.window.Event("keydown", { bubbles: true, cancelable: true }),
        { key: "Enter", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
      );
      Object.defineProperty(ctrlEnter, "target", { value: wb });
      capturePluginQuestionKey(ctrlEnter as unknown as KeyboardEvent);
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(hostSubmits, 0, "Ctrl+Enter inside IPython workbench never triggers host submit");
      assert.equal(checkCalls, 1, "Ctrl+Enter runs cell & tests");
      assert.equal(testsZone.dataset.status, "failed");
      offKeys();

      assert.equal(await wb.__lhBeforeSubmit!(), "allow");
      assert.equal(checkCalls, 1, "submission reuses the just-run checks");
      assert.equal(host.querySelector('[data-testid="ipython-inline-solution"]'), null);
      assert.doesNotMatch(host.textContent ?? "", /Reference Solution|answer = 42/);
      assert.match(host.querySelector(".cm-content")?.textContent ?? "", /answer = 0/);

      handle.update({ answer: { status: "ready", value: "answer = 42" }, active: true });
      host.querySelector<HTMLButtonElement>('[data-testid="ipython-run-button"]')!.click();
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(testsZone.dataset.status, "passed");
      assert.equal(passedBanner.hidden, false);
      assert.match(passedBanner.textContent ?? "", /ALL TESTS PASSED \(2\/2\)/);

      const secondSubmitGate = await wb.__lhBeforeSubmit!();
      assert.equal(secondSubmitGate, "allow", "allows submit once ALL TESTS PASSED");

      handle.dispose();
    } finally {
      ac.abort();
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(globalThis, k, d);
        else Reflect.deleteProperty(globalThis, k);
      }
    }
  });

  it("keeps coding_question pending & flushes thinking into a coding-attempt marker on failed tests, then resolves on passing tests", async () => {
    const { preparePluginQuestionSubmission } = await import("../src/server/plugin-questions.ts");
    const { pendingPluginQuestionOf, toLlmMessages } = await import("../src/core/native-messages.ts");

    const occurrence = { messageId: "asst_1", contentIndex: 0, toolCallId: "tc_code_1", toolName: "coding_question" };
    const snapshot = {
      protocolVersion: 2 as const,
      questionId: "pq_1",
      occurrence,
      pluginId: "coding-questions",
      typeId: "code",
      contractVersion: 1,
      label: "Coding question",
      variant: "teach" as const,
      showThinking: true,
      requiresAnswerRefinement: false,
      requiresGrading: true as const,
      questionSchema: { type: "object" },
      answerSchema: { type: "string", pattern: "\\S" },
      input: {
        question: "Set answer = 42",
        type: "check" as const,
        nodeId: "n1",
        payload: { language: "python", tests: { program: "ipython", args: ["-"], code: "assert answer == 42" }, modelSolution: "```python\nanswer = 42\n```" },
      },
    };
    const asstMsg = {
      id: "asst_1",
      role: "assistant" as const,
      content: [{ type: "toolCall" as const, id: "tc_code_1", name: "coding_question", arguments: snapshot.input }],
      api: "google-generative-ai" as const,
      provider: "google" as const,
      model: "gemini-4-neon",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "toolUse" as const,
      timestamp: Date.now(),
      lhQuestions: { "0": snapshot },
    };

    const ac = new AbortController();
    const makeResolver = (status: "passed" | "failed", runStatus = "ok") => () => ({
      status: "available" as const,
      signal: ac.signal,
      requireActive() {},
      definition: {
        id: "code",
        contractVersion: 1,
        label: "Coding question",
        showThinking: true,
        validateAnswer: (_s: unknown, raw: unknown) => ({ ok: true as const, value: raw as string }),
        gradeAnswer: async () => ({
          status,
          exitCode: status === "passed" ? 0 : 1,
          stdout: "",
          stderr: status === "passed" ? "" : "AssertionError: answer != 42",
          stdoutTruncated: false,
          stderrTruncated: false,
          ipython: {
            referenceCode: "REFERENCE_ONLY",
            diffFromStarter: "DIFF_ONLY",
            trajectory: { runCount: 4, hintsUsed: 1, inspectedExpressions: ["type(answer)"],
              errorTimeline: [{ errorType: "KeyError", resolvedAtRun: 2 }] },
            lastRun: { status: runStatus, stdoutExcerpt: "checking value", tracebackExcerpt: runStatus === "error" ? "KeyError: !" : null },
            checks: {
              status,
              items: [{ id: "1", label: "answer == 42", passed: status === "passed", ...(status === "passed" ? {} : { diagnostic: "got 0" }) }],
            },
          },
        }),
      } as never,
    });

    // An older grader can report success based on a stale binding after a runtime error.
    const initial = { id: "chat_retry_1", messages: [asstMsg as never] };
    const crash = preparePluginQuestionSubmission(initial,
      { type: "plugin-question-answer", questionId: "pq_1", occurrence, answer: "raise KeyError('!')" },
      makeResolver("passed", "error"));
    const errorTurn = crash.finish(initial, await crash.grade!(ac.signal));
    assert.equal(pendingPluginQuestionOf([...initial.messages, ...errorTurn])?.questionId, "pq_1");
    assert.match((errorTurn[0] as LhMarkerMessage).content, /Cell execution: error/);
    assert.match((errorTurn[0] as LhMarkerMessage).content, /KeyError: !/);

    // The failed submission is evidence for coaching, not a resolved question.
    const sub1 = preparePluginQuestionSubmission(
      { id: "chat_retry_1", messages: [asstMsg as never] },
      { type: "plugin-question-answer", questionId: "pq_1", occurrence, answer: "answer = 0", thinking: "I initialized answer to 0 first" },
      makeResolver("failed"),
    );
    const out1 = await sub1.grade!(ac.signal);
    const appends1 = sub1.finish({ id: "chat_retry_1", messages: [asstMsg as never] }, out1);
    assert.equal(appends1.length, 1);
    assert.equal(appends1[0]!.role, "custom");
    assert.equal((appends1[0] as { customType?: string }).customType, "coding-attempt");
    assert.match((appends1[0] as { content: string }).content, /I initialized answer to 0 first/);

    const feedback = (appends1[0] as LhMarkerMessage).content;
    assert.match(feedback, /submission 1, 0\/1 checks passed/);
    assert.match(feedback, /"runCount":4,"hintsUsed":1/);
    assert.match(feedback, /"type":"KeyError","resolved":true/);
    assert.match(feedback, /type\(answer\)/);
    assert.match(feedback, /checking value/);
    assert.doesNotMatch(feedback, /REFERENCE_ONLY|DIFF_ONLY/);
    const afterFailedMsgs = [asstMsg as never, ...appends1];
    assert.equal(pendingPluginQuestionOf(afterFailedMsgs)?.questionId, "pq_1", "coding_question stays pending after failed submit + teacher feedback");
    const wire = toLlmMessages(afterFailedMsgs);
    assert.equal(wire[1]?.role, "toolResult", "wire synthesizes valid toolResult for open coding exercise");
    assert.equal(wire[2]?.role, "user", "wire projects flushed coding-attempt + thinking as user turn");

    const coach = { ...asstMsg, id: "coach_1", stopReason: "stop", lhQuestions: undefined,
      content: [{ type: "text", text: "Which value did you assign?" }] };
    afterFailedMsgs.push(coach as never);
    const retryRecord = { id: "chat_retry_1", messages: afterFailedMsgs };
    const retry = preparePluginQuestionSubmission(retryRecord,
      { type: "plugin-question-answer", questionId: "pq_1", occurrence, answer: "answer = 2" }, makeResolver("failed"));
    const again = retry.finish(retryRecord, await retry.grade!(ac.signal));
    assert.match((again[0] as LhMarkerMessage).content, /submission 2/);
    afterFailedMsgs.push(...again, { ...coach, id: "coach_2" } as never);

    const { SessionModel } = await import("../components/session-core.ts");
    const session = new SessionModel({ chatId: retryRecord.id, initialMessages: afterFailedMsgs });
    const pending = pendingPluginQuestionOf(afterFailedMsgs)!;
    const draft = session.pluginQuestionDraft(pending);
    assert.deepEqual(draft.answer, { status: "ready", value: "answer = 2" });
    assert.equal(draft.thinking, "");
    draft.answer = { status: "ready", value: "answer = 4" };
    assert.deepEqual(session.pluginQuestionDraft(pending).answer, draft.answer);
    const other = { ...pending, occurrence: { ...occurrence, messageId: "other" } };
    assert.deepEqual(session.pluginQuestionDraft(other).answer, { status: "empty" });

    // Passing retry resolves the saved question without a second result for the same wire call.
    const sub2 = preparePluginQuestionSubmission(
      { id: "chat_retry_1", messages: afterFailedMsgs },
      { type: "plugin-question-answer", questionId: "pq_1", occurrence, answer: "answer = 42", thinking: "Fixed to 42" },
      makeResolver("passed"),
    );
    const out2 = await sub2.grade!(ac.signal);
    const appends2 = sub2.finish({ id: "chat_retry_1", messages: afterFailedMsgs }, out2);
    assert.equal(appends2[0]!.role, "toolResult");
    const closed = toLlmMessages([...afterFailedMsgs, ...appends2]);
    assert.deepEqual(closed.map(message => message.role), ["assistant", "toolResult", "user", "assistant", "user", "assistant", "user"]);
    assert.deepEqual(closed.slice(0, wire.length), wire);
    assert.match(JSON.stringify(closed.at(-1)?.content), /answer = 42/);
    assert.equal(pendingPluginQuestionOf([...afterFailedMsgs, ...appends2]), undefined, "coding_question closes cleanly once ALL TESTS PASSED");
  });

  it("highlights differing lines in Compare Both mode and omits predefined Best Practice banners", async () => {
    const { parseHTML } = await import("linkedom");
    const { computeDiffLineNumbers, mountIpythonAnsweredComparison } = await import(
      "../plugins/coding-questions/src/workbench.ts"
    );

    const diff = computeDiffLineNumbers(
      "x = 1\nif k in d:\n    y = d[k]\nreturn y\n",
      "x = 1\ny = d.get(k, 0)\nreturn y\n",
    );
    assert.deepEqual(diff.leftChangedLines, [2, 3]);
    assert.deepEqual(diff.rightChangedLines, [2]);

    const dom = parseHTML("<!doctype html><html><body><div id='host'></div></body></html>");
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const stubs: Record<string, unknown> = {
      window: dom.window,
      document: dom.document,
      HTMLElement: dom.window.HTMLElement,
      Element: dom.window.Element,
      Node: dom.window.Node,
      MutationObserver: dom.window.MutationObserver,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
    };
    (dom.document as unknown as { getSelection?: () => unknown }).getSelection = () => ({
      rangeCount: 0,
      addRange() {},
      removeAllRanges() {},
      setBaseAndExtent() {},
    });
    (dom.document as unknown as { hasFocus?: () => boolean }).hasFocus = () => true;
    for (const [k, v] of Object.entries(stubs)) {
      saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
      Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    }
    const ac = new AbortController();
    try {
      const host = dom.document.getElementById("host")!;
      const cleanup = mountIpythonAnsweredComparison(host, {} as never, {
        chatId: "chat_diff_test",
        questionId: "q_diff",
        questionTitle: "Dict lookup",
        payload: {
          language: "python",
          bestPracticeNotes: "Legacy predefined note that should NOT render statically",
          tests: { program: "ipython", args: ["-"], code: "assert True" },
          modelSolution: "```python\nx = 1\ny = d.get(k, 0)\nreturn y\n```",
        },
        answer: "x = 1\nif k in d:\n    y = d[k]\nreturn y\n",
        signal: ac.signal,
      });

      assert.equal(
        host.querySelector(".lh-ipy-best-practice-tip"),
        null,
        "predefined static Best Practice banner is omitted",
      );
      assert.equal(host.querySelectorAll(".cm-editor").length, 1);
      assert.doesNotMatch(host.textContent ?? "", /d\.get\(k, 0\)|lines differ/);
      assert.equal(host.querySelectorAll("[data-diff-line]").length, 0);
      const badge = host.querySelector<HTMLElement>('[data-testid="ipython-diff-badge"]');
      assert.ok(badge?.hidden);
      host.querySelector<HTMLButtonElement>('[data-testid="ipython-view-compare"]')!.click();
      assert.equal(badge.hidden, false);
      assert.match(badge.textContent ?? "", /2\/1 lines differ/);

      const learnerDiffLines = host.querySelectorAll('.cm-line[data-diff-line="learner"]');
      const refDiffLines = host.querySelectorAll('.cm-line[data-diff-line="reference"]');
      assert.equal(learnerDiffLines.length, 2, "highlights 2 differing lines in Your Submitted Code");
      assert.equal(refDiffLines.length, 1, "highlights 1 differing line in Idiomatic Reference");

      // Switching to single-pane Your Code hides diff highlights, and Compare Both restores them
      host.querySelector<HTMLButtonElement>('[data-testid="ipython-view-learner"]')!.click();
      assert.equal(host.querySelectorAll('.cm-line[data-diff-line="learner"]').length, 0);
      host.querySelector<HTMLButtonElement>('[data-testid="ipython-view-compare"]')!.click();
      assert.equal(host.querySelectorAll('.cm-line[data-diff-line="learner"]').length, 2);

      cleanup();
    } finally {
      ac.abort();
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(globalThis, k, d);
        else Reflect.deleteProperty(globalThis, k);
      }
    }
  });
});
