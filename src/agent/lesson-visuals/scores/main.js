import * as Plot from '@observablehq/plot';
import { root, spec, get, button, element, header, predict, ready } from '../ui.js';
import { compute } from './state.js';

const standardize = spec.operation === 'standardize';
const { labels } = spec;
let values = [...spec.values],
  temperature = 1,
  selected = 0;
header(
  standardize ? 'Group rewards' : 'Softmax',
  standardize ? 'What counts as above average?' : 'How sharp is the choice?',
  () => {
    values = [...spec.values];
    temperature = 1;
    selected = 0;
    update();
  },
);
root.insertAdjacentHTML(
  'beforeend',
  `
  <div class="stage">
    <div class="row"><span class="muted" id="measure"></span><strong id="metric"></strong></div>
    <div id="plot"></div>
    <div id="inputs" class="choices"></div>
  </div>
  <div class="row control"><label for="param"></label><input id="param" type="range"><output></output></div>
  <p class="muted" id="insight" aria-live="polite"></p>`,
);
const input = get('input');
input.min = standardize ? -20 : 0.1;
input.max = standardize ? 20 : 5;
input.step = 0.1;
input.oninput = () => {
  if (standardize) values[selected] = Number(input.value);
  else temperature = Number(input.value);
  update(false);
};
get('#measure').textContent = standardize ? 'Standardized reward' : 'Probability';
const buttons = labels.map((label, i) => {
  const node = standardize
    ? button('', () => {
        selected = i;
        update();
      })
    : element('span', '');
  get('#inputs').append(node);
  return node;
});
function snapshot() {
  return { values, temperature, ...compute(values, temperature, standardize) };
}
const frame = get('#plot');
let renderedWidth = 0;
function chart() {
  const { results } = snapshot();
  const data = results.map((value, i) => ({ label: labels[i], value, i }));
  const width = Math.floor(frame.getBoundingClientRect().width);
  if (!width) return;
  renderedWidth = width;
  const gap = standardize ? 0 : Math.max(0.16, 60 / Math.max(90, width - 100));
  const marks = [Plot.ruleX([0], { stroke: '#748598' })];
  for (const sign of [1, -1]) {
    const slice = data.filter((d) => (sign === 1 ? d.value >= 0 : d.value < 0));
    marks.push(
      Plot.barX(slice, {
        x: 'value',
        y: 'label',
        fill: (d) =>
          d.value < 0 ? '#ffca7b' : standardize || d.value === Math.max(...results) ? '#66e1c0' : '#819df1',
        rx: 4,
        insetTop: 5,
        insetBottom: 5,
      }),
    );
    marks.push(
      Plot.text(slice, {
        x: 'value',
        y: 'label',
        text: (d) => (standardize ? d.value.toFixed(2) : (100 * d.value).toFixed(1) + '%'),
        dx: sign * 7,
        textAnchor: sign === 1 ? 'start' : 'end',
        fill: '#f1f4fb',
        fontWeight: 650,
      }),
    );
  }
  const range = standardize ? Math.sqrt(values.length - 1) * (width < 390 ? 1.78 : 1.38) : 1 + gap;
  const graphic = Plot.plot({
    width,
    height: labels.length * 46 + 36,
    marginLeft: Math.max(26, Math.max(...labels.map((l) => l.length)) * 8 + 10),
    marginRight: 10,
    marginBottom: 28,
    marginTop: 2,
    style: { background: 'transparent', color: '#b0c0d7', fontFamily: 'DM, sans-serif', fontSize: '13px' },
    x: {
      domain: standardize ? [-range, range] : [0, range],
      ticks: standardize ? 5 : [0, 0.25, 0.5, 0.75, 1],
      label: null,
      grid: true,
      tickFormat: standardize ? undefined : '.0%',
      tickSize: 0,
    },
    y: { domain: labels, label: null, tickSize: 0, padding: 0.1 },
    color: { type: 'identity' },
    marks,
  });
  frame.replaceChildren(graphic);
}
function update(refreshPrediction = true) {
  const { results, mean, sigma } = snapshot();
  input.value = standardize ? values[selected] : temperature;
  get('label').textContent = standardize ? 'Reward ' + labels[selected] : 'Temperature';
  get('output').textContent = Number(input.value).toFixed(1);
  get('#metric').textContent = standardize ? `μ ${mean.toFixed(2)}   σ ${sigma.toFixed(2)}` : 'Total 100%';
  buttons.forEach((b, i) => {
    b.textContent = labels[i] + '  ' + values[i];
    if (standardize) b.setAttribute('aria-pressed', i === selected);
  });
  const top = labels[results.indexOf(Math.max(...results))];
  const allEqual = values.every((v) => v === values[0]);
  get('#insight').textContent = standardize
    ? sigma <= 1e-12
      ? 'Every reward is equal. We use zero when the spread vanishes.'
      : 'Choose a reward to edit. Each bar shows (reward − mean) ÷ population standard deviation.'
    : allEqual
      ? 'Equal logits give equal probabilities at every temperature.'
      : `P(${top}) = ${(Math.max(...results) * 100).toFixed(1)}%. Lower temperature amplifies gaps between logits.`;
  chart();
  if (refreshPrediction)
    predict(
      standardize
        ? 'Add 5 to every reward. Do the standardized scores change?'
        : 'Double every logit and the temperature together. Do the probabilities change?',
      ['Yes', 'No'],
      1,
      standardize
        ? 'The mean rises by 5 too. The gaps and spread stay the same.'
        : 'Each logit divided by temperature stays the same.',
    );
}
update();
// The host resizes the iframe to fit its content. Only redraw for width changes,
// outside the resize callback, so a new SVG cannot trigger another layout pass.
new ResizeObserver(([entry]) => {
  if (Math.floor(entry.contentRect.width) !== renderedWidth) requestAnimationFrame(chart);
}).observe(frame);
ready(snapshot);
