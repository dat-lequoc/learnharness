import { task, tree } from './model.cjs';

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function button(label, run, variant = '') {
  const node = el('button', 'rm-button ' + variant, label);
  node.type = 'button';
  node.onclick = run;
  return node;
}

export function uid() {
  return crypto.randomUUID?.() ?? [...crypto.getRandomValues(new Uint8Array(16))]
    .map(n => n.toString(16).padStart(2, '0')).join('');
}

function field(parent, title, value = '', kind = 'input') {
  const label = el('label', 'rm-field', title);
  const input = el(kind);
  input.value = value;
  label.append(input);
  parent.append(label);
  return input;
}

function select(parent, label, values, current) {
  const input = field(parent, label, '', 'select');
  for (const [id, title] of values) input.append(new Option(title, id));
  input.value = current || '';
  return input;
}

export function dialog(ctx, signal, title, build) {
  const handle = ctx.ui.openDialog({ title, content(container, closed) {
    const root = el('form', 'rm-ui rm-dialog');
    const body = el('div', 'rm-fields');
    const actions = el('div', 'rm-actions');
    const error = el('p', 'rm-error');
    error.setAttribute('role', 'alert');
    root.append(el('h2', '', title), body, error, actions);
    container.append(root);
    const close = () => handle.dispose();
    const submit = el('button', 'rm-button rm-primary');
    submit.type = 'submit';
    actions.append(button('Cancel', close), submit);
    const apply = build(body, submit, actions);
    root.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      error.textContent = '';
      try {
        if (await apply(closed) !== false && !closed.aborted) close();
      } catch (err) {
        error.textContent = err.message;
      } finally {
        submit.disabled = false;
      }
    };
    queueMicrotask(() => body.querySelector('input')?.focus());
  } }, { signal });
}

export function newPlan(ctx, signal, preview) {
  dialog(ctx, signal, 'New roadmap', (body, submit) => {
    const title = field(body, 'Title');
    title.required = true;
    title.maxLength = 240;
    const mode = select(body, 'Start with', [
      ['outline', 'Blank or pasted outline'], ['playlist', 'YouTube playlist'], ['ai', 'Ask AI for a draft'],
    ], 'outline');
    const input = field(body, 'Source or instructions', '', 'textarea');
    input.rows = 7;
    const hint = el('p', 'rm-subtle');
    body.append(hint);
    mode.onchange = () => {
      input.placeholder = {
        outline: 'One step per line. Indent subtasks with spaces.\nAppend an optional link after the title.',
        playlist: 'Paste a public playlist URL',
        ai: 'What should the plan help you do? Paste any course material here.',
      }[mode.value];
      hint.textContent = mode.value === 'ai' ? 'Sends the title, instructions and existing roadmap summaries to your configured model. Usage may incur cost.' : '';
      submit.textContent = mode.value === 'ai' ? 'Request draft' : 'Preview';
    };
    mode.onchange();
    return async closed => {
      const result = await ctx.call('preview', { title: title.value, mode: mode.value, body: input.value });
      if (!closed.aborted) preview(result);
    };
  });
}

export function editStep(ctx, signal, map, row, parent, sessions, save) {
  dialog(ctx, signal, row ? 'Edit step' : 'Add step', (body, submit) => {
    const title = field(body, 'Step title', row?.title);
    title.required = true;
    title.maxLength = 240;
    const url = field(body, 'Resource URL', row?.url);
    url.type = 'url';
    const notes = field(body, 'Notes', row?.notes, 'textarea');
    notes.rows = 3;
    const choices = tree(map.tasks).ordered.filter(({ row: item }) => item.id !== row?.id)
      .map(({ row: item, depth }) => [item.id, '· '.repeat(depth) + item.title]);
    const location = select(body, 'Parent', [['', 'Top level'], ...choices], row?.parentId ?? parent);
    const requires = select(body, 'Prerequisite', [['', 'None'], ...choices], row?.requires);
    const links = sessions.map(item => [item.id, item.title]);
    if (row?.sessionId && !sessions.some(item => item.id === row.sessionId)) links.push([row.sessionId, 'Unavailable lesson']);
    const session = select(body, 'Linked lesson', [['', 'None'], ...links], row?.sessionId);
    submit.textContent = row ? 'Save step' : 'Add step';
    return async () => {
      const updated = task({ ...row, id: row?.id ?? uid(), title: title.value, notes: notes.value,
        url: url.value, parentId: location.value || null, requires: requires.value || null,
        sessionId: session.value || null });
      const tasks = row ? map.tasks.map(item => item.id === row.id ? updated : item) : [...map.tasks, updated];
      await save({ ...map, tasks });
    };
  });
}

export function rename(ctx, signal, map, save) {
  dialog(ctx, signal, 'Rename roadmap', (body, submit) => {
    const title = field(body, 'Title', map.title);
    title.maxLength = 240;
    title.required = true;
    submit.textContent = 'Rename';
    return () => save({ ...map, title: title.value });
  });
}
