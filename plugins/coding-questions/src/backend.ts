import type { JsonValue, PluginBackendContext } from "learnharness-plugin-api";
import {
  definition,
  instructions,
  isPythonLanguage,
  practiceInstructions,
  problemDefinition,
  readTests,
  type CodingPayload,
  type CodingQuestionPayload,
} from "./contract.ts";
import { PythonKernelManager } from "./kernel-manager.ts";
import { runTests } from "./runner.ts";

function isIpythonExecution(payload: unknown, testsProgram: string): boolean {
  const prog = testsProgram.trim().toLowerCase();
  if (prog === "ipython" || prog === "uv-python") return true;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const rec = payload as Record<string, unknown>;
    const isPy = typeof rec.language === "string" && isPythonLanguage(rec.language);
    if (isPy && (prog === "python" || prog === "python3" || (typeof rec.setupCode === "string" && /\S/.test(rec.setupCode)))) {
      return true;
    }
  }
  return false;
}

export function activate(ctx: PluginBackendContext): () => void {
  const kernelManager =
    typeof ctx.dataDirectory === "string" && ctx.dataDirectory
      ? new PythonKernelManager({
          dataDirectory: ctx.dataDirectory,
          onStream(ev) {
            try {
              ctx.events?.emit("ipython-stream", ev);
            } catch {
              // ignore stream notification races after deactivation
            }
          },
        })
      : null;

  const unregisterQuestion = ctx.registerQuestionType({
    ...definition,
    async gradeAnswer(context) {
      if (typeof context.answer !== "string") throw new Error("Coding answers must be strings.");
      const tests = readTests(context.input.payload);
      if (kernelManager && isIpythonExecution(context.input.payload, tests.program)) {
        const payload = context.input.payload as CodingQuestionPayload;
        const graded = await kernelManager.gradePythonSubmission({
          chatId: context.chatId,
          questionId: context.questionId,
          title: context.input.question.slice(0, 96),
          answer: context.answer,
          starterCode: payload.starterCode,
          setupCode: payload.setupCode,
          checkCode: tests.code,
          modelSolution: payload.modelSolution,
          commitToSpine: true,
          signal: context.signal,
        });
        return graded as unknown as JsonValue;
      }
      return runTests({
        dataDirectory: ctx.dataDirectory,
        questionId: context.questionId,
        answer: context.answer,
        tests,
        signal: context.signal,
      });
    },
  });

  const unregisterProblem = ctx.registerProblemType({
    ...problemDefinition,
    async processSubmission(context) {
      if (typeof context.submission !== "string") throw new Error("Coding submissions must be strings.");
      const tests = readTests(context.input.payload);
      if (kernelManager && isIpythonExecution(context.input.payload, tests.program)) {
        const payload = context.input.payload as CodingPayload;
        const graded = await kernelManager.gradePythonSubmission({
          chatId: context.chatId,
          questionId: context.problemId,
          title: context.input.statement.slice(0, 96),
          answer: context.submission,
          starterCode: payload.starterCode,
          setupCode: payload.setupCode,
          checkCode: tests.code,
          commitToSpine: true,
          signal: context.signal,
        });
        return graded as unknown as JsonValue;
      }
      return runTests({
        dataDirectory: ctx.dataDirectory,
        questionId: context.problemId,
        answer: context.submission,
        tests,
        signal: context.signal,
      });
    },
  });

  const unregisterPracticeInstructions = ctx.registerInstructions({
    agents: ["practice"],
    text: practiceInstructions,
  });
  const unregisterInstructions = ctx.registerInstructions({
    agents: ["teacher"],
    text: instructions,
  });

  const extraCleanups: Array<() => void> = [];

  if (kernelManager && typeof ctx.handle === "function") {
    extraCleanups.push(
      ctx.handle("ipython-exec", async (raw) => {
        const req = (raw ?? {}) as Record<string, unknown>;
        if (typeof req.chatId !== "string" || !req.chatId) throw new Error("Missing chatId");
        if (typeof req.targetId !== "string" || !req.targetId) throw new Error("Missing targetId");
        if (typeof req.code !== "string") throw new Error("Missing code");
        return kernelManager.execInteractive({
          chatId: req.chatId,
          targetId: req.targetId,
          code: req.code,
          setupCode: typeof req.setupCode === "string" ? req.setupCode : undefined,
          source: req.source === "scratch" ? "scratch" : "editor",
          timeoutSec: typeof req.timeoutSec === "number" ? req.timeoutSec : 25,
        });
      }),
    );

    extraCleanups.push(
      ctx.handle("ipython-check", async (raw) => {
        const req = (raw ?? {}) as Record<string, unknown>;
        if (typeof req.chatId !== "string" || !req.chatId) throw new Error("Missing chatId");
        if (typeof req.targetId !== "string" || !req.targetId) throw new Error("Missing targetId");
        if (typeof req.code !== "string") throw new Error("Missing code");
        if (typeof req.checkCode !== "string") throw new Error("Missing checkCode");
        return kernelManager.runChecksInteractive({
          chatId: req.chatId,
          targetId: req.targetId,
          code: req.code,
          checkCode: req.checkCode,
          setupCode: typeof req.setupCode === "string" ? req.setupCode : undefined,
          runCodeFirst: req.runCodeFirst !== false,
        });
      }),
    );

    extraCleanups.push(
      ctx.handle("ipython-interrupt", async (raw) => {
        const req = (raw ?? {}) as Record<string, unknown>;
        if (typeof req.chatId !== "string" || !req.chatId) throw new Error("Missing chatId");
        return kernelManager.interrupt(
          req.chatId,
          typeof req.targetId === "string" ? req.targetId : undefined,
        );
      }),
    );

    extraCleanups.push(
      ctx.handle("ipython-reset", async (raw) => {
        const req = (raw ?? {}) as Record<string, unknown>;
        if (typeof req.chatId !== "string" || !req.chatId) throw new Error("Missing chatId");
        return kernelManager.restartAndReplaySpine(
          req.chatId,
          typeof req.targetId === "string" ? req.targetId : undefined,
        );
      }),
    );

    extraCleanups.push(
      ctx.handle("ipython-hint-used", async (raw) => {
        const req = (raw ?? {}) as Record<string, unknown>;
        if (typeof req.chatId === "string" && typeof req.targetId === "string") {
          kernelManager.recordHintUsed(req.chatId, req.targetId);
        }
        return { ok: true };
      }),
    );

    extraCleanups.push(
      ctx.handle("ipython-state", async (raw) => {
        const req = (raw ?? {}) as Record<string, unknown>;
        if (typeof req.chatId !== "string" || !req.chatId) throw new Error("Missing chatId");
        return kernelManager.getState(req.chatId);
      }),
    );

    extraCleanups.push(
      ctx.handle("ipython-select-version", async (raw) => {
        const req = (raw ?? {}) as Record<string, unknown>;
        if (typeof req.chatId !== "string" || !req.chatId) throw new Error("Missing chatId");
        if (typeof req.questionId !== "string" || !req.questionId) throw new Error("Missing questionId");
        const version = req.version === "reference" ? "reference" : "learner";
        return kernelManager.selectActiveVersion({
          chatId: req.chatId,
          questionId: req.questionId,
          version,
          learnerCode: typeof req.learnerCode === "string" ? req.learnerCode : "",
          referenceCode: typeof req.referenceCode === "string" ? req.referenceCode : "",
          title: typeof req.title === "string" ? req.title : undefined,
        });
      }),
    );

    extraCleanups.push(
      ctx.handle("ipython-export", async (raw) => {
        const req = (raw ?? {}) as Record<string, unknown>;
        if (typeof req.chatId !== "string" || !req.chatId) throw new Error("Missing chatId");
        const format = req.format === "py" ? "py" : "ipynb";
        return kernelManager.exportChapter(req.chatId, format);
      }),
    );
  }

  if (kernelManager && typeof ctx.registerTools === "function") {
    extraCleanups.push(
      ctx.registerTools({
        agents: ["teacher", "practice"],
        create: ({ chatId }) => [
          {
            name: "python_kernel",
            label: "Python lab kernel",
            description:
              "Manage the learner's persistent per-session Python/IPython kernel and uv environment. Use action:'prep' with packages:['torch','tiktoken',...] at the start of a coding chapter (or if a package is missing) so uv installs/verifies packages automatically without bothering the learner. Use action:'exec' with code to pre-load chapter datasets (e.g. downloading/reading the-verdict.txt) or verify helper state; committed seeds persist across kernel restarts. Use action:'inspect' to view active globals or action:'reset' to clear.",
            parameters: {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: ["prep", "exec", "inspect", "reset"],
                  description: "Operation to perform on this session's Python kernel.",
                },
                packages: {
                  type: "array",
                  items: { type: "string" },
                  description: "Optional Python packages to ensure via uv (e.g. ['torch', 'tiktoken', 'numpy']).",
                },
                code: {
                  type: "string",
                  description: "Optional Python setup/seed code to run silently in the session kernel.",
                },
                title: {
                  type: "string",
                  description: "Short label for this setup step in the exported .ipynb Chapter Spine.",
                },
              },
              required: ["action"],
              additionalProperties: false,
            } as never,
            async execute(_toolCallId, rawInput, signal) {
              const input = (rawInput ?? {}) as {
                action: "prep" | "exec" | "inspect" | "reset";
                packages?: string[];
                code?: string;
                title?: string;
              };
              const res = await kernelManager.agentKernelAction({
                chatId,
                action: input.action,
                packages: input.packages,
                code: input.code,
                title: input.title,
                signal,
              });
              const summaryLines = [
                `Python ${res.pythonVersion} kernel (${res.status}) · workspace: ${res.workspaceDir}`,
                `Available packages: ${res.availablePackages.join(", ") || "(stdlib)"}`,
              ];
              if (res.newlyInstalled.length > 0) {
                summaryLines.push(`Installed via uv: ${res.newlyInstalled.join(", ")}`);
              }
              if (res.warnings.length > 0) {
                summaryLines.push(`Warnings: ${res.warnings.join("; ")}`);
              }
              if (res.stdout) summaryLines.push(`Stdout:\n${res.stdout.slice(0, 2000)}`);
              if (res.outRepr) summaryLines.push(`Result: ${res.outRepr.slice(0, 1000)}`);
              if (res.error) summaryLines.push(`Error:\n${res.error.slice(0, 1500)}`);
              if (res.globals.length > 0) {
                summaryLines.push(
                  `Active globals (${res.globals.length}): ${res.globals
                    .slice(0, 12)
                    .map((g) => `${g.name}:${g.type}${g.shapeOrLen ? `[${g.shapeOrLen}]` : ""}`)
                    .join(", ")}`,
                );
              }
              return {
                content: [{ type: "text" as const, text: summaryLines.join("\n") }],
                details: res,
              };
            },
          },
        ],
      }),
    );
  }

  return () => {
    for (const off of extraCleanups.reverse()) {
      try {
        off();
      } catch {
        // ignore
      }
    }
    kernelManager?.disposeAll();
    unregisterInstructions();
    unregisterPracticeInstructions();
    unregisterProblem();
    unregisterQuestion();
  };
}
