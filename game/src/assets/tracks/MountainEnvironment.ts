import * as THREE from 'three';
import type { TrackDefinition } from './types';
import { buildBoulders } from './mountain/Boulders';
import { buildBridges } from './mountain/Bridges';
import { GroundMaterial } from './mountain/GroundMaterial';
import { fbm2 } from './mountain/Noise';
import { buildVerges } from './mountain/Roadside';
import { buildRockFaces } from './mountain/RockFaces';
import type { SceneryClock } from './mountain/SceneryClock';
import { MountainTerrain } from './mountain/Terrain';
import { buildTerrainMesh, type TerrainVertex } from './mountain/TerrainMesh';
import { buildVegetation, Forest } from './mountain/Vegetation';
import { buildWater } from './mountain/Water';

const { lerp, smoothstep } = THREE.MathUtils;

/**
 * Alpine valley around the road: rocky gorge, waterfall, river, lake and forests.
 * Returns the geometries that the car can touch. They are the displayed ones, except
 * for the ground hidden by the asphalt: see ROAD_CLEARANCE.
 */
export function buildMountainEnvironment(
  group: THREE.Group, samples: THREE.Vector3[], def: TrackDefinition,
): THREE.BufferGeometry[] {
  if (!def.landscape) throw new Error(`Track ${def.id}: the 'alpine-forest' scenery needs a landscape.`);
  const environment = new THREE.Group();
  environment.name = 'alpine-forest-environment';
  group.add(environment);

  const clock: SceneryClock = { value: 0 };
  const terrain = new MountainTerrain(samples, def.landscape, def.roadWidth, def.banking);
  const forest = new Forest(terrain);
  const material = new GroundMaterial();

  const ground = buildTerrainMesh(def.groundSize, cellSize(terrain), groundVertex(terrain, forest));
  const valley = new THREE.Mesh(ground.geometry, material);
  valley.name = 'alpine-valley-terrain';
  valley.receiveShadow = true;
  const verges = buildVerges(terrain, material);
  const cliffs = buildRockFaces(terrain, def.landscape, material);
  const bridges = buildBridges(terrain);
  environment.add(
    valley, verges, cliffs, bridges,
    buildBoulders(terrain, ground, material),
    buildWater(terrain, clock),
    buildVegetation(terrain, ground, forest, clock),
  );
  const touchable = [verges, ...cliffs.children, ...bridges.children].map(child => (child as THREE.Mesh).geometry);
  return [ground.solid, ...touchable];
}

/** Fine mesh where the car passes and along the water, coarse on the summits. */
function cellSize(terrain: MountainTerrain): (x: number, z: number) => number {
  return (x, z) => {
    const near = Math.min(
      terrain.roadAt(x, z).distance - terrain.halfRoad,
      terrain.waterAt(x, z).shore,
      terrain.wallAt(x, z)?.distance ?? Infinity,
    );
    return near < 14 ? 2.6 : near < 60 ? 5.2 : near < 180 ? 10.4 : near < 520 ? 20.8 : 41;
  };
}

/**
 * On a hard landing the suspension reaches through the asphalt. Solid ground right under
 * it would push the car back up, so it is kept out of reach there (m).
 */
const ROAD_CLEARANCE = 4;

const MEADOW = new THREE.Color(0x6f8246);
const PASTURE = new THREE.Color(0x84864f);
const UNDERWOOD = new THREE.Color(0x54533a);

/** Height, vegetation tint and surface of the ground at any position. */
function groundVertex(terrain: MountainTerrain, forest: Forest): (x: number, z: number) => TerrainVertex {
  return (x, z) => {
    const road = terrain.roadAt(x, z);
    const { shore } = terrain.waterAt(x, z);
    const wall = terrain.wallAt(x, z);
    const height = terrain.heightAt(x, z);
    const shade = forest.density(x, z) * smoothstep(road.distance, terrain.halfRoad + 3, terrain.halfRoad + 9);
    const color = MEADOW.clone()
      .lerp(PASTURE, smoothstep(height + 40 * fbm2(x / 90, z / 90, 3), 40, 150))
      .lerp(UNDERWOOD, 0.75 * shade);
    // Rubble gathers at the foot of the cliffs.
    const scree = wall && wall.height > 4 ? smoothstep(wall.behind, -7, -1) * (1 - smoothstep(wall.distance, 8, 14)) : 0;
    const shoulder = 1 - smoothstep(road.distance - terrain.halfRoad, 2.6, 5);
    // The bottom of the gorge only sees a strip of sky.
    const enclosed = wall ? smoothstep(wall.height, 6, 30) * (1 - smoothstep(wall.distance, 4, 26)) : 0;
    const covered = 1 - smoothstep(road.distance, terrain.halfRoad, terrain.halfRoad + 1);
    return {
      height,
      solidHeight: height - ROAD_CLEARANCE * covered,
      color,
      surface: [
        Math.max(1 - smoothstep(shore, 1, 5), shoulder, scree),
        1 - smoothstep(shore, 0, 1.4),
        lerp(1, 0.62, enclosed) * lerp(1, 0.72, shade),
      ],
    };
  };
}
