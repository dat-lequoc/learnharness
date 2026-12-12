"use client";

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ArrowUpIcon } from "lucide-react";
import { finishDictation, isDictationActive, joinDictation, useActiveDictationCapture, useDictationTarget } from "@/components/dictation";
import { composingQuestionKey, pluginQuestionKeySuppressed } from "./plugin-question-keys";
import { PathInput } from "@/components/path-input";
import { cn } from "@/lib/utils";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";

/**
 * The reading-thinking field (owner design 2026-10-03, "two questions per
 * teaching unit"): a quiet textarea for thinking WHILE READING the
 * teaching prose — the same transfer channel the question dock's "Your
 * thinking" gives the answer, opened one phase earlier. It mounts while a
 * teach-phase check waits behind its reveal (the same cue that collapses
 * the check), rides the check answer as the SEPARATE `readingThinking`
 * channel (never conflated with the quiz thinking), and disappears with
 * the question.
 *
 * Direct steer (`onSteer`): learners can also submit their note directly
 * from this field (`Skip & send` or `⌘/Ctrl+Enter`) to skip the pending
 * check in one click and steer the tutor in a new direction without opening
 * the question and picking "I don't know".
 *
 * Dictation: while the check sits UNREVEALED this field is the primary
 * target (the dock releases its claim — dictated reading-thoughts land
 * here, not in the hidden quiz field); once the learner reveals the
 * check, the dock reclaims and this field is plain typing.
 */
export function ReadingThinkingField({
	value,
	revision,
	onChange,
	onEscape,
	onOpen,
	onSteer,
	steerDisabled = false,
	claim,
	inputRef,
	attachedBelow = false,
}: {
	value: string;
	revision: number;
	onChange: (v: string) => void;
	/** Esc in the field stops dictation (threaded from the page's hook). */
	onEscape?: () => void;
	/** The check waits CLOSED — Enter opens it (owner, keyboard round
	 *  2026-10-06). The caller finishes any live dictation FIRST (the
	 *  flush lands here — the field is the live claim), then reveals.
	 *  Absent = the check is open: Enter keeps the dumping convention. */
	onOpen?: () => void;
	/** Direct skip-and-steer callback: dismisses the pending question and
	 *  immediately submits the learner's typed message to the tutor. */
	onSteer?: (text: string) => void | Promise<void>;
	steerDisabled?: boolean;
	/** Primary dictation claim — true while the check is behind its reveal. */
	claim: boolean;
	inputRef?: RefObject<HTMLDivElement | null>;
	/** Visually merges into the bottom dock shell below on small phones (<640px)
	 *  so reading mode shows one compact unified card instead of two stacked boxes. */
	attachedBelow?: boolean;
}) {
	const controller = useOptionalInteractionLayers();
	const ownInputRef = useRef<HTMLDivElement>(null);
	const resolvedInputRef = inputRef ?? ownInputRef;
	const [draft, setDraft] = useState(value);
	// Appends may arrive back-to-back before React commits. Like Chat's
	// submit mirror, this ref includes every edit synchronously.
	const draftRef = useRef(value);
	useLayoutEffect(() => { draftRef.current = value; setDraft(value); }, [revision, value]);
	const applyDraft = useCallback((next: string) => {
		draftRef.current = next;
		setDraft(next);
		onChange(next);
	}, [onChange]);
	useDictationTarget(
		useCallback((text: string) => applyDraft(joinDictation(draftRef.current, text)), [applyDraft]),
		claim,
		{
			id: "reading-thinking",
			label: "Reading notes",
			elementRef: resolvedInputRef,
			focusEligible: true,
		},
	);
	const voiceCapture = useActiveDictationCapture("reading-thinking");
	const canSteer = draft.trim().length > 0;
	const triggerSteer = useCallback(() => {
		if (!onSteer || steerDisabled) return;
		const dispatch = () => {
			const text = draftRef.current.trim();
			if (!text) return;
			void onSteer(text);
		};
		if (!isDictationActive()) {
			dispatch();
			return;
		}
		void finishDictation().then(dispatch, () => {});
	}, [onSteer, steerDisabled]);
	return (
		<div
			data-testid="reading-thinking-field"
			className={cn(
				"group/rt pointer-events-auto mb-2 rounded-2xl border bg-card/60 px-3 py-2 transition-colors focus-within:border-primary/50",
				attachedBelow && "max-sm:mb-0 max-sm:rounded-b-none max-sm:border-b-0 max-sm:bg-card max-sm:px-3 max-sm:py-1.5",
			)}
		>
			<div
				className={cn(
					"flex items-center justify-between gap-2 pb-1",
					!canSteer && !voiceCapture.capturing && "max-sm:hidden max-sm:group-focus-within/rt:flex",
				)}
			>
				<div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					<span>Thinking while reading</span>
					{voiceCapture.capturing && (
						<span
							data-testid="reading-thinking-capturing"
							className="inline-flex items-center gap-1 rounded-full bg-destructive/15 px-1.5 py-0.5 text-[10px] font-medium normal-case tracking-normal text-destructive"
						>
							<span className="size-1.5 animate-pulse rounded-full bg-destructive" aria-hidden />
							Capturing voice
						</span>
					)}
				</div>
				{onSteer && (
					<button
						type="button"
						data-testid="reading-thinking-send"
						disabled={!canSteer || steerDisabled}
						title={
							canSteer
								? "Skip check and send message directly to tutor (⌘↵ / Ctrl+↵)"
								: "Type a message to skip the check and steer the tutor"
						}
						onClick={triggerSteer}
						className={cn(
							"inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-ui text-[11px] font-medium transition-colors",
							canSteer && !steerDisabled
								? "bg-primary text-primary-foreground shadow-xs hover:bg-primary/90 cursor-pointer"
								: "text-muted-foreground/55 cursor-not-allowed",
						)}
					>
						<span>Skip &amp; send</span>
						<ArrowUpIcon className="size-3" />
					</button>
				)}
			</div>
			<PathInput
				ref={resolvedInputRef}
				value={draft}
				onValueChange={applyDraft}
				/* py-0.5 (owner round, 2026-10-07): the scrollbar fix. Source
				   Sans 3's font box is 22px at 16px; lh-input's 1.25 leading
				   gives a 20px line box — the content area sticks 1px below the
				   line, Chromium counts it in scrollHeight, and a zero-padding
				   textarea turns that into a permanent 1px scroll (the bar shows
				   empty and at every size below max-h). 2px of vertical padding
				   absorbs it — the same absorption the composer and dock fields
				   get implicitly from their py-2. Line-height stays 1.25 (the
				   caret law, typography round 2). */
				onKeyDown={(e) => {
					if (composingQuestionKey(e) || pluginQuestionKeySuppressed(e)) return;
					if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
					if (e.key === "Escape") {
						controller?.claimEscape(e);
						// Esc stops dictation (the strip's rule) — claimed so the
						// window chain doesn't also read it as abort-turn.
						e.preventDefault();
						e.stopPropagation();
						onEscape?.();
						return;
					}
					// ⌘/Ctrl+Enter with typed text skips the check and sends the
					// learner's steering note directly when `onSteer` is wired.
					if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && onSteer && draftRef.current.trim().length > 0) {
						e.preventDefault();
						e.stopPropagation();
						triggerSteer();
						return;
					}
					// ENTER OPENS THE WAITING CHECK (owner, keyboard round
					// 2026-10-06): while the check sits closed, plain Enter
					// (and ⌘/Ctrl+Enter when empty) opens it — the dictation
					// flush lands HERE first via the caller's finishDictation,
					// so spoken thoughts ride along. Shift+Enter stays a newline.
					if (e.key === "Enter" && onOpen !== undefined && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						e.stopPropagation();
						onOpen();
						return;
					}
					// The dock's dumping convention: plain Enter is a newline.
					if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						e.currentTarget.blur();
					}
				}}
				placeholder={onSteer ? "Jot notes while reading — or send to skip…" : "Whatever comes to mind as you read."}
				className="field-sizing-content lh-input max-h-40 w-full resize-none bg-transparent py-0.5 outline-none placeholder:text-muted-foreground/70 max-sm:text-[13px] max-sm:not-focus:data-[empty=true]:max-h-6 max-sm:not-focus:data-[empty=true]:overflow-hidden max-sm:not-focus:data-[empty=true]:whitespace-nowrap max-sm:not-focus:data-[empty=true]:before:block max-sm:not-focus:data-[empty=true]:before:truncate"
			/>
			{voiceCapture.capturing && voiceCapture.liveText && (
				<div
					data-testid="dictation-live-preview"
					className="mt-1 border-t border-border/50 pt-1 text-xs italic text-muted-foreground"
				>
					“{voiceCapture.liveText}”
				</div>
			)}
		</div>
	);
}
