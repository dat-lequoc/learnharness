import { z } from "zod";
import type { DemoToolInput } from "../../core/contracts.ts";

const label = z.string().min(1).max(10).refine((s) => s.trim().length > 0, "use a nonempty label");
const position = z.int().positive();
const coordinate = z.number().min(-99).max(99).multipleOf(0.1);
const schema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("embedding"),
		rows: z.array(z.tuple([label, coordinate, coordinate])).min(2).max(8),
		sentences: z.array(z.array(z.int().nonnegative()).min(1).max(6)).min(1).max(3),
		focus: z.int().nonnegative().default(0),
	}).refine(
		(s) => s.focus < s.rows.length && s.sentences.every(ids => ids.every(id => id < s.rows.length)),
		"focus and every token ID must index a row, starting at zero",
	),
	z
		.strictObject({
			kind: z.literal("mask"),
			tokens: z.array(label).min(3).max(8),
			focus: position,
			window: position.optional(),
		})
		.refine(
			(s) => Math.max(s.focus, s.window ?? 1) <= s.tokens.length,
			"focus and window must fit inside the token sequence",
		),
	z
		.strictObject({
			kind: z.literal("scores"),
			operation: z.enum(["softmax", "standardize"]),
			labels: z.array(label).min(3).max(7),
			values: z.array(z.number().min(-20).max(20)).min(3).max(7),
		})
		.refine(
			(s) => s.labels.length === s.values.length && new Set(s.labels).size === s.labels.length,
			"provide a distinct label for every value",
		),
	z.strictObject({
		kind: z.literal("waves"),
		terms: z
			.array(
				z.tuple([
					position.max(20),
					z
						.number()
						.min(-5)
						.max(5)
						.refine((a) => Math.abs(a) >= 0.01),
				]),
			)
			.min(2)
			.max(8),
	}),
]);

type Template = z.infer<typeof schema>;
export type Lesson = Template | { kind: "custom"; fragment: string; probe: string; notes: string };

/** Validate both at dispatch and when resuming a persisted job. */
export function lessonForDemo(input: DemoToolInput): Lesson | null {
	if (input.fragment === undefined && input.probe === undefined) return parseLessonBrief(input.brief);
	if (!input.fragment?.trim() || !input.probe?.trim() || input.brief.trim().startsWith("lesson:")) {
		throw new Error("For a custom demo provide a short prose brief, an HTML fragment and an interaction probe together.");
	}
	return { kind: "custom", fragment: input.fragment, probe: input.probe, notes: input.brief };
}

// Only an explicit marker selects the local renderer. Prose, even about a
// supported topic, can describe interactions that require the full builder.
export function parseLessonBrief(brief: string): Template | null {
	const text = brief.trim();
	if (!text.startsWith("lesson:")) return null;
	let input: unknown;
	try {
		input = JSON.parse(text.slice("lesson:".length));
	} catch {
		throw new Error("After lesson: provide one JSON object with double-quoted keys.");
	}
	const parsed = schema.safeParse(input);
	if (!parsed.success) {
		const issue = parsed.error.issues[0]!;
		throw new Error("Invalid lesson " + (issue.path.join(".") || "data") + ": " + issue.message);
	}
	return parsed.data;
}
