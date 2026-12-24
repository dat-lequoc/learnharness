import { OrthographicCamera, Vector3 } from 'three';

// Fit a bounding sphere on narrow phones as well as wide panels.
export function createCamera(canvas, radius, elevation, heading, draw, stopOrbit) {
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 40);
  let yaw = heading;
  let pitch = elevation;
  function move() {
    camera.position.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    camera.position.multiplyScalar(12);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
  }
  function resize(w, h) {
    const span = Math.min(w * 0.9, h);
    camera.left = -radius * w / span;
    camera.right = -camera.left;
    camera.top = radius * h / span;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    move();
  }
  let drag;
  canvas.onpointerdown = e => {
    stopOrbit();
    drag = { x: e.clientX, y: e.clientY, yaw, pitch };
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onlostpointercapture = () => { drag = null; };
  function orbit(horizontal, vertical) {
    yaw = horizontal;
    pitch = Math.min(1.54, Math.max(-1.54, vertical));
    move();
    draw();
  }
  canvas.onpointermove = e => {
    if (drag) orbit(drag.yaw - (e.clientX - drag.x) * 0.012, drag.pitch + (e.clientY - drag.y) * 0.009);
  };
  canvas.onkeydown = e => {
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!delta) return;
    e.preventDefault();
    stopOrbit();
    orbit(yaw + delta[0] * 0.15, pitch + delta[1] * 0.15);
  };
  return { camera, resize, reset: () => orbit(heading, elevation), turn: angle => orbit(yaw + angle, pitch) };
}

// Math uses z for height. Three uses y for height.
export function xyz(x, y, z) {
  return new Vector3(x, z, -y);
}
