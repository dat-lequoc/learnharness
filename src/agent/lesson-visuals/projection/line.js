import { Vector3 } from 'three';
import { bead, floor, rod, stroke } from '../spatial/world.js';
import { mint, gold, blue, rose } from '../spatial/ui.js';
import { get } from '../ui.js';

// View in an orthonormal frame aligned with the line and the perpendicular residual.
// The original coordinates appear in the linked numeric view.
export function lineScene({ scene, label, view }, { length, height, extent, best, range }, select) {
  const scale = 1.9 / extent;
  const y = -height * scale / 2;
  const origin = new Vector3(0, y, 0);
  const target = new Vector3(best * length * scale, -y, 0);
  floor(scene, y - 0.03);
  const left = new Vector3(-2.5, y, 0);
  const right = new Vector3(2.5, y, 0);
  rod(scene, blue, 0.017, true)(left, right);
  label('u', blue).copy(right);
  rod(scene, mint, 0.025, true)(origin, target);
  label('v', mint).copy(target);
  bead(scene, '#c7d7f5', 0.06).position.copy(origin);
  const point = bead(scene, gold, 0.107);
  dragPoint(get('canvas'), view.camera, point, origin, scale * length, range, select);
  const error = rod(scene, rose, 0.022);
  const foot = new Vector3(target.x, y, 0);
  const side = target.x > 0 ? -0.2 : 0.2;
  const corner = stroke(scene, [
    foot.clone().add(new Vector3(side, 0, 0)),
    foot.clone().add(new Vector3(side, 0.2, 0)),
    foot.clone().add(new Vector3(0, 0.2, 0)),
  ], '#ffe1c0');
  return t => {
    point.position.set(t * length * scale, y, 0);
    error(point.position, target);
    corner.visible = Math.abs(t - best) <= range * 1e-12 && height * scale > 0.24;
  };
}

// Orthographic projection makes the screen position affine in t. Reserve
// gestures that start on the candidate for sliding, leaving the rest to orbit.
function dragPoint(canvas, camera, marker, origin, units, range, select) {
  function screen(v) {
    const p = v.clone().project(camera);
    return { x: (p.x + 1) * canvas.clientWidth / 2, y: (1 - p.y) * canvas.clientHeight / 2 };
  }
  let drag;
  canvas.addEventListener('pointerdown', e => {
    const at = screen(marker.position);
    if (Math.hypot(e.offsetX - at.x, e.offsetY - at.y) > 19) return;
    const start = screen(origin);
    const end = screen(origin.clone().add(new Vector3(range * units, 0, 0)));
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const span = dx * dx + dy * dy;
    if (span < 64) return;
    e.stopImmediatePropagation();
    canvas.setPointerCapture(e.pointerId);
    const initial = marker.position.x / units;
    select(initial);
    drag = event => {
      const fraction = ((event.clientX - e.clientX) * dx + (event.clientY - e.clientY) * dy) / span;
      select(Math.max(-range, Math.min(range, initial + fraction * range)));
    };
  }, true);
  canvas.addEventListener('pointermove', e => drag?.(e));
  canvas.addEventListener('lostpointercapture', () => { drag = null; });
}
