import { BufferGeometry, DoubleSide, Float32BufferAttribute, Mesh, MeshBasicMaterial } from 'three';
import { xyz } from '../spatial/cameras.js';
import { floor, rod, stroke, bead } from '../spatial/world.js';
import { mint, gold, blue } from '../spatial/ui.js';
import { basis, corners, columnsAt } from './state.js';

export const colors = [mint, gold, blue];
export const names = ['e₁', 'e₂', 'e₃'];

export function cube({ scene, label }, matrix) {
  const original = corners(basis);
  const final = corners(columnsAt(matrix, 1));
  const coordinates = [...original, ...final];
  const center = basis.map((_, i) => {
    const values = coordinates.map(v => v[i]);
    return (Math.min(...values) + Math.max(...values)) / 2;
  });
  const scale = 2.28 / Math.max(...coordinates.map(p => Math.hypot(...p.map((v, j) => v - center[j]))));
  function project(point) {
    return xyz(...point.map((v, i) => (v - center[i]) * scale));
  }
  const origin = project([0, 0, 0]);
  floor(scene, origin.y);
  const edges = [];
  for (let i = 0; i < 8; i++) {
    for (const flag of [1, 2, 4]) {
      if (i & flag) continue;
      const end = i | flag;
      stroke(scene, [project(original[i]), project(original[end])], 0xd4e3ff, 0.38);
      if (i) edges.push({ i, end, line: rod(scene, '#9bc7ee', 0.009) });
    }
  }
  const faces = new BufferGeometry();
  const vertices = new Float32BufferAttribute(new Float32Array(24), 3);
  faces.setAttribute('position', vertices);
  faces.setIndex([0,1,3, 0,3,2, 4,5,7, 4,7,6, 0,1,5, 0,5,4,
                  2,3,7, 2,7,6, 0,2,6, 0,6,4, 1,3,7, 1,7,5]);
  const body = new Mesh(faces, new MeshBasicMaterial({
    color: '#52bfff', transparent: true, opacity: 0.14, depthWrite: false, side: DoubleSide,
  }));
  body.frustumCulled = false;
  scene.add(body);
  const arrows = colors.map(color => rod(scene, color, 0.033, true));
  const tags = names.map((name, i) => label(name, colors[i]));
  const focus = bead(scene, '#ffffff', 0.075);
  bead(scene, '#fff6d5', 0.065).position.copy(origin);
  return (columns, active) => {
    const points = corners(columns).map(project);
    points.forEach((v, i) => vertices.setXYZ(i, v.x, v.y, v.z));
    vertices.needsUpdate = true;
    for (const { i, end, line } of edges) line(points[i], points[end]);
    arrows.forEach((arrow, i) => {
      const point = points[1 << i];
      arrow(origin, point);
      tags[i].copy(point);
    });
    focus.position.copy(points[1 << active]);
  };
}
