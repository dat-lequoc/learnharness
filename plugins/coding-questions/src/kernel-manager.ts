import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import * as readline from "node:readline";
import { KERNEL_WORKER_PY } from "./kernel-worker-source.ts";
import { ensurePythonLabEnv, type PythonLabEnvInfo } from "./python-env.ts";

export interface TensorMeta {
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

export interface NamespaceItem {
  name: string;
  type: string;
  shapeOrLen?: string | null;
  preview: string;
}

export interface KernelErrorInfo {
  errorType: string;
  message: string;
  line: number | null;
  traceback: string;
}

export interface CellExecResult {
  status: "ok" | "error" | "interrupted" | "timeout";
  executionCount: number;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  outRepr: string | null;
  outMeta: TensorMeta | null;
  error: KernelErrorInfo | null;
  figures: string[];
  globals: NamespaceItem[];
  durationMs: number;
  replayedCells?: number;
}

export interface CheckAssertionItem {
  id: string;
  label: string;
  passed: boolean;
  diagnostic?: string;
}

export interface CellCheckResult {
  status: "passed" | "failed" | "error";
  checkStatus: "passed" | "partial" | "failed" | "error";
  items: CheckAssertionItem[];
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  error: KernelErrorInfo | null;
  durationMs: number;
}

export interface ErrorMilestone {
  firstSeenRun: number;
  errorType: string;
  line: number | null;
  message: string;
  resolvedAtRun: number | null;
}

export interface PuzzleTrajectoryDigest {
  runCount: number;
  scratchRunCount: number;
  checkCount: number;
  interruptCount: number;
  hintsUsed: number;
  activeDurationSec: number;
  errorTimeline: ErrorMilestone[];
  inspectedExpressions: string[];
}

export type SpineCell =
  | {
      kind: "seed";
      id: string;
      title: string;
      code: string;
      committedAt: string;
    }
  | {
      kind: "puzzle";
      questionId: string;
      title: string;
      learnerCode: string;
      referenceCode: string;
      selectedVersion: "learner" | "reference";
      activeCode: string;
      outRepr: string | null;
      stdout: string;
      committedAt: string;
    };

export interface KernelSpineFile {
  chatId: string;
  updatedAt: string;
  cells: SpineCell[];
}

interface TargetLedger {
  startedAt: number;
  lastActiveAt: number;
  activeMs: number;
  runCount: number;
  scratchRunCount: number;
  checkCount: number;
  interruptCount: number;
  hintsUsed: number;
  errorTimeline: ErrorMilestone[];
  inspectedExpressions: string[];
  lastCodeExecuted: string | null;
  lastRun: CellExecResult | null;
  lastCheck: CellCheckResult | null;
  setupApplied: boolean;
}

interface PendingRpc {
  id: string;
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
}

interface LiveWorker {
  chatId: string;
  child: ChildProcess;
  pid: number;
  pythonVersion: string;
  envInfo: PythonLabEnvInfo;
  workspaceDir: string;
  lastUsedAt: number;
  pending: Map<string, PendingRpc>;
  queue: Promise<unknown>;
  dead: boolean;
  replayedCellsOnBoot: number;
}

const MAX_WARM_KERNELS = 6;
const IDLE_EVICT_MS = 30 * 60 * 1000;

export function extractReferencePython(modelSolution?: string, explicitReference?: string): string {
  if (explicitReference && /\S/.test(explicitReference)) {
    return explicitReference.replace(/\r\n?/g, "\n").trim();
  }
  if (!modelSolution) return "";
  const fenceRegex = /```(?:python|py)?\s*\n([\s\S]*?)```/i;
  const match = modelSolution.match(fenceRegex);
  return match && match[1] ? match[1].replace(/\r\n?/g, "\n").trim() : "";
}

export function buildCompactDiff(starter: string, finalCode: string, maxLines = 48): string {
  const sLines = (starter || "").replace(/\r\n?/g, "\n").split("\n");
  const fLines = (finalCode || "").replace(/\r\n?/g, "\n").split("\n");
  if (starter.trim() === finalCode.trim()) return "(unchanged from starterCode)";
  const out: string[] = [];
  const sSet = new Set(sLines.map((l) => l.trim()).filter(Boolean));
  for (let i = 0; i < fLines.length; i++) {
    const line = fLines[i]!;
    if (!sSet.has(line.trim()) && line.trim() !== "") {
      out.push(`+ L${i + 1}: ${line}`);
    }
  }
  if (out.length === 0) return "(whitespace or reordering edit)";
  if (out.length > maxLines) {
    return [...out.slice(0, maxLines), `... (+${out.length - maxLines} more added/modified lines)`].join("\n");
  }
  return out.join("\n");
}

function safeChatDirName(chatId: string): string {
  return chatId.replace(/[^A-Za-z0-9_.-]/g, "_") || "default";
}

export class PythonKernelManager {
  private readonly dataDirectory: string;
  private readonly onStream?: (event: {
    chatId: string;
    targetId?: string;
    runId: string;
    stream: "stdout" | "stderr";
    text: string;
  }) => void;
  private readonly workers = new Map<string, LiveWorker>();
  private readonly workerBootLocks = new Map<string, Promise<LiveWorker>>();
  private readonly ledgers = new Map<string, TargetLedger>();
  private readonly activeTargetByRunId = new Map<string, { chatId: string; targetId?: string }>();
  private workerScriptReady: Promise<string> | null = null;
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private reqSeq = 0;
  private disposed = false;

  constructor(options: {
    dataDirectory: string;
    onStream?: (event: {
      chatId: string;
      targetId?: string;
      runId: string;
      stream: "stdout" | "stderr";
      text: string;
    }) => void;
  }) {
    this.dataDirectory = options.dataDirectory;
    this.onStream = options.onStream;
  }

  private startIdleSweeper(): void {
    if (this.idleTimer || this.disposed) return;
    this.idleTimer = setInterval(() => {
      const now = Date.now();
      for (const [chatId, worker] of this.workers.entries()) {
        if (worker.pending.size === 0 && now - worker.lastUsedAt > IDLE_EVICT_MS) {
          this.killWorker(chatId, worker);
        }
      }
      if (this.workers.size === 0 && this.idleTimer) {
        clearInterval(this.idleTimer);
        this.idleTimer = null;
      }
    }, 60_000);
    this.idleTimer.unref?.();
  }

  private ledgerKey(chatId: string, targetId: string): string {
    return `${chatId}::${targetId}`;
  }

  private getOrCreateLedger(chatId: string, targetId: string): TargetLedger {
    const key = this.ledgerKey(chatId, targetId);
    let ledger = this.ledgers.get(key);
    const now = Date.now();
    if (!ledger) {
      ledger = {
        startedAt: now,
        lastActiveAt: now,
        activeMs: 0,
        runCount: 0,
        scratchRunCount: 0,
        checkCount: 0,
        interruptCount: 0,
        hintsUsed: 0,
        errorTimeline: [],
        inspectedExpressions: [],
        lastCodeExecuted: null,
        lastRun: null,
        lastCheck: null,
        setupApplied: false,
      };
      this.ledgers.set(key, ledger);
    } else {
      const gap = Math.min(60_000, Math.max(0, now - ledger.lastActiveAt));
      ledger.activeMs += gap;
      ledger.lastActiveAt = now;
    }
    return ledger;
  }

  public recordHintUsed(chatId: string, targetId: string): void {
    const ledger = this.getOrCreateLedger(chatId, targetId);
    ledger.hintsUsed += 1;
  }

  private chatKernelDir(chatId: string): string {
    return path.join(this.dataDirectory, "kernels", safeChatDirName(chatId));
  }

  private spinePath(chatId: string): string {
    return path.join(this.chatKernelDir(chatId), "spine.json");
  }

  public async readSpine(chatId: string): Promise<KernelSpineFile> {
    try {
      const raw = await fsp.readFile(this.spinePath(chatId), "utf8");
      const parsed = JSON.parse(raw) as KernelSpineFile;
      if (parsed && Array.isArray(parsed.cells)) return parsed;
    } catch {
      // ignore missing/corrupt spine
    }
    return { chatId, updatedAt: new Date().toISOString(), cells: [] };
  }

  private async writeSpine(chatId: string, cells: SpineCell[]): Promise<void> {
    const dir = this.chatKernelDir(chatId);
    await fsp.mkdir(dir, { recursive: true });
    const file: KernelSpineFile = {
      chatId,
      updatedAt: new Date().toISOString(),
      cells,
    };
    const tmp = `${this.spinePath(chatId)}.tmp-${process.pid}-${Date.now()}`;
    await fsp.writeFile(tmp, JSON.stringify(file, null, 2), "utf8");
    await fsp.rename(tmp, this.spinePath(chatId));
  }

  private async ensureWorkerScript(): Promise<string> {
    if (!this.workerScriptReady) {
      this.workerScriptReady = (async () => {
        await fsp.mkdir(this.dataDirectory, { recursive: true });
        const scriptPath = path.join(this.dataDirectory, "kernel_worker.py");
        await fsp.writeFile(scriptPath, KERNEL_WORKER_PY, "utf8");
        return scriptPath;
      })();
    }
    return this.workerScriptReady;
  }

  private evictLruIfNeeded(excludeChatId: string): void {
    if (this.workers.size < MAX_WARM_KERNELS) return;
    let oldestChat: string | null = null;
    let oldestTime = Infinity;
    for (const [cid, w] of this.workers.entries()) {
      if (cid === excludeChatId || w.pending.size > 0) continue;
      if (w.lastUsedAt < oldestTime) {
        oldestTime = w.lastUsedAt;
        oldestChat = cid;
      }
    }
    if (oldestChat) {
      const victim = this.workers.get(oldestChat);
      if (victim) this.killWorker(oldestChat, victim);
    }
  }

  private killWorker(chatId: string, worker: LiveWorker): void {
    if (worker.dead) return;
    worker.dead = true;
    if (this.workers.get(chatId) === worker) {
      this.workers.delete(chatId);
    }
    for (const pending of worker.pending.values()) {
      pending.reject(new Error("Python kernel terminated."));
    }
    worker.pending.clear();
    try {
      if (process.platform !== "win32" && worker.child.pid) {
        process.kill(-worker.child.pid, "SIGKILL");
      } else {
        worker.child.kill("SIGKILL");
      }
    } catch {
      try {
        worker.child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }

  public disposeAll(): void {
    this.disposed = true;
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    for (const [cid, worker] of [...this.workers.entries()]) {
      this.killWorker(cid, worker);
    }
  }

  private async ensureWorker(
    chatId: string,
    options: { packages?: readonly string[]; signal?: AbortSignal; forceRestart?: boolean } = {},
  ): Promise<LiveWorker> {
    if (this.disposed) throw new Error("Kernel manager is disposed.");

    if (options.forceRestart) {
      const existing = this.workers.get(chatId);
      if (existing) this.killWorker(chatId, existing);
    }

    const live = this.workers.get(chatId);
    if (live && !live.dead && (!options.packages || options.packages.length === 0)) {
      live.lastUsedAt = Date.now();
      return live;
    }

    if (live && !live.dead && options.packages && options.packages.length > 0) {
      const envInfo = await ensurePythonLabEnv(this.dataDirectory, {
        packages: options.packages,
        signal: options.signal,
      });
      live.envInfo = envInfo;
      live.lastUsedAt = Date.now();
      return live;
    }

    const inflight = this.workerBootLocks.get(chatId);
    if (inflight) return inflight;

    const bootPromise = this.spawnAndReplayWorker(chatId, options);
    this.workerBootLocks.set(chatId, bootPromise);
    try {
      return await bootPromise;
    } finally {
      if (this.workerBootLocks.get(chatId) === bootPromise) {
        this.workerBootLocks.delete(chatId);
      }
    }
  }

  private async spawnAndReplayWorker(
    chatId: string,
    options: { packages?: readonly string[]; signal?: AbortSignal },
  ): Promise<LiveWorker> {
    this.evictLruIfNeeded(chatId);
    const envInfo = await ensurePythonLabEnv(this.dataDirectory, {
      packages: options.packages,
      signal: options.signal,
    });
    const scriptPath = await this.ensureWorkerScript();
    const workspaceDir = path.join(this.chatKernelDir(chatId), "workspace");
    await fsp.mkdir(workspaceDir, { recursive: true });

    const child = spawn(envInfo.pythonBin, ["-u", scriptPath], {
      cwd: workspaceDir,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PYTHONUNBUFFERED: "1",
        MPLBACKEND: "Agg",
        OMP_NUM_THREADS: "2",
        MKL_NUM_THREADS: "2",
        OPENBLAS_NUM_THREADS: "2",
      },
    });

    const worker: LiveWorker = {
      chatId,
      child,
      pid: child.pid ?? 0,
      pythonVersion: envInfo.pythonVersion,
      envInfo,
      workspaceDir,
      lastUsedAt: Date.now(),
      pending: new Map(),
      queue: Promise.resolve(),
      dead: false,
      replayedCellsOnBoot: 0,
    };

    let readyResolve!: () => void;
    let readyReject!: (err: Error) => void;
    const readyPromise = new Promise<void>((res, rej) => {
      readyResolve = res;
      readyReject = rej;
    });

    const rl = readline.createInterface({ input: child.stdout! });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.event === "ready") {
        if (typeof msg.version === "string") worker.pythonVersion = msg.version;
        readyResolve();
        return;
      }
      if (msg.event === "stream" && typeof msg.runId === "string") {
        const meta = this.activeTargetByRunId.get(msg.runId);
        if (meta && this.onStream) {
          this.onStream({
            chatId: meta.chatId,
            targetId: meta.targetId,
            runId: msg.runId,
            stream: msg.stream === "stderr" ? "stderr" : "stdout",
            text: String(msg.text ?? ""),
          });
        }
        return;
      }
      if (msg.event === "result" && typeof msg.id === "string") {
        const pending = worker.pending.get(msg.id);
        if (!pending) return;
        worker.pending.delete(msg.id);
        if (msg.ok) pending.resolve(msg.data ?? msg);
        else pending.reject(new Error(String(msg.error ?? "Kernel RPC error")));
      }
    });

    let bootStderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      if (bootStderr.length < 4096) bootStderr += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      readyReject(err);
      this.killWorker(chatId, worker);
    });

    child.on("close", (code) => {
      readyReject(new Error(`Python worker exited during boot (code=${code}): ${bootStderr}`));
      this.killWorker(chatId, worker);
    });

    const bootTimeout = setTimeout(() => {
      readyReject(new Error("Timed out starting Python kernel worker."));
      this.killWorker(chatId, worker);
    }, 15_000);

    try {
      await readyPromise;
    } finally {
      clearTimeout(bootTimeout);
    }

    this.workers.set(chatId, worker);
    this.startIdleSweeper();

    // Replay Chapter Spine so prior seeds and completed puzzles are live in RAM!
    const spine = await this.readSpine(chatId);
    if (spine.cells.length > 0) {
      let replayed = 0;
      for (const cell of spine.cells) {
        const code = cell.kind === "seed" ? cell.code : cell.activeCode;
        if (!code || !/\S/.test(code)) continue;
        await this.sendRpc(worker, {
          op: "exec",
          code,
          countExecution: false,
          timeoutSec: 30,
          filename: cell.kind === "seed" ? "<seed>" : `<spine-${cell.questionId}>`,
        });
        replayed++;
      }
      worker.replayedCellsOnBoot = replayed;
    }

    return worker;
  }

  private sendRpc<T = unknown>(
    worker: LiveWorker,
    payload: Record<string, unknown>,
    targetId?: string,
  ): Promise<T> {
    const next = worker.queue.catch(() => null).then(
      () =>
        new Promise<T>((resolve, reject) => {
          if (worker.dead || !worker.child.stdin?.writable) {
            reject(new Error("Kernel worker is not writable."));
            return;
          }
          const id = `req_${++this.reqSeq}_${Date.now()}`;
          worker.lastUsedAt = Date.now();
          this.activeTargetByRunId.set(id, { chatId: worker.chatId, targetId });
          worker.pending.set(id, {
            id,
            resolve: (data) => {
              this.activeTargetByRunId.delete(id);
              resolve(data as T);
            },
            reject: (err) => {
              this.activeTargetByRunId.delete(id);
              reject(err);
            },
          });
          worker.child.stdin.write(`${JSON.stringify({ ...payload, id })}\n`, (err) => {
            if (err) {
              worker.pending.delete(id);
              this.activeTargetByRunId.delete(id);
              reject(err);
            }
          });
        }),
    );
    worker.queue = next;
    return next;
  }

  /** Agent-facing `python_kernel` tool: prep uv packages, seed chapter data/helpers, reset, or inspect globals. */
  public async agentKernelAction(input: {
    chatId: string;
    action: "prep" | "exec" | "inspect" | "reset";
    packages?: string[];
    code?: string;
    title?: string;
    persistSeed?: boolean;
    signal?: AbortSignal;
  }): Promise<{
    status: "ok" | "error";
    pythonVersion: string;
    availablePackages: string[];
    newlyInstalled: string[];
    warnings: string[];
    executionCount: number;
    stdout: string;
    stderr: string;
    outRepr: string | null;
    error: string | null;
    globals: NamespaceItem[];
    workspaceDir: string;
  }> {
    if (input.action === "reset") {
      await this.writeSpine(input.chatId, []);
      const worker = await this.ensureWorker(input.chatId, {
        packages: input.packages,
        signal: input.signal,
        forceRestart: true,
      });
      return {
        status: "ok",
        pythonVersion: worker.pythonVersion,
        availablePackages: worker.envInfo.availablePackages,
        newlyInstalled: worker.envInfo.newlyInstalled,
        warnings: worker.envInfo.warnings,
        executionCount: 0,
        stdout: "Kernel and chapter spine reset.",
        stderr: "",
        outRepr: null,
        error: null,
        globals: [],
        workspaceDir: worker.workspaceDir,
      };
    }

    const worker = await this.ensureWorker(input.chatId, {
      packages: input.packages,
      signal: input.signal,
    });

    if (input.action === "inspect" || (!input.code || !/\S/.test(input.code))) {
      const inspected = await this.sendRpc<{ globals: NamespaceItem[]; executionCount: number }>(worker, {
        op: "inspect",
      });
      return {
        status: "ok",
        pythonVersion: worker.pythonVersion,
        availablePackages: worker.envInfo.availablePackages,
        newlyInstalled: worker.envInfo.newlyInstalled,
        warnings: worker.envInfo.warnings,
        executionCount: inspected.executionCount,
        stdout: "",
        stderr: "",
        outRepr: null,
        error: null,
        globals: inspected.globals,
        workspaceDir: worker.workspaceDir,
      };
    }

    const execRes = await this.sendRpc<CellExecResult>(worker, {
      op: "exec",
      code: input.code,
      countExecution: false,
      timeoutSec: 45,
      filename: "<seed>",
    });

    if (execRes.status === "ok" && (input.persistSeed ?? true)) {
      const spine = await this.readSpine(input.chatId);
      spine.cells.push({
        kind: "seed",
        id: `seed_${Date.now()}_${spine.cells.length + 1}`,
        title: input.title || "Teacher setup",
        code: input.code,
        committedAt: new Date().toISOString(),
      });
      await this.writeSpine(input.chatId, spine.cells);
    }

    return {
      status: execRes.status === "ok" ? "ok" : "error",
      pythonVersion: worker.pythonVersion,
      availablePackages: worker.envInfo.availablePackages,
      newlyInstalled: worker.envInfo.newlyInstalled,
      warnings: worker.envInfo.warnings,
      executionCount: execRes.executionCount,
      stdout: execRes.stdout,
      stderr: execRes.stderr,
      outRepr: execRes.outRepr,
      error: execRes.error ? execRes.error.traceback : null,
      globals: execRes.globals,
      workspaceDir: worker.workspaceDir,
    };
  }

  /** Interactive pre-submit Run / Scratch REPL execution (<25ms warm, 0 LLM tokens). */
  public async execInteractive(input: {
    chatId: string;
    targetId: string;
    code: string;
    setupCode?: string;
    source?: "editor" | "scratch";
    timeoutSec?: number;
  }): Promise<CellExecResult & { pythonVersion: string; availablePackages: string[] }> {
    const ledger = this.getOrCreateLedger(input.chatId, input.targetId);
    const hadExistingWorker = this.workers.has(input.chatId) && !this.workers.get(input.chatId)!.dead;
    const worker = await this.ensureWorker(input.chatId);

    if (input.setupCode && /\S/.test(input.setupCode) && !ledger.setupApplied) {
      await this.sendRpc<CellExecResult>(worker, {
        op: "exec",
        code: input.setupCode,
        countExecution: false,
        timeoutSec: 25,
        filename: "<puzzle-setup>",
      });
      ledger.setupApplied = true;
    }

    const isScratch = input.source === "scratch";
    if (isScratch) {
      ledger.scratchRunCount += 1;
      const trimmed = input.code.trim();
      if (trimmed && !ledger.inspectedExpressions.includes(trimmed)) {
        ledger.inspectedExpressions = [...ledger.inspectedExpressions.slice(-5), trimmed];
      }
    } else {
      ledger.runCount += 1;
    }

    const res = await this.sendRpc<CellExecResult>(
      worker,
      {
        op: "exec",
        code: input.code,
        countExecution: true,
        timeoutSec: input.timeoutSec ?? 25,
        filename: isScratch ? "<scratch>" : "<puzzle>",
      },
      input.targetId,
    );

    if (!isScratch) {
      ledger.lastCodeExecuted = input.code;
      ledger.lastRun = res;
      if (res.status === "ok") {
        for (const milestone of ledger.errorTimeline) {
          if (milestone.resolvedAtRun === null) {
            milestone.resolvedAtRun = ledger.runCount;
          }
        }
      } else if (res.status === "interrupted") {
        ledger.interruptCount += 1;
      } else if (res.error) {
        const existingOpen = ledger.errorTimeline.find(
          (m) => m.errorType === res.error!.errorType && m.resolvedAtRun === null,
        );
        if (!existingOpen && ledger.errorTimeline.length < 6) {
          ledger.errorTimeline.push({
            firstSeenRun: ledger.runCount,
            errorType: res.error.errorType,
            line: res.error.line,
            message: res.error.message.slice(0, 140),
            resolvedAtRun: null,
          });
        }
      }
    }

    return {
      ...res,
      replayedCells: !hadExistingWorker && worker.replayedCellsOnBoot > 0 ? worker.replayedCellsOnBoot : 0,
      pythonVersion: worker.pythonVersion,
      availablePackages: worker.envInfo.availablePackages,
    };
  }

  /** Interactive pre-submit Check execution in a cloned, non-polluting namespace. */
  public async runChecksInteractive(input: {
    chatId: string;
    targetId: string;
    code: string;
    checkCode: string;
    setupCode?: string;
    runCodeFirst?: boolean;
  }): Promise<{ execResult: CellExecResult | null; checkResult: CellCheckResult }> {
    const ledger = this.getOrCreateLedger(input.chatId, input.targetId);
    const worker = await this.ensureWorker(input.chatId);

    if (input.setupCode && /\S/.test(input.setupCode) && !ledger.setupApplied) {
      await this.sendRpc<CellExecResult>(worker, {
        op: "exec",
        code: input.setupCode,
        countExecution: false,
        timeoutSec: 25,
        filename: "<puzzle-setup>",
      });
      ledger.setupApplied = true;
    }

    let execResult: CellExecResult | null = null;
    if ((input.runCodeFirst ?? true) && ledger.lastCodeExecuted !== input.code) {
      execResult = await this.execInteractive({
        chatId: input.chatId,
        targetId: input.targetId,
        code: input.code,
        source: "editor",
      });
    }

    ledger.checkCount += 1;
    const checkResult = await this.sendRpc<CellCheckResult>(
      worker,
      {
        op: "check",
        checkCode: input.checkCode,
        answerCode: input.code,
        cwd: worker.workspaceDir,
        timeoutSec: 25,
      },
      input.targetId,
    );
    ledger.lastCheck = checkResult;
    return { execResult, checkResult };
  }

  /** Non-destructive SIGINT interrupt (with hard SIGKILL fallback if wedged after 2.5s). */
  public async interrupt(chatId: string, targetId?: string): Promise<{ interrupted: boolean; restarted: boolean }> {
    if (targetId) {
      const ledger = this.getOrCreateLedger(chatId, targetId);
      ledger.interruptCount += 1;
    }
    const worker = this.workers.get(chatId);
    if (!worker || worker.dead || !worker.child.pid) {
      return { interrupted: false, restarted: false };
    }
    const pendingBefore = worker.pending.size;
    try {
      process.kill(worker.child.pid, "SIGINT");
    } catch {
      return { interrupted: false, restarted: false };
    }
    if (pendingBefore === 0) {
      return { interrupted: true, restarted: false };
    }
    const settled = await new Promise<boolean>((resolve) => {
      const start = Date.now();
      const poll = setInterval(() => {
        if (worker.dead || worker.pending.size === 0) {
          clearInterval(poll);
          resolve(true);
        } else if (Date.now() - start > 2500) {
          clearInterval(poll);
          resolve(false);
        }
      }, 40);
    });
    if (!settled) {
      this.killWorker(chatId, worker);
      return { interrupted: true, restarted: true };
    }
    return { interrupted: true, restarted: false };
  }

  /** Restart kernel and replay committed Chapter Spine cells. */
  public async restartAndReplaySpine(chatId: string, targetId?: string): Promise<{
    pythonVersion: string;
    replayedCells: number;
    globals: NamespaceItem[];
  }> {
    if (targetId) {
      const ledger = this.ledgers.get(this.ledgerKey(chatId, targetId));
      if (ledger) {
        ledger.setupApplied = false;
        ledger.lastCodeExecuted = null;
      }
    }
    const worker = await this.ensureWorker(chatId, { forceRestart: true });
    const inspected = await this.sendRpc<{ globals: NamespaceItem[] }>(worker, { op: "inspect" });
    return {
      pythonVersion: worker.pythonVersion,
      replayedCells: worker.replayedCellsOnBoot,
      globals: inspected.globals,
    };
  }

  /** Inspect current kernel state + selected versions for UI mount. */
  public async getState(chatId: string): Promise<{
    warm: boolean;
    pythonVersion: string | null;
    availablePackages: string[];
    globals: NamespaceItem[];
    selectedVersions: Record<string, "learner" | "reference">;
    spineCellCount: number;
  }> {
    const spine = await this.readSpine(chatId);
    const selectedVersions: Record<string, "learner" | "reference"> = {};
    for (const cell of spine.cells) {
      if (cell.kind === "puzzle") {
        selectedVersions[cell.questionId] = cell.selectedVersion;
      }
    }
    const worker = this.workers.get(chatId);
    if (!worker || worker.dead) {
      return {
        warm: false,
        pythonVersion: null,
        availablePackages: [],
        globals: [],
        selectedVersions,
        spineCellCount: spine.cells.length,
      };
    }
    const inspected = await this.sendRpc<{ globals: NamespaceItem[] }>(worker, { op: "inspect" });
    return {
      warm: true,
      pythonVersion: worker.pythonVersion,
      availablePackages: worker.envInfo.availablePackages,
      globals: inspected.globals,
      selectedVersions,
      spineCellCount: spine.cells.length,
    };
  }

  /**
   * Post-Submit Version Selector: lets the learner choose whether THEIR code or the
   * IDIOMATIC REFERENCE solution remains active in the live kernel & Chapter Spine!
   */
  public async selectActiveVersion(input: {
    chatId: string;
    questionId: string;
    version: "learner" | "reference";
    learnerCode: string;
    referenceCode: string;
    title?: string;
  }): Promise<{
    selectedVersion: "learner" | "reference";
    status: "ok" | "error";
    executionCount: number;
    outRepr: string | null;
    error: string | null;
    globals: NamespaceItem[];
  }> {
    const chosenCode = input.version === "reference" ? input.referenceCode : input.learnerCode;
    if (!/\S/.test(chosenCode)) {
      throw new Error(`Selected ${input.version} code is empty.`);
    }
    const worker = await this.ensureWorker(input.chatId);
    const execRes = await this.sendRpc<CellExecResult>(worker, {
      op: "exec",
      code: chosenCode,
      countExecution: true,
      timeoutSec: 25,
      filename: `<${input.version}-${input.questionId}>`,
    });

    const spine = await this.readSpine(input.chatId);
    const idx = spine.cells.findIndex((c) => c.kind === "puzzle" && c.questionId === input.questionId);
    const updatedCell: SpineCell = {
      kind: "puzzle",
      questionId: input.questionId,
      title: input.title || `Puzzle (${input.questionId})`,
      learnerCode: input.learnerCode,
      referenceCode: input.referenceCode,
      selectedVersion: input.version,
      activeCode: chosenCode,
      outRepr: execRes.outRepr,
      stdout: execRes.stdout,
      committedAt: new Date().toISOString(),
    };
    if (idx >= 0) spine.cells[idx] = updatedCell;
    else spine.cells.push(updatedCell);
    await this.writeSpine(input.chatId, spine.cells);

    return {
      selectedVersion: input.version,
      status: execRes.status === "ok" ? "ok" : "error",
      executionCount: execRes.executionCount,
      outRepr: execRes.outRepr,
      error: execRes.error ? execRes.error.traceback : null,
      globals: execRes.globals,
    };
  }

  /**
   * Grade & commit a Python IPython puzzle submission on final Submit, returning a
   * v1-compatible CodingTestResult enriched with compact On-Policy Telemetry (<= 500 tokens).
   */
  public async gradePythonSubmission(input: {
    chatId: string;
    questionId: string;
    title: string;
    answer: string;
    starterCode?: string;
    setupCode?: string;
    checkCode: string;
    modelSolution?: string;
    referenceCode?: string;
    commitToSpine?: boolean;
    signal?: AbortSignal;
  }): Promise<{
    status: "passed" | "failed" | "error";
    exitCode: number | null;
    stdout: string;
    stderr: string;
    stdoutTruncated: boolean;
    stderrTruncated: boolean;
    message?: string;
    ipython: {
      selectedVersion: "learner" | "reference";
      referenceCode: string;
      diffFromStarter: string;
      trajectory: PuzzleTrajectoryDigest;
      lastRun: {
        execNumber: number | null;
        status: string;
        stdoutExcerpt: string;
        outRepr: string | null;
        tracebackExcerpt: string | null;
      };
      checks: {
        status: string;
        items: CheckAssertionItem[];
      };
      namespaceSummary: NamespaceItem[];
      priorVersionChoices: Array<{ questionId: string; title: string; selectedVersion: "learner" | "reference" }>;
    };
  }> {
    if (input.signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }

    const ledger = this.getOrCreateLedger(input.chatId, input.questionId);
    const worker = await this.ensureWorker(input.chatId, { signal: input.signal });

    if (input.setupCode && /\S/.test(input.setupCode) && !ledger.setupApplied) {
      await this.sendRpc<CellExecResult>(worker, {
        op: "exec",
        code: input.setupCode,
        countExecution: false,
        timeoutSec: 25,
        filename: "<puzzle-setup>",
      });
      ledger.setupApplied = true;
    }

    // Ensure the learner's exact submitted buffer has been executed in user_ns!
    let finalExec = ledger.lastRun;
    if (!finalExec || ledger.lastCodeExecuted !== input.answer) {
      finalExec = await this.execInteractive({
        chatId: input.chatId,
        targetId: input.questionId,
        code: input.answer,
        source: "editor",
      });
    }

    const checkRes = /\S/.test(input.checkCode)
      ? await this.sendRpc<CellCheckResult>(
          worker,
          {
            op: "check",
            checkCode: input.checkCode,
            answerCode: input.answer,
            cwd: worker.workspaceDir,
            timeoutSec: 30,
          },
          input.questionId,
        )
      : {
          status: finalExec.status === "ok" ? ("passed" as const) : ("failed" as const),
          checkStatus: finalExec.status === "ok" ? ("passed" as const) : ("failed" as const),
          items: [],
          stdout: "",
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
          error: finalExec.error,
          durationMs: 0,
        };

    const overallStatus: "passed" | "failed" | "error" =
      finalExec.status === "error" || finalExec.status === "timeout" || finalExec.status === "interrupted"
        ? checkRes.status === "passed"
          ? "passed"
          : "failed"
        : checkRes.status;

    const extractedRef = extractReferencePython(input.modelSolution, input.referenceCode);
    const spine = await this.readSpine(input.chatId);
    const priorChoices = spine.cells
      .filter((c): c is Extract<SpineCell, { kind: "puzzle" }> => c.kind === "puzzle" && c.questionId !== input.questionId)
      .slice(-6)
      .map((c) => ({ questionId: c.questionId, title: c.title, selectedVersion: c.selectedVersion }));

    if ((input.commitToSpine ?? true) && overallStatus === "passed") {
      const idx = spine.cells.findIndex((c) => c.kind === "puzzle" && c.questionId === input.questionId);
      const cell: SpineCell = {
        kind: "puzzle",
        questionId: input.questionId,
        title: input.title,
        learnerCode: input.answer,
        referenceCode: extractedRef,
        selectedVersion: "learner",
        activeCode: input.answer,
        outRepr: finalExec.outRepr,
        stdout: finalExec.stdout.slice(0, 4000),
        committedAt: new Date().toISOString(),
      };
      if (idx >= 0) spine.cells[idx] = cell;
      else spine.cells.push(cell);
      await this.writeSpine(input.chatId, spine.cells);
    }

    const trajectory: PuzzleTrajectoryDigest = {
      runCount: ledger.runCount,
      scratchRunCount: ledger.scratchRunCount,
      checkCount: ledger.checkCount,
      interruptCount: ledger.interruptCount,
      hintsUsed: ledger.hintsUsed,
      activeDurationSec: Math.max(1, Math.round(ledger.activeMs / 1000)),
      errorTimeline: ledger.errorTimeline.slice(0, 5),
      inspectedExpressions: ledger.inspectedExpressions.slice(0, 5),
    };

    const combinedStdout = [
      finalExec.stdout,
      finalExec.outRepr ? `Out[${finalExec.executionCount}]: ${finalExec.outRepr}` : "",
      checkRes.stdout,
    ]
      .filter(Boolean)
      .join("\n");

    const failedCheckLines = checkRes.items
      .filter((i) => !i.passed)
      .map((i) => `✗ ${i.label}${i.diagnostic ? ` — ${i.diagnostic}` : ""}`)
      .join("\n");

    const combinedStderr = [
      finalExec.stderr,
      finalExec.error ? finalExec.error.traceback : "",
      checkRes.stderr,
      failedCheckLines,
    ]
      .filter(Boolean)
      .join("\n");

    return {
      status: overallStatus,
      exitCode: overallStatus === "passed" ? 0 : overallStatus === "failed" ? 1 : null,
      stdout: combinedStdout.slice(0, 32768),
      stderr: combinedStderr.slice(0, 32768),
      stdoutTruncated: finalExec.stdoutTruncated || checkRes.stdoutTruncated,
      stderrTruncated: finalExec.stderrTruncated || checkRes.stderrTruncated,
      ipython: {
        selectedVersion: "learner",
        referenceCode: extractedRef,
        diffFromStarter: buildCompactDiff(input.starterCode ?? "", input.answer),
        trajectory,
        lastRun: {
          execNumber: finalExec.executionCount,
          status: finalExec.status,
          stdoutExcerpt: finalExec.stdout.slice(0, 600),
          outRepr: finalExec.outRepr ? finalExec.outRepr.slice(0, 400) : null,
          tracebackExcerpt: finalExec.error ? finalExec.error.traceback.slice(0, 500) : null,
        },
        checks: {
          status: checkRes.checkStatus,
          items: checkRes.items.slice(0, 8),
        },
        namespaceSummary: finalExec.globals.slice(0, 8),
        priorVersionChoices: priorChoices,
      },
    };
  }

  /** Export the committed Chapter Spine as a clean runnable Jupyter Notebook (.ipynb) or Python script (.py). */
  public async exportChapter(
    chatId: string,
    format: "ipynb" | "py",
  ): Promise<{ filename: string; mime: string; content: string; cellCount: number }> {
    const spine = await this.readSpine(chatId);
    if (format === "py") {
      const blocks: string[] = [
        `# LearnHarness Code Lab Export — Session ${chatId}`,
        `# Generated at ${new Date().toISOString()}`,
        "",
      ];
      for (const [idx, cell] of spine.cells.entries()) {
        if (cell.kind === "seed") {
          blocks.push(`# --- Setup ${idx + 1}: ${cell.title} ---`, cell.code.trim(), "");
        } else {
          blocks.push(
            `# --- Puzzle: ${cell.title} (Active version: ${cell.selectedVersion}) ---`,
            cell.activeCode.trim(),
            "",
          );
        }
      }
      return {
        filename: `codelab-${safeChatDirName(chatId)}.py`,
        mime: "text/x-python",
        content: blocks.join("\n"),
        cellCount: spine.cells.length,
      };
    }

    const nbCells: Array<Record<string, unknown>> = [
      {
        cell_type: "markdown",
        metadata: {},
        source: [`# LearnHarness Code Lab Notebook\n`, `Session \`${chatId}\` — exported with committed active chapter cells.`],
      },
    ];

    let execIdx = 1;
    for (const cell of spine.cells) {
      if (cell.kind === "seed") {
        nbCells.push({
          cell_type: "markdown",
          metadata: {},
          source: [`### Setup: ${cell.title}`],
        });
        nbCells.push({
          cell_type: "code",
          execution_count: execIdx++,
          metadata: {},
          outputs: [],
          source: cell.code.split("\n").map((line, i, arr) => (i < arr.length - 1 ? `${line}\n` : line)),
        });
      } else {
        const altLabel = cell.selectedVersion === "reference" ? "Idiomatic Reference (Active)" : "Your Implementation (Active)";
        nbCells.push({
          cell_type: "markdown",
          metadata: {},
          source: [`## ${cell.title}\n`, `*Selected version:* **${altLabel}**`],
        });
        const outputs: Array<Record<string, unknown>> = [];
        if (cell.stdout) {
          outputs.push({
            output_type: "stream",
            name: "stdout",
            text: cell.stdout.split("\n").map((line, i, arr) => (i < arr.length - 1 ? `${line}\n` : line)),
          });
        }
        if (cell.outRepr) {
          outputs.push({
            output_type: "execute_result",
            execution_count: execIdx,
            data: { "text/plain": [cell.outRepr] },
            metadata: {},
          });
        }
        nbCells.push({
          cell_type: "code",
          execution_count: execIdx++,
          metadata: {},
          outputs,
          source: cell.activeCode.split("\n").map((line, i, arr) => (i < arr.length - 1 ? `${line}\n` : line)),
        });
      }
    }

    const notebook = {
      cells: nbCells,
      metadata: {
        kernelspec: { display_name: "Python 3", language: "python", name: "python3" },
        language_info: { name: "python", version: "3.12" },
      },
      nbformat: 4,
      nbformat_minor: 5,
    };

    return {
      filename: `codelab-${safeChatDirName(chatId)}.ipynb`,
      mime: "application/x-ipynb+json",
      content: JSON.stringify(notebook, null, 2),
      cellCount: spine.cells.length,
    };
  }
}
