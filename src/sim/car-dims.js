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
