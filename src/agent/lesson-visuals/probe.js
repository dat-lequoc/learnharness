// Runs inside the disposable preview. Use only its DOM and public snapshot API.
(function checkInteraction() {
  if (document.body.dataset.ready !== 'true') return false;
  const spec = JSON.parse(document.querySelector('#spec').textContent);
  const state = () => window.lesson.snapshot();
  const close = (x, y) => Math.abs(x - y) < 1e-8;
  function setValue(id, value) {
    const input = document.getElementById(id);
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (spec.kind === 'embedding') {
    document.querySelectorAll('.edit')[spec.focus].click();
    const updated = spec.rows[spec.focus][2] + 0.1;
    if (!close(Number(document.querySelector('.entry.linked b').textContent), updated)) return false;
    const tokens = document.querySelectorAll('.token b');
    return spec.sentences[0].every((id, i) =>
      close(Number(tokens[i].textContent), id === spec.focus ? updated : spec.rows[id][2])
    );
  }
  if (spec.kind === 'mask') {
    const start = Math.max(0, spec.focus - (spec.window ?? spec.tokens.length));
    const expected = spec.tokens.slice(start, spec.focus);
    if (state().query !== spec.focus || JSON.stringify(state().keys) !== JSON.stringify(expected)) return false;
    document.querySelector('button.matrix').click();
    if (state().keys.length !== 1) return false;
    document.querySelector('#full').click();
    return !state().causal && state().keys.length === spec.tokens.length;
  }
  if (['descent', 'transform', 'neighbors', 'tensor', 'projection'].includes(spec.kind)) {
    const gl = document.querySelector('canvas').getContext('webgl2');
    if (!gl || gl.isContextLost() || !gl.drawingBufferWidth) return false;
  }
  if (spec.kind === 'tensor') {
    document.querySelector('#dim-1').click();
    document.querySelector('#operation-sum').click();
    document.querySelector('.cells button:last-child').click();
    const [p, q, r] = spec.shape;
    let expected = 0;
    for (let j = 0; j < q; j++) {
      const flat = ((p - 1) * q + j) * r + r - 1;
      expected += spec.values?.[flat] ?? flat;
    }
    const sum = state();
    document.querySelector('#keepdim').click();
    return sum.dim === 1 && sum.operation === 'sum' && close(sum.result, expected) &&
      sum.output.length !== state().output.length && close(state().result, expected);
  }
  if (spec.kind === 'projection') {
    setValue('coefficient', 500);
    if (!close(state().distance, Math.hypot(...spec.vector))) return false;
    document.querySelector('#closest').click();
    const s = state();
    return !s.running && close(s.alignment, 0) &&
      spec.vector.every((v, i) => close(v, s.residual[i] + s.t * spec.onto[i]));
  }
  if (spec.kind === 'descent') {
    setValue('rate', 0.1);
    document.querySelector('#step').click();
    const [a, b] = spec.weights;
    const [x, y] = spec.start;
    const s = state();
    return !s.running && s.index === 1 && close(s.rate, 0.1) &&
      close(s.x, x - 0.2 * a * x) && close(s.y, y - 0.2 * b * y) &&
      close(s.loss, a * s.x ** 2 + b * s.y ** 2);
  }
  if (spec.kind === 'transform') {
    setValue('progress', 100);
    document.querySelectorAll('.matrix-row button')[1].click();
    const s = state();
    return !s.running && s.active === 1 && spec.matrix.every((row, i) =>
      row.every((value, j) => close(value, s.columns[j][i])));
  }
  if (spec.kind === 'neighbors') {
    const focus = (spec.focus + 1) % spec.points.length;
    document.querySelectorAll('.rank button')[focus].click();
    document.querySelector('#euclidean').click();
    const s = state();
    const origin = spec.points[focus].slice(1);
    if (s.focus !== focus || !spec.points.every((p, i) =>
      close(Math.hypot(...origin.map((x, j) => x - p[j+1])), s.scores[i]))) return false;
    document.querySelector('#cosine').click();
    return state().metric === 'cosine' && state().rows.every(row => close(Math.hypot(...row), 1));
  }
  if (spec.kind === 'waves') {
    if (!state().running || !document.querySelector('canvas').getContext('webgl2')) return false;
    setValue('time', 35);
    const phase = (35 * Math.PI) / 180;
    const term = ([frequency, amplitude]) => amplitude * Math.sin(phase * frequency);
    const expected = spec.terms.map(term).reduce((total, y) => total + y, 0);
    if (state().running || !close(state().sum, expected)) return false;
    const index = spec.terms.length > 2 ? 1 : 0;
    const toggle = document.querySelectorAll('#equation button')[index];
    toggle.click();
    if (!close(state().sum, expected - term(spec.terms[index]))) return false;
    toggle.click();
    if (!close(state().sum, expected)) return false;
    setValue('terms', 1);
    return state().active === 1 && close(state().sum, term(spec.terms[0]));
  }
  if (!document.querySelector('#plot svg')) return false;
  if (spec.operation === 'softmax') {
    setValue('param', 2);
    const { temperature, results } = state();
    const weights = spec.values.map((x) => Math.exp(x / 2));
    const total = weights.reduce((sum, x) => sum + x, 0);
    return temperature === 2 && weights.every((w, i) => close(results[i], w / total));
  }
  const first = spec.values[0] === 3 ? 2 : 3;
  setValue('param', first);
  const { values, results } = state();
  const mean = values.reduce((sum, x) => sum + x, 0) / values.length;
  const spread = Math.hypot(...values.map((x) => x - mean)) / Math.sqrt(values.length);
  return values[0] === first && values.every((x, i) =>
    close(results[i], spread > 1e-12 ? (x - mean) / spread : 0)
  );
})();
