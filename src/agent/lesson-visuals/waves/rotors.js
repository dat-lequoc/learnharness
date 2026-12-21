import {
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three';
import { vectors } from './state.js';

export const palette = [
  '#65ebcc',
  '#ffba68',
  '#a8acff',
  '#f48da9',
  '#66cbff',
  '#d8e873',
  '#f6a4e6',
  '#8ee6ff',
];
const up = new Vector3(0, 1, 0);
export function assemble(terms, scale) {
  const rig = new Group();
  rig.position.x = -1.95;
  const axle = new MeshStandardMaterial({ color: 0xd5dcec, metalness: 0.48, roughness: 0.27 });
  // The joints inherit translation. Angles are absolute harmonic phases.
  let parent = rig;
  const links = terms.map(([, amplitude], i) => {
    const radius = Math.abs(amplitude) * scale;
    const color = palette[i];
    const finish = new MeshStandardMaterial({
      color,
      metalness: 0.28,
      roughness: 0.25,
      emissive: color,
      emissiveIntensity: 0.45,
    });
    const base = new Group();
    parent.add(base);
    const track = new Mesh(
      new TorusGeometry(radius, 0.007, 8, 128),
      new MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.42,
        transparent: true,
        opacity: 0.6,
      }),
    );
    const cylinder = new Mesh(new CylinderGeometry(0.018, 0.024, radius, 16), finish);
    const pin = new Mesh(new CylinderGeometry(0.041, 0.041, 0.12, 24), axle);
    pin.rotation.x = Math.PI / 2;
    const cap = new Mesh(new SphereGeometry(0.041, 20, 12), finish);
    cap.position.z = 0.061;
    const end = new Group();
    // A disabled link must collapse to zero but keep its descendants visible.
    const arm = new Group();
    arm.add(track, cylinder, pin, cap);
    base.add(arm, end);
    parent = end;
    return { arm, end, cylinder };
  });
  const tip = new Mesh(
    new SphereGeometry(0.062, 28, 18),
    new MeshStandardMaterial({ color: 0xffe0a5, emissive: 0xffbd62, emissiveIntensity: 1 }),
  );
  rig.add(tip);
  function pose(state) {
    const components = vectors(state);
    const endpoint = new Vector3();
    links.forEach(({ arm, end, cylinder }, i) => {
      arm.visible = state.enabled[i];
      if (!arm.visible) {
        end.position.set(0, 0, 0);
        return;
      }
      const { x, y } = components[i];
      const delta = new Vector3(scale * x, scale * y, 0);
      cylinder.position.copy(delta).multiplyScalar(0.5);
      cylinder.quaternion.setFromUnitVectors(up, delta.clone().normalize());
      end.position.copy(delta);
      end.position.z = 0.062;
      endpoint.add(end.position);
    });
    tip.position.copy(endpoint);
    return endpoint.add(rig.position);
  }
  return { rig, pose };
}
