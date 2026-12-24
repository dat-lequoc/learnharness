import { spec, element, button, ready } from '../ui.js';
import { layout, format, slider, playButton } from '../spatial/ui.js';
import { world } from '../spatial/world.js';
import { cube, colors, names } from './cube.js';
import { columnsAt, determinant } from './state.js';

let running = true;
let percent = 0;
let active = 0;
let elapsed = 0;
const { hud, toolbar, details } = layout('Linear map', 'Where the unit cube goes', () => {
  stage.view.reset();
  active = 0;
  percent = 0;
  running = true;
  update();
});
const stage = world({ radius: 2.44 });
const pose = cube(stage, spec.matrix);
const volume = element('b', '');
const det = element('span', '');
hud.append(det, volume);
const play = playButton(() => {
  running = !running;
  if (running && percent === 100) percent = 0;
  update();
});
const scrub = slider('progress', 'Transform', 0, 100, 1, n => {
  running = false;
  percent = n;
  update();
});
toolbar.append(play, scrub.row);
const targets = element('div', '', 'matrix-row');
const explanation = element('p', '');
const controls = names.map((name, i) => {
  const control = button('', () => {
    active = i;
    running = false;
    update();
  });
  const title = element('b', name);
  title.style.color = colors[i];
  const vector = element('span', '');
  control.append(title, vector);
  targets.append(control);
  return { control, vector };
});
details.append(targets, explanation);

function update() {
  if (percent === 100) running = false;
  setAnimating(running);
  play.textContent = running ? 'Pause' : percent === 100 ? 'Replay' : 'Play';
  const columns = columnsAt(spec.matrix, percent / 100);
  const d = determinant(columns);
  det.textContent = 'det = ' + format(d, 3);
  volume.textContent = 'Volume ' + format(Math.abs(d), 3);
  scrub.show(percent, percent + '%');
  controls.forEach(({ control, vector }, i) => {
    control.setAttribute('aria-pressed', String(i === active));
    vector.textContent = '(' + columns[i].map(n => format(n)).join(', ') + ')';
  });
  explanation.textContent = 'The white dot follows ' + names[active] + '. At 100% it lands on column ' +
    (active + 1) + ' of the matrix. The faint outline is the original cube.';
  pose(columns, active);
  stage.draw();
}
const setAnimating = stage.animate(dt => {
  elapsed += dt;
  if (elapsed >= 0.055) {
    percent++;
    elapsed = 0;
    update();
  }
});
update();
ready(() => ({ running, percent, active, columns: columnsAt(spec.matrix, percent / 100) }));
