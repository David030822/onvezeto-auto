// The car's dimensions (M2.1), shared by the mesh (car-mesh.js) and the simulator, which must not
// import three.js. Metres; the origin is the centre of the rear axle on the ground.
export const CAR = Object.freeze({
  length: 4.6,
  width: 1.9,
  height: 1.65,
  wheelbase: 2.8,
  track: 1.6,
  wheelRadius: 0.36,
  wheelWidth: 0.25,
  rearOverhang: 0.85,         // rear bumper behind the rear axle
});

// Car colours for the traffic and the parked cars: muted, so the lamps and the ego car stand out.
export const CAR_COLORS = Object.freeze([0xb9bdc0, 0x2d3236, 0x8a2f2a, 0x2f4f78, 0xd8d6cf, 0x5d6b4a, 0x8c7a5b, 0x4a4f5c]);
