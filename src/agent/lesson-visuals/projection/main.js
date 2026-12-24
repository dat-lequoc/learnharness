import { spec, button, element, ready } from '../ui.js';
import { format, layout, slider, playButton } from '../spatial/ui.js';
import { world } from '../spatial/world.js';
import { projection } from './state.js';
import { lineScene } from './line.js';

const model = projection(spec);
let running = true;
let progress = 0;
let t = -model.range;
const { hud, toolbar, details } = layout('Vector projection', 'Closest point on a line', () => {
  stage.view.reset();
  progress = 0;
  setPoint(-model.range, true);
});
const stage = world({ radius: 2.49, heading: 0.38, elevation: 0.32, stopOrbit: () => setPoint(t) });
const pose = lineScene(stage, model, setPoint);
const error = element('b', '');
const dot = element('span', '');
hud.append(error, dot);

const play = playButton(() => {
  if (progress === 1) progress = 0;
  setPoint(running ? t : (2 * progress - 1) * model.range, !running);
});
const scrub = slider('coefficient', 't', 0, 1000, 1, value => setPoint((value / 500 - 1) * model.range));
function snapToLine() {
  if (running || t !== model.best) setPoint(model.best);
}
const closest = button('Closest', snapToLine);
// A touch drag in an iframe can suppress the following synthetic click.
closest.addEventListener('pointerup', event => {
  if (event.pointerType === 'touch' && document.elementFromPoint(event.clientX, event.clientY) === closest) {
    snapToLine();
  }
});
closest.id = 'closest';
toolbar.append(play, scrub.row, closest);
const original = element('small', 'v = (' + spec.vector.join(', ') + ')   ·   u = (' + spec.onto.join(', ') + ')');
const candidate = element('p', '');
candidate.style.color = 'var(--gold)';
const note = element('p', '');
details.append(original, candidate, note);

function setPoint(value, moving = false) {
  if (!moving) hold = 0;
  t = value;
  progress = (t / model.range + 1) / 2;
  running = moving && progress < 1;
  animate(running);
  const sample = model.sample(t);
  play.textContent = running ? 'Pause' : progress === 1 ? 'Replay' : 'Play';
  scrub.show(Math.round(progress * 1000), format(t, 4));
  error.textContent = 'Error ' + format(sample.distance, 3);
  dot.textContent = '(v − t u) · u = ' + format(sample.alignment, 3);
  candidate.textContent = 't u = (' + sample.point.map(x => format(x, 3)).join(', ') + ')';
  if (Math.abs(t - model.best) <= model.range * 1e-12) {
    note.textContent = model.height < model.extent * 1e-12
      ? 'The line contains v. The error is zero.'
      : 'The residual is perpendicular to the line. Moving either way makes it longer.';
  } else {
    note.textContent = 'Drag the gold point along the line. The pink segment measures the distance to v.';
  }
  pose(t);
  stage.draw();
}

// Sweep once, stopping at the minimum long enough to see the right angle.
let hold = 0;
const animate = stage.animate(dt => {
  if (hold > 0) {
    hold -= dt;
    return;
  }
  const next = Math.min(model.range, t + dt * model.range * 0.28);
  if (t < model.best && next >= model.best) {
    hold = 1.5;
    setPoint(model.best, true);
  } else {
    setPoint(next, true);
  }
});
setPoint(t, true);
ready(() => ({ running, ...model.sample(t) }));
