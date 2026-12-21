import { get, root, spec, header, predict, element, button, ready } from '../ui.js';
import { advance, initial, period, height, vectors } from './state.js';
import { palette } from './rotors.js';
import { world } from './world.js';

const state = initial(spec.terms);
header('Fourier synthesis', 'From rotation to a wave', () => {
  Object.assign(state, initial(spec.terms));
  update();
});
root.insertAdjacentHTML(
  'beforeend',
  `
  <section class="stage">
    <div class="row captions"><span>Rotating vectors</span><span>Sum of heights</span></div>
    <canvas aria-label="Rotating arms linked to the wave at their tip height. Drag sideways to orbit."></canvas>
    <div id="equation"></div>
  </section>
  <div class="row transport"><button id="play">Pause</button><label for="time">Phase</label>
    <input id="time" title="Phase in degrees" type="range" min="0" max="360" step="1">
    <output id="phase" for="time"></output>
  </div>
  <div class="row controls"><label for="terms">Terms</label><input id="terms" type="range" min="1">
    <output id="count"></output><strong id="sum"></strong>
  </div>
  <p class="muted">Tap a term to switch it on or off. Drag the scene to orbit. The gold points share a height. The newest part of the trace is on the left.</p>`,
);
const canvas = get('canvas');
if (!canvas.getContext('webgl2', { antialias: true, alpha: true })) {
  const message = element(
    'p',
    'This rotating model requires WebGL 2. Open the downloaded lesson in a WebGL-enabled browser.',
    'notice',
  );
  get('.stage').replaceChildren(message);
  get('.transport').remove();
  get('.controls').remove();
  get('.muted').remove();
  get('header button').remove();
  document.body.dataset.ready = 'webgl-unavailable';
  throw new Error('This wave lesson requires WebGL 2');
}
const paint = world(canvas, state);
const time = get('#time');
const terms = get('#terms');
terms.max = state.terms.length;
let drag;
canvas.onpointerdown = (e) => {
  canvas.setPointerCapture(e.pointerId);
  drag = { x: e.clientX, tilt: state.tilt };
};
canvas.onpointermove = (e) => {
  if (!drag) return;
  state.tilt = Math.min(0.6, Math.max(-0.6, drag.tilt + ((e.clientX - drag.x) / canvas.clientWidth) * 2));
  paint();
};
canvas.onlostpointercapture = () => {
  drag = null;
};
const factors = state.terms.map(([frequency, amplitude], i) => {
  const a = Math.abs(amplitude);
  const sign = amplitude < 0 ? '−' : i === 0 ? '' : '+';
  const coefficient = a === 1 ? '' : Number(a.toPrecision(3));
  const label = sign + ' ' + coefficient + ' sin(' + (frequency === 1 ? '' : frequency) + 't)';
  const term = button(label, () => {
    state.enabled[i] = !state.enabled[i];
    update();
  });
  term.style.color = palette[i];
  get('#equation').append(term);
  return term;
});
function display() {
  const degrees = Math.round((state.phase * 360) / period);
  time.value = degrees;
  get('#phase').textContent = degrees + '°';
  get('#sum').textContent = 'y = ' + height(state, state.phase).toFixed(2);
  paint();
}
function update() {
  get('#play').textContent = state.running ? 'Pause' : 'Play';
  const active = state.enabled.filter(Boolean).length;
  terms.value = active;
  factors.forEach((term, i) => {
    term.setAttribute('aria-pressed', state.enabled[i]);
    term.disabled = active === 1 && state.enabled[i];
  });
  get('#count').textContent = active + ' / ' + state.terms.length;
  const frequency = state.terms[state.enabled.lastIndexOf(true)][0];
  predict(
    'During one cycle of t, how many turns does the last visible arm make?',
    [String(frequency), String(frequency + 1)],
    0,
    'The frequency multiplier sets the turn count. Amplitude sets the length.',
  );
  display();
}
get('#play').onclick = () => {
  state.running = !state.running;
  get('#play').textContent = state.running ? 'Pause' : 'Play';
};
time.oninput = () => {
  state.running = false;
  state.phase = (Number(time.value) * period) / 360;
  get('#play').textContent = 'Play';
  display();
};
terms.oninput = () => {
  state.enabled = state.terms.map((_, i) => i < Number(terms.value));
  update();
};
let previous = performance.now();
function animate(now) {
  if (now - previous >= 1000 / 30) {
    advance(state, Math.min(0.1, (now - previous) / 1000));
    previous = now;
    if (state.running) display();
  }
  requestAnimationFrame(animate);
}
update();
requestAnimationFrame(animate);
ready(() => ({
  ...state,
  active: state.enabled.filter(Boolean).length,
  vectors: vectors(state),
  sum: height(state, state.phase),
}));
