import { spec, get, element, button, ready } from '../ui.js';
import { layout, format, mint, gold, blue, playButton } from '../spatial/ui.js';
import { world } from '../spatial/world.js';
import { compare } from './state.js';
import { cloud } from './points.js';

let focus = spec.focus;
let metric = spec.metric;
let running = true;
const { hud, toolbar, details } = layout('Embeddings', 'Which vector is closest?', () => {
  stage.view.reset();
  focus = spec.focus;
  metric = spec.metric;
  running = true;
  update();
});
const stage = world({ elevation: 0.44, heading: -0.68, stopOrbit: () => setRunning(false) });
function select(i) {
  focus = i;
  update();
}
const pose = cloud(stage, spec.points, select);
const anchor = element('strong', '');
const result = element('b', '');
hud.append(anchor, result);
function setRunning(value) {
  running = value;
  setAnimating(running);
  play.textContent = running ? 'Pause' : 'Rotate';
}
const play = playButton(() => setRunning(!running));
toolbar.classList.add('mode');
const modes = ['euclidean', 'cosine'].map(name => {
  const choice = button(name === 'cosine' ? 'Cosine' : 'Euclidean', () => {
    metric = name;
    update();
  });
  choice.id = name;
  toolbar.append(choice);
  return choice;
});
toolbar.append(play);
const ranking = element('div', '', 'rank');
const entries = spec.points.map(([name, ...coords], i) => {
  const entry = button('', () => select(i));
  entry.title = name + ' (' + coords.join(', ') + ')';
  const score = element('b', '');
  entry.append(element('span', name), score);
  ranking.append(entry);
  return { entry, score };
});
const note = element('p', '');
details.append(ranking, note);

function update() {
  const cosine = metric === 'cosine';
  const comparison = compare(spec.points, focus, metric);
  const { nearest, scores } = comparison;
  const [name, ...coords] = spec.points[focus];
  anchor.textContent = name + ' (' + coords.join(', ') + ')';
  result.textContent = nearest.length === 1 ? 'Closest · ' + spec.points[nearest[0]][0] : nearest.length + ' tied';
  modes.forEach(choice => choice.setAttribute('aria-pressed', String(choice.id === metric)));
  const tags = get('.viewport').querySelectorAll('button.tag');
  entries.forEach(({ entry, score }, i) => {
    const best = nearest.includes(i);
    entry.classList.toggle('best', best);
    entry.setAttribute('aria-pressed', String(i === focus));
    score.textContent = i === focus ? 'Anchor' : format(scores[i], 3);
    tags[i].style.color = i === focus ? mint : best ? gold : blue;
  });
  note.textContent = cosine ? 'Arrows have unit length. A higher cosine means a smaller angle. Tap a label to change the anchor.'
    : 'The gold line joins the nearest points. A smaller distance wins. Tap a label to change the anchor.';
  setRunning(running);
  pose(comparison, focus, cosine);
  stage.draw();
}
const setAnimating = stage.animate(dt => stage.view.turn(dt * 0.16));
update();
ready(() => ({ running, focus, metric, ...compare(spec.points, focus, metric) }));
