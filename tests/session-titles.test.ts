import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createFauxCore, fauxAssistantMessage, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-titles-"));
process.env.LH_DATA_DIR = directory;
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const { POST } = await import("../app/api/chats/route.ts");
const { emit } = await import("../src/core/events.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { startSessionTitles, titleExcerpt } = await import("../src/server/session-titles.ts");

const delay = 15 * 60_000;
const original = "Teach me how to make a minor chord";
const reply = { ...fauxAssistantMessage("Lower the third of a major triad by one semitone."), id: "answer" };

function harness(t: TestContext) {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
	const model = createFauxCore({}).getModel();
	const calls: AssistantMessageEventStream[] = [];
	const start = () => {
		const stop = startSessionTitles(() => ({
			model,
			streamFn: () => {
				const stream = new AssistantMessageEventStream();
				calls.push(stream);
				return stream;
			},
		}));
		t.after(stop);
		return stop;
	};
	const advance = async (ms: number) => {
		t.mock.timers.tick(ms);
		await setImmediate();
	};
	return { calls, start, advance };
}

async function newChat() {
	const res = await POST(new Request("http://localhost/api/chats", {
		method: "POST", body: JSON.stringify({ title: original }),
	}));
	const { id } = await res.json() as { id: string };
	chatStore.saveMessages(id, [newUserMessage(original), reply]);
	return id;
}

function finish(stream: AssistantMessageEventStream, text: string) {
	stream.push({ type: "done", reason: "stop", message: fauxAssistantMessage(text) });
	stream.end();
	return setImmediate();
}

test("15 minutes from the first message, one request across later turns and restarts", async t => {
	const { start, calls, advance } = harness(t);
	const stop = start();
	const id = await newChat();
	emit("turn-settled", { chatId: id });
	await advance(delay - 1);
	assert.equal(calls.length, 0);
	stop();
	start();
	emit("turn-settled", { chatId: id });
	await advance(1);
	assert.equal(calls.length, 1);
	start();
	emit("turn-settled", { chatId: id });
	const before = chatStore.getChat(id)!;
	chatStore.saveMessages(id, [...before.messages, newUserMessage("What about C minor?")]);
	const latest = chatStore.getChat(id)!;
	await finish(calls[0]!, "Music Theory - Minor Triads");
	const updated = chatStore.getChat(id)!;
	assert.equal(updated.title, "Music Theory - Minor Triads");
	assert.deepEqual(updated.messages, latest.messages);
	assert.equal(updated.updatedAt, latest.updatedAt);
	assert.equal(updated.turns?.length, 1);
	emit("turn-settled", { chatId: id });
	await advance(delay);
	assert.equal(calls.length, 1);
});

test("manual edits win before and during inference, even if reverted to the original", async t => {
	const { start, calls, advance } = harness(t);
	const early = await newChat();
	const late = await newChat();
	start();
	chatStore.renameChat(early, "My lesson");
	await advance(delay);
	assert.equal(calls.length, 1);
	chatStore.renameChat(late, "Draft");
	chatStore.renameChat(late, original);
	await finish(calls[0]!, "Music - C Minor");
	assert.equal(chatStore.getChat(early)?.title, "My lesson");
	assert.equal(chatStore.getChat(late)?.title, original);
});

test("startup skips legacy, empty, failed and deleted chats and never retries unusable output", async t => {
	const { start, calls, advance } = harness(t);
	const legacy = chatStore.createChat(original);
	chatStore.saveMessages(legacy.id, [newUserMessage(original), reply]);
	const empty = await newChat();
	chatStore.saveMessages(empty, []);
	const failed = await newChat();
	chatStore.saveMessages(failed, [newUserMessage(original), { ...reply, stopReason: "error" }]);
	const deleted = await newChat();
	const valid = await newChat();
	await advance(delay);
	start();
	chatStore.deleteChat(deleted);
	await advance(1);
	assert.equal(calls.length, 1);
	await finish(calls[0]!, "Here is my suggestion:\nMusic - Triads");
	start();
	await advance(delay);
	assert.equal(calls.length, 1);
	assert.equal(chatStore.getChat(valid)?.title, original);
});

test("a short concept containing inline code gets a topic prefix without a second call", async t => {
	const { start, calls, advance } = harness(t);
	const id = await newChat();
	start();
	await advance(delay);
	await finish(calls[0]!, "Vocabulary and `SimpleTokenizerV1` in the IPython workbench");
	assert.equal(chatStore.getChat(id)?.title, "Topic - Vocabulary and SimpleTokenizerV1 in the IPython workbench");
	assert.equal(calls.length, 1);
});

test("question-only lessons include the public question and omit solutions and thinking", () => {
	const question = fauxToolCall("quiz", { question: "Which third makes a minor chord?", correctAnswer: "secret" });
	const assistant = fauxAssistantMessage([fauxThinking("hidden"), question]);
	const excerpt = titleExcerpt([newUserMessage(original), { ...assistant, id: "question" }]);
	assert.match(excerpt!, /Which third/);
	assert.doesNotMatch(excerpt!, /secret|hidden/);
});
