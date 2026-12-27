export interface PlanPoint { readonly x: number; readonly z: number }

export interface PolylineHit {
  distance: number;
  /** Index of the first point of the nearest segment. */
  index: number;
  /** Position on that segment [0..1]. */
  t: number;
}

const BLOCK_SEGMENTS = 16;

/**
 * Exact nearest point on a line seen in plan (road, river, foot of a rock face).
 * Each block of segments is skipped as soon as its bounding circle is too far, and
 * nothing is allocated before the answer: the landscape asks this question several
 * hundred thousand times while loading.
 */
export class PolylineIndex {
  /** Per segment: start x, start z, direction x, direction z, 1 / squared length. */
  private readonly segments: Float64Array;
  /** Per block: centre x, centre z, radius. */
  private readonly blocks: Float64Array;
  private readonly segmentCount: number;
  /** Block of the previous answer. Queries are neighbours, so it is the best place to start. */
  private lastBlock = 0;

  constructor(points: readonly PlanPoint[], closed = false) {
    this.segmentCount = closed ? points.length : points.length - 1;
    if (this.segmentCount < 1) throw new Error('PolylineIndex: at least two points are required.');
    this.segments = new Float64Array(this.segmentCount * 5);
    for (let i = 0; i < this.segmentCount; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const lengthSq = dx * dx + dz * dz;
      this.segments.set([a.x, a.z, dx, dz, lengthSq > 0 ? 1 / lengthSq : 0], i * 5);
    }
    this.blocks = new Float64Array(Math.ceil(this.segmentCount / BLOCK_SEGMENTS) * 3);
    for (let block = 0; block * 3 < this.blocks.length; block++) {
      const start = block * BLOCK_SEGMENTS;
      const members = Array.from(
        { length: Math.min(BLOCK_SEGMENTS, this.segmentCount - start) + 1 },
        (_, i) => points[(start + i) % points.length],
      );
      const x = members.reduce((sum, point) => sum + point.x, 0) / members.length;
      const z = members.reduce((sum, point) => sum + point.z, 0) / members.length;
      const radius = Math.max(...members.map(point => Math.hypot(point.x - x, point.z - z)));
      this.blocks.set([x, z, radius], block * 3);
    }
  }

  nearest(x: number, z: number): PolylineHit {
    const best = { distance: Infinity, index: 0, t: 0 };
    this.scan(this.lastBlock, x, z, best);
    const { blocks } = this;
    let nearestBlock = this.lastBlock;
    for (let block = 0; block * 3 < blocks.length; block++) {
      if (block === this.lastBlock) continue;
      const dx = x - blocks[block * 3];
      const dz = z - blocks[block * 3 + 1];
      const reach = best.distance + blocks[block * 3 + 2];
      if (dx * dx + dz * dz <= reach * reach && this.scan(block, x, z, best)) nearestBlock = block;
    }
    this.lastBlock = nearestBlock;
    return best;
  }

  /** Improves the answer with the segments of a block, and tells whether it did. */
  private scan(block: number, x: number, z: number, best: PolylineHit): boolean {
    const { segments } = this;
    const start = block * BLOCK_SEGMENTS;
    const end = Math.min(this.segmentCount, start + BLOCK_SEGMENTS);
    let lowest = best.distance * best.distance;
    let improved = false;
    for (let i = start; i < end; i++) {
      const o = i * 5;
      const px = x - segments[o];
      const pz = z - segments[o + 1];
      const dx = segments[o + 2];
      const dz = segments[o + 3];
      const t = Math.max(0, Math.min(1, (px * dx + pz * dz) * segments[o + 4]));
      const distanceSq = (px - t * dx) ** 2 + (pz - t * dz) ** 2;
      if (distanceSq < lowest) {
        lowest = distanceSq;
        best.index = i;
        best.t = t;
        improved = true;
      }
    }
    if (improved) best.distance = Math.sqrt(lowest);
    return improved;
  }
}
