// Coordinates always refer to the input, even when the output axis disappears.
export function readTensor({ shape, values }, { dim, focus, operation, keepdim }) {
  const [rowAxis, colAxis] = [0, 1, 2].filter(axis => axis !== dim);
  const rows = shape[rowAxis];
  const cols = shape[colAxis];
  const output = shape.slice();
  if (keepdim) output[dim] = 1;
  else output.splice(dim, 1);

  function value([i, j, k]) {
    const offset = (i * shape[1] + j) * shape[2] + k;
    return values ? values[offset] : offset;
  }

  function cell(row, col) {
    const input = focus.slice();
    input[rowAxis] = row;
    input[colAxis] = col;
    const terms = [];
    if (operation === 'slice') {
      terms.push(value(input));
    } else {
      for (let index = 0; index < shape[dim]; index++) {
        input[dim] = index;
        terms.push(value(input));
      }
    }
    const total = terms.reduce((sum, n) => sum + n, 0);
    return { row, col, terms, result: operation === 'mean' ? total / terms.length : total };
  }

  const cells = Array.from({ length: rows * cols }, (_, n) => cell(Math.floor(n / cols), n % cols));
  const selected = cells[focus[rowAxis] * cols + focus[colAxis]];
  return { rowAxis, colAxis, rows, cols, output, cells, selected, inputValue: value(focus) };
}

export function expression({ operation, dim, focus, keepdim }) {
  if (operation === 'slice') {
    const at = focus[dim];
    const args = [':', ':', ':'];
    args[dim] = keepdim ? at + ':' + (at + 1) : at;
    return 'X[' + args.join(', ') + ']';
  }
  const input = operation === 'mean' ? 'X.float()' : 'X';
  return input + '.' + operation + '(dim=' + dim + (keepdim ? ', keepdim=True' : '') + ')';
}
