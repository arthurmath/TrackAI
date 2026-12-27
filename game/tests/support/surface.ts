import type * as THREE from 'three';

/**
 * Edges of a square ground that do not join exactly two triangles, its outer border aside.
 * Neighbouring cells do not match there: the sky would show through the ground.
 */
export function countCracks(geometry: THREE.BufferGeometry, size: number): number {
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!index) throw new Error('countCracks: an indexed geometry is required.');
  const uses = new Map<number, number>();
  for (let i = 0; i < index.count; i += 3) {
    for (let k = 0; k < 3; k++) {
      const [a, b] = [index.getX(i + k), index.getX(i + (k + 1) % 3)];
      const edge = Math.min(a, b) * position.count + Math.max(a, b);
      uses.set(edge, (uses.get(edge) ?? 0) + 1);
    }
  }
  let cracks = 0;
  for (const [edge, count] of uses) {
    const [a, b] = [Math.floor(edge / position.count), edge % position.count];
    const onBorder = [0, 2].some(axis => {
      const [p, q] = [position.getComponent(a, axis), position.getComponent(b, axis)];
      return p === q && Math.abs(p) === size / 2;
    });
    if (count !== (onBorder ? 1 : 2)) cracks++;
  }
  return cracks;
}

const CELL = 8;
const key = (column: number, row: number): number => (column + 4096) * 8192 + row + 4096;

/**
 * Vertical probe through the triangles of some meshes. Independent from the game code,
 * so that it can check what is really displayed.
 */
export class Surface {
  private readonly triangles: number[][] = [];
  private readonly cells = new Map<number, number[]>();

  constructor(...geometries: THREE.BufferGeometry[]) {
    for (const geometry of geometries) this.add(geometry);
  }

  private add(geometry: THREE.BufferGeometry): void {
    const position = geometry.getAttribute('position');
    const index = geometry.getIndex();
    if (!index) throw new Error('Surface: an indexed geometry is required.');
    for (let i = 0; i < index.count; i += 3) {
      const triangle = [0, 1, 2].flatMap(k => {
        const vertex = index.getX(i + k);
        return [position.getX(vertex), position.getY(vertex), position.getZ(vertex)];
      });
      const [ax, , az, bx, , bz, cx, , cz] = triangle;
      const id = this.triangles.push(triangle) - 1;
      for (let column = Math.floor(Math.min(ax, bx, cx) / CELL); column <= Math.floor(Math.max(ax, bx, cx) / CELL); column++) {
        for (let row = Math.floor(Math.min(az, bz, cz) / CELL); row <= Math.floor(Math.max(az, bz, cz) / CELL); row++) {
          const cell = this.cells.get(key(column, row));
          if (cell) cell.push(id); else this.cells.set(key(column, row), [id]);
        }
      }
    }
  }

  /** Altitude of every layer crossed at a position, in no particular order. */
  heightsAt(x: number, z: number): number[] {
    const heights: number[] = [];
    for (const id of this.cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = this.triangles[id];
      const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      if (Math.abs(area) < 1e-12) continue;
      const v = ((x - ax) * (cz - az) - (z - az) * (cx - ax)) / area;
      const w = ((z - az) * (bx - ax) - (x - ax) * (bz - az)) / area;
      if (v >= -1e-9 && w >= -1e-9 && v + w <= 1 + 1e-9) heights.push(ay + v * (by - ay) + w * (cy - ay));
    }
    return heights;
  }

  /** Highest layer at a position, or -Infinity where there is none. */
  topAt(x: number, z: number): number {
    return Math.max(-Infinity, ...this.heightsAt(x, z));
  }
}
