// WebXR cockpit (M7.4, #127). Course link (vv1, types of VR): the car simulator is the classic
// seated VR type, a fixed cockpit around the person while the world moves outside it. The
// headset view sits in the driver's seat; the person's head moves freely inside the car.
//
// Comfort (vv3, simulator sickness), all four from the lecture:
// - a rest frame: the cockpit (dashboard, pillars, roof edge, wheel) stays fixed around the
//   person, so part of the view always agrees with the inner ear;
// - a vignette that narrows the view while the car accelerates, brakes or turns (comfort.js);
// - no camera motion the car does not make: the seat follows the car's pose exactly, yaw only,
//   with a level horizon, no bob and no smoothing;
// - a reduced speed: the network and the expert stay under 30 km/h while it is on.
//
// Without a headset nothing here runs: the button stays hidden and the renderer's XR stays off.
// The car's cameras render with XR switched off around them (see main.js), as three.js's own
// Reflector does, or they would render the headset's view.
import * as THREE from 'three';
import { EYE } from './carcam.js';
import { Vignette, COMFORT } from './comfort.js';

const FRAME_COLOR = 0x23272e, TRIM_COLOR = 0x3a404a;

/** The cockpit around the driver's eye, in the seat's frame (x right, y up, −z forward). */
function makeCockpitFrame() {
  const g = new THREE.Group();
  const dark = new THREE.MeshBasicMaterial({ color: FRAME_COLOR });
  const trim = new THREE.MeshBasicMaterial({ color: TRIM_COLOR });
  const box = (w, h, d, x, y, z, m = dark, rx = 0, rz = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, 0, rz);
    g.add(mesh);
    return mesh;
  };
  // The eye is at the origin; the seat is the left one, so the car's middle is 0.38 m to the right.
  box(1.6, 0.14, 0.5, 0.38, -0.5, -0.85);                         // dashboard
  box(1.6, 0.04, 0.06, 0.38, -0.42, -0.62, trim);                 // its top edge
  box(1.6, 0.06, 0.08, 0.38, 0.5, -0.95);                         // roof edge over the windscreen
  box(0.05, 1.0, 0.05, -0.45, 0.0, -0.9, dark, -0.5, 0.05);       // left A-pillar
  box(0.05, 1.0, 0.05, 1.21, 0.0, -0.9, dark, -0.5, -0.05);       // right A-pillar
  box(0.05, 0.5, 1.2, -0.55, -0.55, 0.0, trim);                   // the door at the left elbow
  // The wheel, tilted towards the driver, as the car's own wheel turns.
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.02, 6, 20), trim);
  wheel.position.set(0, -0.45, -0.52);
  wheel.rotation.x = -0.35;
  g.add(wheel);
  const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.025, 0.02), trim);
  wheel.add(spoke);
  g.userData.wheel = wheel;
  return g;
}

/** A sphere-cap vignette around the head: dark beyond an angle from the view axis. */
function makeVignette() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { inner: { value: COMFORT.inner }, soft: { value: COMFORT.soft } },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float inner, soft;
      varying vec3 vDir;
      void main() {
        // Angle from the head's forward axis (−z).
        float a = acos(clamp(-normalize(vDir).z, -1.0, 1.0));
        gl_FragColor = vec4(0.0, 0.0, 0.0, smoothstep(inner, inner + soft, a));
      }`,
    transparent: true, depthTest: false, depthWrite: false, side: THREE.BackSide, fog: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.25, 24, 12), mat);
  mesh.renderOrder = 1000;          // over everything, the cockpit included
  mesh.frustumCulled = false;
  return mesh;
}

export class XRCockpit {
  constructor(renderer, scene, { onStart = () => {}, onEnd = () => {} } = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.onStart = onStart;
    this.onEnd = onEnd;
    this.session = null;
    this.active = false;
    this.slow = true;               // the reduced speed is on by default: comfort first
    this.vignette = new Vignette();
    // The seat: placed at the driver's eye each frame. The headset's pose is relative to it
    // (three.js puts the XR camera under its parent).
    this.seat = new THREE.Group();
    this.seat.visible = false;
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.05, 1500);
    this.seat.add(this.camera);
    this.frame = makeCockpitFrame();
    this.seat.add(this.frame);
    this.shade = makeVignette();
    this.camera.add(this.shade);    // follows the head
    scene.add(this.seat);
    this._q = new THREE.Quaternion();
    this._up = new THREE.Vector3(0, 1, 0);
  }

  get presenting() { return this.active === true; }

  /** True when the browser offers an immersive VR session. */
  static async supported() {
    try { return !!(navigator.xr && await navigator.xr.isSessionSupported('immersive-vr')); }
    catch { return false; }
  }

  async enter() {
    if (this.session) return;
    const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] });
    this.session = session;
    const xr = this.renderer.xr;
    xr.enabled = true;
    xr.setReferenceSpaceType('local');   // seated: the origin is where the head was at the start
    try {
      await xr.setSession(session);
    } catch (e) {
      // The page goes on as before: XR off, the window's frame loop untouched.
      this.session = null;
      xr.enabled = false;
      session.end().catch(() => {});
      throw e;
    }
    session.addEventListener('end', () => this._ended());
    this.active = true;
    this.vignette.reset();
    this.seat.visible = true;
    this.onStart();
  }

  async exit() { if (this.session) await this.session.end(); }

  _ended() {
    this.session = null;
    this.active = false;
    this.seat.visible = false;
    this.renderer.xr.enabled = false;
    this.onEnd();
  }

  /**
   * Once a frame while presenting: the seat at the driver's eye, facing along the car (yaw only,
   * so the horizon stays level, as a quaternion about the vertical axis), the wheel turned as the
   * car's, and the vignette from the car's acceleration and yaw rate.
   */
  update(car, dt) {
    const c = Math.cos(car.heading), s = Math.sin(car.heading);
    this.seat.position.set(car.x + c * EYE.x - s * EYE.z, EYE.y, car.z + s * EYE.x + c * EYE.z);
    // three.js yaw 0 looks along −z; heading 0 is +x (east), so yaw = −π/2 − heading.
    this.seat.quaternion.setFromAxisAngle(this._up, -Math.PI / 2 - car.heading);
    this.frame.userData.wheel.rotation.z = -car.steer * 8;   // about 8 turns of the wheel per radian of road wheel
    this.vignette.update(dt, car.speed, car.heading);
    this.shade.material.uniforms.inner.value = this.vignette.innerAngle();
    return this.vignette.amount;
  }
}
