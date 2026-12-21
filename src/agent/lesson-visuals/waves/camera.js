import { OrthographicCamera } from 'three';

export function createCamera() {
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  function resize(width, height) {
    const half = Math.max(1.48, (3.55 * height) / width);
    camera.top = half;
    camera.bottom = -half;
    camera.right = (half * width) / height;
    camera.left = -camera.right;
    camera.updateProjectionMatrix();
  }
  function turn(tilt) {
    camera.position.set(7 * Math.sin(tilt), 0, 7 * Math.cos(tilt));
    camera.lookAt(0, 0, 0);
  }
  return { camera, resize, turn };
}
