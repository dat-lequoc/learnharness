export function trajectory({ weights, start }, rate) {
  const [a, b] = weights;
  const factors = [1 - 2 * rate * a, 1 - 2 * rate * b];
  const loss = (x, y) => a * x * x + b * y * y;
  const limit = 1.4 * loss(...start);
  const steps = [];
  let [x, y] = start;
  for (let i = 0; i <= 20; i++) {
    steps.push({ x, y, loss: loss(x, y) });
    if (loss(x, y) > limit) break;
    x *= factors[0];
    y *= factors[1];
  }
  return { factors, steps, limit };
}
