'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { identifier, text, roadmap, outline, overlap } = require('./model.cjs');
const { registerAgent, suggest, playlist } = require('./planning.cjs');

function activate(ctx) {
  fs.mkdirSync(ctx.dataDirectory, { recursive: true });
  const file = path.join(ctx.dataDirectory, 'roadmaps.json');
  let state = { revision: 0, maps: [], drafts: [], receipts: [] };
  if (fs.existsSync(file)) {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Number.isSafeInteger(state.revision) || !Array.isArray(state.receipts)) throw new Error('Invalid roadmap store.');
    for (const map of [...state.maps, ...state.drafts]) roadmap(map);
  }

  function commit(change) {
    ctx.signal.throwIfAborted();
    const next = { ...state, ...change, revision: state.revision + 1 };
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx', flush: true });
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    state = next;
    ctx.events.emit('changed', { revision: state.revision });
  }

  function view() {
    const { revision, maps, drafts } = state;
    return { revision, maps, drafts };
  }

  // A version compares only one roadmap. Edits to unrelated courses can sync
  // independently. A receipt survives a lost response and a process restart.
  function save({ map, requestId, draftId }) {
    identifier(requestId);
    const clean = roadmap(map);
    const receipt = state.receipts.find(entry => entry.requestId === requestId);
    if (receipt) {
      if (receipt.id !== clean.id) throw new Error('Request already used for another roadmap.');
      return { ...view(), acceptedVersion: receipt.version };
    }
    const current = state.maps.find(entry => entry.id === clean.id);
    const draft = state.drafts.find(d => d.id === clean.id);
    const draftMissing = (draftId ?? null) !== (draft?.id ?? null);
    if (clean.version !== (current?.version ?? 0) || draftMissing) return { ...view(), conflict: true };
    const saved = { ...clean, version: clean.version + 1, updatedAt: Date.now() };
    commit({
      maps: [saved, ...state.maps.filter(entry => entry.id !== clean.id)],
      drafts: state.drafts.filter(d => d.id !== draftId),
      receipts: [...state.receipts.slice(-511), { requestId, id: clean.id, version: saved.version }],
    });
    return { ...view(), acceptedVersion: saved.version };
  }

  ctx.handle('get-state', view);
  ctx.handle('save', save);
  ctx.handle('sessions', () => ({
    sessions: ctx.learning.listSessions().map(({ id, title }) => ({ id, title })),
  }));
  ctx.handle('dismiss', ({ id }) => {
    identifier(id);
    if (state.drafts.some(d => d.id === id)) commit({ drafts: state.drafts.filter(d => d.id !== id) });
    return view();
  });
  ctx.handle('preview', async ({ title, body, mode }) => {
    title = text(title, 'roadmap title', 240);
    if (typeof body !== 'string' || body.length > 100000) throw new Error('Shorten the outline.');
    if (mode === 'playlist') body = await playlist(body.trim(), ctx.signal);
    else if (mode === 'ai') body = await suggest(ctx, title, body, state.maps);
    else if (mode !== 'outline') throw new Error('Select an outline, playlist or AI draft.');
    const map = outline(title, body, randomUUID);
    return { map, overlaps: overlap(map, state.maps) };
  });
  registerAgent(ctx, () => state.maps, draft => {
    const existing = state.drafts.find(d => d.title === draft.title && d.tasks.length === draft.tasks.length &&
        d.tasks.every((row, i) => row.title === draft.tasks[i].title && row.url === draft.tasks[i].url &&
          d.tasks.findIndex(t => t.id === row.parentId) === draft.tasks.findIndex(t => t.id === draft.tasks[i].parentId)));
    if (existing) return existing.id;
    commit({ drafts: [draft, ...state.drafts] });
    return draft.id;
  });
}

module.exports = { activate };
