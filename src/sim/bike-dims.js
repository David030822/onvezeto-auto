// Cyclists (M7.3, #126): dimensions and pace, shared by the simulator (traffic.js) and the mesh
// (bike-mesh.js), which must keep three.js out of the simulator. Metres; a cyclist's record (x, z)
// is the middle of the bicycle, on the ground.
export const BIKE = Object.freeze({
  length: 1.8,
  width: 0.6,
  height: 1.75,              // rider's head
  wheelbase: 1.08,
  wheelRadius: 0.34,
  centre: 0.55,              // rear axle (the simulator's vehicle point) to the middle of the bicycle
  radius: 0.75,              // m, the circle the referee and the walls use for a cyclist
  speed: 5.5,                // m/s free riding speed (20 km/h), whatever the posted limit
  crank: 0.17,               // m crank length
  cadence: 0.21,             // crank turns per metre ridden (about 75 rpm at 20 km/h)
});
export const BIKE_COLORS = Object.freeze([0x2b6cb0, 0xc0392b, 0x1f8a5b, 0xe0a526, 0x6b4a9a, 0x24292e]);
