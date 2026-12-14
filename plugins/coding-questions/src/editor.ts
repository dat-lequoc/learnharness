import { Compartment, EditorState, Prec, RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, type DecorationSet, drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { standardKeymap, history, historyKeymap, undo, redo, indentMore, insertNewlineAndIndent } from "@codemirror/commands";
import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
  completeAnyWord,
  completionKeymap,
  completionStatus,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { bracketMatching, indentUnit, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import type { PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginQuestionEditorProps, PluginProblemEditorHandle, PluginProblemEditorProps } from "learnharness-plugin-api";
import { isReady, normalizeLineEndings, type CodingPayload, type CodingQuestionPayload } from "./contract.ts";
import { supportsSyntaxDiagnostics, syntaxDiagnosticsExtension } from "./diagnostics.ts";

export function findLanguage(name: string): LanguageDescription | null {
  return LanguageDescription.matchLanguageName(languages, name.trim(), false);
}

export function acceptEditorCompletion(view: EditorView): boolean {
  if (completionStatus(view.state) !== "active") return false;
  return acceptCompletion(view);
}

export function closeEditorCompletion(view: EditorView): boolean {
  if (completionStatus(view.state) === null) return false;
  return closeCompletion(view);
}

const PYTHON_STATIC_COMPLETIONS: readonly Completion[] = [
  // Keywords & dunders
  ...[
    "def", "class", "return", "yield", "lambda", "assert", "import", "from",
    "for", "while", "if", "elif", "else", "try", "except", "finally", "raise",
    "with", "as", "in", "not", "and", "or", "pass", "break", "continue",
    "None", "True", "False", "self", "__init__", "__len__", "__getitem__", "__call__",
  ].map((label): Completion => ({ label, type: "keyword" })),
  // Built-ins
  ...[
    "len", "range", "enumerate", "zip", "sorted", "reversed", "set", "dict",
    "list", "tuple", "str", "int", "float", "bool", "isinstance", "issubclass",
    "print", "sum", "min", "max", "abs", "round", "map", "filter", "any", "all",
    "super", "getattr", "setattr", "hasattr", "open",
  ].map((label): Completion => ({ label, type: "function", detail: "builtin" })),
  // Common PyTorch / NumPy tensor attributes & constructors
  ...[
    "torch", "tensor", "zeros", "ones", "arange", "linspace", "randn", "cat", "stack",
    "matmul", "softmax", " tril", "triu", "Module", "Linear", "Embedding", "LayerNorm",
    "DataLoader", "Dataset", "shape", "dtype", "device", "view", "reshape", "transpose",
    "permute", "unsqueeze", "squeeze", "item", "tolist", "detach", "numpy",
  ].map((label): Completion => ({ label: label.trim(), type: "method", detail: "ml" })),
];

function buildIdeCompletionSource(
  language: string,
  dynamicCompletions?: () => Completion[],
) {
  const isPy = /^(python|py|python3|ipython)$/i.test(language.trim());
  return (context: CompletionContext): CompletionResult | null => {
    const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*/);
    if (!word) return null;
    if (word.from === word.to && !context.explicit) return null;
    if (word.to - word.from < 2 && !context.explicit) return null;

    const seen = new Set<string>();
    const options: Completion[] = [];
    const add = (c: Completion) => {
      if (!c.label || seen.has(c.label) || c.label === word.text) return;
      seen.add(c.label);
      options.push(c);
    };

    if (dynamicCompletions) {
      for (const item of dynamicCompletions()) add(item);
    }
    const anyWord = completeAnyWord(context);
    if (anyWord && "options" in anyWord && Array.isArray(anyWord.options)) {
      for (const item of anyWord.options) add(item);
    }
    if (isPy) {
      for (const item of PYTHON_STATIC_COMPLETIONS) add(item);
    }

    if (options.length === 0) return null;
    return {
      from: word.from,
      options,
      validFor: /^[A-Za-z0-9_]*$/,
    };
  };
}

type DiffSpec = { lines: readonly number[]; kind: "learner" | "reference" };
const setDiffEffect = StateEffect.define<DiffSpec>();

const diffField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setDiffEffect)) {
        const builder = new RangeSetBuilder<Decoration>();
        const sorted = [...new Set(e.value.lines)]
          .filter((n) => n >= 1 && n <= tr.state.doc.lines)
          .sort((a, b) => a - b);
        const cls = `lh-ipy-diff-line lh-ipy-diff-line--${e.value.kind}`;
        for (const lineNo of sorted) {
          const line = tr.state.doc.line(lineNo);
          builder.add(
            line.from,
            line.from,
            Decoration.line({
              attributes: { class: cls, "data-diff-line": e.value.kind },
            }),
          );
        }
        next = builder.finish();
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

function codeFromAnswer(answer: PluginQuestionAnswerState): string {
  if (answer.status === "empty") return "";
  if (typeof answer.value !== "string") throw new Error("Coding answers must be strings.");
  return normalizeLineEndings(answer.value);
}

export interface CodeViewOptions {
  dynamicCompletions?: () => Completion[];
  extraExtensions?: Extension[];
}

/** Every editor is owned by one host mount; no global editor or plugin draft store. */
export function createCodeView(
  container: HTMLElement,
  language: string,
  code: string,
  active: boolean,
  onChange?: (code: string) => void,
  headerRightSlot?: (header: HTMLElement) => void,
  options?: CodeViewOptions,
) {
  const document = container.ownerDocument;
  const frame = document.createElement("div");
  frame.className = "lh-coding-question";
  const header = document.createElement("div");
  header.className = "lh-coding-question__header";
  const label = document.createElement("span");
  label.textContent = language;
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  header.append(label, status);
  headerRightSlot?.(header);
  frame.append(header);
  container.append(frame);

  let disposed = false;
  let applyingControlledUpdate = false;
  const editable = new Compartment();
  const languageSupport = new Compartment();
  const reservedKeys = new Set(["Tab", "Shift-Tab", "Enter", "Shift-Enter", "Mod-Enter", "Escape", "Mod-d", "Ctrl-d", "Alt-Shift-d"]);
  const editingAssists: Extension[] = onChange
    ? [
        closeBrackets(),
        autocompletion({
          override: [buildIdeCompletionSource(language, options?.dynamicCompletions)],
          activateOnTyping: true,
          icons: false,
          maxRenderedOptions: 12,
        }),
      ]
    : [];
  const keyBindings = [
    ...(onChange ? closeBracketsKeymap : []),
    ...(onChange ? completionKeymap : []),
    ...standardKeymap,
    ...historyKeymap,
  ].filter(
    (binding) =>
      ![binding.key, binding.mac, binding.win, binding.linux].some(
        (key) => key !== undefined && reservedKeys.has(key),
      ),
  );
  const view = new EditorView({
    parent: frame,
    state: EditorState.create({
      doc: normalizeLineEndings(code),
      extensions: [
        lineNumbers(),
        EditorView.lineWrapping,
        history(),
        drawSelection(),
        bracketMatching(),
        diffField,
        EditorState.tabSize.of(4),
        indentUnit.of("    "),
        syntaxHighlighting(oneDarkHighlightStyle),
        EditorView.contentAttributes.of({ "aria-label": onChange ? "Code answer" : "Submitted code" }),
        editable.of([EditorState.readOnly.of(!active), EditorView.editable.of(active)]),
        languageSupport.of([]),
        ...editingAssists,
        ...(options?.extraExtensions ?? []),
        Prec.highest(
          EditorView.domEventHandlers({
            keydown(event, targetView) {
              if (onChange && (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && (event.key === "z" || event.key === "Z")) {
                event.preventDefault();
                return redo(targetView);
              }
              return false;
            },
          }),
        ),
        keymap.of(keyBindings),
        EditorView.updateListener.of(update => {
          if (update.docChanged && !disposed && !applyingControlledUpdate && onChange) onChange(update.state.doc.toString());
        }),
      ],
    }),
  });

  const languageDescription = findLanguage(language);
  if (!languageDescription) status.textContent = "Plain text";
  else {
    status.textContent = "Loading highlighting…";
    void languageDescription.load().then(support => {
      if (disposed) return;
      // Catalog support may include tag insertion, completion keymaps or other
      // editing helpers. Install only its language/parser, never those extras.
      view.dispatch({ effects: languageSupport.reconfigure([
        support.language,
        ...(onChange ? [EditorState.languageData.of(() => [{ closeBrackets: { brackets: ["(", "[", "{", "'", '"', "'''", '"""'] } }])] : []),
        ...(onChange && supportsSyntaxDiagnostics(languageDescription.name) ? [syntaxDiagnosticsExtension()] : []),
      ]) });
      status.textContent = "";
    }).catch(() => {
      if (!disposed) status.textContent = "Plain text";
    });
  }

  return {
    view,
    setDiffLines(lines: readonly number[], kind: "learner" | "reference") {
      if (disposed) return;
      view.dispatch({ effects: setDiffEffect.of({ lines, kind }) });
    },
    update(code: string, nextActive: boolean) {
      if (disposed) return;
      const nextCode = normalizeLineEndings(code);
      const codeChanged = view.state.doc.toString() !== nextCode;
      const activeChanged = active !== nextActive;
      if (!codeChanged && !activeChanged) return;
      applyingControlledUpdate = true;
      try {
        view.dispatch({
          ...(codeChanged ? { changes: { from: 0, to: view.state.doc.length, insert: nextCode } } : {}),
          ...(activeChanged ? { effects: editable.reconfigure([EditorState.readOnly.of(!nextActive), EditorView.editable.of(nextActive)]) } : {}),
        });
        active = nextActive;
      } finally { applyingControlledUpdate = false; }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      view.destroy();
      frame.remove();
    },
  };
}

type CodeEditorProps = Pick<PluginQuestionEditorProps, "answer" | "active" | "signal" | "onChange"> & {
  readonly input: { payload: Pick<CodingPayload, "language" | "starterCode"> };
};

function mountCodeEditor(container: HTMLElement, props: CodeEditorProps): PluginQuestionEditorHandle {
  let disposed = false;
  let active = props.active;
  const initialCode = props.answer.status === "empty" ? normalizeLineEndings(props.input.payload.starterCode ?? "") : codeFromAnswer(props.answer);
  const publish = (code: string) => {
    if (!disposed && !props.signal.aborted) props.onChange({ status: isReady(code) ? "ready" : "unready", value: code });
  };
  const editor = createCodeView(container, props.input.payload.language, initialCode, active, code => {
    if (active) publish(code);
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    editor.dispose();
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
      editor.update(codeFromAnswer(next.answer), active);
    },
    focus() { if (!disposed && active) editor.view.focus(); },
    handleKeyDown(key) {
      if (disposed || !active || props.signal.aborted) return "pass";
      if (key === "Tab") {
        if (acceptEditorCompletion(editor.view)) return "handled";
        indentMore(editor.view);
        return "handled";
      }
      if (key === "Enter") {
        if (acceptEditorCompletion(editor.view)) return "handled";
        insertNewlineAndIndent(editor.view);
        return "handled";
      }
      if (key === "Shift+Enter") { insertNewlineAndIndent(editor.view); return "handled"; }
      if (key === "Escape") {
        closeEditorCompletion(editor.view);
        return "pass";
      }
      return "pass";
    },
    dispose,
  };
}

export function mountAnswerEditor(container: HTMLElement, props: PluginQuestionEditorProps<CodingQuestionPayload>): PluginQuestionEditorHandle {
  return mountCodeEditor(container, props);
}

/** Adapt only the public controlled-state vocabulary; no fabricated question identity. */
export function mountSubmissionEditor(container: HTMLElement, props: PluginProblemEditorProps<CodingPayload>): PluginProblemEditorHandle {
  const handle = mountCodeEditor(container, {
    input: props.input, signal: props.signal, active: props.active,
    answer: props.submission, onChange: props.onChange,
  });
  return {
    ...handle,
    update(next) { handle.update({ answer: next.submission, active: next.active }); },
  };
}

export function mountAnswered(container: HTMLElement, props: {
  readonly input: { payload: Pick<CodingPayload, "language"> };
  readonly signal: AbortSignal;
  readonly answer: string;
}): () => void {
  const editor = createCodeView(container, props.input.payload.language, props.answer, false);
  const dispose = () => {
    props.signal.removeEventListener("abort", dispose);
    editor.dispose();
  };
  if (props.signal.aborted) dispose();
  else props.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
