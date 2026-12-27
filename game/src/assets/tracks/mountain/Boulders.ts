import * as THREE from 'three';
import { noise3, seededRandom } from './Noise';
import { roadSection } from './Roadside';
import { Clearance, scatter, type Placement } from './Scatter';
import type { MountainTerrain } from './Terrain';
import type { TerrainMesh } from './TerrainMesh';

const { clamp, lerp } = THREE.MathUtils;

/** Weathered block of radius 1: a sphere cut by a few planes, then eroded. `detail` subdivides its faces. */
export function createBoulder(seed: number, wetness: number, detail: number): THREE.BufferGeometry {
  const random = seededRandom(seed);
  for (let i = 0; i < 5; i++) random();
  const cuts = Array.from({ length: 11 }, () => {
    const azimuth = random() * Math.PI * 2;
    const sine = random() * 2 - 1;
    const cosine = Math.sqrt(1 - sine * sine);
    return { normal: new THREE.Vector3(Math.cos(azimuth) * cosine, sine, Math.sin(azimuth) * cosine), depth: 0.6 + random() * 0.32 };
  });
  const sphere = new THREE.IcosahedronGeometry(1, detail);
  const source = sphere.getAttribute('position');
  // The sphere has separate triangles: vertices are merged to get smooth normals.
  const merged = new Map<string, number>();
  const positions: number[] = [];
  const colors: number[] = [];
  const surfaces: number[] = [];
  const indices: number[] = [];
  const point = new THREE.Vector3();
  const moss = new THREE.Color(0x66713c);
  for (let i = 0; i < source.count; i++) {
    point.fromBufferAttribute(source, i).normalize();
    const key = `${point.x.toFixed(4)},${point.y.toFixed(4)},${point.z.toFixed(4)}`;
    let index = merged.get(key);
    if (index === undefined) {
      index = merged.size;
      merged.set(key, index);
      let radius = 1;
      for (const { normal, depth } of cuts) {
        const facing = point.dot(normal);
        if (facing > 0.05) radius = Math.min(radius, depth / facing);
      }
      const erosion = noise3(point.x * 2.1 + seed, point.y * 2.1, point.z * 2.1) * 0.09
        + noise3(point.x * 5.3, point.y * 5.3 + seed, point.z * 5.3) * 0.045;
      radius = Math.min(1, radius + erosion);
      positions.push(point.x * radius, point.y * radius, point.z * radius);
      colors.push(moss.r, moss.g, moss.b);
      surfaces.push(-0.68, wetness, clamp(0.72 + erosion * 2 + point.y * 0.32, 0.3, 1.1));
    }
    indices.push(index);
  }
  sphere.dispose();
  const geometry = new THREE.BufferGeometry();
  geometry.name = `boulder-${seed}`;
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('surface', new THREE.Float32BufferAttribute(surfaces, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** Fallen blocks under the cliffs, stones in the river bed and isolated rocks in the meadows. */
export function buildBoulders(terrain: MountainTerrain, ground: TerrainMesh, material: THREE.Material): THREE.Group {
  const random = seededRandom(4242);
  const clearance = new Clearance(6);
  const dry: Placement[] = [];
  const wet: Placement[] = [];
  const block = (x: number, y: number, z: number, size: number): Placement => ({
    matrix: new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler((random() - 0.5) * 0.9, random() * Math.PI * 2, (random() - 0.5) * 0.9)),
      new THREE.Vector3(size, size * (0.6 + random() * 0.3), size * (0.7 + random() * 0.3)),
    ),
    tint: new THREE.Color(1, 1, 1),
  });
  const addDry = (x: number, z: number, size: number): void => {
    if (terrain.roadAt(x, z).distance < terrain.halfRoad + 2.9 + size) return;
    if (terrain.waterAt(x, z).shore < size * 0.5 || !clearance.claim(x, z, size * 0.7)) return;
    dry.push(block(x, ground.heightAt(x, z) + size * lerp(0.02, 0.28, random()), z, size));
  };

  for (const wall of terrain.walls) {
    for (const station of wall.stations) {
      if (station.height < 5) continue;
      for (let k = 0; k < 2; k++) {
        // Mostly rubble, and a few large blocks where there is room for them.
        const size = 0.3 + random() ** 3 * 2.4;
        const away = 0.6 + random() ** 2 * 7;
        const along = (random() - 0.5) * 3;
        addDry(station.x + station.nx * away - station.nz * along, station.z + station.nz * away + station.nx * along, size);
      }
    }
  }
  terrain.samples.forEach((_, i) => {
    if (i % 5) return;
    const { centre, lateral } = roadSection(terrain, i);
    const outward = lateral.setY(0).normalize();
    for (const side of [-1, 1]) {
      const offset = side * (terrain.halfRoad + 4.5 + random() ** 1.5 * 42);
      if (random() < 0.55) addDry(centre.x + outward.x * offset, centre.z + outward.z * offset, 0.35 + random() ** 3 * 2.1);
    }
  });
  terrain.river.forEach((station, i) => {
    const next = terrain.river[Math.min(terrain.river.length - 1, i + 1)];
    const length = Math.hypot(next.x - station.x, next.z - station.z) || 1;
    const across = { x: (next.z - station.z) / length, z: -(next.x - station.x) / length };
    // Rapids break on blocks; still water only has a few along its banks.
    const count = station.grade > 0.04 ? 3 : 1;
    for (let k = 0; k < count; k++) {
      const share = station.grade > 0.04 && random() < 0.6 ? (random() * 2 - 1) * 0.85 : (random() < 0.5 ? -1 : 1) * (0.88 + random() * 0.32);
      const x = station.x + across.x * station.halfWidth * share;
      const z = station.z + across.z * station.halfWidth * share;
      const size = 0.3 + random() ** 2.2 * 1.35;
      if (random() < 0.35 || terrain.roadAt(x, z).distance < terrain.halfRoad + 5 || !clearance.claim(x, z, size * 0.75)) continue;
      const water = terrain.waterAt(x, z);
      const bed = ground.heightAt(x, z);
      wet.push(block(x, Math.max(bed + size * 0.1, water.y - size * lerp(0.05, 0.45, random())), z, size));
    }
  });

  const blocks = (name: string, placements: Placement[], seeds: number[], wetness: number): THREE.Group => scatter(name, placements, [
    { models: seeds.map(seed => createBoulder(seed, wetness, 4)), material, until: 95 },
    { models: seeds.map(seed => createBoulder(seed, wetness, 1)), material, until: 480 },
  ], { cell: 95, castShadow: true });
  const group = new THREE.Group();
  group.name = 'alpine-boulders';
  group.add(blocks('alpine-roadside-rocks', dry, [11, 12, 13, 14], 0), blocks('alpine-river-stones', wet, [15, 16, 17], 0.55));
  return group;
}
