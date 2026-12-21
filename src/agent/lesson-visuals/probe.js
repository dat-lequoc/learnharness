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
