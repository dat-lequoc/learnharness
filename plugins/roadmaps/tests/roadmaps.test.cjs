'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { activate } = require('../src/backend.cjs');
const { outline, roadmap, overlap, tree, moveBranch } = require('../src/model.cjs');
const { playlistOutline } = require('../src/planning.cjs');

function fixture(t) {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-roadmaps-'));
  t.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));
  const calls = [], changes = [];
  const inference = {
    catalog: async () => ({ slots: { cheap: { model: { provider: 'demo', id: 'small' } } } }),
    complete: async request => {
      calls.push(request);
      return { stopReason: 'stop', content: [{ type: 'text', text: 'Revolution\n  [x] Examine the Estates-General' }] };
    },
  };
  function open() {
    const handlers = {};
    let tools;
    const controller = new AbortController();
    activate({
      dataDirectory, signal: controller.signal, inference,
      cleanup() {}, registerInstructions() {},
      registerTools({ create }) { tools = create({}); },
      events: { emit: (topic, data) => changes.push([topic, data]) },
      handle: (op, fn) => { handlers[op] = fn; },
    });
    const invoke = async (name, input) => {
      const tool = tools.find(entry => entry.name === name);
      const result = await tool.execute('id', input, controller.signal);
      return JSON.parse(result.content[0].text);
    };
    return { ...handlers, invoke, tools, view: handlers['get-state'], close: () => controller.abort() };
  }
  return { open, calls, changes, inference };
}

test('the agent can propose and read, while approval and each checkmark belong to the learner', async t => {
  const { open, changes, calls } = fixture(t);
  const api = open();
  assert.deepEqual(api.tools.map(tool => tool.name), ['read_roadmaps', 'propose_roadmap']);
  const body = { title: 'CS336', outline: 'Tokenizer\n  - [x] Merge pairs\nTraining' };
  const proposal = await api.invoke('propose_roadmap', body);
  assert.deepEqual(await api.invoke('propose_roadmap', body), proposal);
  assert.equal(api.view().maps.length, 0);
  const [map] = api.view().drafts;
  assert.equal(map.id, proposal.draftId);
  assert.equal(map.tasks[1].parentId, map.tasks[0].id);
  assert.ok(map.tasks.every(row => row.doneAt === null));
  assert.equal(api.save({ map, requestId: 'reject' }).conflict, true);
  const approved = api.save({ map, draftId: map.id, requestId: 'accept' });
  assert.equal(approved.drafts.length, 0);
  const changed = structuredClone(approved.maps[0]);
  changed.tasks[0].doneAt = 321;
  changed.tasks[0].notes = 'private';
  api.save({ map: changed, requestId: 'check' });
  const next = await api.invoke('read_roadmaps', { id: map.id });
  assert.equal(next[0].completed, 1);
  assert.equal(next[0].next, 'Merge pairs');
  assert.equal(next[0].steps[1].doneAt, null);
  assert.ok(!JSON.stringify(next).includes('private'));
  assert.equal(changes.length, 3);
  assert.equal(calls.length, 0);
});

test('a retry across a restart returns its original receipt and the current snapshot', t => {
  const { open } = fixture(t);
  const api = open();
  const map = outline('Course', 'Chapter', randomUUID);
  const created = api.save({ map, requestId: 'new' }).maps[0];
  api.close();
  const next = open();
  next.save({ map: { ...created, title: 'Revised' }, requestId: 'edit' });
  const retry = next.save({ map, requestId: 'new' });
  assert.equal(retry.acceptedVersion, 1);
  assert.equal(retry.maps[0].title, 'Revised');
  assert.equal(next.save({ map: created, requestId: 'stale' }).conflict, true);
  assert.equal(next.view().revision, 2);
});

test('reparenting a whole branch preserves links, metadata, checkmarks and ordering', () => {
  const map = outline('Series', 'A\n  B https://example.org/b\n    C\nD', randomUUID);
  const [a, b, c, d] = map.tasks;
  c.doneAt = 77;
  b.sessionId = 'lesson';
  b.notes = 'essay';
  const moved = moveBranch(map, b.id, d.id, 'inside');
  assert.deepEqual(moved.tasks.map(row => row.title), ['A', 'D', 'B', 'C']);
  assert.deepEqual(moved.tasks[2], { ...b, parentId: d.id });
  assert.deepEqual(moved.tasks[3], c);
  assert.throws(() => moveBranch(map, a.id, c.id, 'inside'), /depend/);
  b.requires = d.id;
  assert.equal(tree(map.tasks).next.id, d.id);
  d.requires = a.id;
  assert.throws(() => roadmap(map), /depend/);
  assert.throws(() => roadmap({ ...map, tasks: [a, a] }), /Duplicate/);
  assert.throws(() => roadmap({ ...map, tasks: [{ ...a, url: 'javascript:void(0)' }] }), /https/);
  assert.deepEqual(overlap(map, [outline('Duplicate', 'b\nc', randomUUID)]), [b.id, c.id]);
});

test('playlist import produces one linked step per video and rejects partial results', () => {
  const contents = ['one', 'two'].map(id => ({
    playlistVideoRenderer: { videoId: id, title: { runs: [{ text: 'Lecture ' + id }] } },
  }));
  const page = () => 'var ytInitialData = ' + JSON.stringify({ contents: { playlistVideoListRenderer: { contents } } }) + ';</script>';
  const map = outline('Lectures', playlistOutline(page()), randomUUID);
  assert.deepEqual(map.tasks.map(row => row.title), ['Lecture one', 'Lecture two']);
  assert.equal(map.tasks[1].url, 'https://www.youtube.com/watch?v=two');
  contents.push({ continuationItemRenderer: {} });
  assert.throws(() => playlistOutline(page()), /part/);
});

test('current playlist pages import only the ordered videos and check the advertised total', () => {
  const video = (contentId, content) => ({
    lockupViewModel: {
      contentId, contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
      metadata: { lockupMetadataViewModel: { title: { content } } },
    },
  });
  function page(total) {
    const section = { itemSectionRenderer: { contents: [video('a', 'Intro'), video('b', 'Autodiff')] } };
    const content = { sectionListRenderer: { contents: [section, { continuationItemViewModel: {} }] } };
    const contents = { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { selected: true, content } }] } };
    const stats = [{ runs: [{ text: String(total) }, { text: ' videos' }] }];
    const sidebar = { playlistSidebarRenderer: { items: [{ playlistSidebarPrimaryInfoRenderer: { stats } }] } };
    return 'var ytInitialData = ' + JSON.stringify({ contents, sidebar }) + ';</script>';
  }
  assert.equal(playlistOutline(page(2)), 'Intro https://www.youtube.com/watch?v=a\nAutodiff https://www.youtube.com/watch?v=b');
  assert.throws(() => playlistOutline(page(3)), /part/);
});

test('only explicit AI preview invokes inference and leaves the library untouched', async t => {
  const { open, calls, inference } = fixture(t);
  const api = open();
  const input = { title: 'History of France', body: 'French Revolution' };
  await api.preview({ mode: 'outline', ...input });
  assert.equal(calls.length, 0);
  const preview = await api.preview({ mode: 'ai', ...input });
  assert.equal(preview.map.tasks[1].parentId, preview.map.tasks[0].id);
  assert.equal(preview.map.tasks[1].doneAt, null);
  assert.equal(calls[0].purpose, 'user');
  inference.complete = async () => ({ stopReason: 'error' });
  await assert.rejects(api.preview({ mode: 'ai', ...input }), /interrupted/);
  assert.deepEqual(api.view(), { revision: 0, maps: [], drafts: [] });
});
