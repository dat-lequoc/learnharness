import { z } from "zod";
import type { DemoToolInput } from "../../core/contracts.ts";

const label = z.string().min(1).max(10).refine((s) => s.trim().length > 0, "use a nonempty label");
const position = z.int().positive();
const coordinate = z.number().min(-99).max(99).multipleOf(0.1);
const component = z.number().min(-100).max(100);
const vector = z.tuple([component, component, component]);
const weight = z.number().min(0.5).max(10);
const size = z.int().min(1).max(6);
const schema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("tensor"),
		shape: z.tuple([size, size, size]),
		values: z.array(z.number().min(-999).max(999)).max(216).optional(),
		dim: z.int().min(0).max(2).default(1),
		operation: z.enum(["slice", "sum", "mean"]).default("slice"),
		focus: z.tuple([z.int(), z.int(), z.int()]).default([0, 0, 0]),
		keepdim: z.boolean().default(false),
	}).refine(s => !s.values || s.values.length === s.shape[0] * s.shape[1] * s.shape[2],
		"give one value per element in row-major order")
		.refine(s => s.focus.every((index, axis) => index >= 0 && index < s.shape[axis]!),
			"focus must be a valid zero-based input index"),
	z.strictObject({
		kind: z.literal("projection"),
		vector,
		onto: vector,
	}).refine(s => Math.hypot(...s.onto) >= 0.001, "use a nonzero direction for the line"),
	z.strictObject({
		kind: z.literal("descent"),
		weights: z.tuple([weight, weight]).default([1, 3]),
		start: z.tuple([component, component]).default([-3, 2]),
		rate: z.number().min(0.001).max(2).default(0.28),
	}).refine(s => Math.hypot(...s.start) >= 0.001, "start away from the minimum"),
	z.strictObject({
		kind: z.literal("transform"),
		matrix: z.tuple([vector, vector, vector]),
	}),
	z.strictObject({
		kind: z.literal("neighbors"),
		points: z.array(z.tuple([label, component, component, component])).min(3).max(8),
		focus: z.int().nonnegative().default(0),
		metric: z.enum(["euclidean", "cosine"]).default("euclidean"),
	}).refine(s => s.focus < s.points.length && new Set(s.points.map(p => p[0])).size === s.points.length
		&& s.points.every(([, x, y, z]) => Math.hypot(x, y, z) >= 0.001),
	"give distinct labels, nonzero vectors and a valid zero-based focus"),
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
export const lessonTopics = [...schema.options.map(option => option.shape.kind.value), "custom"];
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
