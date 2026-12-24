import {
  Scene, AmbientLight, DirectionalLight, WebGLRenderer, SphereGeometry, Mesh,
  MeshStandardMaterial, MeshBasicMaterial, BufferGeometry, LineBasicMaterial,
  Line, CylinderGeometry, Vector3, Group, GridHelper,
} from 'three';
import { get, element, button } from '../ui.js';
import { createCamera } from './cameras.js';

export function stroke(parent, points, color, opacity = 1) {
  const material = new LineBasicMaterial({ color, opacity, transparent: opacity < 1 });
  const line = new Line(new BufferGeometry().setFromPoints(points), material);
  parent.add(line);
  return line;
}

export function bead(parent, color, radius) {
  const dot = new Mesh(new SphereGeometry(radius, 24, 16),
    new MeshStandardMaterial({ color, roughness: 0.36, emissive: color, emissiveIntensity: 0.18 }));
  parent.add(dot);
  return dot;
}

const up = new Vector3(0, 1, 0);
export function rod(parent, color, radius, arrow = false) {
  const group = new Group();
  const material = new MeshBasicMaterial({ color });
  const shaft = new Mesh(new CylinderGeometry(radius, radius, 1, 10), material);
  group.add(shaft);
  const tip = arrow && new Mesh(new CylinderGeometry(0, radius * 3.3, 1, 20), material);
  if (tip) group.add(tip);
  parent.add(group);
  return (start, end) => {
    const direction = end.clone().sub(start);
    const length = direction.length();
    group.visible = length > 1e-6;
    if (!group.visible) return;
    group.position.copy(start);
    group.quaternion.setFromUnitVectors(up, direction.normalize());
    const head = arrow ? Math.min(length * 0.35, radius * 10) : 0;
    shaft.scale.y = length - head;
    shaft.position.y = shaft.scale.y / 2;
    if (tip) {
      tip.scale.y = head;
      tip.position.y = length - head / 2;
    }
  };
}

export function floor(scene, y) {
  const grid = new GridHelper(4.2, 10, 0x6986ac, 0x486689);
  grid.material.transparent = true;
  grid.material.opacity = 0.44;
  grid.position.y = y;
  scene.add(grid);
}

export function world({ radius = 2.85, elevation = 0.48, heading = 0.56, stopOrbit = () => {} } = {}) {
  const scene = new Scene();
  const canvas = get('canvas');
  const viewport = get('.viewport');
  const context = canvas.getContext('webgl2', { antialias: true, alpha: true });
  const renderer = context && new WebGLRenderer({ canvas, context, antialias: true, alpha: true });
  if (renderer) {
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  } else {
    viewport.hidden = true;
    get('#tip').replaceWith(element('p', '3D needs WebGL 2 on this device. You can still explore the numbers below.', 'notice'));
  }
  const light = new DirectionalLight(0xfff6ed, 2.5);
  light.position.set(-4, 7, 4);
  scene.add(light, new AmbientLight(0xddeeff, 1.6));
  const view = createCamera(canvas, radius, elevation, heading, draw, stopOrbit);
  const labels = [];
  function label(text, color, select) {
    const tag = select ? button(text, select, 'tag') : element('span', text, 'tag');
    tag.style.color = color;
    const leader = select ? element('span', '', 'leader') : null;
    if (leader) viewport.append(leader);
    viewport.append(tag);
    const point = new Vector3();
    labels.push({ point, tag, leader });
    return point;
  }
  let width = 0;
  let height = 0;
  function draw() {
    if (!renderer || !width || !height) return;
    renderer.render(scene, view.camera);
    const anchors = labels.map(({ point }) => {
      const p = point.clone().project(view.camera);
      return { x: (1 + p.x) * width / 2, y: (1 - p.y) * height / 2 };
    });
    const occupied = anchors.map(({ x, y }) => ({ left: x - 7, right: x + 7, top: y - 7, bottom: y + 7 }));
    for (const [index, { tag, leader }] of labels.entries()) {
      const anchor = anchors[index];
      const w = tag.offsetWidth;
      const h = tag.offsetHeight;
      let x = 0;
      let y = 0;
      search: for (let gap = 11; gap <= 200; gap += 16) {
        for (const [dx, dy] of [[0,-1], [0,1], [1,0], [-1,0], [1,-1], [-1,1], [1,1], [-1,-1]]) {
          x = Math.max(3, Math.min(width - w - 3, anchor.x - w/2 + dx * (w/2 + gap)));
          y = Math.max(2, Math.min(height - h - 2, anchor.y - h/2 + dy * (h/2 + gap)));
          if (!occupied.some(box => x < box.right && x+w > box.left && y < box.bottom && y+h > box.top)) break search;
        }
      }
      if (leader) {
        const dx = x + w/2 - anchor.x;
        const dy = y + h/2 - anchor.y;
        leader.style.width = Math.hypot(dx, dy) + 'px';
        leader.style.transform = 'translate(' + anchor.x + 'px,' + anchor.y + 'px) rotate(' + Math.atan2(dy, dx) + 'rad)';
      }
      occupied.push({ left: x - 2, right: x + w + 2, top: y - 2, bottom: y + h + 2 });
      tag.style.transform = 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)';
    }
  }
  if (renderer) {
    new ResizeObserver(() => {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      view.resize(width, height);
      draw();
    }).observe(canvas);
    canvas.addEventListener('webglcontextrestored', draw);
    document.fonts.ready.then(draw);
  }
  // Stop scheduling frames when the lesson pauses or scrolls out of view.
  function animate(tick) {
    let last;
    let frame;
    let visible = false;
    let running = true;
    function update(now) {
      frame = undefined;
      const dt = Math.min(0.1, (now - (last ?? now)) / 1000);
      last = now;
      tick(dt);
      schedule();
    }
    function schedule() {
      if (visible && running) {
        frame ??= requestAnimationFrame(update);
      } else {
        if (frame !== undefined) cancelAnimationFrame(frame);
        frame = last = undefined;
      }
    }
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      schedule();
    }).observe(get('.stage'));
    return enabled => {
      running = enabled;
      schedule();
    };
  }
  return { scene, view, draw, label, animate };
}
