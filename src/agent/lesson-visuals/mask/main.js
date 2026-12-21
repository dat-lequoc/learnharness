import { root, spec, get, header, button, element, predict, ready } from '../ui.js';

const { tokens, focus } = spec;
let query = focus - 1;
let causal = true;

function visible(row, col) {
  return !causal || (col <= row && row - col < (spec.window ?? tokens.length));
}
function snapshot() {
  return { query: query + 1, causal, keys: tokens.filter((_, i) => visible(query, i)) };
}
header('Attention mask', spec.window ? 'How far back can a token look?' : 'What can a token see?', () => {
  query = focus - 1;
  causal = true;
  render();
});
root.insertAdjacentHTML(
  'beforeend',
  `
  <div class="row toolbar">
    <span class="muted">Choose a query row</span>
    <div class="choices"><button id="limited"></button><button id="full">Full</button></div>
  </div>
  <section class="stage">
    <div class="labels"><span>Query ↓</span><span>Keys →</span></div>
    <div id="grid"></div>
    <div class="legend"><span>● Can read</span><span>× Blocked</span></div>
  </section>
  <div class="result" aria-live="polite"><div id="headline"></div><div id="keys"></div></div>`,
);
get('#limited').textContent = spec.window ? 'Window ' + spec.window : 'Causal';
get('#limited').onclick = () => {
  causal = true;
  render();
};
get('#full').onclick = () => {
  causal = false;
  render();
};
const grid = get('#grid');
grid.style.setProperty('--count', tokens.length);
const headings = element('div', '', 'matrix headings');
headings.append(element('span', ''));
for (const word of tokens) headings.append(element('span', word));
grid.append(headings);
const rows = tokens.map((token, row) => {
  const rowButton = button(
    '',
    () => {
      query = row;
      render();
    },
    'matrix',
  );
  rowButton.append(element('b', token));
  for (const word of tokens) rowButton.append(element('span', '', 'cell'));
  grid.append(rowButton);
  return rowButton;
});
function render() {
  get('#limited').setAttribute('aria-pressed', causal);
  get('#full').setAttribute('aria-pressed', !causal);
  rows.forEach((row, i) => {
    row.setAttribute('aria-pressed', query === i);
    const names = tokens.filter((_, j) => visible(i, j));
    row.setAttribute('aria-label', `Position ${i + 1}, ${tokens[i]}, can read ${names.join(', ')}`);
    row.querySelectorAll('.cell').forEach((cell, j) => {
      const open = visible(i, j);
      cell.classList.toggle('open', open);
      cell.textContent = open ? '●' : '×';
    });
  });
  const { keys } = snapshot();
  get('#headline').textContent = `“${tokens[query]}” reads ${keys.length} of ${tokens.length}`;
  get('#keys').replaceChildren(...keys.map((key) => element('span', key)));
  const other = (query + 1) % tokens.length;
  const keyIndex =
    spec.window && other >= spec.window ? other - spec.window : other === tokens.length - 1 ? 0 : other + 1;
  const allowed = visible(other, keyIndex);
  const explanation = !causal
    ? 'Full attention allows every position.'
    : keyIndex > other
      ? 'Causal attention blocks all later positions.'
      : !spec.window
        ? 'A causal mask lets each token read itself and all earlier tokens.'
        : allowed
          ? 'Earlier positions inside this history are visible.'
          : 'That position falls outside the window.';
  predict(
    `Can “${tokens[other]}” at position ${other + 1} read “${tokens[keyIndex]}” at position ${keyIndex + 1}?`,
    ['Yes', 'No'],
    allowed ? 0 : 1,
    explanation,
  );
}
render();
ready(snapshot);
