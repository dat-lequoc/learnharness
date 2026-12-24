import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Mesh, MeshBasicMaterial, QuadraticBezierCurve3, TubeGeometry } from 'three';
import { xyz } from '../spatial/cameras.js';
import { bead, stroke } from '../spatial/world.js';
import { gold } from '../spatial/ui.js';

export function bowl({ scene, label }, [a, b], limit) {
  const scale = 2.48 * Math.sqrt(Math.min(a, b) / limit);
  const rx = scale * Math.sqrt(limit / a);
  const ry = scale * Math.sqrt(limit / b);
  const surface = (x, y, offset = 0) => xyz(rx * x, ry * y, 1.38 * (x * x + y * y) - 1.1 + offset);
  function ring(r) {
    return Array.from({ length: 97 }, (_, i) => {
      const angle = Math.PI * i / 48;
      return surface(r * Math.cos(angle), r * Math.sin(angle));
    });
  }
  const positions = [];
  const colors = [];
  const indices = [];
  for (let j = 0; j <= 40; j++) {
    const r = j / 40;
    const color = new Color('#105e68').lerp(new Color('#354b92'), r).lerp(new Color('#6f60af'), r ** 4);
    for (const [i, point] of ring(r).entries()) {
      positions.push(...point.toArray());
      colors.push(...color.toArray());
      if (i && j) {
        const k = j * 97 + i;
        indices.push(k - 98, k - 97, k, k - 98, k, k - 1);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  const shell = new MeshBasicMaterial({ vertexColors: true, side: DoubleSide, transparent: true, opacity: 0.68, depthWrite: false });
  scene.add(new Mesh(geometry, shell));
  for (let i = 1; i <= 8; i++) {
    stroke(scene, ring(i / 8), 0xa6bcff, i === 8 ? 0.9 : 0.36);
  }
  for (let i = -8; i <= 8; i++) {
    const fixed = i / 9;
    const edge = Math.sqrt(1 - fixed ** 2);
    for (const transpose of [false, true]) {
      const path = Array.from({ length: 51 }, (_, j) => {
        const v = edge * (j / 25 - 1);
        return transpose ? surface(v, fixed) : surface(fixed, v);
      });
      stroke(scene, path, 0x9dcdf5, i === 0 ? 0.95 : 0.23);
    }
  }
  label('x', '#d2e4ff').copy(surface(1, 0));
  label('y', '#d2e4ff').copy(surface(0, 1));
  const marker = bead(scene, gold, 0.103);
  const material = new MeshBasicMaterial({ color: gold });
  const trail = [];
  let previous;
  const position = (x, y) => surface(x * scale / rx, y * scale / ry, 0.055);
  // A straight step in parameter space traces a parabola on this quadratic.
  // Clip an escaping step to the rim while keeping its real loss in the HUD.
  function arc(start, end) {
    let fraction = 1;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    if (end.loss > limit) {
      const u = a * dx * dx + b * dy * dy;
      const v = a * dx * start.x + b * dy * start.y;
      fraction = (Math.sqrt(v * v + u * (limit - start.loss)) - v) / u;
    }
    const from = position(start.x, start.y);
    const to = position(start.x + dx * fraction, start.y + dy * fraction);
    const middle = position(start.x + dx * fraction / 2, start.y + dy * fraction / 2);
    const control = middle.multiplyScalar(2).addScaledVector(from, -0.5).addScaledVector(to, -0.5);
    return new QuadraticBezierCurve3(from, control, to);
  }
  return (steps, index) => {
    if (steps !== previous) {
      previous = steps;
      for (const { line, dot } of trail) {
        scene.remove(line, dot);
        line.geometry.dispose();
        dot.geometry.dispose();
        dot.material.dispose();
      }
      trail.length = 0;
      for (let i = 1; i < steps.length; i++) {
        const curve = arc(steps[i-1], steps[i]);
        if (curve.v0.distanceTo(curve.v2) < 0.002) continue;
        const line = new Mesh(new TubeGeometry(curve, 18, 0.025, 6, false), material);
        scene.add(line);
        const dot = bead(scene, '#fff1c4', 0.058);
        dot.position.copy(curve.v0);
        trail.push({ line, dot, step: i });
      }
    }
    for (const { line, dot, step } of trail) {
      line.visible = dot.visible = step <= index;
    }
    marker.visible = steps[index].loss <= limit;
    marker.position.copy(position(steps[index].x, steps[index].y));
  };
}
