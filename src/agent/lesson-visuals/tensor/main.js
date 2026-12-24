import { button, element, ready, spec } from '../ui.js';
import { layout, format, slider } from '../spatial/ui.js';
import { world } from '../spatial/world.js';
import { blocks } from './blocks.js';
import { expression, readTensor } from './state.js';

function initial() {
  return { dim: spec.dim, operation: spec.operation, focus: spec.focus.slice(), keepdim: spec.keepdim };
}

const state = initial();
const { hud, toolbar, details } = layout('PyTorch · tensor', 'X  [' + spec.shape.join(', ') + ']', () => {
  Object.assign(state, initial());
  stage.view.reset();
  elapsed = 0;
  animate(true);
  update();
});
const stage = world({ radius: 2.85, elevation: 0.46, heading: 0.46, stopOrbit: () => animate(false) });
const pose = blocks(stage, spec.shape);
const code = element('span', '');
const shape = element('strong', '');
hud.append(code, shape);

function group(names, field, values) {
  const row = element('div', '', 'mode');
  const choices = names.map((name, i) => {
    const choice = button(name, () => {
      state[field] = values[i];
      update();
    });
    choice.id = field + '-' + values[i];
    row.append(choice);
    return choice;
  });
  details.append(row);
  return () => choices.forEach((b, i) => b.setAttribute('aria-pressed', String(state[field] === values[i])));
}

const axes = group(['dim 0', 'dim 1', 'dim 2'], 'dim', [0, 1, 2]);
const operations = group(['Slice', 'Sum', 'Mean'], 'operation', ['slice', 'sum', 'mean']);
const keep = button('keepdim', () => {
  state.keepdim = !state.keepdim;
  update();
});
keep.id = 'keepdim';
const index = slider('index', 'Index', 0, 1, 1, n => {
  state.focus[state.dim] = n;
  update();
});
toolbar.append(index.row, keep);
const trace = element('p', '');
const grid = element('div', '', 'cells');
const equation = element('p', '');
equation.className = 'equation';
hud.append(equation);
const hint = element('small', 'Tap an output cell to trace its inputs. Gold marks the selected input.');
details.append(trace, grid, hint);

function update() {
  const { dim, focus, operation, keepdim } = state;
  const model = readTensor(spec, state);
  const { cols, selected, output, rowAxis, colAxis } = model;
  const input = index.row.querySelector('input');
  input.max = spec.shape[dim] - 1;
  input.disabled = spec.shape[dim] === 1;
  index.show(focus[dim]);
  keep.setAttribute('aria-pressed', String(keepdim));
  axes();
  operations();
  code.textContent = expression(state);
  shape.textContent = '→ [' + output.join(', ') + ']';
  trace.textContent = 'X[' + focus.join(', ') + '] = ' + format(model.inputValue, 4);
  grid.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0,1fr))';
  if (grid.childElementCount !== model.cells.length) {
    grid.replaceChildren(...model.cells.map((_, i) => button('', () => {
      const current = readTensor(spec, state);
      const cell = current.cells[i];
      state.focus[current.rowAxis] = cell.row;
      state.focus[current.colAxis] = cell.col;
      update();
    })));
  }
  model.cells.forEach((cell, i) => {
    const control = grid.children[i];
    control.textContent = format(cell.result, 2);
    control.setAttribute('aria-pressed', String(cell === selected));
    control.setAttribute('aria-label', 'd' + rowAxis + ' = ' + cell.row + ', d' + colAxis + ' = ' + cell.col + ', value ' + cell.result);
  });
  const coordinates = keepdim ? focus.map((n, i) => i === dim ? 0 : n) : [selected.row, selected.col];
  const sum = selected.terms.map(v => format(v, 4)).join(' + ');
  const math = operation === 'mean' ? '(' + sum + ') / ' + selected.terms.length : sum;
  equation.textContent = 'out[' + coordinates.join(', ') + '] = ' + math +
    (operation === 'slice' ? '' : ' = ' + format(selected.result, 4));
  pose(state, selected.terms);
  stage.draw();
}

// Briefly turn the block to expose depth, then let the learner inspect a still frame.
let elapsed = 0;
const animate = stage.animate(dt => {
  elapsed += dt;
  stage.view.turn(dt * 0.1);
  if (elapsed >= 2) animate(false);
});
update();
ready(() => {
  const { output, selected } = readTensor(spec, state);
  return { ...state, output, ...selected };
});
