// Speed-limit signs (#65), drawn: posts and plate backs merged into one mesh with the shared
// vertex-colour material, and all plate faces merged into a second mesh that samples one small
// canvas texture with a face per limit (red ring, black number on white, our own drawing). Two
// draw calls for every sign in the city. The faces are lit like everything else, so a sign in
// shadow looks darker, as a real one does; the networks see them through the same fog.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { paint } from './geometry.js';
import { DIMS, LIMITS } from './city.js';
import { SIGN } from './signs.js';

const POST = 0x8d9296, BACK = 0x9aa0a4;
const FACES = [LIMITS.quiet, LIMITS.town, LIMITS.ring];      // atlas columns, left to right

function faceAtlas() {
  const S = 128, canvas = document.createElement('canvas');
  canvas.width = S * FACES.length; canvas.height = S;
  const g = canvas.getContext('2d');
  FACES.forEach((n, i) => {
    const cx = i * S + S / 2, cy = S / 2;
    g.fillStyle = '#d4202a'; g.beginPath(); g.arc(cx, cy, S * 0.49, 0, 2 * Math.PI); g.fill();
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(cx, cy, S * 0.37, 0, 2 * Math.PI); g.fill();
    g.fillStyle = '#111111'; g.font = `bold ${Math.round(S * 0.42)}px Arial, Helvetica, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(n), cx, cy + S * 0.02);
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * @param {ReturnType<import('./signs.js').layoutSigns>} signs
 * @param {THREE.Material} material  the shared vertex-colour material
 * @param {() => number} rand  seeded stream for the paint jitter
 */
export function buildSignMeshes(signs, material, rand) {
  const parts = [], faces = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1), at = new THREE.Vector3();
  const y = DIMS.kerb + SIGN.height, r = SIGN.radius;
  for (const s of signs) {
    // Local frame: the plate faces +x, so the whole sign is turned by −face about y.
    q.setFromAxisAngle(up, -s.face);
    m.compose(at.set(s.x, 0, s.z), q, one);
    const post = new THREE.CylinderGeometry(0.035, 0.04, y, 6, 1);
    post.translate(0, y / 2, 0);
    const back = new THREE.CylinderGeometry(r, r, 0.03, 16, 1);
    back.rotateZ(Math.PI / 2);
    back.translate(0.02, y, 0);
    for (const g of [paint(post, POST, 0.08, rand), paint(back, BACK, 0.06, rand)]) parts.push(g.applyMatrix4(m));
    // The face: a disc in the y–z plane just in front of the back, its UVs moved into the column
    // of this limit in the atlas.
    const face = new THREE.CircleGeometry(r, 20);
    face.rotateY(Math.PI / 2);
    face.translate(0.04, y, 0);
    const col = Math.max(0, FACES.indexOf(s.limit));
    const uv = face.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setX(i, (col + uv.getX(i)) / FACES.length);
    faces.push(face.applyMatrix4(m));
  }
  const hardware = new THREE.Mesh(mergeGeometries(parts), material);
  hardware.name = 'sign-posts';
  const plates = new THREE.Mesh(mergeGeometries(faces), new THREE.MeshLambertMaterial({ map: faceAtlas() }));
  plates.name = 'sign-faces';
  return { meshes: [hardware, plates], count: signs.length };
}
