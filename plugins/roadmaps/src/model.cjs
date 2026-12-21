'use strict';

function text(value, label, max, optional = false) {
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > max) {
    throw new Error(`Check ${label} (up to ${max} characters).`);
  }
  return value.trim();
}

function identifier(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new Error('Invalid ID.');
  return value;
}

function task(row) {
  const url = text(row.url ?? '', 'resource URL', 4096, true);
  if (url && (!/^https?:\/\//i.test(url) || !URL.canParse(url))) throw new Error('Use an http or https resource link.');
  const doneAt = row.doneAt ?? null;
  if (doneAt !== null && (!Number.isSafeInteger(doneAt) || doneAt <= 0 || doneAt > 8640000000000000)) {
    throw new Error('Invalid completion time.');
  }
  return {
    id: identifier(row.id),
    parentId: row.parentId == null ? null : identifier(row.parentId),
    title: text(row.title, 'step title', 240),
    notes: text(row.notes ?? '', 'notes', 12000, true),
    url,
    sessionId: row.sessionId == null ? null : identifier(row.sessionId),
    requires: row.requires == null ? null : identifier(row.requires),
    doneAt,
  };
}

// Explicit checkmarks are independent. A parent is a sign-off after its children,
// and prerequisites constrain recommendations only.
function tree(tasks) {
  const byId = new Map(tasks.map(row => [row.id, row]));
  if (byId.size !== tasks.length) throw new Error('Duplicate step ID.');
  const children = new Map();
  for (const row of tasks) {
    for (const id of [row.parentId, row.requires]) {
      if (id !== null && !byId.has(id)) throw new Error('Missing parent or prerequisite.');
    }
    if (!children.has(row.parentId)) children.set(row.parentId, []);
    children.get(row.parentId).push(row);
  }
  const walking = new Set(), visited = new Set();
  function visit(row) {
    if (walking.has(row.id)) throw new Error('A step cannot depend on itself.');
    if (visited.has(row.id)) return;
    walking.add(row.id);
    if (row.requires) visit(byId.get(row.requires));
    for (const child of children.get(row.id) ?? []) visit(child);
    walking.delete(row.id);
    visited.add(row.id);
  }
  tasks.forEach(visit);
  const ordered = [], nextSteps = [];
  function walk(parentId, depth) {
    for (const row of children.get(parentId) ?? []) {
      ordered.push({ row, depth });
      const before = nextSteps.length;
      walk(row.id, depth + 1);
      if (!row.doneAt && before === nextSteps.length) nextSteps.push(row);
    }
  }
  walk(null, 0);
  const next = nextSteps.find(row => !row.requires || byId.get(row.requires).doneAt) ??
    ordered.map(entry => entry.row).find(row => !row.doneAt && (!row.requires || byId.get(row.requires).doneAt));
  return { byId, children, ordered, next, completed: tasks.filter(row => row.doneAt).length };
}

function roadmap(value) {
  if (!Number.isSafeInteger(value.version) || value.version < 0 || !Array.isArray(value.tasks) || value.tasks.length > 2000) {
    throw new Error('Invalid roadmap or too many steps (maximum 2000).');
  }
  if (typeof value.archived !== 'boolean') throw new Error('Missing archive status.');
  const rows = value.tasks.map(task);
  return {
    id: identifier(value.id), title: text(value.title, 'roadmap title', 240),
    version: value.version, archived: value.archived,
    tasks: tree(rows).ordered.map(entry => entry.row),
  };
}

function outline(title, body, uuid) {
  const parents = [], tasks = [];
  text(body, 'outline', 100000, true);
  for (const raw of body.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const line = raw.replace(/\t/g, '  ');
    const indent = line.length - line.trimStart().length;
    const entry = line.trim().replace(/^(?:[-*+•]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s+/, '');
    while (parents.length && parents.at(-1).indent >= indent) parents.pop();
    const link = entry.match(/https?:\/\/[^\s]+$/i)?.[0] ?? '';
    const name = link ? entry.slice(0, -link.length).trim() || link : entry;
    const row = { id: uuid(), parentId: parents.at(-1)?.id ?? null, title: name, url: link };
    tasks.push(row);
    parents.push({ indent, id: row.id });
  }
  return roadmap({ id: uuid(), title, version: 0, archived: false, tasks });
}

function moveBranch(map, id, targetId, position) {
  const rows = map.tasks;
  const source = rows.find(step => step.id === id);
  const target = rows.find(step => step.id === targetId);
  if (!source || !target || source === target) return map;
  const tasks = rows.filter(step => step !== source);
  const parentId = position === 'inside' ? target.id : target.parentId;
  const at = position === 'inside' ? tasks.length : tasks.indexOf(target) + (position === 'after' ? 1 : 0);
  tasks.splice(at, 0, { ...source, parentId });
  return roadmap({ ...map, tasks });
}

function overlap(candidate, maps) {
  const titles = new Set(), urls = new Set();
  const normalize = value => value.toLowerCase().replace(/\s+/g, ' ').trim();
  for (const map of maps) {
    if (map.archived || map.id === candidate.id) continue;
    for (const row of map.tasks) {
      titles.add(normalize(row.title));
      if (row.url) urls.add(row.url);
    }
  }
  return candidate.tasks.filter(row => {
    const key = normalize(row.title);
    const found = titles.has(key) || (row.url && urls.has(row.url));
    titles.add(key);
    if (row.url) urls.add(row.url);
    return found;
  }).map(row => row.id);
}

module.exports = { identifier, text, task, tree, roadmap, outline, overlap, moveBranch };
