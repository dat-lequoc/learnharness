import type { PluginProblemTypeDefinition, PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import type { CodingTests } from "./test-result.ts";

export const QUESTION_TYPE_ID = "code";
export const PROBLEM_TYPE_ID = "code";

export type CodingPayload = {
  language: string;
  starterCode?: string;
  setupCode?: string;
  hints?: string[];
  bestPracticeNotes?: string;
  tests: CodingTests;
};

export type CodingQuestionPayload = CodingPayload & { modelSolution: string };

export function isPythonLanguage(language: string): boolean {
  const norm = (language || "").trim().toLowerCase();
  return norm === "python" || norm === "py" || norm === "python3" || norm === "ipython";
}

const executionInstructions =
  "On submission the exact learner code is written to answer.txt in a fresh working directory, and tests.code is sent unchanged to the standard input of tests.program with tests.args. Choose arguments that read a program from stdin, such as python3 with ['-'], node with ['-'], or a shell with ['-s']; use the test code to load answer.txt, create any small driver files, compile if needed, and actually check the answer. For Python / IPython Code Lab exercises, set language to 'python' and tests.program to 'ipython' with args ['-'] and write Python `assert` checks in tests.code against the session namespace (e.g. `assert len(vocab) == 1130`, `assert x.shape == (8, 4, 256)`). Use the `python_kernel` tool beforehand to prep any required packages via uv (`action: 'prep', packages: ['torch', 'tiktoken', ...]`) or prepare data files (`action: 'exec'`) silently without narrating kernel mechanics to the learner. Exit 0 only when the supplied tests pass; a nonzero exit means tests failed. Runtimes/compilers must already be installed; never install or download runtimes, compilers, or packages inside tests.code, or change machine configuration. Executables are resolved through the application's PATH or an explicit path. The run has a 30-second limit and captures at most 64 KiB each of stdout and stderr. Temporary files are removed afterward. Any language is permitted; highlighting depends on the bundled catalog. After submission, review the learner's exact code, separate thinking, on-policy run trajectory (runCount, self-repaired vs unresolved errors, inspected expressions, namespace summary), and recorded test outcome. Tests passed/failed are observations, not proof of correctness.";

export const instructions =
  "When a teaching prediction or understanding check calls for writing or editing code on a core algorithmic or ML concept worth actively practicing, you may use coding_question. Never waste a coding_question on incidental plumbing or syntax that does not need to be memorized (such as file loading, data cleaning, plotting glue, or throwaway regex splitters — prepare those ready via `python_kernel` `exec` or pre-fill them completely in `starterCode`). Write `question` as a concise, natural problem statement (2–5 plain sentences naming what to complete and giving a concrete small input -> expected output example — never use boilerplate labels like 'Recipe 1', 'Goal & Live Context', 'Milestones', or 'Corpus Invariants', never sprinkle section markers like '(§2.2)', and never tell the learner that variables 'persist in the live kernel'). Pre-fill all incidental complexity in `starterCode` — imports, file I/O, regex patterns, magic constants, and surrounding class/function boilerplate must already be written ready for the learner so they only fill in the 1–4 lines of core conceptual logic being learned. Specify the language, supply supportive starterCode (plus optional setupCode and progressive hints), and always supply tests:{program,args,code} and modelSolution. Write modelSolution as Markdown with the idiomatic reference code in a fenced code block and a brief explanation; author it with the question, not after seeing the learner's answer (it is preserved with the question and not executed or automatically checked). On a failed submission, use the learner’s notes, errors and attempts to choose a debugging question, hint or brief explanation. Stay on the same exercise and wait for a retry. Provide the solution only on explicit request. After passing, inspect the learner's actual submitted code and only point out a best-practice optimization if their specific implementation used a suboptimal pattern. " +
  executionInstructions;

export const practiceInstructions =
  "When a practice problem calls for writing or editing code, use coding_problem. Supply the host's statement, mode, optional target, and committed modelSolution, plus payload:{language,starterCode?,setupCode?,hints?,tests:{program,args,code}}. Write modelSolution as Markdown with fenced solution code and an optional explanation; commit it when posing, not after seeing learner submissions. Never execute the model solution. " +
  executionInstructions +
  " A practice problem accepts repeated submissions. Test results are per-submission observations, not the final assessment and not an automatic conclusion. Review the code, separate thinking and test observations, and allow revisions. Only the existing conclude tool records your final assessment and closes the problem; the host then reveals the original committed modelSolution. Do not reveal it before conclusion.";

const optionalPuzzleProperties = {
  setupCode: {
    type: "string",
    description:
      "Optional silent Python setup code executed once in the persistent session kernel before the learner runs this puzzle (e.g. loading helper variables or fixtures).",
  },
  hints: {
    type: "array",
    items: { type: "string" },
    description:
      "Optional progressive, spoiler-free hints the learner can reveal one by one while working on the puzzle.",
  },
} as const;

export const definition = {
  id: QUESTION_TYPE_ID,
  label: "Coding question",
  contractVersion: 1,
  showThinking: true,
  questionSchema: {
    type: "object",
    properties: {
      language: {
        type: "string",
        pattern: "\\S",
        description:
          "Language name or alias, such as python, javascript, typescript, c, cpp, or sql. Using 'python' enables the interactive stateful IPython Workbench.",
      },
      starterCode: {
        type: "string",
        description: "Optional starter/boilerplate code for the learner to edit.",
      },
      ...optionalPuzzleProperties,
      modelSolution: {
        type: "string",
        pattern: "\\S",
        description:
          "Required idiomatic model solution, authored with the question. Markdown with fenced solution code (e.g. ```python ... ```) demonstrating best practices, plus optional explanation. Available for optional review after the exercise closes. Never reveal it automatically on a failed attempt.",
      },
      tests: {
        type: "object",
        description:
          "Required test recipe. For stateful Python / IPython puzzles, set program to 'ipython', args to ['-'], and code to Python assertions checked against the live session namespace. For standalone batch tests, supply an installed executable (e.g. node, python3) reading from stdin against answer.txt.",
        properties: {
          program: {
            type: "string",
            pattern: "\\S",
            description:
              "Use 'ipython' for stateful Python session checks, or an installed executable name/path on PATH.",
          },
          args: {
            type: "array",
            items: { type: "string" },
            description: "Literal argument vector (use ['-'] for stdin/ipython).",
          },
          code: {
            type: "string",
            pattern: "\\S",
            description:
              "Verification code. When program is 'ipython', runs in an isolated clone of the live session namespace (asserting variables, classes, shapes, or outputs). Otherwise reads answer.txt from working directory and exits 0 on pass.",
          },
        },
        required: ["program", "args", "code"],
        additionalProperties: false,
      },
    },
    required: ["language", "tests", "modelSolution"],
    additionalProperties: false,
  },
  answerSchema: { type: "string", pattern: "\\S" },
  teach: {
    toolName: "coding_question",
    description:
      "Pose a self-contained interactive coding recipe or question (specifying goal & live context, ordered milestones/signatures, and a concrete toy input -> expected output spec). For Python / Code Lab chapters, set language:'python' and tests:{program:'ipython',args:['-'],code:'assert ...'} so the learner gets an inline stateful IPython workbench to freely Run, Rerun, inspect tensors/variables, and Submit, with run history for coaching. Failed attempts keep the exercise open. Guide the learner through one issue at a time. Comparison is optional after completion.",
  },
} satisfies PluginQuestionTypeDefinition;

export const problemDefinition = {
  id: PROBLEM_TYPE_ID,
  label: "Coding problem",
  contractVersion: 1,
  tool: {
    toolName: "coding_problem",
    description:
      "Pose a coding practice problem with required tests:{program,args,code}, language, and optional starterCode/setupCode/hints in payload. Commit the Markdown modelSolution in the host's common field. For Python problems, program:'ipython' enables the stateful IPython workbench.",
  },
  problemSchema: {
    type: "object",
    properties: {
      language: definition.questionSchema.properties.language,
      starterCode: definition.questionSchema.properties.starterCode,
      ...optionalPuzzleProperties,
      tests: definition.questionSchema.properties.tests,
    },
    required: ["language", "tests"],
    additionalProperties: false,
  },
  submissionSchema: definition.answerSchema,
} satisfies PluginProblemTypeDefinition;

/** Narrow the public plain-schema payload without relying on a TypeBox-only static brand. */
export function readTests(payload: unknown): CodingTests {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Coding question payload is unavailable.");
  }
  const tests = (payload as Record<string, unknown>).tests;
  if (tests === null || typeof tests !== "object" || Array.isArray(tests)) {
    throw new Error("Coding question test recipe is unavailable.");
  }
  const recipe = tests as Record<string, unknown>;
  if (
    typeof recipe.program !== "string" ||
    !/\S/.test(recipe.program) ||
    !Array.isArray(recipe.args) ||
    !recipe.args.every((arg) => typeof arg === "string") ||
    typeof recipe.code !== "string" ||
    !/\S/.test(recipe.code)
  ) {
    throw new Error("Coding question test recipe is invalid.");
  }
  return { program: recipe.program, args: recipe.args, code: recipe.code };
}

/** Readiness is not correctness, and must never trim the actual answer. */
export function isReady(code: string): boolean {
  return /\S/.test(code);
}

export function normalizeLineEndings(code: string): string {
  return code.replace(/\r\n?/g, "\n");
}
