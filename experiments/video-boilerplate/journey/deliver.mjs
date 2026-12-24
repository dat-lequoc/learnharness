// Explicitly deliver only the finished demo artifacts to a separate review chat.
// Never import the simulated learner's answers, tree or grading history.
import fs from 'node:fs/promises';
import path from 'node:path';
import {stores} from '../../../src/server/stores.ts';
import {buildSubagentSteer} from '../../../src/core/contracts/jobs.ts';
import {PATHS} from '../../../config.ts';

const id = process.argv[2];
if (!id || !/^[a-z0-9-]+$/.test(id)) throw new Error('Supply a completed run ID.');
const run = path.resolve(import.meta.dirname, '../out/journey', id);
if (path.resolve(PATHS.data) === path.join(run, 'data')) {
  throw new Error('Use the destination app profile, not the isolated trial profile.');
}
const receiptFile = path.join(run, 'delivery.json');
if (await fs.stat(receiptFile).catch(() => null)) throw new Error('Already delivered.');
const state = JSON.parse(await fs.readFile(path.join(run, 'state.json'), 'utf8'));
const artifacts = [];
for (const animation of state.animations.filter(animation => animation.ok)) {
  const result = JSON.parse(await fs.readFile(path.join(run, 'animations', String(animation.index), 'demo-result.json'), 'utf8'));
  artifacts.push(buildSubagentSteer({id: `${id}_review_${animation.index}`, kind: 'demo', toolCallId: `${id}_review_${animation.index}`}, result));
}
if (!artifacts.length) throw new Error('No successful artifacts to deliver.');
const chat = stores.chatStore.createChat('Makemore visuals · simulated trial review');
stores.chatStore.saveSettings(chat.id, {model: state.model, thinkingLevel: state.thinkingLevel});
stores.chatStore.saveMessages(chat.id, artifacts);
const receipt = {chatId: chat.id, title: chat.title, artifacts: artifacts.length, url: `http://localhost:3480/chat/${chat.id}`, simulatedProgressImported: false};
await fs.writeFile(receiptFile, JSON.stringify(receipt, null, 2));
console.log(JSON.stringify(receipt));
