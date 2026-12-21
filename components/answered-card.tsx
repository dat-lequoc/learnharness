"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { ConfidenceReadout } from "@/components/confidence-rail";
import { AnsweredOptionRow, ANSWERED_OPTION_LIST } from "@/components/question-option-presentation";
import { QuestionPreview } from "@/components/question-preview";
import { StatusBadge } from "@/components/ui/status-badge";
import { SubmittedImages } from "./submitted-images";
import { LearnerAnswer, ThinkingBlock } from "@/components/thinking-block";
import { DismissedNativeQuestionCard } from "@/components/dismissed-question-card";
import { QUESTION_NEUTRAL_STATUS_COLOR, QUESTION_TRANSCRIPT_CARD, QuestionDisclosure, QuestionTranscriptPrompt } from "@/components/question-transcript-presentation";
import { PathText } from "@/components/file-path-chip";
import { ToolContentResponse } from "@/components/ai-elements/message";
import type { QuestionAnswerData } from "@/src/core";
import { answeredOptionLetters, answerForPresentation, parseAskInput, parseQuizInput } from "@/src/core";
import { useAppearance } from "@/components/settings/appearance";
import { questionCardLabel, questionCardStandIn } from "@/components/question-dock";
import {
	ANSWER_COLUMN_INSET_CSS,
	COLUMN_GAP_CSS,
	layoutFontKey,
	questionCardGeometry,
	rootRem,
} from "@/components/question-layout";
import { useQuestionLayout, type QuestionLayoutRequest } from "@/components/use-question-layout";

/** The nearest scrolling ancestor (the transcript), for "near the screen". */
function scrollParent(el: HTMLElement): HTMLElement | null {
	for (let p = el.parentElement; p; p = p.parentElement) {
		if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p;
	}
	return null;
}

type AnsweredCardProps = { answer: QuestionAnswerData; input?: unknown; toolCallId?: string; toolName?: string; autoFold?: boolean };

export function AnsweredCard(props: AnsweredCardProps) {
	return props.answer.dismissed ? <DismissedNativeQuestionCard {...props} /> : <AnsweredQuestion {...props} />;
}

/**
 * Static rendering of an answered question (tool part in `output-available`).
 *
 * Quiz answers are GRADED: ✓/✗ marks, the correct answers, and the
 * explanation. Ask answers are NOT graded — a plain record of what was said.
 * (The v1 bug this pins: ask answers must never get quiz grading UI.)
 * Explain answers are graded by the MODEL in its next reply, not by the
 * client — the card keeps the learner's answer visible and tucks the
 * committed answer (including its reasoning) behind Answer, with no verdict.
 */
function AnsweredQuestion({
	answer: savedAnswer,
	input,
	toolCallId,
	autoFold,
}: AnsweredCardProps) {
	const answer = answerForPresentation(savedAnswer, input);
	const optionLetters = answeredOptionLetters(savedAnswer, input);
	const [folded, setFolded] = useState(() => Boolean(autoFold));
	const prevAutoFoldRef = useRef(autoFold);
	useEffect(() => {
		if (prevAutoFoldRef.current !== autoFold) {
			prevAutoFoldRef.current = autoFold;
			setFolded(Boolean(autoFold));
		}
	}, [autoFold]);

	// ADAPT QUESTION LAYOUT on the record (owner, session-appearance-layout):
	// an answered question gets two columns exactly when its question card
	// did — the same solver, measured on a stand-in of the question card
	// (questionCardStandIn) built from this card's own rendered markdown,
	// at the same reference width. The card stays full transcript width:
	// the answer column keeps the question card's width, the question takes
	// the rest. Measured once, the first time the card nears the screen.
	const { appearance } = useAppearance();
	const cardRef = useRef<HTMLDivElement>(null);
	const questionColRef = useRef<HTMLDivElement>(null);
	const questionTextRef = useRef<HTMLDivElement>(null);
	const detailsRef = useRef<HTMLDivElement>(null);
	const optionsRef = useRef<HTMLDivElement>(null);
	const adaptable = appearance.adaptiveQuestions && !!toolCallId
		&& (answer.kind === "quiz" || answer.kind === "ask") && (answer.options?.length ?? 0) > 0;
	const [near, setNear] = useState(false);
	const [cardInner, setCardInner] = useState(0);
	const [rem, setRem] = useState(16);
	useEffect(() => {
		const card = cardRef.current;
		if (!adaptable || folded || near || !card) return;
		const io = new IntersectionObserver((entries) => {
			if (entries.some((e) => e.isIntersecting)) setNear(true);
		}, { root: scrollParent(card), rootMargin: "100% 0px" });
		io.observe(card);
		return () => io.disconnect();
	}, [adaptable, folded, near]);
	useEffect(() => {
		const card = cardRef.current;
		if (!adaptable || folded || !near || !card) return;
		// The card's inner width (its padding included, borders not) is the
		// question card's budget in the dock: the same transcript width.
		const measure = () => {
			setCardInner(card.clientWidth);
			setRem(rootRem(card.ownerDocument));
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(card);
		return () => ro.disconnect();
	}, [adaptable, folded, near]);
	const fontKey = layoutFontKey(appearance);
	const geometry = questionCardGeometry(rem);
	const request: QuestionLayoutRequest | null = adaptable && !folded && near && cardInner > 0
		? { available: cardInner, base: geometry.base, floor: geometry.floor, key: fontKey }
		: null;
	const multiSelect = (answer.kind === "quiz" ? parseQuizInput(input)?.multiSelect : parseAskInput(input)?.multiSelect) ?? false;
	const label = questionCardLabel(answer.tool, answer.kind, answer.questionType);
	const layout = useQuestionLayout({
		cacheId: `answered|${toolCallId ?? ""}`,
		request,
		identity: toolCallId,
		live: () => {
			const card = cardRef.current;
			const question = questionColRef.current;
			const text = questionTextRef.current;
			if (!card || !question || !text) return null;
			return { root: card, question, options: optionsRef.current, observe: [text, detailsRef.current, optionsRef.current] };
		},
		parts: (live) => {
			const labels = [...(live.options?.querySelectorAll<HTMLElement>("[data-answered-option-label]") ?? [])];
			const standIn = questionCardStandIn(live.root.ownerDocument, {
				label,
				kind: answer.kind === "quiz" ? "quiz" : "ask",
				multiSelect,
				question: questionTextRef.current!,
				context: detailsRef.current,
				options: labels,
				optionLetters: answer.options?.map(({ index }) => optionLetters.get(index)),
			});
			return { root: live.root, ...standIn, media: { question: live.question, options: live.options } };
		},
	});
	const columns = layout?.kind === "columns" ? layout : null;
	const columnStyle: CSSProperties | undefined = columns
		? { gridTemplateColumns: `minmax(0, 1fr) calc(${columns.answer}px - ${ANSWER_COLUMN_INSET_CSS})`, columnGap: COLUMN_GAP_CSS }
		: undefined;

	const isQuiz = answer.kind === "quiz";
	const isExplain = answer.kind === "explain";

	if (folded) {
		return (
			<button
				type="button"
				onClick={() => setFolded(false)}
				aria-expanded={false}
				data-testid="answered-card"
				data-folded="true"
				className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-border/70 bg-card/65 px-3.5 py-2.5 text-left text-sm text-card-foreground transition-colors hover:border-border hover:bg-accent/40 max-sm:px-3 max-sm:py-2"
			>
				<span className="flex shrink-0 items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					<span>{label}</span>
					{answer.dismissed ? (
						<StatusBadge text="skipped" />
					) : isQuiz ? (
						answer.dontKnow ? (
							<StatusBadge text="didn't know" />
						) : answer.correct ? (
							<StatusBadge text="correct" color="var(--lh-success)" />
						) : (
							<StatusBadge text="incorrect" color="var(--lh-error)" />
						)
					) : null}
				</span>
				<span className="min-w-0 flex-1 text-muted-foreground">
					<QuestionPreview>{answer.questionText}</QuestionPreview>
				</span>
				<ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
			</button>
		);
	}

	if (answer.dismissed) {
		return (
			<div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
				<span className="font-medium">{answer.questionText}</span> — skipped
			</div>
		);
	}

	const selectedIdx = new Set(answer.answers.map((a) => a.index));
	const correctIdx = new Set(answer.correctIndices ?? []);
	// The question's own context rides the ORIGINAL CALL, not the answer
	// snapshot (owner, 2026-10-12): the details line — and, for ask
	// questions, option descriptions — re-render from the persisted
	// arguments, so every existing transcript shows them too. The lean
	// snapshot (what the model sees, compactAnswerForModel) is untouched;
	// any parse failure or absent input renders exactly the older card.
	const askInput = answer.kind === "ask" ? parseAskInput(input) : undefined;
	const parsedDetails = askInput?.details ?? (answer.kind === "quiz" ? parseQuizInput(input)?.details : undefined);
	const descByIndex = new Map((askInput?.options ?? []).map((o, i) => [i + 1, o.description]));
	const freeForm = !isQuiz && !askInput?.options?.length && !answer.options?.length && !answer.other;

	return (
		// The card's own padding is the bottom rhythm when the in-card
		// answer thinking row is its last child (owner, 2026-10-07).
		<div
			ref={cardRef}
			className="rounded-xl border bg-card p-4 text-card-foreground max-sm:p-3 [&>*:last-child]:mb-0"
			data-testid="answered-card"
			data-question-layout={columns ? "columns" : "stacked"}
		>
			{/* Two columns (Adapt question layout): question left; options,
			    confidence and the answer right, centered; everything else full
			    width below. Stacked, the wrappers are display: contents — the
			    card is exactly the stacked one. */}
			<div className={columns ? "grid" : "contents"} style={columnStyle}>
			<div ref={questionColRef} className={columns ? "min-w-0 [&>*:last-child]:mb-0" : "contents"}>
			<div className="mb-1 flex items-center justify-between gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				<span className="flex items-center gap-2">
					{/* The tool's OWN name first (owner 2026-10-09): probe-phase
				    cards label Probe/Recall — the phase boundary visible in the
				    transcript. No `tool` on old records: kind labels as before. */}
					{label}
					{isQuiz &&
						(answer.dontKnow ? (
							<StatusBadge text="didn't know" />
						) : answer.correct ? (
							<StatusBadge text="correct" color="var(--lh-success)" />
						) : (
							<StatusBadge text="incorrect" color="var(--lh-error)" />
						))}
				</span>
				{autoFold !== undefined && (
					<button
						type="button"
						data-testid="answered-card-fold"
						aria-label="Fold question"
						onClick={() => setFolded(true)}
						className="-my-0.5 inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium normal-case tracking-normal text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						Fold <ChevronUpIcon aria-hidden className="size-3" />
					</button>
				)}
			</div>
			<QuestionTranscriptPrompt question={answer.questionText} details={parsedDetails} questionRef={questionTextRef} detailsRef={detailsRef} />
			</div>
			<div className={columns ? "flex min-w-0 flex-col justify-center" : "contents"}>

			{((answer.options?.length ?? 0) > 0 || answer.other) && (
				<div ref={optionsRef} className={ANSWERED_OPTION_LIST}>
					{answer.options?.map((opt) => {
						const sel = selectedIdx.has(opt.index);
						const key = isQuiz && correctIdx.has(opt.index);
						const letter = optionLetters.get(opt.index);
						return (
							<AnsweredOptionRow key={opt.index} selected={sel} correct={isQuiz ? key : undefined} letter={letter}>
								<ToolContentResponse>{opt.label}</ToolContentResponse>
								{descByIndex.get(opt.index) && (
									// Ask-option subtext (owner, 2026-10-12): same markdown path
									// as the pending dock — LaTeX included. Quiz options carry
									// none (owner ruling 2026-09-26); the map stays empty for them.
									<ToolContentResponse className="lh-prose block text-xs text-muted-foreground">
										{descByIndex.get(opt.index)}
									</ToolContentResponse>
								)}
							</AnsweredOptionRow>
						);
					})}
					{/* The learner's own typed option is an OPTION — same container,
					    same selected styling as its siblings, not a loose quote
					    floating outside the list. Quotes keep the learner's words. */}
					{answer.other && (
						<div
							data-testid="answered-other"
							className="flex items-center gap-2 rounded-lg border border-primary bg-accent px-3 py-1.5"
						>
							<span>“<PathText text={answer.other} />”</span>
						</div>
					)}
				</div>
			)}

			{freeForm ? <LearnerAnswer text={answer.text} images={answer.images?.answer} /> : <>
				{answer.text && <div className="lh-prose mt-2 whitespace-pre-wrap">“<PathText text={answer.text} />”</div>}
				<SubmittedImages images={answer.images?.answer} />
			</>}

			{/* The confidence record (owner round 6): the slider's rail, disc
			    removed — the missing handle itself says "this is a record, not a
			    control". Same paint, same ticks, same ramp, same % read-out as the
			    live dock. Quiz answers only, and only when a confidence exists:
			    "I don't know" sent none (its slider was grayed out), explain and
			    ask never had one, and records from before the feature carry no
			    field — nothing to show, nothing rendered. */}
			{isQuiz && answer.confidence != null && (
				<ConfidenceReadout value={answer.confidence} className="mt-3" data-testid="answered-confidence" />
			)}
			{answer.dontKnow && isQuiz && (
				<div className="mt-2 text-sm text-muted-foreground">Answered “I don't know”.</div>
			)}
			</div>
			</div>

			{((answer.thinking ?? answer.note) || answer.images?.thinking?.length) && (
				/* The SAME unified row (owner round, 2026-10-05): the quiz answer's
				    thinking is the identical collapsible ThinkingBlock — one
				    geometry, but NO band on the card (owner round five, 2026-10-07:
				    the accent lift read too light); rail only, heights identical. */
				<ThinkingBlock
					testId="your-thinking"
					label="YOUR THINKING"
					text={answer.thinking ?? answer.note ?? ""}
					images={answer.images?.thinking}
					inCard
				/>
			)}

			{isQuiz && answer.explanation && <QuestionDisclosure label="Why" text={answer.explanation} />}
			{isExplain && typeof answer.committed === "string" && answer.committed.trim()
				&& <QuestionDisclosure label="Answer" text={answer.committed} />}
		</div>
	);
}
