import * as THREE from 'three';
import { FoliageMaterial } from './FoliageMaterial';
import { createDistantSpruceTexture, createLeafTexture, createSpruceTexture, createTuftTexture } from './FoliageTextures';
import { fbm2, noise2, seededRandom } from './Noise';
import { createLeafyPlant, createSpruce, createSpruceImpostor, createSpruceStand, createTuft } from './Plants';
import { roadSection } from './Roadside';
import { Clearance, scatter, type Placement } from './Scatter';
import { runClock, type SceneryClock } from './SceneryClock';
import type { MountainTerrain } from './Terrain';
import type { TerrainMesh } from './TerrainMesh';

const { lerp, smoothstep } = THREE.MathUtils;

/** Stretches of the lap where the forest comes down to the road. */
const CORRIDORS = [[0.13, 0.33], [0.48, 0.66], [0.76, 0.9]] as const;
/** Above this altitude, only grass and rock (m). */
const TREE_LINE = 190;
/** Beyond this distance from the road, trees are planted by whole groups (m). */
const BACKGROUND = 135;
/** Steepest ground that holds a tree. */
const TREE_SLOPE = 0.8;
/** Steepest ground that holds a bush or a tuft: beyond it, the ground is drawn as bare rock. */
const UNDERGROWTH_SLOPE = 0.7;

/** Where trees may grow. The ground underneath is tinted from the same answer. */
export class Forest {
  constructor(private readonly terrain: MountainTerrain) {}

  /** Share of the ground covered by trees [0..1], ignoring obstacles. */
  density(x: number, z: number): number {
    const road = this.terrain.roadAt(x, z);
    const corridor = Math.max(...CORRIDORS.map(([from, to]) => (
      0.95 * smoothstep(road.u, from - 0.012, from + 0.008) * (1 - smoothstep(road.u, to - 0.008, to + 0.012))
    )));
    const groves = 0.95 * smoothstep(fbm2(x / 170 + 3.1, z / 170, 3), -0.13, 0.07);
    return lerp(corridor, groves, smoothstep(road.distance, 34, 95));
  }

  /** False on the road, in water, on cliffs, and where a tree would hide the lake. */
  allows(x: number, z: number, radius: number): boolean {
    const { terrain } = this;
    const road = terrain.roadAt(x, z);
    if (road.distance < terrain.halfRoad + radius + 1.6) return false;
    const water = terrain.waterAt(x, z);
    if (water.shore < radius * 0.5 + 1.2 || terrain.headwaterAt(x, z).shore < radius + 1) return false;
    // The lake stays visible from the road above it.
    if (water.halfWidth > 13 && water.shore < 70 && road.distance < 120) return false;
    return !this.onCliff(x, z, radius + 2);
  }

  /** True on a rock face, on its rounded top, or closer to its foot than the margin. */
  onCliff(x: number, z: number, margin: number): boolean {
    const wall = this.terrain.wallAt(x, z);
    if (!wall || wall.height < 1.5 || wall.distance > 40) return false;
    return wall.behind > -margin && wall.behind < 11 + wall.height * 0.17;
  }
}

const palette = (...colors: number[]): THREE.Color[] => colors.map(hex => new THREE.Color(hex));
const SPRUCE_TINTS = palette(0xffffff, 0xe9f2e4, 0xf6f0dc, 0xd4e2d4, 0xffffee);
const LEAF_TINTS = palette(0xf2f4dc, 0xe6eecb, 0xfaeebc, 0xd2e2c0);
const GRASS_TINTS = palette(0xe6eed0, 0xdfe6b4, 0xcfe0b8, 0xf6eabc);

/** Populations of the valley, as they are planted. */
interface Flora {
  spruces: Placement[];
  stands: Placement[];
  broadleaves: Placement[];
  bushes: Placement[];
  tufts: Placement[];
}

/** Trees, bushes and tall grass, planted on the ground as it is displayed. */
export function buildVegetation(terrain: MountainTerrain, ground: TerrainMesh, forest: Forest, clock: SceneryClock): THREE.Group {
  const flora = plant(terrain, ground, forest);
  const group = new THREE.Group();
  group.name = 'alpine-vegetation';
  const needles = new FoliageMaterial('alpine-spruce', createSpruceTexture(), clock, 0.0007);
  const picture = new FoliageMaterial('alpine-distant-spruce', createDistantSpruceTexture(), clock, 0.0004);
  const leaves = new FoliageMaterial('alpine-leaves', createLeafTexture(), clock, 0.0012);
  const grass = new FoliageMaterial('alpine-tall-grass', createTuftTexture(), clock, 0.09);
  const onAdd = (mesh: THREE.InstancedMesh): void => runClock(mesh, clock);
  const tree = { bareTrunk: 0.16, lobes: 9, slenderness: 2.7 };
  const bush = { bareTrunk: 0, lobes: 4, slenderness: 1.1 };
  group.add(
    scatter('alpine-spruces', flora.spruces, [
      { models: [createSpruce(1), createSpruce(2), createSpruce(3)], material: needles, until: 95 },
      { models: [createSpruceImpostor()], material: picture, until: Infinity },
    ], { cell: 64, castShadow: true, onAdd }),
    scatter('alpine-spruce-stands', flora.stands, [
      { models: [createSpruceStand(4), createSpruceStand(5)], material: picture, until: Infinity },
    ], { cell: 430, castShadow: false, onAdd }),
    scatter('alpine-broadleaves', flora.broadleaves, [
      { models: [7, 8, 9].map(seed => createLeafyPlant(seed, { ...tree, clusters: 150, size: 0.25 })), material: leaves, until: 120 },
      { models: [createLeafyPlant(7, { ...tree, clusters: 40, size: 0.42 })], material: leaves, until: Infinity },
    ], { cell: 100, castShadow: true, onAdd }),
    scatter('alpine-understory', flora.bushes, [
      { models: [10, 11].map(seed => createLeafyPlant(seed, { ...bush, clusters: 26, size: 0.4 })), material: leaves, until: 230 },
    ], { cell: 110, castShadow: true, onAdd }),
    scatter('alpine-tall-grass', flora.tufts, [
      { models: [createTuft()], material: grass, until: 150 },
    ], { cell: 80, castShadow: false, onAdd }),
  );
  return group;
}

function plant(terrain: MountainTerrain, ground: TerrainMesh, forest: Forest): Flora {
  const flora: Flora = { spruces: [], stands: [], broadleaves: [], bushes: [], tufts: [] };
  const random = seededRandom(20261024);
  const clearance = new Clearance(12);
  const pick = (tints: THREE.Color[]): THREE.Color => tints[Math.floor(random() * tints.length)]
    .clone().multiplyScalar(0.78 + random() * 0.3);
  const upright = (x: number, z: number, radius: number, height: number, sink: number): THREE.Matrix4 => (
    new THREE.Matrix4().makeRotationY(random() * Math.PI * 2).scale(new THREE.Vector3(radius, height, radius))
      .setPosition(x, ground.heightAt(x, z) - sink, z)
  );
  /** Rise of the ground per metre along x and z, measured over a given reach. */
  const slopeAt = (x: number, z: number, reach: number): [number, number] => [
    (ground.heightAt(x + reach, z) - ground.heightAt(x - reach, z)) / (2 * reach),
    (ground.heightAt(x, z + reach) - ground.heightAt(x, z - reach)) / (2 * reach),
  ];
  const addTree = (x: number, z: number): void => {
    // Groves of similar age, with a few younger trees.
    const age = (0.82 + 0.22 * noise2(x / 45 + 8, z / 45) + random() * 0.36) * (random() < 0.14 ? 0.55 : 1);
    const broadleaf = random() < 0.13 + 0.2 * noise2(x / 60, z / 60);
    const radius = (broadleaf ? 3.9 : 3.1) * age;
    if (!forest.allows(x, z, radius) || Math.hypot(...slopeAt(x, z, 2)) > TREE_SLOPE || !clearance.claim(x, z, radius * 0.6)) return;
    if (broadleaf) {
      flora.broadleaves.push({ matrix: upright(x, z, radius, radius * (2.4 + random() * 0.6), 0.25), tint: pick(LEAF_TINTS) });
    } else {
      flora.spruces.push({ matrix: upright(x, z, radius, radius * (4.7 + random() * 1.5), 0.25), tint: pick(SPRUCE_TINTS) });
    }
  };

  // Rows along the forest stretches first: the canopy must close up near the road.
  const { samples, halfRoad } = terrain;
  for (let i = 0; i < samples.length; i += 2) {
    const u = i / samples.length;
    if (!CORRIDORS.some(([from, to]) => u > from && u < to)) continue;
    const { centre, lateral } = roadSection(terrain, i);
    const outward = lateral.setY(0).normalize();
    for (const side of [-1, 1]) {
      for (let row = 0; row < 4; row++) {
        if (random() < 0.3) continue;
        const offset = side * (halfRoad + 5.8 + row * 6 + random() * 4.5);
        addTree(centre.x + outward.x * offset + (random() - 0.5) * 4, centre.z + outward.z * offset + (random() - 0.5) * 4);
      }
    }
  }
  forEachPlot(560, 6.4, random, (x, z) => {
    const chance = random();
    if (terrain.roadAt(x, z).distance < BACKGROUND && chance < forest.density(x, z) * 0.85) addTree(x, z);
  });
  forEachPlot(900, 12.5, random, (x, z) => {
    if (terrain.roadAt(x, z).distance < BACKGROUND || random() > forest.density(x, z)) return;
    const y = ground.heightAt(x, z);
    const [slopeX, slopeZ] = slopeAt(x, z, 7);
    if (y > TREE_LINE + 45 * noise2(x / 80, z / 80) || Math.hypot(slopeX, slopeZ) > TREE_SLOPE + 0.15 || !forest.allows(x, z, 9)) return;
    const radius = 7.5 + random() * 2.5;
    // Trees stay upright while the foot of the group follows the slope.
    const slope = new THREE.Matrix4().makeShear(slopeX, 0, 0, 0, 0, slopeZ);
    const matrix = slope.multiply(new THREE.Matrix4().makeRotationY(random() * Math.PI * 2))
      .scale(new THREE.Vector3(radius, 15 + random() * 6, radius)).setPosition(x, y - 0.6, z);
    flora.stands.push({ matrix, tint: pick(SPRUCE_TINTS) });
  });

  // Undergrowth and tall grass, only where the driver can see them.
  const grows = (x: number, z: number, radius: number): boolean => (
    terrain.roadAt(x, z).distance > halfRoad + 3.6 + radius && terrain.waterAt(x, z).shore > 1.6 + radius
      && !forest.onCliff(x, z, radius + 0.5) && Math.hypot(...slopeAt(x, z, 1.5)) < UNDERGROWTH_SLOPE
  );
  for (let i = 0; i < samples.length; i++) {
    const { centre, lateral } = roadSection(terrain, i);
    const outward = lateral.setY(0).normalize();
    const nearRoad = (nearest: number, furthest: number): [number, number] => {
      const offset = (random() < 0.5 ? -1 : 1) * (halfRoad + lerp(nearest, furthest, random() ** 1.8));
      const along = (random() - 0.5) * 3;
      return [centre.x + outward.x * offset + outward.z * along, centre.z + outward.z * offset - outward.x * along];
    };
    for (let k = 0; k < 12; k++) {
      const [x, z] = nearRoad(4.2, 34);
      const radius = 0.5 + random() * 0.6;
      if (noise2(x / 9 + 4, z / 9) + random() * 0.8 < 0.2 || !grows(x, z, radius * 0.5)) continue;
      flora.tufts.push({ matrix: upright(x, z, radius, radius * (0.6 + random() * 0.45), 0.05), tint: pick(GRASS_TINTS) });
    }
    const [x, z] = nearRoad(5.5, 34);
    const radius = 0.7 + random() * 1.2;
    if (random() < 0.2 + 0.5 * forest.density(x, z) && grows(x, z, radius) && clearance.claim(x, z, radius * 0.5)) {
      flora.bushes.push({ matrix: upright(x, z, radius, radius * (0.8 + random() * 0.4), 0.15), tint: pick(LEAF_TINTS) });
    }
  }
  return flora;
}

/** One random position in each square of a grid centred on the map. */
function forEachPlot(extent: number, size: number, random: () => number, visit: (x: number, z: number) => void): void {
  for (let gridX = -extent; gridX < extent; gridX += size) {
    for (let gridZ = -extent; gridZ < extent; gridZ += size) {
      visit(gridX + random() * size, gridZ + random() * size);
    }
  }
}
