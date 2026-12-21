export const period = 2 * Math.PI;
export function initial(terms) {
  return { terms, phase: 0.8, enabled: terms.map(() => true), running: true, tilt: 0 };
}
export function vectors({ terms, enabled, phase }) {
  return terms.map(([frequency, amplitude], i) => {
    const length = enabled[i] ? amplitude : 0;
    return { x: length * Math.cos(frequency * phase), y: length * Math.sin(frequency * phase) };
  });
}
export function height({ terms, enabled }, phase) {
  let y = 0;
  for (let i = 0; i < terms.length; i++) {
    if (!enabled[i]) continue;
    const [frequency, amplitude] = terms[i];
    y += amplitude * Math.sin(frequency * phase);
  }
  return y;
}
export function advance(state, seconds) {
  if (state.running) state.phase = (state.phase + (seconds * period) / 10) % period;
}
