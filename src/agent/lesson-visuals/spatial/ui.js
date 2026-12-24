import { root, get, header, button, element } from '../ui.js';

export const mint = '#66e1c0';
export const gold = '#ffca7b';
export const blue = '#90abff';
export const rose = '#ff9189';

export function format(x, digits = 2) {
  if (Math.abs(x) < 1e-12) return '0';
  if (Math.abs(x) >= 10000 || Math.abs(x) < 10 ** -digits) return x.toExponential(1);
  return String(Number(x.toFixed(digits)));
}

export function layout(subject, title, reset) {
  header(subject, title, reset);
  root.insertAdjacentHTML('beforeend', `
    <section class="stage">
      <div class="viewport">
        <canvas tabindex="0" aria-label="3D view. Drag or use arrow keys to orbit."></canvas>
      </div>
      <p id="tip">Drag to orbit</p>
      <div class="readout"></div>
    </section>
    <div class="toolbar"></div>
    <div id="details"></div>`);
  return { hud: get('.readout'), toolbar: get('.toolbar'), details: get('#details') };
}

export function playButton(toggle) {
  const play = button('Pause', toggle);
  play.id = 'play';
  return play;
}

export function slider(id, label, min, max, step, onChange) {
  const row = element('label', '', 'track');
  const input = element('input', '');
  input.type = 'range';
  input.id = id;
  input.min = min;
  input.max = max;
  input.step = step;
  input.oninput = () => onChange(Number(input.value));
  const value = element('output', '');
  value.htmlFor.add(id);
  row.append(element('span', label), input, value);
  return {
    row,
    show(n, text = String(n)) {
      input.value = n;
      value.textContent = text;
    },
  };
}
