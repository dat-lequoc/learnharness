export const basis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

export function columnsAt(matrix, t) {
  return basis.map((axis, column) => axis.map((value, row) => value * (1 - t) + t * matrix[row][column]));
}

export function determinant([[a,b,c], [d,e,f], [g,h,i]]) {
  return a * (e*i - f*h) - b * (d*i - f*g) + c * (d*h - e*g);
}

export function corners(columns) {
  return Array.from({ length: 8 }, (_, mask) =>
    basis.map((_, i) => columns.reduce((sum, v, j) => sum + (mask & (1 << j) ? v[i] : 0), 0)));
}
