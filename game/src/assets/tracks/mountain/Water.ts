import * as THREE from 'three';
import { noise2, seededRandom } from './Noise';
import type { RiverStation } from './RiverPath';
import { runClock, type SceneryClock } from './SceneryClock';
import { channelHeight, type MountainTerrain } from './Terrain';
import { MistMaterial, RiverMaterial, WaterfallMaterial } from './WaterMaterial';

const { clamp, lerp, smoothstep } = THREE.MathUtils;

const COLUMNS = 34;

/** River, lake, waterfall and spray. Purely visual: nothing here is solid. */
export function buildWater(terrain: MountainTerrain, clock: SceneryClock): THREE.Group {
  const group = new THREE.Group();
  group.name = 'alpine-water';
  const river = new RiverMaterial(clock);
  addSurface(group, 'alpine-river', riverGeometry(terrain, terrain.river, true), river, 1);
  addSurface(group, 'alpine-headwater', riverGeometry(terrain, terrain.headwater, false), river, 1);
  addSurface(group, 'alpine-waterfall', waterfallGeometry(terrain), new WaterfallMaterial(clock), 2);
  group.add(buildMist(terrain, clock));
  group.children.forEach(child => runClock(child, clock));
  return group;
}

/** Transparent layers are drawn from the bed of the river to the spray above it. */
function addSurface(
  group: THREE.Group, name: string, geometry: THREE.BufferGeometry, material: THREE.Material, renderOrder: number,
): void {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.receiveShadow = true;
  mesh.renderOrder = renderOrder;
  group.add(mesh);
}

/** Turbulence is born in the rapids and under the fall, then fades downstream. */
function turbulences(stations: readonly RiverStation[], terrain: MountainTerrain): number[] {
  const [impactX, , impactZ] = terrain.fall.place(0, terrain.fall.at(1).forward, 0);
  let carried = 0;
  return stations.map(({ x, z, grade, halfWidth }) => {
    const impact = 1 - smoothstep(Math.hypot(x - impactX, z - impactZ), 3, 26);
    const local = Math.max(smoothstep(grade, 0.02, 0.2), impact * 0.45) * smoothstep(20 / halfWidth, 0.5, 1);
    carried = Math.max(local, carried * 0.84);
    return carried;
  });
}

/** Ribbon that overlaps both banks: the ground itself draws the shoreline. */
function riverGeometry(terrain: MountainTerrain, stations: readonly RiverStation[], closedEnd: boolean): THREE.BufferGeometry {
  const positions: number[] = [];
  const flows: number[] = [];
  const depths: number[] = [];
  const indices: number[] = [];
  const turbulence = turbulences(stations, terrain);
  const [impactX, , impactZ] = terrain.fall.place(0, terrain.fall.at(1).forward, 0);
  let rows = 0;
  const addRow = (index: number, beyond: number): void => {
    const station = stations[index];
    const before = stations[Math.max(0, index - 1)];
    const after = stations[Math.min(stations.length - 1, index + 1)];
    const length = Math.hypot(after.x - before.x, after.z - before.z);
    const dx = (after.x - before.x) / length;
    const dz = (after.z - before.z) / length;
    const reach = station.halfWidth * 1.25 + 2;
    const speed = (0.35 + 5.2 * Math.sqrt(Math.min(station.grade, 0.4))) * clamp(7 / station.halfWidth, 0.12, 1.2);
    for (let column = 0; column <= COLUMNS; column++) {
      const across = (column / COLUMNS * 2 - 1) * reach;
      const x = station.x + dx * beyond + dz * across;
      const z = station.z + dz * beyond - dx * across;
      const impact = 1 - smoothstep(Math.hypot(x - impactX, z - impactZ), 4, 14);
      const water = stations === terrain.headwater ? terrain.headwaterAt(x, z) : terrain.waterAt(x, z);
      const turbulent = turbulence[clamp(Math.round(water.station), 0, stations.length - 1)];
      positions.push(x, water.y, z);
      flows.push(across, station.along + beyond, speed, Math.max(turbulent, impact));
      depths.push(water.y - channelHeight(water));
    }
    if (rows > 0) {
      for (let column = 0; column < COLUMNS; column++) {
        const a = (rows - 1) * (COLUMNS + 1) + column;
        const b = a + COLUMNS + 1;
        indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    rows++;
  };
  const extend = (index: number, sign: 1 | -1): number[] => {
    const reach = stations[index].halfWidth * 1.1 + 2;
    const steps = Math.ceil(reach / 4);
    return Array.from({ length: steps }, (_, i) => sign * reach * (i + 1) / steps);
  };
  extend(0, -1).reverse().forEach(beyond => addRow(0, beyond));
  stations.forEach((_, index) => addRow(index, 0));
  if (closedEnd) extend(stations.length - 1, 1).forEach(beyond => addRow(stations.length - 1, beyond));

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('flow', new THREE.Float32BufferAttribute(flows, 4));
  geometry.setAttribute('depth', new THREE.Float32BufferAttribute(depths, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** Three sheets of water, the front ones being narrower and more broken. */
function waterfallGeometry({ fall }: MountainTerrain): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const falls: number[] = [];
  const indices: number[] = [];
  const rows = 56;
  const columns = 12;
  for (let layer = 0; layer < 3; layer++) {
    const start = positions.length / 3;
    for (let row = 0; row <= rows; row++) {
      const fallen = row / rows;
      const { forward, y, time } = fall.at(fallen);
      const spread = fall.halfWidth * (1 - layer * 0.16) * lerp(0.94, 1.22, fallen);
      for (let column = 0; column <= columns; column++) {
        const across = column / columns * 2 - 1;
        const lateral = across * spread + layer * 0.4 * Math.sin(layer * 2.4);
        const billow = 0.55 * fallen * noise2(lateral / 2.7 + layer * 9, y / 9);
        positions.push(...fall.place(lateral, forward + billow + layer * lerp(0.12, 0.55, fallen), y - 0.05 * across * across));
        uvs.push(column / columns, fallen);
        falls.push(lateral, time, fallen, layer);
      }
    }
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const a = start + row * (columns + 1) + column;
        const b = a + columns + 1;
        indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('fall', new THREE.Float32BufferAttribute(falls, 4));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** Spray at the foot of the fall and on its ledge, plus a thin veil over the pool. */
function buildMist({ fall }: MountainTerrain, clock: SceneryClock): THREE.InstancedMesh {
  const random = seededRandom(77);
  const between = (low: number, high: number): number => lerp(low, high, random());
  const drifts: number[] = [];
  const puffs: number[] = [];
  const matrices: THREE.Matrix4[] = [];
  const add = (lateral: number, forward: number, y: number, size: number, opacity: number, rise: number, away: number): void => {
    const [x, , z] = fall.place(lateral, forward, y);
    const [tipX, , tipZ] = fall.place(lateral * 1.5, forward + away, y);
    matrices.push(new THREE.Matrix4().makeScale(size, size, size).setPosition(x, y, z));
    drifts.push(tipX - x, rise, tipZ - z);
    puffs.push(between(3.2, 6.2), random(), size, opacity);
  };
  const foot = fall.at(1);
  for (let i = 0; i < 44; i++) {
    add(between(-6, 6), foot.forward + between(-2, 3), foot.y + between(0.4, 2.5), between(5, 10), between(0.3, 0.6), between(1.5, 6), between(1, 8));
  }
  const ledge = fall.at(1 - (fall.ledgeY - foot.y) / fall.drop);
  for (let i = 0; i < 14; i++) {
    add(between(-4.5, 4.5), ledge.forward + between(0, 1), ledge.y + between(-1, 1), between(2.5, 5), between(0.3, 0.55), between(-3, 1), between(1, 3));
  }
  for (let i = 0; i < 12; i++) {
    add(between(-12, 12), foot.forward + between(4, 22), foot.y + between(1.5, 4), between(13, 20), between(0.12, 0.22), between(0.5, 2.5), between(2, 6));
  }
  const geometry = new THREE.PlaneGeometry(1, 1);
  geometry.setAttribute('drift', new THREE.InstancedBufferAttribute(new Float32Array(drifts), 3));
  geometry.setAttribute('puff', new THREE.InstancedBufferAttribute(new Float32Array(puffs), 4));
  const mist = new THREE.InstancedMesh(geometry, new MistMaterial(clock), matrices.length);
  matrices.forEach((matrix, i) => mist.setMatrixAt(i, matrix));
  mist.name = 'alpine-waterfall-mist';
  mist.renderOrder = 3;
  mist.computeBoundingSphere();
  return mist;
}
