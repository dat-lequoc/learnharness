import {
  BoxGeometry, Color, EdgesGeometry, InstancedMesh, LineBasicMaterial,
  LineSegments, Matrix4, MeshStandardMaterial, Vector3, BufferGeometry,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { gold, mint, blue, format } from '../spatial/ui.js';
import { element, get } from '../ui.js';
import { rod } from '../spatial/world.js';

export function blocks({ scene, label }, shape) {
  const spacing = 4.8 / Math.hypot(...shape);
  function center([i, j, k]) {
    return new Vector3(k - (shape[2] - 1) / 2, (shape[1] - 1) / 2 - j, i - (shape[0] - 1) / 2)
      .multiplyScalar(spacing);
  }
  const count = shape[0] * shape[1] * shape[2];
  const size = spacing * 0.85;
  const box = new BoxGeometry(size, size, size);
  const edges = new EdgesGeometry(box);
  const template = edges.getAttribute('position');
  const lines = [];
  const indices = [];
  const positions = [];
  const point = new Vector3();
  for (let i = 0; i < shape[0]; i++) {
    for (let j = 0; j < shape[1]; j++) {
      for (let k = 0; k < shape[2]; k++) {
        const index = [i, j, k];
        const location = center(index);
        indices.push(index);
        positions.push(new Matrix4().makeTranslation(location));
        for (let n = 0; n < template.count; n++) {
          point.fromBufferAttribute(template, n).add(location);
          lines.push(point.clone());
        }
      }
    }
  }
  box.dispose();
  edges.dispose();
  const lattice = new LineSegments(new BufferGeometry().setFromPoints(lines),
    new LineBasicMaterial({ color: '#9cb9eb', transparent: true, opacity: 0.21, depthWrite: false }));
  scene.add(lattice);
  const cells = new InstancedMesh(new RoundedBoxGeometry(size, size, size, 2, size * 0.085),
    new MeshStandardMaterial({ roughness: 0.45 }), count);
  cells.frustumCulled = false;
  scene.add(cells);
  const axes = [blue, '#ff9189', mint];
  const origin = center([-0.65, -0.65, -0.65]);
  axes.forEach((color, axis) => {
    const start = axis === 1 ? center([shape[0] - 0.32, -0.65, -0.65]) : origin;
    const end = [-0.65, -0.65, -0.65];
    if (axis === 1) end[0] = shape[0] - 0.32;
    end[axis] = shape[axis] - 0.32;
    const tip = center(end);
    const draw = rod(scene, color, 0.017, true);
    draw(start, tip);
    label('d' + axis, color).copy(tip);
  });
  const highlight = new Color(gold);
  const rest = new Color(mint);
  const viewport = get('.viewport');
  const numbers = Array.from({ length: Math.max(...shape) }, () => {
    const node = element('span', '', 'voxel-value');
    viewport.append(node);
    return node;
  });
  let annotations = [];
  scene.onAfterRender = (_renderer, _scene, camera) => {
    const { clientWidth: width, clientHeight: height } = viewport;
    const screen = annotations.map(p => p.clone().project(camera));
    // Keep values attached to the right cube. At edge-on angles the equation
    // beneath the scene is more legible than overlapping digits.
    const crowded = screen.some((p, i) => screen.some((q, j) => i !== j &&
      Math.abs(p.x - q.x) * width < 52 && Math.abs(p.y - q.y) * height < 30));
    numbers.forEach((node, index) => {
      const p = screen[index];
      node.hidden = !p || crowded || node.textContent.length > 4;
      if (node.hidden) return;
      node.style.left = (1 + p.x) * width / 2 + 'px';
      node.style.top = (1 - p.y) * height / 2 + 'px';
    });
  };
  return ({ dim, focus, operation }, terms) => {
    annotations = terms.map((value, i) => {
      numbers[i].textContent = format(value);
      const index = focus.slice();
      if (operation !== 'slice') index[dim] = i;
      return center(index);
    });
    let visible = 0;
    indices.forEach((index, n) => {
      const samePlane = index[dim] === focus[dim];
      const sameLine = index.every((v, axis) => axis === dim || v === focus[axis]);
      if (operation === 'slice' ? !samePlane : !sameLine) return;
      cells.setMatrixAt(visible, positions[n]);
      cells.setColorAt(visible, samePlane && sameLine ? highlight : rest);
      visible++;
    });
    cells.count = visible;
    cells.instanceMatrix.needsUpdate = true;
    cells.instanceColor.needsUpdate = true;
  };
}
