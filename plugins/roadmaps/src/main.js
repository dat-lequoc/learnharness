import { el, button, dialog, newPlan, editStep, rename, uid } from './forms.js';
import { roadmap, tree, overlap, moveBranch } from './model.cjs';

function meter(done, count) {
  const bar = el('progress');
  bar.max = Math.max(1, count);
  bar.value = done;
  bar.setAttribute('aria-label', `${done} of ${count} steps complete`);
  return bar;
}

export function activate(ctx) {
  const add = dispose => ctx.cleanup(dispose);
  add(ctx.registerView({ id: 'plans', name: 'Roadmaps', mount: (container, signal) => mount(ctx, container, signal) }));
  add(ctx.registerAction({ id: 'open', name: 'Roadmaps', run: () => ctx.app.openView('plans') }));
  add(ctx.placeAction({ id: 'open-sidebar', actionId: 'open', location: 'sidebar' }));
}

function mount(ctx, container, signal) {
  const root = el('div', 'rm-ui rm-page');
  const alert = el('p', 'rm-error');
  alert.setAttribute('role', 'alert');
  const layout = el('div', 'rm-layout');
  root.append(alert, layout);
  container.append(root);
  let state = { maps: [], drafts: [], revision: -1 };
  let preview, draftId, selected, expanded, sessions = [], busy = false, showArchived = false;
  const collapsed = new Set();
  let dragging;

  function allowMove(line, map, row) {
    line.draggable = true;
    line.ondragstart = event => {
      dragging = { map, id: row.id };
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', row.title);
    };
    line.ondragend = () => {
      dragging = null;
      for (const node of layout.querySelectorAll('[data-drop]')) delete node.dataset.drop;
    };
    line.ondragover = event => {
      if (dragging?.map !== map || dragging.id === row.id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const rect = line.getBoundingClientRect();
      const relative = (event.clientY - rect.top) / rect.height;
      line.dataset.drop = relative < .3 ? 'before' : relative > .7 ? 'after' : 'inside';
    };
    line.ondragleave = event => {
      if (!line.contains(event.relatedTarget)) delete line.dataset.drop;
    };
    line.ondrop = event => {
      if (dragging?.map !== map) return;
      event.preventDefault();
      const position = line.dataset.drop;
      delete line.dataset.drop;
      const { id } = dragging;
      dragging = null;
      if (position === 'inside') collapsed.delete(row.id);
      void safe(() => persist(moveBranch(map, id, row.id, position)))();
    };
  }
  const safe = fn => async () => {
    try { alert.textContent = ''; await fn(); }
    catch (error) { if (!signal.aborted) alert.textContent = error.message; }
  };

  function publish(value) {
    if (signal.aborted || state.revision > value.revision) return;
    state = value;
    render();
  }

  const refresh = safe(async () => {
    const [value, library] = await Promise.all([ctx.call('get-state'), ctx.call('sessions')]);
    sessions = library.sessions;
    publish(value);
  });

  function choose(id) {
    selected = id;
    preview = draftId = expanded = null;
    render();
  }

  function inspect(map, id) {
    preview = map;
    draftId = id;
    expanded = null;
    render();
  }

  async function persist(value, accept = false) {
    const map = roadmap(value);
    if (preview && !accept) {
      preview = map;
      render();
      return;
    }
    if (busy) throw new Error('A save is in progress. Try again.');
    busy = true;
    layout.inert = true;
    try {
      const result = await ctx.call('save', { map, requestId: uid(), draftId: accept ? draftId : null });
      if (result.conflict) {
        publish(result);
        throw new Error('This roadmap changed elsewhere. Check the refreshed version and retry.');
      }
      selected = map.id;
      showArchived = map.archived;
      preview = draftId = null;
      publish(result);
    } finally {
      busy = false;
      layout.inert = false;
    }
  }

  function start(map, row) {
    if (row.sessionId) {
      if (!sessions.some(session => session.id === row.sessionId)) throw new Error('Lesson unavailable. Edit the step to link another lesson.');
      ctx.app.openSession(row.sessionId);
      return;
    }
    return createLesson(map, row);
  }

  async function createLesson(map, row) {
    layout.inert = true;
    try {
      const response = await fetch('/api/chats', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: row.title, kind: 'teach' }), signal,
      });
      if (!response.ok) throw new Error('Could not start a lesson.');
      const session = await response.json();
      sessions = [session, ...sessions];
      if (signal.aborted) return;
      try {
        await persist({ ...map, tasks: map.tasks.map(t => t.id === row.id ? { ...t, sessionId: session.id } : t) });
      } catch {
        throw new Error('Lesson created. Edit this step to link the existing lesson.');
      }
      if (!signal.aborted) ctx.app.openSession(session.id);
    } finally {
      layout.inert = false;
    }
  }

  function remove(map, row) {
    dialog(ctx, signal, 'Remove branch?', (body, submit) => {
      body.append(el('p', '', `Remove “${row.title}” and its subtasks? Linked lessons stay in your library.`));
      submit.textContent = 'Remove branch';
      return () => {
        const removed = new Set([row.id]);
        for (const item of map.tasks) if (removed.has(item.parentId)) removed.add(item.id);
        const tasks = map.tasks.filter(t => !removed.has(t.id)).map(t => removed.has(t.requires) ? { ...t, requires: null } : t);
        return persist({ ...map, tasks });
      };
    });
  }

  function render() {
    const list = el('aside', 'rm-index');
    const detail = el('section', 'rm-detail');
    const maps = state.maps.filter(item => item.archived === showArchived);
    const map = preview ?? maps.find(item => item.id === selected) ?? maps[0];
    if (!preview) selected = map?.id;
    layout.replaceChildren(list, detail);
    const create = () => newPlan(ctx, signal, result => inspect(result.map, null));
    list.inert = !!preview;
    if (preview) list.classList.add('rm-paused');
    list.append(button('+ New roadmap', create, 'rm-primary'));
    if (state.drafts.length) {
      list.append(el('h3', '', 'For review'));
      for (const draft of state.drafts) list.append(button(draft.title, () => inspect(draft, draft.id), 'rm-draft'));
    }
    const heading = el('div', 'rm-actions');
    heading.append(el('h3', 'rm-grow', showArchived ? 'Archived' : 'My roadmaps'), button('Sync', refresh));
    list.append(heading);
    for (const item of maps) {
      const pill = button('', () => choose(item.id), 'rm-course');
      pill.setAttribute('aria-pressed', String(item.id === map?.id));
      const count = item.tasks.filter(t => t.doneAt).length;
      pill.append(el('b', '', item.title), meter(count, item.tasks.length),
        el('span', 'rm-subtle', `${count} / ${item.tasks.length} steps`));
      list.append(pill);
    }
    if (showArchived || state.maps.some(m => m.archived)) list.append(button(showArchived ? 'Active roadmaps' : 'Show archive',
      () => { showArchived = !showArchived; choose(null); }));
    if (!map) {
      if (state.revision < 0) return;
      detail.classList.add('rm-empty');
      if (showArchived) {
        detail.append(el('p', 'rm-subtle', 'No archived roadmaps.'));
        return;
      }
      detail.append(el('h2', '', 'What do you want to learn?'),
        el('p', 'rm-subtle', 'Start with an outline, a playlist or an AI draft. You decide when each step is complete.'),
        button('Create roadmap', create, 'rm-primary'));
      return;
    }

    const { byId, children, ordered, next, completed } = tree(map.tasks);
    const overlaps = new Set(overlap(map, state.maps));
    const header = el('div', 'rm-actions');
    header.append(el('h2', 'rm-grow', map.title), button('Rename', () => rename(ctx, signal, map, persist)));
    if (preview) {
      header.prepend(el('span', 'rm-tag', 'Draft'));
      header.append(button('Cancel', () => choose(selected)));
      if (draftId) header.append(button('Dismiss', safe(async () => {
        const result = await ctx.call('dismiss', { id: draftId });
        choose(selected);
        publish(result);
      })));
      header.append(button('Save roadmap', safe(() => persist(map, true)), 'rm-primary'));
    } else {
      header.append(button(map.archived ? 'Restore' : 'Archive', safe(() => persist({ ...map, archived: !map.archived }))));
    }
    detail.append(header, el('p', 'rm-subtle', `${completed} of ${map.tasks.length} steps complete`),
      meter(completed, map.tasks.length));

    if (next && !preview && !map.archived) {
      const banner = el('div', 'rm-actions rm-continue');
      const name = el('div', 'rm-grow');
      name.append(el('small', '', 'Up next'), el('strong', '', next.title));
      banner.append(name, button(next.sessionId ? 'Continue lesson' : 'Start lesson', safe(() => start(map, next)), 'rm-primary'));
      detail.append(banner);
    }

    const actions = el('div', 'rm-actions');
    actions.append(el('h3', 'rm-grow', 'Outline'), button('+ Add step', () => editStep(ctx, signal, map, null, null, sessions, persist)));
    if (map.tasks.length) actions.append(button(collapsed.size ? 'Expand all' : 'Collapse all', () => {
      if (collapsed.size) collapsed.clear();
      else for (const id of children.keys()) if (id) collapsed.add(id);
      render();
    }));
    detail.append(actions);
    const hidden = new Set();
    for (const { row, depth } of ordered) {
      if (hidden.has(row.parentId) || collapsed.has(row.parentId)) {
        hidden.add(row.id);
        continue;
      }
      const line = el('div', 'rm-row');
      allowMove(line, map, row);
      line.style.setProperty('--depth', Math.min(depth, 8));
      const group = children.get(row.id);
      if (group) {
        const toggle = button(collapsed.has(row.id) ? '›' : '⌄', () => {
          if (!collapsed.delete(row.id)) collapsed.add(row.id);
          render();
        }, 'rm-toggle');
        toggle.setAttribute('aria-label', 'Toggle ' + row.title);
        toggle.setAttribute('aria-expanded', String(!collapsed.has(row.id)));
        line.append(toggle);
      } else line.append(el('span', 'rm-toggle'));
      if (!preview) {
        const check = el('input');
        check.type = 'checkbox';
        check.checked = !!row.doneAt;
        check.setAttribute('aria-label', 'Complete ' + row.title);
        check.onchange = safe(async () => {
          check.checked = !!row.doneAt;
          await persist({ ...map, tasks: map.tasks.map(item => item.id === row.id ?
            { ...row, doneAt: row.doneAt ? null : Date.now() } : item) });
        });
        line.append(check);
      }
      const title = button(row.title, () => { expanded = expanded === row.id ? null : row.id; render(); },
        'rm-grow rm-title' + (row.doneAt ? ' rm-done' : ''));
      title.setAttribute('aria-expanded', String(expanded === row.id));
      line.append(title);
      if (overlaps.has(row.id)) line.append(el('small', 'rm-tag', 'Similar step'));
      if (group) line.append(el('small', 'rm-subtle', `${group.filter(t => t.doneAt).length}/${group.length}`));
      const add = button('+', () => {
        collapsed.delete(row.id);
        editStep(ctx, signal, map, null, row.id, sessions, persist);
      });
      add.setAttribute('aria-label', 'Add subtask to ' + row.title);
      line.append(add);
      detail.append(line);
      if (expanded !== row.id) continue;
      const panel = el('div', 'rm-info');
      if (row.notes) panel.append(el('p', '', row.notes));
      if (row.requires) panel.append(el('p', 'rm-subtle', 'After ' + byId.get(row.requires).title));
      if (row.url) {
        const link = el('a', '', row.url);
        link.href = row.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        panel.append(link);
      }
      const controls = el('div', 'rm-actions');
      if (!preview) controls.append(button(row.sessionId ? 'Open lesson' : 'Start lesson', safe(() => start(map, row)), 'rm-primary'));
      controls.append(button('Edit', () => editStep(ctx, signal, map, row, null, sessions, persist)));
      const siblings = children.get(row.parentId);
      const idx = siblings.indexOf(row);
      for (const [offset, label] of [[-1, 'Move up'], [1, 'Move down']]) {
        const other = siblings[idx + offset];
        if (other) controls.append(button(label, safe(() => {
          return persist(moveBranch(map, row.id, other.id, offset === -1 ? 'before' : 'after'));
        })));
      }
      controls.append(button('Remove', () => remove(map, row), 'rm-remove'));
      panel.append(controls);
      detail.append(panel);
    }
    if (completed) {
      const history = el('details', 'rm-history');
      history.append(el('summary', '', 'Completed steps · ' + completed));
      for (const row of map.tasks.filter(t => t.doneAt).sort((a, b) => b.doneAt - a.doneAt)) {
        history.append(el('p', 'rm-subtle', new Date(row.doneAt).toLocaleDateString() + ' · ' + row.title));
      }
      detail.append(history);
    }
  }

  const stop = ctx.onNotification(event => {
    if (event.pluginId === ctx.manifest.id && event.topic === 'changed') void refresh();
  });
  const resync = ctx.onResync(refresh);
  window.addEventListener('focus', refresh, { signal });
  void refresh();
  return () => { stop(); resync(); root.remove(); };
}
