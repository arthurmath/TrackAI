import * as THREE from 'three';
import type { MountainLandscape } from '../types';
import { CellField, noise2, noise3 } from './Noise';
import { wallStationAt, type RockWall, type RockWallStation } from './RockWalls';
import type { MountainTerrain } from './Terrain';

const { clamp, lerp, smoothstep } = THREE.MathUtils;

/** Distance between two columns of the face (m). */
const COLUMN = 1.25;
const FACE_ROWS = 44;
const CAP_ROWS = 7;
/** Columns per mesh, so that the part of the gorge out of sight is not drawn. */
const CHUNK = 48;
/** Depth of the foot of the face under the ground (m). */
const ROOT = 4;
/** A cliff leans back by this share of its height. */
const BATTER = 0.13;
/** Height above the road under which the rock may not come closer than its foot (m). */
const TRAFFIC_HEIGHT = 16;

const slabs = new CellField(64, 32, 71);
const blocks = new CellField(128, 64, 72);

/** Height of the tilted plane that carries the position, in about [-1, 1]. */
function facet(field: CellField, x: number, y: number, tilt: number): number {
  const { index, dx, dy } = field.locate(x, y);
  const [offset, tiltX, tiltY] = field.traits(index);
  return (offset - 0.5) * 1.4 + (dx * (tiltX - 0.5) + dy * (tiltY - 0.5)) * tilt;
}

/**
 * Relief of a cliff (m, positive towards the open side) at a distance along the
 * wall and a height: buttresses and gullies, then beds of rock, then broken blocks.
 */
export function cliffRelief(along: number, height: number): number {
  const buttress = 2.1 * noise2(along / 19, height / 70) + 1.1 * noise2(along / 8.3 + 40, height / 31);
  const gully = -3.2 * Math.max(0, 1 - Math.abs(noise2(along / 27 + 9.4, height / 110)) * 7) ** 2;
  // Beds of uneven thickness: each one stands proud of its neighbours by its own amount.
  const bed = (height + 2.2 * noise2(along / 34, height / 21 + 3)) / 5.2;
  const layer = Math.floor(bed);
  const standing = (index: number): number => noise2(along / 23 + index * 7.7, index * 3.31);
  const ledges = 1.15 * lerp(standing(layer), standing(layer + 1), smoothstep(bed - layer, 0.86, 1));
  const x = along + 0.8 * noise2(along / 3.1, height / 3.1);
  const y = height + 0.8 * noise2(along / 3.1 + 5, height / 3.1);
  return buttress + gully + ledges + 0.85 * facet(slabs, x / 5.4, y / 4.4, 1.5) + 0.32 * facet(blocks, x / 2.1, y / 1.8, 1.7);
}

interface Face {
  positions: Float32Array;
  normals: Float32Array;
  exposures: Float32Array;
  wetness: Float32Array;
  columns: number;
  rows: number;
}

/** Detailed rock in front of every wall, plus the natural arch over the road. */
export function buildRockFaces(terrain: MountainTerrain, landscape: MountainLandscape, material: THREE.Material): THREE.Group {
  const group = new THREE.Group();
  group.name = 'alpine-rock-faces';
  for (const wall of terrain.walls) addChunks(group, wall.name, buildFace(terrain, wall, landscape), material);
  group.add(buildArch(terrain, landscape.gorge.arch, material));
  return group;
}

function buildFace(terrain: MountainTerrain, wall: RockWall, { waterfall }: MountainLandscape): Face {
  const length = wall.stations[wall.stations.length - 1].along;
  const columns = Math.ceil(length / COLUMN) + 1;
  const rows = FACE_ROWS + CAP_ROWS;
  const count = columns * rows;
  const positions = new Float32Array(count * 3);
  const reliefs = new Float32Array(count);
  const heights = new Float32Array(count);
  let cursor = 0;
  for (let column = 0; column < columns; column++) {
    const along = Math.min(length, column * COLUMN);
    while (cursor < wall.stations.length - 2 && wall.stations[cursor + 1].along < along) cursor++;
    const span = wall.stations[cursor + 1].along - wall.stations[cursor].along;
    const station = wallStationAt(wall, cursor + (along - wall.stations[cursor].along) / span);
    const seed = wall.back === 'ridge' ? along + 700 : along;
    // Broken skyline rather than the smooth profile of the wall.
    const skyline = station.height + Math.min(station.height * 0.2, 5) * (noise2(seed / 13, 4.4) + 0.5 * noise2(seed / 4.7, 8.1));
    const rim = Math.max(0, Math.min(skyline, notch(terrain, station)));
    for (let row = 0; row < rows; row++) {
      const i = column * rows + row;
      const [x, y, z] = row < FACE_ROWS
        ? facePoint(terrain, station, seed, -ROOT + (rim + ROOT) * (row / (FACE_ROWS - 1)) ** 1.25, rim, reliefs, i)
        : capPoint(terrain, station, seed, rim, (row - FACE_ROWS + 1) / CAP_ROWS, reliefs, i);
      positions.set([x, y, z], i * 3);
      heights[i] = station.height > 0 ? clamp((y - station.baseY) / station.height, 0, 1) : 1;
    }
  }

  const normals = gridNormals(positions, columns, rows);
  const exposures = new Float32Array(count);
  const wetness = new Float32Array(count);
  for (let column = 0; column < columns; column++) {
    for (let row = 0; row < rows; row++) {
      const i = column * rows + row;
      // Hollows, and the bottom of the gorge, see less of the sky.
      const hollow = surroundings(reliefs, columns, rows, column, row) - reliefs[i];
      exposures[i] = clamp(1.02 - 0.24 * Math.max(-0.4, hollow), 0.3, 1.15) * lerp(0.62, 1, heights[i]);
      const x = positions[i * 3];
      const z = positions[i * 3 + 2];
      const spray = Math.hypot(x - waterfall.lip.x, z - waterfall.lip.z);
      wetness[i] = 0.95 * (1 - smoothstep(spray + 5 * noise2((x + z) / 6, positions[i * 3 + 1] / 11), 7, 24));
    }
  }
  return { positions, normals, exposures, wetness, columns, rows };
}

/** Height of the notch cut by the stream in the top of the cliff: unlimited away from the fall. */
function notch({ fall }: MountainTerrain, station: RockWallStation): number {
  const { lateral, forward } = fall.locate(station.x, station.z);
  if (Math.abs(forward) > 20) return Infinity;
  const beside = smoothstep(Math.abs(lateral), fall.halfWidth - 1, fall.halfWidth + 4);
  return fall.at(0).y - 0.6 - station.baseY + 16 * beside;
}

function facePoint(
  terrain: MountainTerrain, station: RockWallStation, seed: number, height: number, rim: number, reliefs: Float32Array, i: number,
): [number, number, number] {
  // Low walls are a few outcrops: their relief is reduced with them.
  const scale = smoothstep(rim, 1, 12);
  const relief = cliffRelief(seed, height + 40) * scale;
  reliefs[i] = relief;
  // The upper edge is worn: it rounds off instead of ending on a blade.
  const worn = 1.6 * scale * smoothstep(height, rim - 3.5, rim);
  const forward = Math.min(
    relief - Math.max(0, height) * BATTER - worn,
    height < TRAFFIC_HEIGHT ? 1.4 : 2.6,
    waterLimit(terrain, station, station.baseY + height),
  );
  return [station.x + station.nx * forward, station.baseY + height, station.z + station.nz * forward];
}

/** Rock may not stand in front of the falling water. */
function waterLimit({ fall }: MountainTerrain, station: RockWallStation, y: number): number {
  const { lateral, forward } = fall.locate(station.x, station.z);
  return Math.abs(forward) > 20 ? Infinity : fall.rockLimit(lateral, y) ?? Infinity;
}

/** Top of the cliff: leaves the rim, then dives under the ground of the plateau. */
function capPoint(
  terrain: MountainTerrain, station: RockWallStation, seed: number, rim: number, t: number, reliefs: Float32Array, i: number,
): [number, number, number] {
  const scale = smoothstep(rim, 1, 12);
  const edge = Math.min(
    cliffRelief(seed, rim + 40) * scale - rim * BATTER - 1.6 * scale, 2.6, waterLimit(terrain, station, station.baseY + rim),
  );
  const forward = edge - t * (9 + rim * 0.1);
  const x = station.x + station.nx * forward;
  const z = station.z + station.nz * forward;
  reliefs[i] = 0.8 * noise3(x / 4, t * 3, z / 4) * scale;
  const buried = terrain.heightAt(x, z) - 1.4;
  const crest = station.baseY + rim + reliefs[i] * (1 - t) + 0.35 * t * scale;
  return [x, lerp(crest, buried, smoothstep(t, 0.35, 1)), z];
}

/** Mean relief a few metres around a vertex, along both directions of the grid. */
function surroundings(reliefs: Float32Array, columns: number, rows: number, column: number, row: number): number {
  let sum = 0;
  for (const [dc, dr] of [[-3, 0], [3, 0], [0, -3], [0, 3], [-2, -2], [2, -2], [-2, 2], [2, 2]]) {
    sum += reliefs[clamp(column + dc, 0, columns - 1) * rows + clamp(row + dr, 0, rows - 1)];
  }
  return sum / 8;
}

/** Normals of the complete grid, so that two neighbouring chunks share the same ones. */
function gridNormals(positions: Float32Array, columns: number, rows: number): Float32Array {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(gridIndices(columns, rows));
  geometry.computeVertexNormals();
  return geometry.getAttribute('normal').array as Float32Array;
}

function gridIndices(columns: number, rows: number): number[] {
  const indices: number[] = [];
  for (let column = 0; column < columns - 1; column++) {
    for (let row = 0; row < rows - 1; row++) {
      const a = column * rows + row;
      const b = a + rows;
      // The open side is on the left of the column order.
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  return indices;
}

function addChunks(group: THREE.Group, name: string, face: Face, material: THREE.Material): void {
  const { columns, rows } = face;
  for (let first = 0, part = 0; first < columns - 1; first += CHUNK, part++) {
    const width = Math.min(CHUNK, columns - 1 - first) + 1;
    const from = first * rows;
    const to = (first + width) * rows;
    const surface = new Float32Array(width * rows * 3);
    for (let i = 0; i < width * rows; i++) {
      // Grass only takes hold on the rounded top of the cliff.
      surface[i * 3] = i % rows < FACE_ROWS - 3 ? -0.72 : 0;
      surface[i * 3 + 1] = face.wetness[from + i];
      surface[i * 3 + 2] = face.exposures[from + i];
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(face.positions.slice(from * 3, to * 3), 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(face.normals.slice(from * 3, to * 3), 3));
    geometry.setAttribute('color', ledgeTint(width * rows));
    geometry.setAttribute('surface', new THREE.BufferAttribute(surface, 3));
    geometry.setIndex(gridIndices(width, rows));
    addRock(group, `${name}-${part}`, geometry, material);
  }
}

/** Colour of the moss and grass that settle on flat ledges. */
function ledgeTint(count: number): THREE.BufferAttribute {
  const { r, g, b } = new THREE.Color(0x66713c);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) colors.set([r, g, b], i * 3);
  return new THREE.BufferAttribute(colors, 3);
}

function addRock(group: THREE.Group, name: string, geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

/** Natural bridge left standing between both walls of the gorge. */
function buildArch(
  terrain: MountainTerrain, { u, clearance }: MountainLandscape['gorge']['arch'], material: THREE.Material,
): THREE.Mesh {
  const index = Math.round(u * terrain.samples.length);
  const road = terrain.samples[index];
  const ahead = terrain.samples[index + 1];
  const length = Math.hypot(ahead.x - road.x, ahead.z - road.z);
  const forward = new THREE.Vector3((ahead.x - road.x) / length, 0, (ahead.z - road.z) / length);
  const side = new THREE.Vector3(forward.z, 0, -forward.x);
  const halfSpan = terrain.halfRoad + 13;
  // Each end has to disappear into its cliff, and both cliffs do not have the same height.
  const rims = [-1, 1].map(end => {
    const wall = terrain.wallAt(road.x + side.x * end * halfSpan, road.z + side.z * end * halfSpan);
    if (!wall) throw new Error(`Gorge arch: no rock face to rest on at u = ${u}.`);
    return wall.baseY + wall.height * 0.8 - road.y;
  });
  const rings = 44;
  const segments = 26;
  const positions = new Float32Array((rings + 1) * (segments + 1) * 3);
  const surface = new Float32Array((rings + 1) * (segments + 1) * 3);
  for (let ring = 0; ring <= rings; ring++) {
    const across = ring / rings * 2 - 1;
    // Slender at the crown, spreading into the cliffs at both ends.
    const root = Math.abs(across) ** 2.6;
    const underside = clearance * Math.sqrt(1 - 0.72 * across * across);
    const top = lerp(clearance + 5.2, Math.min(clearance + 11, rims[across < 0 ? 0 : 1]), root);
    const half = { height: Math.max(1.5, (top - underside) / 2), width: 4.2 + 5.5 * root };
    for (let segment = 0; segment <= segments; segment++) {
      const angle = segment / segments * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const s = across * halfSpan;
      // Squarer than an ellipse: a remnant of rock beds, not a tube.
      const square = 1 / Math.max(Math.abs(cos), Math.abs(sin)) ** 0.55;
      const rough = 1.5 * noise3(s / 6.5 + 3, sin * 1.6, cos * 1.6 + 7) + 0.8 * noise3(s / 2.6, sin * 3.4, cos * 3.4)
        + 0.5 * facet(slabs, s / 3.4 + 20, angle * 1.9, 1.5);
      const rise = sin * square * half.height + half.height;
      const depth = cos * square * half.width + rough * cos;
      // The underside is only eroded upwards: the free height stays guaranteed.
      const y = underside + rise + (sin > 0 ? rough * sin : Math.abs(rough) * -sin * 0.8);
      const i = ring * (segments + 1) + segment;
      positions.set([
        road.x + side.x * s + forward.x * depth,
        road.y + y,
        road.z + side.z * s + forward.z * depth,
      ], i * 3);
      surface.set([-0.6, 0.12 * Math.max(0, -sin), clamp(0.72 + 0.3 * sin + 0.12 * rough, 0.35, 1.05)], i * 3);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', ledgeTint(positions.length / 3));
  geometry.setAttribute('surface', new THREE.BufferAttribute(surface, 3));
  geometry.setIndex(gridIndices(rings + 1, segments + 1));
  geometry.computeVertexNormals();
  // First and last vertices of a ring are the same point: share their normal too.
  const normals = geometry.getAttribute('normal');
  for (let ring = 0; ring <= rings; ring++) {
    const a = ring * (segments + 1);
    const b = a + segments;
    const normal = new THREE.Vector3().fromBufferAttribute(normals, a)
      .add(new THREE.Vector3().fromBufferAttribute(normals, b)).normalize();
    normals.setXYZ(a, normal.x, normal.y, normal.z);
    normals.setXYZ(b, normal.x, normal.y, normal.z);
  }
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'alpine-gorge-arch';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}
