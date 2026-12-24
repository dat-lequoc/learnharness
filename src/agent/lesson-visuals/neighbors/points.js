import { Vector3 } from 'three';
import { xyz } from '../spatial/cameras.js';
import { floor, bead, stroke, rod } from '../spatial/world.js';
import { mint, gold, blue } from '../spatial/ui.js';

export function cloud({ scene, label }, points, select) {
  const origin = new Vector3();
  floor(scene, 0);
  for (const axis of [xyz(1, 0, 0), xyz(0, 1, 0), xyz(0, 0, 1)]) {
    stroke(scene, [axis.clone().multiplyScalar(-2.3), axis.clone().multiplyScalar(2.3)], '#859cc4', 0.48);
  }
  const markers = points.map(([name], i) => ({
    point: bead(scene, blue, 0.096),
    tag: label(name, blue, () => select(i)),
    ray: rod(scene, blue, 0.009),
    match: rod(scene, gold, 0.032),
  }));
  const direction = rod(scene, mint, 0.023, true);
  return ({ rows, nearest }, focus, cosine) => {
    const bounds = rows.map(v => xyz(...v));
    const center = new Vector3();
    for (const key of ['x', 'y', 'z']) {
      const values = [0, ...bounds.map(v => v[key])];
      center[key] = (Math.min(...values) + Math.max(...values)) / 2;
    }
    const scale = 2.22 / Math.max(center.length(), ...bounds.map(v => v.distanceTo(center)));
    const positions = bounds.map(v => v.multiplyScalar(scale));
    scene.position.copy(center).multiplyScalar(-scale);
    const anchor = positions[focus];
    markers.forEach(({ point, tag, ray, match }, i) => {
      const color = i === focus ? mint : nearest.includes(i) ? gold : blue;
      const end = positions[i];
      point.material.color.set(color);
      point.material.emissive.set(color);
      point.position.copy(end);
      point.scale.setScalar(i === focus ? 1.4 : 1);
      tag.copy(end).add(scene.position);
      ray(origin, cosine ? end : origin);
      const start = cosine ? origin : anchor;
      match(start, nearest.includes(i) ? end : start);
    });
    direction(origin, cosine ? anchor : origin);
  };
}
