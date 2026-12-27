import * as THREE from 'three';

/** Lattice step count across the whole ground. Half of the smallest cell, to hold cell centres. */
const LATTICE = 2048;
const SMALLEST_CELL = 2;
const LARGEST_CELL = 64;

export interface TerrainVertex {
  height: number;
  /** Height met by the car, where it differs from the displayed one. */
  solidHeight: number;
  color: THREE.Color;
  /** Gravel, wetness and light exposure: see GroundMaterial. */
  surface: readonly [gravel: number, wetness: number, exposure: number];
}

export interface TerrainMesh {
  geometry: THREE.BufferGeometry;
  /** Same triangles at their solid height, for the physics only. */
  solid: THREE.BufferGeometry;
  /**
   * Height of the triangle under a position. Far from the road the mesh is coarser
   * than the relief it samples: whatever stands on the ground must stand on this one.
   */
  heightAt(x: number, z: number): number;
}

/**
 * Ground mesh refined only where it matters. Cells are split until they respect
 * `cellSize`, then drawn as fans that include every neighbouring vertex on their
 * outline: different levels meet without cracks or hidden skirts.
 */
export function buildTerrainMesh(
  size: number,
  cellSize: (x: number, z: number, cell: number) => number,
  vertexAt: (x: number, z: number) => TerrainVertex,
): TerrainMesh {
  const unit = size / LATTICE;
  const world = (i: number): number => i * unit - size / 2;
  const cells: { x: number; z: number; span: number; firstIndex: number; lastIndex: number }[] = [];
  const split = (x: number, z: number, span: number): void => {
    const wanted = cellSize(world(x + span / 2), world(z + span / 2), span * unit);
    if (span > LARGEST_CELL || (span > SMALLEST_CELL && span * unit > wanted)) {
      const half = span / 2;
      split(x, z, half);
      split(x + half, z, half);
      split(x, z + half, half);
      split(x + half, z + half, half);
    } else cells.push({ x, z, span, firstIndex: 0, lastIndex: 0 });
  };
  split(0, 0, LATTICE);

  const positions: number[] = [];
  const solidPositions: number[] = [];
  const colors: number[] = [];
  const surfaces: number[] = [];
  const known = new Map<number, number>();
  const vertex = (x: number, z: number): number => {
    const key = x + z * (LATTICE + 1);
    const existing = known.get(key);
    if (existing !== undefined) return existing;
    const index = known.size;
    known.set(key, index);
    const { height, solidHeight, color, surface } = vertexAt(world(x), world(z));
    positions.push(world(x), height, world(z));
    solidPositions.push(world(x), solidHeight, world(z));
    colors.push(color.r, color.g, color.b);
    surfaces.push(...surface);
    return index;
  };
  for (const { x, z, span } of cells) {
    vertex(x, z);
    vertex(x + span, z);
    vertex(x, z + span);
    vertex(x + span, z + span);
  }

  const indices: number[] = [];
  // Corners are complete at this point, so an outline lookup never misses a neighbour.
  const corners = new Map(known);
  // A corner can only be the origin of a single cell.
  const origins = new Map<number, (typeof cells)[number]>();
  for (const cell of cells) {
    const { x, z, span } = cell;
    origins.set(x + z * (LATTICE + 1), cell);
    cell.firstIndex = indices.length;
    const outline: number[] = [];
    const walk = (startX: number, startZ: number, stepX: number, stepZ: number): void => {
      for (let i = 0; i < span; i++) {
        const index = corners.get(startX + stepX * i + (startZ + stepZ * i) * (LATTICE + 1));
        if (index !== undefined) outline.push(index);
      }
    };
    walk(x, z, 0, 1);
    walk(x, z + span, 1, 0);
    walk(x + span, z + span, 0, -1);
    walk(x + span, z, -1, 0);
    const centre = vertex(x + span / 2, z + span / 2);
    outline.forEach((index, i) => indices.push(centre, index, outline[(i + 1) % outline.length]));
    cell.lastIndex = indices.length;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('surface', new THREE.Float32BufferAttribute(surfaces, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const solid = new THREE.BufferGeometry();
  solid.setAttribute('position', new THREE.Float32BufferAttribute(solidPositions, 3));
  solid.setIndex(geometry.index);

  const heightAt = (x: number, z: number): number => {
    const latticeX = THREE.MathUtils.clamp((x + size / 2) / unit, 0, LATTICE - 1e-6);
    const latticeZ = THREE.MathUtils.clamp((z + size / 2) / unit, 0, LATTICE - 1e-6);
    for (let span = SMALLEST_CELL; span <= LARGEST_CELL; span *= 2) {
      const cell = origins.get(Math.floor(latticeX / span) * span + Math.floor(latticeZ / span) * span * (LATTICE + 1));
      if (cell?.span !== span) continue;
      for (let i = cell.firstIndex; i < cell.lastIndex; i += 3) {
        const height = heightInTriangle(positions, indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3, x, z);
        if (height !== undefined) return height;
      }
    }
    throw new Error(`Terrain: no ground at (${x.toFixed(1)}, ${z.toFixed(1)}).`);
  };
  return { geometry, solid, heightAt };
}

/** Interpolated height of a triangle seen from above, or undefined outside of it. */
function heightInTriangle(positions: number[], a: number, b: number, c: number, x: number, z: number): number | undefined {
  const abX = positions[b] - positions[a];
  const abZ = positions[b + 2] - positions[a + 2];
  const acX = positions[c] - positions[a];
  const acZ = positions[c + 2] - positions[a + 2];
  const area = abX * acZ - abZ * acX;
  const v = ((x - positions[a]) * acZ - (z - positions[a + 2]) * acX) / area;
  const w = ((z - positions[a + 2]) * abX - (x - positions[a]) * abZ) / area;
  // A small tolerance: positions on a shared edge must belong to one of its sides.
  if (v < -1e-6 || w < -1e-6 || v + w > 1 + 1e-6) return undefined;
  return positions[a + 1] + v * (positions[b + 1] - positions[a + 1]) + w * (positions[c + 1] - positions[a + 1]);
}
