// The city as a scene: layout from city.js, meshes from the world/ builders, light and fog.
// Same shape as the placeholder world ({ group, background, fog }), plus the layout itself,
// which is ground truth (CLAUDE.md rule 1): main.js hands it to the simulator and the minimap,
// never to perception, driving or safety.
import * as THREE from 'three';
import { generateCity, citySummary } from './city.js';
import { makeSolidMaterial } from './geometry.js';
import { buildRoadMesh } from './roads.js';
import { buildLaneGraph, laneSummary } from './lanes.js';
import { buildLaneOverlay } from './lane-debug.js';
import { layoutBuildings, buildBuildingMesh, buildingSummary } from './buildings.js';
import { layoutGreenery, buildGreeneryMeshes, greenerySummary } from './greenery.js';
import { layoutMarkings, buildMarkingMesh, markingSummary } from './markings.js';
import { layoutParking, parkingSummary } from './parking.js';
import { buildStreetLights } from './sky.js';

const SKY = 0xbfdcf2;
export const FOG_NEAR = 150, FOG_FAR = 800;

export function createCityWorld(seed, { showLanes = false } = {}) {
  const city = generateCity(seed);
  const lanes = buildLaneGraph(city);
  const markings = layoutMarkings(city);
  const built = layoutBuildings(city);
  const green = layoutGreenery(city, built, markings.crossings);
  const parking = layoutParking(city, green.objects, markings.crossings);
  const group = new THREE.Group();
  const solid = makeSolidMaterial();

  const roads = buildRoadMesh(city, solid, { parks: built.parks, paths: green.paths, bays: parking.bays });
  group.add(roads.mesh);
  const paint = buildMarkingMesh(city, markings);
  group.add(paint.mesh);
  const houses = buildBuildingMesh(city, built, solid);
  group.add(houses.mesh);
  const trees = buildGreeneryMeshes(city, green, solid);
  for (const mesh of trees.meshes) group.add(mesh);
  // The lane overlay is always built and only shown on request (#lanes, or the K key).
  const laneOverlay = buildLaneOverlay(lanes);
  laneOverlay.visible = showLanes;
  group.add(laneOverlay);

  // Light from the drone (createWorld()): sky-blue hemisphere light and a warm sun from the
  // south-east, high enough that streets are lit between tall buildings.
  //
  // Fog is part of the colour image the networks see (CLAUDE.md), so these numbers are fixed here
  // and shared by the main view and every sensor camera. The drone used 70–300 m on a 360 m
  // island; here it starts at 150 m, beyond anything the car must recognise (25–30 m, PLAN.md §4)
  // and beyond the sensors' 110 m range, and closes at 800 m so the far side of the city fades.
  const hemi = new THREE.HemisphereLight(0xdcefff, 0x6b5d45, 1.15);
  group.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1d6, 2.1);
  sun.position.set(0.55, 1, 0.35);
  group.add(sun);
  // Dusk and night (M7.2, sky.js): the street lamps' glow, hidden by day.
  const streetLights = buildStreetLights(green.objects.filter((o) => o.cls === 'lamp'));
  group.add(streetLights);

  return {
    group, city, lanes, laneOverlay, hemi, sun, streetLights, crossings: markings.crossings, buildings: built.buildings, parks: built.parks, objects: green.objects, parked: parking.cars, bays: parking.bays, seed,
    summary: {
      ...citySummary(city), ...laneSummary(lanes), ...markingSummary(markings), ...buildingSummary(built), ...greenerySummary(green), ...parkingSummary(parking),
      triangles: roads.triangles + paint.triangles + houses.triangles + trees.triangles,
    },
    background: new THREE.Color(SKY),
    fog: new THREE.Fog(SKY, FOG_NEAR, FOG_FAR),
  };
}
