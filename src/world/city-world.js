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

const SKY = 0xbfdcf2;

export function createCityWorld(seed, { showLanes = false } = {}) {
  const city = generateCity(seed);
  const lanes = buildLaneGraph(city);
  const markings = layoutMarkings(city);
  const built = layoutBuildings(city);
  const green = layoutGreenery(city, built, markings.crossings);
  const group = new THREE.Group();
  const solid = makeSolidMaterial();

  const roads = buildRoadMesh(city, solid, { parks: built.parks, paths: green.paths });
  group.add(roads.mesh);
  const paint = buildMarkingMesh(city, markings);
  group.add(paint.mesh);
  const houses = buildBuildingMesh(city, built, solid);
  group.add(houses.mesh);
  const trees = buildGreeneryMeshes(city, green, solid);
  for (const mesh of trees.meshes) group.add(mesh);
  if (showLanes) group.add(buildLaneOverlay(lanes));

  // Light from the drone (createWorld()). Fog distances are a first guess for a 700 m city and
  // are settled in M1.6: the fog is part of what the cameras see, so it is chosen once and kept.
  group.add(new THREE.HemisphereLight(0xdcefff, 0x6b5d45, 1.15));
  const sun = new THREE.DirectionalLight(0xfff1d6, 2.1);
  sun.position.set(0.55, 1, 0.35);
  group.add(sun);

  return {
    group, city, lanes, crossings: markings.crossings, buildings: built.buildings, parks: built.parks, objects: green.objects, seed,
    summary: {
      ...citySummary(city), ...laneSummary(lanes), ...markingSummary(markings), ...buildingSummary(built), ...greenerySummary(green),
      triangles: roads.triangles + paint.triangles + houses.triangles + trees.triangles,
    },
    background: new THREE.Color(SKY),
    fog: new THREE.Fog(SKY, 250, 1400),
  };
}
