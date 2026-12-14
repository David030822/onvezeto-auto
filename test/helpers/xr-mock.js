// A stand-in headset for the browser test (M7.4, #127): enough of WebXR for three.js's
// WebXRManager to start a session, take a seated head pose with two eyes each frame and render
// them side by side into the page's own canvas (the layer's framebuffer is null, which three.js
// binds as the default one). The head sits still at the reference space's origin. Passed to
// page.addInitScript, so it must not use anything from outside its own body.
export function installXrMock() {
  const IPD = 0.064, NEAR = 0.05, FAR = 1500, FOV = 1.6;   // radians, vertical, per eye
  // Without the layers binding three.js uses the plain XRWebGLLayer path.
  try { delete window.XRWebGLBinding; } catch { /* not defined */ }
  // The browser's own would look for a real device and fail.
  for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) if (C) C.prototype.makeXRCompatible = async function () {};

  class FakeLayer {
    constructor(session, gl) {
      this.framebuffer = null;
      this.framebufferWidth = gl.drawingBufferWidth;
      this.framebufferHeight = gl.drawingBufferHeight;
      this.ignoreDepthValues = false;
      this.antialias = true;
    }
    getViewport(view) {
      const w = Math.floor(this.framebufferWidth / 2);
      return { x: view.eye === 'left' ? 0 : w, y: 0, width: w, height: this.framebufferHeight };
    }
  }
  window.XRWebGLLayer = FakeLayer;

  function perspective(aspect) {
    const f = 1 / Math.tan(FOV / 2), nf = 1 / (NEAR - FAR);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (FAR + NEAR) * nf, -1, 0, 0, 2 * FAR * NEAR * nf, 0]);
  }
  function eye(name, x, aspect) {
    const matrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]);
    return { eye: name, projectionMatrix: perspective(aspect),
      transform: { matrix, position: { x, y: 0, z: 0, w: 1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } };
  }

  class FakeSession extends EventTarget {
    constructor() {
      super();
      this.renderState = { depthNear: NEAR, depthFar: FAR, baseLayer: null };
      this.inputSources = [];
      this.enabledFeatures = [];
      this.visibilityState = 'visible';
      this.environmentBlendMode = 'opaque';
      this.ended = false;
      this.frames = 0;
      window.__xrMock.session = this;
    }
    updateRenderState(s) { Object.assign(this.renderState, s); }
    async requestReferenceSpace() { return { getOffsetReferenceSpace() { return this; } }; }
    requestAnimationFrame(cb) {
      return window.requestAnimationFrame((t) => {
        if (this.ended) return;
        this.frames++;
        const layer = this.renderState.baseLayer;
        const aspect = layer ? layer.framebufferWidth / 2 / layer.framebufferHeight : 1;
        const views = [eye('left', -IPD / 2, aspect), eye('right', IPD / 2, aspect)];
        const pose = { views, transform: views[0].transform, emulatedPosition: false };
        cb(t, { session: this, getViewerPose: () => pose, getPose: () => null });
      });
    }
    cancelAnimationFrame(id) { window.cancelAnimationFrame(id); }
    async end() {
      if (this.ended) return;
      this.ended = true;
      this.dispatchEvent(new Event('end'));
    }
  }

  window.__xrMock = { session: null };
  Object.defineProperty(navigator, 'xr', {
    configurable: true,
    value: {
      isSessionSupported: async (mode) => mode === 'immersive-vr',
      requestSession: async (mode) => {
        if (mode !== 'immersive-vr') throw new Error(`unsupported mode ${mode}`);
        return new FakeSession();
      },
      addEventListener() {}, removeEventListener() {},
    },
  });
}
