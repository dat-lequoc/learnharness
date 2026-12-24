export function compare(points, focus, metric) {
  const cosine = metric === 'cosine';
  const rows = points.map(([, ...v]) => {
    const norm = Math.hypot(...v);
    return cosine ? v.map(x => x / norm) : v;
  });
  const anchor = rows[focus];
  const scores = rows.map(v => cosine
    ? Math.min(1, Math.max(-1, v.reduce((sum, x, i) => sum + x * anchor[i], 0)))
    : Math.hypot(...v.map((x, i) => x - anchor[i])));
  const others = scores.filter((_, i) => i !== focus);
  const best = cosine ? Math.max(...others) : Math.min(...others);
  const nearest = rows.map((_, i) => i).filter(i => i !== focus && Math.abs(scores[i] - best) < 1e-10);
  return { rows, scores, nearest };
}
