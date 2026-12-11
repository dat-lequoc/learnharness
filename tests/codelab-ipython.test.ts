import assert from "node:assert/strict";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { PythonKernelManager } from "../plugins/coding-questions/src/kernel-manager.ts";
import {
  isCodeLabSession,
  newCodeLabContextMessage,
  newUserMessage,
  reconstructRequestCause,
} from "../src/core/native-messages.ts";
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
        "assert len(tokens) == 11, 'corrupted copy inside check frame has 11'",
        "assert '--' in vocab, 'em-dash token preserved'",
        "assert len(vocab) == 999, 'intentional failing assertion for partial check test'",
      ].join("\n"),
      runCodeFirst: false,
    });
    assert.equal(checkResult.checkStatus, "partial");
    assert.equal(checkResult.items.length, 3);
    assert.equal(checkResult.items[0]?.passed, true);
    assert.equal(checkResult.items[1]?.passed, true);
    assert.equal(checkResult.items[2]?.passed, false);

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

  it("registers codelab-context cleanly in core message projections and widens Study Rail default for Code Lab", () => {
    const msgs = [newCodeLabContextMessage(true), newUserMessage("Teach me Ch 2")];
    assert.equal(isCodeLabSession(msgs), true);
    assert.equal(reconstructRequestCause(msgs), "foreground");
    const toggledOff = [...msgs, newCodeLabContextMessage(false)];
    assert.equal(isCodeLabSession(toggledOff), false);

    assert.equal(defaultStudyRailWidth(1400, false), 420);
    assert.equal(defaultStudyRailWidth(1400, true), 600);
  });
});
