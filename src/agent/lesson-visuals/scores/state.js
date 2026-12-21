export function compute(values, temperature, standardize) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const centered = values.map((v) => v - mean);
  const sigma = Math.sqrt(centered.reduce((s, v) => s + v * v, 0) / values.length);
  if (standardize) return { mean, sigma, results: centered.map((v) => (sigma > 1e-12 ? v / sigma : 0)) };
  const top = Math.max(...values);
  const weights = values.map((v) => Math.exp((v - top) / temperature));
  const sum = weights.reduce((a, b) => a + b, 0);
  return { results: weights.map((w) => w / sum) };
}
