function dot(a, b) {
  return a.reduce((total, x, i) => total + x * b[i], 0);
}

export function projection({ vector, onto }) {
  const length = Math.hypot(...onto);
  const best = dot(vector, onto) / dot(onto, onto);
  const perpendicular = vector.map((x, i) => x - best * onto[i]);
  const height = Math.hypot(...perpendicular);
  const extent = Math.hypot(...vector) || length;
  // Scale the travel to the example so even a short direction can span the target.
  const range = 1.2 * extent / length;
  function sample(t) {
    const point = onto.map(x => x * t);
    const residual = vector.map((x, i) => x - point[i]);
    return { t, point, residual, distance: Math.hypot(...residual), alignment: dot(residual, onto) };
  }
  return { best, length, height, extent, range, sample };
}
