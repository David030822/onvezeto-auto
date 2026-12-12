// Training labels for sliding windows (M4.2). Ported from the drone
// (reference/felderito-dron/src/detector.js, labelWindow). It reads ground truth, through the
// visible objects from visible.js, so it lives in src/truth/ and is used for training labels and
// scoring only (CLAUDE.md rule 1).

/**
 * Label for one window given the visible objects:
 *   the object's class if one of a matching size is centred in it,
 *   `background` if no object is near it, -1 if ambiguous (skipped in training).
 * @param {{x: number, y: number, win: number, stride: number}} win
 * @param {{cls: number, px: number, py: number, size: number}[]} visible  from visibleObjects()
 */
export function labelWindow(win, visible, background = 0) {
  const cx = win.x + win.win / 2, cy = win.y + win.win / 2;
  let label = background;
  for (const g of visible) {
    const dx = Math.abs(g.px - cx), dy = Math.abs(g.py - cy);
    if (dx > win.win * 0.75 || dy > win.win * 0.75) continue;        // not near this window
    const centred = dx <= win.stride * 0.55 && dy <= win.stride * 0.55;
    const fits = g.size >= win.win * 0.35 && g.size <= win.win * 1.3;
    if (centred && fits) return g.cls;
    label = -1;
  }
  return label;
}
