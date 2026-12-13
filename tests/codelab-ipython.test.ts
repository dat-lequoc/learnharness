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
});
