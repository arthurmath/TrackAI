/** Deterministic randomness shared by the mountain terrain, rock faces and textures. */

/** Repeatable sequence: the landscape is identical on every lap and in every preview. */
export function seededRandom(seed: number): () => number {
  let value = seed;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

const PERMUTATION = ((): Uint8Array => {
  const random = seededRandom(20261024);
  const values = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  // Doubled so that nested lookups never need a second wrap.
  return Uint8Array.from({ length: 512 }, (_, i) => values[i & 255]);
})();

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

function gradient2(hash: number, x: number, y: number): number {
  const u = hash & 1 ? -x : x;
  const v = hash & 2 ? -y : y;
  // Four diagonals plus four axes: enough directions to hide the lattice.
  return hash & 4 ? u + v : (hash & 8 ? u : v) * 1.4142;
}

function gradient3(hash: number, x: number, y: number, z: number): number {
  const h = hash & 15;
  const u = h < 8 ? x : y;
  const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
  return (h & 1 ? -u : u) + (h & 2 ? -v : v);
}

/** Gradient noise in about [-1, 1]. Tiles every `period` units (powers of two, 256 at most). */
export function noise2(x: number, y: number, period = 256, periodY = period): number {
  const cellX = Math.floor(x);
  const cellY = Math.floor(y);
  const fx = x - cellX;
  const fy = y - cellY;
  const wrap = period - 1;
  const wrapY = periodY - 1;
  // Any other period would still give a plausible noise, but with a seam in every texture.
  if (period & wrap || periodY & wrapY) throw new RangeError(`noise2: ${period} x ${periodY} is not a pair of powers of two.`);
  const y0 = cellY & wrapY;
  const y1 = (cellY + 1) & wrapY;
  const a = PERMUTATION[cellX & wrap];
  const b = PERMUTATION[(cellX + 1) & wrap];
  const u = fade(fx);
  const v = fade(fy);
  return mix(
    mix(gradient2(PERMUTATION[a + y0], fx, fy), gradient2(PERMUTATION[b + y0], fx - 1, fy), u),
    mix(gradient2(PERMUTATION[a + y1], fx, fy - 1), gradient2(PERMUTATION[b + y1], fx - 1, fy - 1), u),
    v,
  );
}

/** Three-dimensional gradient noise in about [-1, 1], used to sculpt overhanging rock. */
export function noise3(x: number, y: number, z: number): number {
  const cellX = Math.floor(x);
  const cellY = Math.floor(y);
  const cellZ = Math.floor(z);
  const fx = x - cellX;
  const fy = y - cellY;
  const fz = z - cellZ;
  const y0 = cellY & 255;
  const z0 = cellZ & 255;
  const z1 = (cellZ + 1) & 255;
  const a = PERMUTATION[cellX & 255] + y0;
  const b = PERMUTATION[(cellX + 1) & 255] + y0;
  const a0 = PERMUTATION[a];
  const a1 = PERMUTATION[(a + 1) & 511];
  const b0 = PERMUTATION[b];
  const b1 = PERMUTATION[(b + 1) & 511];
  const u = fade(fx);
  const v = fade(fy);
  const layer = (zi: number, dz: number): number => mix(
    mix(gradient3(PERMUTATION[a0 + zi], fx, fy, dz), gradient3(PERMUTATION[b0 + zi], fx - 1, fy, dz), u),
    mix(gradient3(PERMUTATION[a1 + zi], fx, fy - 1, dz), gradient3(PERMUTATION[b1 + zi], fx - 1, fy - 1, dz), u),
    v,
  );
  return mix(layer(z0, fz), layer(z1, fz - 1), fade(fz));
}

/** Octave sum in about [-1, 1]. Tiles when its first octave does. */
export function fbm2(x: number, y: number, octaves: number, period = 256): number {
  let sum = 0;
  let total = 0;
  let amplitude = 1;
  let scale = 1;
  for (let i = 0; i < octaves; i++) {
    // The offset stops every octave from sharing the zeros of the integer lattice.
    sum += amplitude * noise2(x * scale + i * 17.31, y * scale + i * 9.73, Math.min(256, period * scale));
    total += amplitude;
    amplitude *= 0.5;
    scale *= 2;
  }
  return sum / total;
}

/** Sharp crests in [0, 1]: each octave only adds detail where the previous one is high. */
export function ridged2(x: number, y: number, octaves: number): number {
  let sum = 0;
  let total = 0;
  let amplitude = 1;
  let scale = 1;
  let weight = 1;
  for (let i = 0; i < octaves; i++) {
    const crest = (1 - Math.abs(noise2(x * scale + i * 31.7, y * scale + i * 12.9))) ** 2;
    sum += amplitude * crest * weight;
    total += amplitude;
    weight = Math.min(1, crest * 1.6);
    amplitude *= 0.5;
    scale *= 2;
  }
  return sum / total;
}

export interface CellHit {
  /** Cell containing the position. */
  index: number;
  /** Distance to the centre of the cell. */
  distance: number;
  /** 0 on the border shared with the closest neighbouring cell. */
  border: number;
  /** Vector from the position to the centre. */
  dx: number;
  dy: number;
}

/** Irregular cells (Voronoi) that repeat every columns x rows: fractured rock, pebbles, foam. */
export class CellField {
  /** Overwritten by every query: this is called once per pixel or per vertex. */
  private readonly hit: CellHit = { index: 0, distance: 0, border: 0, dx: 0, dy: 0 };
  private readonly centres: Float32Array;
  private readonly random: [number, number, number][];

  constructor(private readonly columns: number, private readonly rows: number, seed: number) {
    const random = seededRandom(seed);
    // The first draws of close seeds are correlated.
    for (let i = 0; i < 8; i++) random();
    this.centres = Float32Array.from({ length: columns * rows * 2 }, () => 0.08 + random() * 0.84);
    this.random = Array.from({ length: columns * rows }, () => [random(), random(), random()]);
  }

  /** Distance to the border found by the latest query. */
  get lastBorder(): number {
    return this.hit.border;
  }

  locate(x: number, y: number): Readonly<CellHit> {
    const column = Math.floor(x);
    const row = Math.floor(y);
    let nearest = Infinity;
    let second = Infinity;
    const { hit, columns, rows, centres } = this;
    for (let j = -1; j <= 1; j++) {
      const wrappedRow = ((row + j) % rows + rows) % rows;
      for (let i = -1; i <= 1; i++) {
        const index = wrappedRow * columns + ((column + i) % columns + columns) % columns;
        const dx = column + i + centres[index * 2] - x;
        const dy = row + j + centres[index * 2 + 1] - y;
        const distanceSq = dx * dx + dy * dy;
        if (distanceSq < nearest) {
          second = nearest;
          nearest = distanceSq;
          hit.index = index;
          hit.dx = dx;
          hit.dy = dy;
        } else if (distanceSq < second) second = distanceSq;
      }
    }
    hit.distance = Math.sqrt(nearest);
    hit.border = Math.sqrt(second) - hit.distance;
    return hit;
  }

  /** Three constant random numbers of a cell. */
  traits(index: number): readonly [number, number, number] {
    return this.random[index];
  }
}
