import { root, spec, element, header, button, ready } from '../ui.js';

const { rows, sentences, focus } = spec;
const edits = rows.map(() => 0);
let selected = focus;
let sentence = 0;

function pair(id) {
  const [, first, second] = rows[id];
  return [first, (Math.round(second * 10) + edits[id]) / 10];
}

function showPair(id) {
  const [first, second] = pair(id);
  const value = element('span', '[' + first.toFixed(1) + ', ', 'pair');
  value.append(element('b', second.toFixed(1)), ']');
  return value;
}

function reset() {
  sentence = 0;
  selected = focus;
  edits.fill(0);
  render();
}

header('Token embeddings', 'Which words read this row?', reset);
const layout = element('div', '', 'lookup');
const source = element('section', '', 'stage');
const output = element('section', '', 'stage');
const status = element('p', '', 'status');
status.setAttribute('aria-live', 'polite');
source.append(element('h2', 'Stored numbers'));
output.append(element('h2', 'What the sentence reads'));
layout.append(source, output);
root.append(layout, status);

const labels = element('div', '', 'entry labels');
for (const label of ['Row', 'Word', 'Stored pair', 'Edit']) labels.append(element('span', label));
source.append(labels);

const entries = rows.map(([word], id) => {
  const entry = element('div', '', 'entry');
  const edit = button('+0.1', () => {
    selected = id;
    edits[id]++;
    render(true);
  }, 'edit');
  edit.setAttribute('aria-label', 'Add 0.1 to the second number in row ' + id + ', ' + word);
  entry.append(element('span', id), element('span', word, 'word'), showPair(id), edit);
  source.append(entry);
  return entry;
});

const tabs = element('div', '', 'choices');
for (const [index, ids] of sentences.entries()) {
  tabs.append(button(ids.map(id => rows[id][0]).join(' '), () => {
    sentence = index;
    selected = ids.find((id, i) => ids.indexOf(id) !== i) ?? ids[0];
    render();
  }));
}
const tokens = element('div', '', 'tokens');
output.append(tabs, tokens);

function render(changed = false) {
  for (const [index, tab] of [...tabs.children].entries()) {
    tab.setAttribute('aria-pressed', String(index === sentence));
  }
  for (const [id, entry] of entries.entries()) {
    entry.classList.toggle('linked', id === selected);
    entry.querySelector('.pair').replaceWith(showPair(id));
  }
  const ids = sentences[sentence];
  const words = ids.map(id => {
    const token = button('', () => {
      selected = id;
      render();
    }, 'token');
    token.classList.toggle('linked', id === selected);
    token.append(element('span', rows[id][0], 'word'), element('small', 'row ' + id), showPair(id));
    return token;
  });
  tokens.replaceChildren(...words);
  const matches = ids.filter(id => id === selected).length;
  const word = rows[selected][0];
  const count = matches === 0 ? 'No word here reads this row.'
    : matches === 1 ? 'One word reads this row.' : matches + ' copies of “' + word + '” read this row.';
  const next = pair(selected)[1];
  const action = changed
    ? 'Row ' + selected + ' · ' + word + '  ' + (next - 0.1).toFixed(1) + ' → ' + next.toFixed(1) + '.'
    : 'Try +0.1 next to “' + word + '”.';
  status.replaceChildren(element('strong', action), ' ' + count);
  if (changed) {
    for (const cell of root.querySelectorAll('.linked b')) cell.classList.add('pulse');
  }
}

render();
ready(() => ({ selected, output: sentences[sentence].map(pair) }));
