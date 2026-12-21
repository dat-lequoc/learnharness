import {
  AmbientLight,
  Color,
  BufferGeometry,
  DirectionalLight,
  Float32BufferAttribute,
  Line,
  LineBasicMaterial,
  LineDashedMaterial,
  Mesh,
  MeshBasicMaterial,
  Scene,
  SphereGeometry,
  WebGLRenderer,
} from 'three';
import { createCamera } from './camera.js';
import { assemble } from './rotors.js';
import { period, height } from './state.js';

export function world(canvas, state) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, Math.max(1.5, window.devicePixelRatio)));
  const scene = new Scene();
  scene.background = new Color('#132336');
  const view = createCamera();
  const light = new DirectionalLight(0xfff6df, 2.6);
  light.position.set(2, 5, 4);
  scene.add(light, new AmbientLight(0xc2d9ff, 1.4));
  const scale = 1.39 / state.terms.reduce((sum, [, a]) => sum + Math.abs(a), 0);
  const { rig, pose } = assemble(state.terms, scale);
  scene.add(rig);
  function line(x1, y1, x2, y2, color, opacity) {
    const geom = new BufferGeometry();
    geom.setAttribute('position', new Float32BufferAttribute([x1, y1, 0, x2, y2, 0], 3));
    const stroke = new Line(geom, new LineBasicMaterial({ color, transparent: true, opacity }));
    scene.add(stroke);
    return stroke;
  }
  const start = -0.28,
    span = 3.58;
  for (let i = 0; i <= 8; i++) {
    const x = start + (i * span) / 8;
    line(x, -1.29, x, 1.29, 0x778fae, i % 4 === 0 ? 0.35 : 0.17);
  }
  for (let i = -4; i <= 4; i++) line(start, i * 0.32, start + span, i * 0.32, 0x7894b3, 0.18);
  line(-3.43, 0, 3.36, 0x8ba0c2, 0.52);
  line(-1.95, -1.36, -1.95, 1.36, 0x8ba0c2, 0.3);
  const connector = new BufferGeometry();
  connector.setAttribute('position', new Float32BufferAttribute(new Float32Array(6), 3));
  const connection = new Line(
    connector,
    new LineDashedMaterial({ color: 0xffcb7d, dashSize: 0.05, gapSize: 0.035 }),
  );
  scene.add(connection);
  const point = new Mesh(new SphereGeometry(0.05, 20, 12), new MeshBasicMaterial({ color: 0xffcc7d }));
  scene.add(point);
  const samples = 480;
  const wave = new BufferGeometry();
  const points = new Float32BufferAttribute(new Float32Array(3 * (samples + 1)), 3);
  wave.setAttribute('position', points);
  // Multiple close traces keep the line legible where WebGL clamps line width.
  for (const offset of [-0.009, 0, 0.009]) {
    const trace = new Line(wave, new LineBasicMaterial({ color: 0x73efd3 }));
    trace.position.y = offset;
    trace.frustumCulled = false;
    scene.add(trace);
  }
  function paint() {
    const tip = pose(state);
    point.position.set(start, tip.y, 0);
    const vertices = connection.geometry.attributes.position;
    vertices.setXYZ(0, tip.x, tip.y, tip.z);
    vertices.setXYZ(1, start, tip.y, 0);
    vertices.needsUpdate = true;
    connection.computeLineDistances();
    connection.frustumCulled = false;
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      points.setXYZ(i, start + span * u, scale * height(state, state.phase - period * u), 0);
    }
    points.needsUpdate = true;
    view.turn(state.tilt);
    renderer.render(scene, view.camera);
  }
  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    view.resize(w, h);
    paint();
  }).observe(canvas);
  return paint;
}
