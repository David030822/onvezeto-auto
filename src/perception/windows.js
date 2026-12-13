// Sliding windows over a camera image, and the patches the perception network sees (M4.2).
// Ported from the drone (reference/felderito-dron/src/detector.js, WINDOWS and extractPatch).
// Changes: the image size and the window scales are parameters, because the car has two cameras
// of different sizes, and a scale can be limited to a band of rows.
//
// Course link: a sliding-window detector is the simplest way to turn an image classifier into an
// object detector: classify every window, keep the confident ones (detect.js).

export const PATCH = 16;                                // every window is shrunk to 16 × 16 pixels
export const PATCH_INPUTS = PATCH * PATCH * 3;

/** The drone's scales: 32-pixel windows every 16 pixels and 64-pixel windows every 32. */
export const DRONE_SCALES = Object.freeze([
  Object.freeze({ win: 32, stride: 16 }),
  Object.freeze({ win: 64, stride: 32 }),
]);

/**
 * Proposed scales for the wide camera (256 × 160, 60° vertical, tipped down 4°), to be confirmed
 * by the dataset in M4.3. The drone's two scales, plus 16-pixel windows in a band around the
 * horizon (row 70): a pedestrian 30 m away is about 8 px tall and a car about 7 px, too small for
 * a 32-pixel window, and things that far away appear only near the horizon. 287 windows in all,
 * close to the 300 that PLAN.md §4 budgets for.
 */
export const WIDE_SCALES = Object.freeze([
  ...DRONE_SCALES,
  Object.freeze({ win: 16, stride: 8, y0: 56, y1: 96 }),
]);

/**
 * Proposed scales for the narrow light camera (192 × 120, 24° across, tilted up 5°). Signal heads
 * stand 1.5–2.2 m above the camera, so they are always above the horizon (row 100): 16-pixel
 * windows for heads 23–85 m away and 32-pixel ones for 12–43 m. 308 windows.
 */
export const NARROW_SCALES = Object.freeze([
  Object.freeze({ win: 16, stride: 8, y1: 100 }),
  Object.freeze({ win: 32, stride: 16, y1: 100 }),
]);

/**
 * All window positions over a width × height image.
 * @param {{win: number, stride: number, y0?: number, y1?: number}[]} scales
 *   win must be a multiple of PATCH; with y0/y1 only windows inside rows y0..y1 are made.
 * @returns {{x: number, y: number, win: number, stride: number}[]}
 */
export function makeWindows(width, height, scales = DRONE_SCALES) {
  const out = [];
  for (const { win, stride, y0 = 0, y1 = height } of scales) {
    if (win % PATCH) throw new Error(`window ${win} is not a multiple of ${PATCH}`);
    for (let y = y0; y + win <= Math.min(y1, height); y += stride) {
      for (let x = 0; x + win <= width; x += stride) out.push({ x, y, win, stride });
    }
  }
  return out;
}

/**
 * Shrinks one window of the image to 16 × 16 by averaging, and writes PATCH_INPUTS values at
 * `offset`, centred on zero. rgba is bottom-up, as read back from WebGL (frame.js); flip mirrors
 * the patch left to right, used to add flipped positives in training.
 */
export function extractPatch(rgba, width, height, win, out, offset, flip = false) {
  const f = win.win / PATCH, inv = 1 / (f * f * 255);
  for (let py = 0; py < PATCH; py++) {
    for (let px = 0; px < PATCH; px++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < f; sy++) {
        const row = (height - 1 - (win.y + py * f + sy)) * width;
        for (let sx = 0; sx < f; sx++) {
          const i = (row + win.x + px * f + sx) * 4;
          r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2];
        }
      }
      const o = offset + (py * PATCH + (flip ? PATCH - 1 - px : px)) * 3;
      out[o] = r * inv - 0.5; out[o + 1] = g * inv - 0.5; out[o + 2] = b * inv - 0.5;
    }
  }
}
