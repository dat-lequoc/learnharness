import { spec, element, button, ready } from '../ui.js';
import { layout, format, slider, playButton } from '../spatial/ui.js';
import { world } from '../spatial/world.js';
import { trajectory } from './state.js';
import { bowl } from './bowl.js';

const [a, b] = spec.weights;
const term = (k, name) => (k === 1 ? '' : k) + name + '²';
const { hud, toolbar, details } = layout('Gradient descent', 'L = ' + term(a, 'x') + ' + ' + term(b, 'y'), () => {
  view.reset();
  restart(spec.rate);
});
const stage = world({ elevation: 1.08, heading: -0.57, radius: 2.42 });
const { view } = stage;
let rate = spec.rate;
let path = trajectory(spec, rate);
const pose = bowl(stage, spec.weights, path.limit);
let index = 0;
let running = true;
let elapsed = 0;
const stepText = element('span', '');
const point = element('span', '');
const loss = element('b', '');
hud.append(stepText, point, loss);
const play = playButton(() => {
  running = !running;
  if (running && index === path.steps.length - 1) index = 0;
  update();
});
const next = button('Step', () => {
  running = false;
  index = (index + 1) % path.steps.length;
  update();
});
next.id = 'step';
const scrub = slider('time', 'Path', 0, 20, 1, value => {
  running = false;
  index = value;
  update();
});
const maxRate = Math.min(2, Math.max(1.4 / Math.max(a, b), spec.rate));
const rateSlider = slider('rate', 'Learning rate', 0.001, maxRate, 0.001, restart);
const note = element('p', '');
toolbar.append(play, next, scrub.row);
details.append(rateSlider.row, note);

function restart(value) {
  rate = value;
  path = trajectory(spec, rate);
  index = 0;
  running = true;
  update();
}

function update() {
  elapsed = 0;
  const current = path.steps[index];
  const outside = current.loss > path.limit;
  if (index === path.steps.length - 1) running = false;
  setAnimating(running);
  play.textContent = running ? 'Pause' : index === path.steps.length - 1 ? 'Replay' : 'Play';
  stepText.textContent = 'Step ' + index;
  point.textContent = '(' + format(current.x) + ', ' + format(current.y) + ')';
  loss.textContent = 'Loss ' + format(current.loss, 3);
  scrub.row.querySelector('input').max = path.steps.length - 1;
  scrub.show(index, index + '/' + (path.steps.length - 1));
  rateSlider.show(rate, format(rate, 3));
  const [fx, fy] = path.factors;
  note.textContent = 'Each step multiplies x by ' + format(fx, 3) + ' and y by ' + format(fy, 3) + '. ' +
    (outside ? 'The point left the plotted range. The line ends at the rim.' :
      fx < 0 || fy < 0 ? 'A negative factor flips that coordinate across zero.' : 'Watch which coordinate shrinks faster.');
  pose(path.steps, index);
  stage.draw();
}
const setAnimating = stage.animate(dt => {
  elapsed += dt;
  if (elapsed >= 0.67) {
    index++;
    update();
  }
});
update();
ready(() => ({ running, index, rate, ...path.steps[index] }));
