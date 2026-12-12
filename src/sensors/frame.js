// Camera geometry without three.js (M4.2): perception runs in Web Workers and must not import
// three (test/boundary.test.js), so it works on plain camera frames instead of RGBDCamera objects.
//
// A frame is anything with these fields; an RGBDCamera after a capture is one:
//   width, height   image size in pixels
//   rgba            colour, linear, rows bottom-up as WebGL returns them (see pixelIndex)
//   depth           metres along the view axis, row 0 = top
//   tanHalf         tan of half the vertical field of view
//   matrix          the camera's world matrix, 16 numbers, column-major (three.js layout)
//
// Course link: backProject() inverts the perspective projection, then applies the camera's pose
// (rotation and translation) to get from camera to world coordinates.

/** Index into frame.rgba of pixel (x, y), y measured from the top. */
export function pixelIndex(frame, x, y) {
  return ((frame.height - 1 - y) * frame.width + x) * 4;
}

/** World position of pixel (x, y) at view depth d; writes out.x, out.y, out.z. */
export function backProject(frame, x, y, d, out) {
  const W = frame.width, H = frame.height, m = frame.matrix;
  const nx = ((x + 0.5) / W) * 2 - 1, ny = 1 - ((y + 0.5) / H) * 2;
  const cx = nx * d * frame.tanHalf * (W / H), cy = ny * d * frame.tanHalf, cz = -d;
  out.x = m[0] * cx + m[4] * cy + m[8] * cz + m[12];
  out.y = m[1] * cx + m[5] * cy + m[9] * cz + m[13];
  out.z = m[2] * cx + m[6] * cy + m[10] * cz + m[14];
  return out;
}
