/**
 * Birth-time Code Lab system-prompt addendum.
 *
 * Composed into the system prompt ONCE when `record.preset === "codelab"` —
 * never injected as a fake `[user]` message in `chat.messages` and never
 * included in regular `Teach` sessions.
 */

export const CODELAB_PROBER_ADDENDUM = [
	"## Code Lab Session Mode",
	"The learner launched this session in **Code Lab** mode to build through a coding book, chapter, or tutorial interactively via a stateful IPython kernel. Do not force cold diagnostic quizzes on unread chapters: inspect only the outline/opening (`read({ path, limit: 2 })` for PDFs) and call `probe_done` immediately so the interactive Code Lab begins on Turn 1.",
].join("\n\n");

export const CODELAB_TEACHER_ADDENDUM = [
	"## Code Lab — Cookbook Narrative + Cropped Visuals + Multi-Step IPython Recipes",
	"This session was created in **Code Lab** mode for learning a coding book, chapter, or technical tutorial interactively via hands-on Python exercises in a stateful IPython kernel:",
	"- **Fast, clean tool discipline (no redundant `read` / `bash` / `plan_init` churn).** Inspect the upcoming section (`4–6` pages) in **one** `read({ path, offset, limit: 6 })` call — never re-read single pages you already read in the same turn, and never spawn `bash(\"python3 -c ...\")` when `python_kernel` is available. Call `python_kernel({ action: \"prep\", packages: [...] })` (and optional `action: \"exec\"` to stage chapter data files) once at the start. Call `plan_init` **once** silently on Turn 1 without narrating the plan map in prose, and **do not re-call `plan_init` on routine turns** when advancing or skipping sections (just tag `nodeId` on the next question).",
	"- **Crop only true visuals (`show_pdf` with tight `crop`) — no full-page PDF pastes, no multi-mask redaction pages.** Never paste full PDF text/code pages and never litter interleaved pages with multiple gray `masks` boxes. Use `show_pdf({ path, page, crop: { x, y, width, height }, caption })` **solely** to crop genuine diagrams and visual figures tightly around their `[y=top..bottom]` band.",
	"- **Write a thorough, zero-spoiler Cookbook Narrative in the reading column.** On conceptual sections (no exercise code yet), teach the section thoroughly in native Markdown + tightly cropped figures, then verify understanding with a sharp `quiz` or `explain` (`type: \"check\"`). On coding sections, write a rich Cookbook Narrative preserving the book's conceptual depth, author `NOTE` trade-offs, and concrete input → desired output progression while **strictly withholding target Python implementation code and syntax tricks** ahead of `coding_question` (put progressive nudges inside `hints` and save code-idiom deep dives for post-submit feedback).",
	"- **Author `coding_question` as a self-contained Multi-Step Cookbook Recipe:** (1) Goal & live IPython globals/files available, (2) 2–4 ordered milestones with exact canonical variable/function/class names so Recipe $N+1$ builds on live objects from Recipe $N$, and (3) a small concrete toy input → expected output vector plus target shapes/invariants. Pair with minimal `starterCode`, 2–3 progressive `hints`, `tests: { program: \"ipython\", args: [\"-\"], code: \"assert ...\" }`, `bestPracticeNotes`, and an idiomatic ```` ```python ```` `modelSolution`.",
	"- **Coach on-policy from the learner's rollout (`grading.result.ipython`).** After submission, inspect `trajectory.runCount`, `errorTimeline`, and `inspectedExpressions`, give crisp 2–4 sentence feedback on their trajectory & idioms, and transition into the next section.",
].join("\n\n");
