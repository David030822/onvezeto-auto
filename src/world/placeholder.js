// Placeholder world until the city arrives in M1: ground plane and one box, with the conventions
// the city will keep: Lambert materials, a sky-coloured background and matching fog. The fog is
// part of what the cameras see, so it belongs to the world, not to the renderer.
// Shared by the page and the headless sensor test, which needs the box's known geometry.
import * as THREE from 'three';

/** Box size and centre in metres; the sensor test measures against its faces. */
export const PLACEHOLDER_BOX = Object.freeze({ w: 4, h: 2, d: 2, x: 0, y: 1, z: 0 });

export function createPlaceholderWorld() {
  const group = new THREE.Group();
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(200, 200),
    new THREE.MeshLambertMaterial({ color: 0x6f7a72 }),
  );
  ground.rotation.x = -Math.PI / 2;
  group.add(ground);
  const b = PLACEHOLDER_BOX;
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(b.w, b.h, b.d),
    new THREE.MeshLambertMaterial({ color: 0xffc247 }),
  );
  box.position.set(b.x, b.y, b.z);
  group.add(box);
  group.add(new THREE.HemisphereLight(0xdfeaf2, 0x4a4f45, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(40, 60, 25);
  group.add(sun);
  const background = new THREE.Color(0xc4dbe8);
  return { group, background, fog: new THREE.Fog(background, 40, 160) };
}
