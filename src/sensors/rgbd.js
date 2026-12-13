// RGB-D camera: renders the scene twice into small off-screen targets, once in colour and once
// with a shader that writes view depth, and reads both back to the CPU for the networks.
// Ported from the drone (reference/felderito-dron/src/detector.js, depthMaterial and RGBDCamera).
// Changes: size, field of view, near and far are options, so the car can carry several cameras;
// visibleObjects() moved to src/truth/ because it reads the simulator's object list.
//
// Course link: the camera pose is a position plus a quaternion, the same representation the
// lectures use for forward kinematics of the car body; toWorld() is the inverse of the
// perspective projection.
import * as THREE from 'three';

/**
 * Depth pass material. Writes the distance along the view axis, divided by `far`, spread over
 * three 8-bit channels (8-bit targets read back everywhere; float targets do not).
 * The vertex shader has a USE_INSTANCING branch and nothing else: skinned meshes would render in
 * their bind pose, so moving figures are built from rigid parts instead.
 */
export function createDepthMaterial(far) {
  return new THREE.ShaderMaterial({
    uniforms: { uFar: { value: far } },
    vertexShader: `
      varying float vDepth;
      void main() {
        vec4 p = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
        #endif
        vec4 mv = modelViewMatrix * p;
        vDepth = -mv.z;                       // distance along the viewing direction
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform float uFar;
      varying float vDepth;
      void main() {
        // Spread over three 8-bit channels, each digit taken with floor() from the one before, so
        // every channel is an exact multiple of 1/255 that the 8-bit store keeps as it is. (The
        // drone's fract() form, e.xy -= e.yz / 255, could round its top digit one step off on
        // some pixels: far / 255 = 1.57 m, which put phantom obstacles 1 m up just ahead of the car, M5.5.)
        float v = clamp(vDepth / uFar, 0.0, 0.99999) * 255.0;
        float hi = floor(v);
        float r = (v - hi) * 255.0;
        float mid = floor(r);
        float lo = floor((r - mid) * 255.0);
        gl_FragColor = vec4(hi, mid, lo, 255.0) / 255.0;
      }`,
  });
}

export const RGBD_DEFAULTS = Object.freeze({ width: 256, height: 160, fov: 60, near: 0.5, far: 400 });

/** Milliseconds after which poll(true) reads a capture whose fence has not signalled. */
export const STALL_MS = 400;

export class RGBDCamera {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Scene} scene
   * @param {{width?: number, height?: number, fov?: number, near?: number, far?: number}} [options]
   *   fov is the vertical field of view in degrees; far is also the depth range that is encoded.
   */
  constructor(renderer, scene, options = {}) {
    const { width, height, fov, near, far } = { ...RGBD_DEFAULTS, ...options };
    this.renderer = renderer;
    this.scene = scene;
    this.width = width;
    this.height = height;
    this.near = near;
    this.far = far;
    const opts = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
    this.colorTarget = new THREE.WebGLRenderTarget(width, height, opts);
    this.depthTarget = new THREE.WebGLRenderTarget(width, height, opts);
    this.depthMaterial = createDepthMaterial(far);
    // Colour is linear (render-target pixels are not gamma encoded) and stays bottom-up as WebGL
    // returns it: address it through pixelIndex().
    this.rgba = new Uint8Array(width * height * 4);
    this.packed = new Uint8Array(width * height * 4);
    this.depth = new Float32Array(width * height);   // metres along the view axis, row 0 = top
    this.camera = new THREE.PerspectiveCamera(fov, width / height, near, far);
    this.tanHalf = Math.tan(THREE.MathUtils.degToRad(fov / 2));
    this._clear = new THREE.Color();                 // reused: no allocation per capture
    this._pbo = null;                                // pixel buffers for begin()/poll(), WebGL2 only
    this._sync = null;                               // fence of the capture in flight
    this._began = 0;                                 // when it was started (performance.now())
  }

  /** Renders colour + depth from the given pose and reads both back to the CPU. */
  capture(position, quaternion) {
    this._render(position, quaternion, false);
    this._decode();
  }

  /**
   * Asynchronous capture (M4.1): renders both passes now, but the GPU copies the pixels into
   * pixel buffer objects and the CPU collects them a frame or two later with poll(), so the frame
   * loop never waits for the GPU to finish. Without WebGL2 it falls back to capture().
   * Returns false while an earlier capture is still in flight.
   */
  begin(position, quaternion) {
    if (this._sync) return false;
    const gl = this.renderer.getContext();
    if (typeof WebGL2RenderingContext === 'undefined' || !(gl instanceof WebGL2RenderingContext)) {
      this.capture(position, quaternion);
      return true;
    }
    if (!this._pbo) {
      // Allocated once; each capture reuses them (no allocation in the frame loop).
      this._pbo = [gl.createBuffer(), gl.createBuffer()];
      for (const b of this._pbo) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, this.rgba.byteLength, gl.STREAM_READ);
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    }
    this._render(position, quaternion, true);
    this._sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    this._began = performance.now();
    return true;
  }

  /** True once the capture started by begin() has arrived in rgba and depth. */
  poll(force = false) {
    if (!this._sync) return false;
    const gl = this.renderer.getContext();
    const r = gl.clientWaitSync(this._sync, 0, 0);
    // With force, a fence that has not signalled after STALL_MS is read anyway: getBufferSubData
    // then waits for the GPU. Only for callers that wait on purpose (tests, captureNow): in the
    // frame loop that wait blocked the main thread for seconds on the GitHub runner's software GPU.
    if (r === gl.TIMEOUT_EXPIRED && !(force && performance.now() - this._began >= STALL_MS)) return false;
    gl.deleteSync(this._sync);
    this._sync = null;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this._pbo[0]);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.rgba);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this._pbo[1]);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.packed);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this._decode();
    return true;
  }

  /** True while a capture started by begin() has not arrived yet. */
  get pending() { return !!this._sync; }

  // Colour pass, then depth pass. With toBuffers, each read goes into a pixel buffer object
  // while the target is still bound, instead of to the CPU.
  _render(position, quaternion, toBuffers) {
    const { renderer, scene, camera, width: W, height: H } = this;
    camera.position.copy(position);
    camera.quaternion.copy(quaternion);
    camera.updateMatrixWorld(true);

    renderer.setRenderTarget(this.colorTarget);
    renderer.render(scene, camera);
    this._read(this.colorTarget, this.rgba, toBuffers ? this._pbo[0] : null);

    // Depth pass: fog and background off, white clear colour so empty pixels decode as far.
    const bg = scene.background, fog = scene.fog;
    scene.background = null; scene.fog = null;
    scene.overrideMaterial = this.depthMaterial;
    renderer.getClearColor(this._clear);
    const oldAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0xffffff, 1);
    renderer.setRenderTarget(this.depthTarget);
    renderer.clear();
    renderer.render(scene, camera);
    this._read(this.depthTarget, this.packed, toBuffers ? this._pbo[1] : null);
    scene.overrideMaterial = null;
    scene.background = bg; scene.fog = fog;
    renderer.setClearColor(this._clear, oldAlpha);
    renderer.setRenderTarget(null);
  }

  _read(target, out, pbo) {
    if (!pbo) {
      this.renderer.readRenderTargetPixels(target, 0, 0, this.width, this.height, out);
      return;
    }
    // The target is bound by setRenderTarget(); readPixels into a bound PIXEL_PACK_BUFFER returns
    // at once and the copy happens on the GPU.
    const gl = this.renderer.getContext();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }

  // WebGL rows start at the bottom; flip so that row 0 is the top of the image.
  _decode() {
    const { packed, depth, far, width: W, height: H } = this;
    for (let y = 0; y < H; y++) {
      const src = (H - 1 - y) * W * 4;
      for (let x = 0; x < W; x++) {
        const i = src + x * 4;
        depth[y * W + x] = (packed[i] / 255 + packed[i + 1] / 65025 + packed[i + 2] / 16581375) * far;
      }
    }
  }

  /** The camera's world matrix (column-major), so the camera can be passed as a frame (frame.js). */
  get matrix() { return this.camera.matrixWorld.elements; }

  /** Colour of pixel (x, y) with y measured from the top; returns index into this.rgba. */
  pixelIndex(x, y) { return ((this.height - 1 - y) * this.width + x) * 4; }

  /** Back-projects pixel (x, y) at view depth d to a world position. */
  toWorld(x, y, d, out) {
    const W = this.width, H = this.height;
    const nx = ((x + 0.5) / W) * 2 - 1, ny = 1 - ((y + 0.5) / H) * 2;
    out.set(nx * d * this.tanHalf * (W / H), ny * d * this.tanHalf, -d);
    return out.applyMatrix4(this.camera.matrixWorld);
  }

  dispose() {
    if (this._pbo) {
      const gl = this.renderer.getContext();
      if (this._sync) gl.deleteSync(this._sync);
      for (const b of this._pbo) gl.deleteBuffer(b);
      this._pbo = null; this._sync = null;
    }
    this.colorTarget.dispose();
    this.depthTarget.dispose();
    this.depthMaterial.dispose();
  }
}
