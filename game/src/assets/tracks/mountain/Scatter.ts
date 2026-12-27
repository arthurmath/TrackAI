import * as THREE from 'three';

/** One object of a scattered population. */
export interface Placement {
  matrix: THREE.Matrix4;
  tint: THREE.Color;
}

/** Look of a population within a range of distances. */
export interface Detail {
  /** Variants: every square of the map uses one of them. */
  models: readonly THREE.BufferGeometry[];
  material: THREE.Material;
  /** Distance beyond which the next look takes over, or nothing at all (m). */
  until: number;
}

export interface ScatterOptions {
  /** Side of the squares drawn, culled and simplified separately (m). */
  cell: number;
  castShadow: boolean;
  onAdd?: (mesh: THREE.InstancedMesh) => void;
}

/**
 * Draws a population with few calls while keeping it cullable: one instanced mesh per
 * square of the map, replaced by a lighter one as the camera moves away. All the looks
 * of a square share the same instances, so nothing moves when they are swapped.
 */
export function scatter(
  name: string, placements: readonly Placement[], details: readonly Detail[], { cell, castShadow, onAdd }: ScatterOptions,
): THREE.Group {
  const group = new THREE.Group();
  group.name = name;
  const squares = new Map<string, Placement[]>();
  for (const placement of placements) {
    const { elements } = placement.matrix;
    const key = `${Math.floor(elements[12] / cell)}:${Math.floor(elements[14] / cell)}`;
    const square = squares.get(key);
    if (square) square.push(placement); else squares.set(key, [placement]);
  }
  let variant = 0;
  for (const [key, members] of squares) {
    const matrices = new THREE.InstancedBufferAttribute(new Float32Array(members.length * 16), 16);
    const tints = new THREE.InstancedBufferAttribute(new Float32Array(members.length * 3), 3);
    members.forEach(({ matrix, tint }, i) => {
      matrix.toArray(matrices.array, i * 16);
      tint.toArray(tints.array, i * 3);
    });
    const lod = new THREE.LOD();
    lod.name = `${name}-${key}`;
    let from = 0;
    let bounds: THREE.Sphere | undefined;
    for (const { models, material, until } of details) {
      const mesh = new THREE.InstancedMesh(models[variant % models.length], material, 0);
      mesh.name = lod.name;
      mesh.count = members.length;
      mesh.instanceMatrix = matrices;
      mesh.instanceColor = tints;
      if (!bounds) {
        mesh.computeBoundingSphere();
        bounds = mesh.boundingSphere!;
        lod.position.copy(bounds.center);
      }
      mesh.boundingSphere = bounds;
      // Instances hold world positions: the offset of the square is cancelled.
      mesh.position.copy(bounds.center).negate();
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      onAdd?.(mesh);
      lod.addLevel(mesh, from, from > 0 ? 0.06 : 0);
      from = until;
    }
    if (from < Infinity) lod.addLevel(new THREE.Object3D(), from, 0.06);
    group.add(lod);
    variant++;
  }
  return group;
}

/** Reserves room for each object, whatever the order in which they are placed. */
export class Clearance {
  private readonly cells = new Map<number, { x: number; z: number; radius: number }[]>();

  /** `cell` must be at least the sum of the two largest radii. */
  constructor(private readonly cell: number) {}

  /** Books the place and returns true, unless something already stands too close. */
  claim(x: number, z: number, radius: number): boolean {
    const column = Math.floor(x / this.cell);
    const row = Math.floor(z / this.cell);
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const near = this.cells.get(this.key(column + i, row + j));
        if (near?.some(other => Math.hypot(other.x - x, other.z - z) < other.radius + radius)) return false;
      }
    }
    const key = this.key(column, row);
    const cell = this.cells.get(key);
    if (cell) cell.push({ x, z, radius }); else this.cells.set(key, [{ x, z, radius }]);
    return true;
  }

  private key(column: number, row: number): number {
    return (column + 5000) * 10000 + row + 5000;
  }
}
