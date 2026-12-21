import type { PluginFrontendContext, PluginProblemRenderer, PluginQuestionRenderer } from "learnharness-plugin-api";
import { QUESTION_TYPE_ID, PROBLEM_TYPE_ID, type CodingPayload, type CodingQuestionPayload } from "./contract.ts";
import { mountAnswered, mountAnswerEditor, mountSubmissionEditor } from "./editor.ts";
import { mountTestResult, testResultBadge } from "./result-view.ts";
import { mountModelSolution } from "./solution-view.ts";
import { mountSavedQuestion } from "./question-view.ts";
import { readTestResult, type CodingTestResult } from "./test-result.ts";
import {
  canUseIpythonWorkbench,
  mountIpythonAnsweredComparison,
  mountIpythonSubmissionWorkbench,
  mountIpythonWorkbench,
} from "./workbench.ts";

type RecordedOutcome = { result: unknown } | { error: string };
function recordedTestResult(outcome: RecordedOutcome): CodingTestResult {
  const result = "result" in outcome ? readTestResult(outcome.result) : null;
  return result ?? {
    status: "error", exitCode: null, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false,
    message: "error" in outcome ? outcome.error : "Saved test result is unavailable.",
  };
}
const formatTestBadge = (outcome: Readonly<RecordedOutcome>) => testResultBadge(recordedTestResult(outcome));
function mountRecordedTests(container: HTMLElement, ctx: PluginFrontendContext, outcome: RecordedOutcome, { signal, headerContainer, footerContainer }: { signal: AbortSignal; headerContainer?: HTMLElement; footerContainer?: HTMLElement }): () => void {
  // Old hosts pass the header or neither slot. Only an accepted host badge
  // suppresses the header while retaining the footer on these cards.
  const legacyBadge = headerContainer || !footerContainer ? { headerContainer } : undefined;
  return mountTestResult(footerContainer ?? container, ctx.ui, recordedTestResult(outcome), signal, legacyBadge);
}

export function activate(ctx: PluginFrontendContext): () => void {
  const unregisterQuestion = ctx.registerQuestionRenderer({
    id: QUESTION_TYPE_ID,
    formatGradingBadge: formatTestBadge,
    supportedContractVersions: [1],
    mountAnswerEditor(container, props) {
      if (canUseIpythonWorkbench(ctx, props.input.payload.language)) {
        return mountIpythonWorkbench(container, ctx, {
          chatId: props.chatId,
          targetId: props.questionId,
          payload: props.input.payload,
          modelSolution: props.input.payload.modelSolution,
          answer: props.answer,
          active: props.active,
          signal: props.signal,
          onChange: props.onChange,
        });
      }
      return mountAnswerEditor(container, props);
    },
    mountAnswered(container, props) {
      if (props.signal.aborted) return;
      let questionCleanup: (() => void) | undefined;
      let codeCleanup: (() => void) | undefined;
      let resultCleanup: (() => void) | undefined;
      let solutionCleanup: (() => void) | undefined;
      const dispose = () => {
        try {
          questionCleanup?.();
        } finally {
          try {
            codeCleanup?.();
          } finally {
            try {
              resultCleanup?.();
            } finally {
              solutionCleanup?.();
            }
          }
        }
      };
      try {
        questionCleanup = mountSavedQuestion(container, ctx.ui, props.input.question, props.signal);
        if (props.signal.aborted) return dispose;
        if (canUseIpythonWorkbench(ctx, props.input.payload.language)) {
          codeCleanup = mountIpythonAnsweredComparison(container, ctx, {
            chatId: props.chatId,
            questionId: props.questionId,
            questionTitle: props.input.question.slice(0, 96),
            payload: props.input.payload,
            answer: props.answer,
            signal: props.signal,
          });
        } else {
          codeCleanup = mountAnswered(container, props);
        }
        if (props.grading !== undefined) {
          resultCleanup = mountRecordedTests(container, ctx, props.grading, props);
        }
        solutionCleanup = mountModelSolution(
          props.footerContainer ?? container,
          ctx.ui,
          props.input.payload.modelSolution,
          props.signal,
        );
        return dispose;
      } catch (error) {
        dispose();
        throw error;
      }
    },
  } satisfies PluginQuestionRenderer<CodingQuestionPayload, string>);

  const unregisterProblem = ctx.registerProblemRenderer({
    id: PROBLEM_TYPE_ID,
    formatProcessingBadge: formatTestBadge,
    supportedContractVersions: [1],
    mountSubmissionEditor(container, props) {
      if (canUseIpythonWorkbench(ctx, props.input.payload.language)) {
        return mountIpythonSubmissionWorkbench(container, ctx, props);
      }
      return mountSubmissionEditor(container, props);
    },
    mountSubmitted(container, props) {
      if (props.signal.aborted) return;
      let codeCleanup: (() => void) | undefined;
      let resultCleanup: (() => void) | undefined;
      const dispose = () => {
        try {
          codeCleanup?.();
        } finally {
          resultCleanup?.();
        }
      };
      try {
        codeCleanup = mountAnswered(container, {
          input: props.input,
          answer: props.submission,
          signal: props.signal,
        });
        if (props.processing !== undefined) {
          resultCleanup = mountRecordedTests(container, ctx, props.processing, props);
        }
        return dispose;
      } catch (error) {
        dispose();
        throw error;
      }
    },
  } satisfies PluginProblemRenderer<CodingPayload, string>);

  return () => {
    try {
      unregisterProblem();
    } finally {
      unregisterQuestion();
    }
  };
}
