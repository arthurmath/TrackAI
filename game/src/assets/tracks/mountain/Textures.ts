import * as THREE from 'three';
import { CellField, fbm2, noise2, seededRandom } from './Noise';

const { clamp, lerp, smoothstep } = THREE.MathUtils;

/** Relief (arbitrary unit) and tone [0..1] of a surface that repeats in both directions. */
interface Relief {
  size: number;
  /** Slope encoded as 1, as a share of the total height per texel. */
  steepest: number;
  height: Float32Array;
  tone: Float32Array;
}

/**
 * Pixels are kept between two builds of the landscape (menu preview, then race).
 * Each build still owns its texture objects, hence its GPU memory.
 */
const pixelCache = new Map<string, { size: number; pixels: Uint8Array<ArrayBuffer> }>();

function cachedTexture(name: string, create: () => { size: number; pixels: Uint8Array<ArrayBuffer> }): THREE.DataTexture {
  let entry = pixelCache.get(name);
  if (!entry) {
    entry = create();
    pixelCache.set(name, entry);
  }
  const texture = new THREE.DataTexture(entry.pixels, entry.size, entry.size);
  texture.name = name;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

function reliefTexture(name: string, create: () => Relief): THREE.DataTexture {
  return cachedTexture(name, () => {
    const relief = create();
    return { size: relief.size, pixels: packRelief(relief) };
  });
}

/** RG: slope, B: tone, A: height. Unlike a normal, a slope can be averaged by mipmaps and summed. */
function packRelief({ size, steepest, height, tone }: Relief): Uint8Array<ArrayBuffer> {
  let low = Infinity;
  let high = -Infinity;
  for (const value of height) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  const scale = 1 / (high - low);
  const slopeScale = 127.5 * scale / (2 * steepest);
  const pixels = new Uint8Array(size * size * 4);
  const wrap = size - 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const slopeX = height[y * size + ((x + 1) & wrap)] - height[y * size + ((x - 1) & wrap)];
      const slopeY = height[((y + 1) & wrap) * size + x] - height[((y - 1) & wrap) * size + x];
      pixels[i * 4] = clamp(127.5 + slopeX * slopeScale, 0, 255);
      pixels[i * 4 + 1] = clamp(127.5 + slopeY * slopeScale, 0, 255);
      pixels[i * 4 + 2] = clamp(tone[i] * 255, 0, 255);
      pixels[i * 4 + 3] = (height[i] - low) * scale * 255;
    }
  }
  return pixels;
}

function createRelief(
  size: number, steepest: number, shade: (u: number, v: number) => readonly [height: number, tone: number],
): Relief {
  const relief: Relief = { size, steepest, height: new Float32Array(size * size), tone: new Float32Array(size * size) };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      [relief.height[i], relief.tone[i]] = shade(x / size, y / size);
    }
  }
  return relief;
}

/** Height of the tilted plane that carries the position: rock breaks along flat faces. */
function facet(field: CellField, x: number, y: number, tilt: number): number {
  const { index, dx, dy } = field.locate(x, y);
  const [offset, tiltX, tiltY] = field.traits(index);
  return offset - 0.5 + dx * (tiltX - 0.5) * tilt + dy * (tiltY - 0.5) * tilt;
}

/** Fractured limestone: flat facets at three scales, broken by a few open joints. */
export function createRockTexture(): THREE.DataTexture {
  return reliefTexture('alpine-rock-detail', () => {
    const slabs = new CellField(4, 6, 11);
    const blocks = new CellField(11, 17, 12);
    const chips = new CellField(31, 43, 13);
    return createRelief(512, 0.1, (u, v) => {
      const roughX = noise2(u * 32, v * 32, 32) + 0.6 * noise2(u * 64, v * 64, 64);
      const roughY = noise2(u * 32 + 3.7, v * 32 + 1.3, 32) + 0.6 * noise2(u * 64 + 7.1, v * 64, 64);
      const warp = 0.3 * noise2(u * 4, v * 4, 4);
      const slab = facet(slabs, u * 4 + warp + roughX * 0.035, v * 6 + warp + roughY * 0.035, 1.8);
      const open = smoothstep(noise2(u * 8 + 1.7, v * 8, 8), -0.05, 0.35);
      const joint = open * (1 - smoothstep(slabs.lastBorder, 0, 0.06));
      const block = facet(blocks, u * 11 + warp * 2 + roughX * 0.07, v * 17 + warp * 2 + roughY * 0.07, 2.2);
      const chip = facet(chips, u * 31 + roughX * 0.12, v * 43 + roughY * 0.12, 2.4);
      const grain = fbm2(u * 16, v * 16, 5, 16);
      const stain = fbm2(u * 4, v * 2, 5, 2);
      return [
        slab * 0.55 + block * 0.24 + chip * 0.08 + grain * 0.26 - joint * 0.28,
        0.56 + slab * 0.1 + block * 0.12 + chip * 0.09 + grain * 0.28 + stain * 0.2 - joint * 0.24,
      ];
    });
  });
}

/**
 * Relief of a whole mountainside: large broken faces parted by gullies that run down the
 * slope, over beds of slightly different greys. Small bumps only show in the tone: as
 * relief, they would all look the same size from afar and turn the rock into crumpled paper.
 */
export function createMassifTexture(): THREE.DataTexture {
  return reliefTexture('alpine-massif-relief', () => {
    const faces = new CellField(7, 4, 61);
    const shards = new CellField(17, 10, 62);
    const chips = new CellField(41, 27, 63);
    return createRelief(256, 0.09, (u, v) => {
      const warpX = 0.5 * noise2(u * 4, v * 4, 4) + 0.22 * noise2(u * 16, v * 16, 16) + 0.12 * noise2(u * 64, v * 64, 64);
      const warpY = 0.5 * noise2(u * 4 + 1.7, v * 4 + 2.9, 4) + 0.22 * noise2(u * 16 + 5.1, v * 16, 16) + 0.12 * noise2(u * 64 + 9.3, v * 64, 64);
      const face = facet(faces, u * 7 + warpX, v * 4 + warpY, 1.9);
      const shard = facet(shards, u * 17 + warpX * 1.6, v * 10 + warpY * 1.6, 2.1);
      const chip = facet(chips, u * 41 + warpX * 2, v * 27 + warpY * 2, 2.2);
      const gully = Math.max(0, 1 - Math.abs(noise2(u * 8 + warpX, v * 2 + warpY * 0.3, 8, 2)) * 5) ** 2;
      const runnel = Math.max(0, 1 - Math.abs(noise2(u * 32 + warpX * 2, v * 4 + warpY * 0.5, 32, 4)) * 4) ** 2;
      const bed = noise2(u * 4 + warpX * 0.4, v * 16 + warpY * 1.5, 4, 16);
      const grain = fbm2(u * 32, v * 32, 3, 32);
      const stain = fbm2(u * 8 + 6.2, v * 4, 4, 4);
      return [
        face * 0.6 + shard * 0.14 + chip * 0.02 - gully * 0.36 - runnel * 0.05,
        0.55 + face * 0.18 + shard * 0.16 + chip * 0.12 + grain * 0.16 + stain * 0.24 + bed * 0.12 - gully * 0.2 - runnel * 0.12,
      ];
    });
  });
}

/** Short alpine turf seen from above: overlapping blades, the last ones on top. */
export function createGrassTexture(): THREE.DataTexture {
  return reliefTexture('alpine-grass-detail', () => {
    const size = 512;
    const relief = createRelief(size, 0.5, (u, v) => [0.1 * noise2(u * 16, v * 16, 16), 0.3]);
    const random = seededRandom(53);
    const blades = 10500;
    for (let i = 0; i < blades; i++) {
      const depth = i / blades;
      const x = random() * size;
      const y = random() * size;
      // Blades of the same tuft lean the same way.
      const lean = noise2(x / size * 8, y / size * 8, 8) * Math.PI * 2.2 + (random() - 0.5) * 1.7;
      const length = 12 + random() * 26;
      const tuft = 0.5 + 0.5 * noise2(x / size * 4 + 2.2, y / size * 4, 4);
      const tone = lerp(0.34, 0.74, depth) + (random() - 0.5) * 0.24 + (tuft - 0.5) * 0.06;
      const bend = (random() - 0.5) * 0.9;
      for (let step = 0; step < length; step++) {
        const along = step / length;
        const angle = lean + bend * along;
        const px = x + Math.cos(angle) * step;
        const py = y + Math.sin(angle) * step;
        const halfWidth = 1.35 * (1 - along * 0.75);
        for (let side = -1; side <= 1; side++) {
          if (Math.abs(side) > halfWidth) continue;
          const tx = Math.floor(px - Math.sin(angle) * side) & (size - 1);
          const ty = Math.floor(py + Math.cos(angle) * side) & (size - 1);
          const texel = ty * size + tx;
          relief.height[texel] = depth * 0.75 + along * 0.35 - Math.abs(side) * 0.09;
          relief.tone[texel] = tone * (0.72 + 0.4 * along);
        }
      }
    }
    return relief;
  });
}

/** Water-worn stones of three sizes over dark sand. */
export function createGravelTexture(): THREE.DataTexture {
  return reliefTexture('alpine-gravel-detail', () => {
    const layers = [
      { cells: 9, share: 0.42, height: 0.62, field: new CellField(9, 9, 31) },
      { cells: 20, share: 0.62, height: 0.34, field: new CellField(20, 20, 32) },
      { cells: 46, share: 1, height: 0.15, field: new CellField(46, 46, 33) },
    ];
    return createRelief(512, 0.12, (u, v) => {
      const warpX = noise2(u * 16, v * 16, 16);
      const warpY = noise2(u * 16 + 9.1, v * 16, 16);
      const grain = noise2(u * 128, v * 128, 128);
      // The largest stone present at this place hides the smaller ones.
      for (const { cells, share, height, field } of layers) {
        const stone = field.locate(u * cells + warpX * 0.22, v * cells + warpY * 0.22);
        const [presence, tone, size] = field.traits(stone.index);
        const rim = (stone.border - 0.06) / (0.3 + size * 0.35);
        if (presence > share || rim <= 0) continue;
        const dome = Math.sqrt(1 - (1 - Math.min(1, rim)) ** 2);
        return [height * (0.35 + 0.65 * dome), 0.3 + tone * 0.42 + dome * 0.1 + grain * 0.06];
      }
      return [0, 0.2 + grain * 0.05];
    });
  });
}

/** Ripples (slope), foam network (tone) and calmer swell (height). */
export function createWaterTexture(): THREE.DataTexture {
  return reliefTexture('alpine-water-detail', () => {
    const bubbles = new CellField(9, 9, 41);
    const froth = new CellField(26, 26, 42);
    return createRelief(256, 0.05, (u, v) => {
      const warpX = noise2(u * 8, v * 8, 8);
      const warpY = noise2(u * 8 + 5.3, v * 8 + 2.9, 8);
      const large = bubbles.locate(u * 9 + warpX * 0.8, v * 9 + warpY * 0.8);
      const lace = 1 - smoothstep(large.border, 0.02, 0.32);
      const fine = froth.locate(u * 26 + warpX, v * 26 + warpY);
      const foam = lace * 0.7 + (1 - smoothstep(fine.border, 0.03, 0.4)) * 0.3 + 0.12 * warpX;
      return [fbm2(u * 8 + warpX * 0.25, v * 8 + warpY * 0.25, 4, 8), clamp(foam, 0, 1)];
    });
  });
}

/** Roughly squared stones in level courses, for the standard colour and bump maps. */
export function createMasonryTextures(): { map: THREE.DataTexture; bumpMap: THREE.DataTexture } {
  const size = 256;
  const courses = 8;
  let relief: Relief | undefined;
  const pixels = (value: (relief: Relief, i: number) => readonly [number, number, number]): Uint8Array<ArrayBuffer> => {
    relief ??= createRelief(size, 0.1, (u, v) => {
      const wobble = 0.05 * noise2(u * 8, v * 8, 8) + 0.03 * noise2(u * 32, v * 32, 32);
      const row = v * courses + wobble;
      const course = Math.floor(row);
      const wrapped = (course + courses) % courses;
      // Four to six stones per course, shifted so that vertical joints never line up.
      const stones = 4 + (wrapped * 5) % 3;
      const column = u * stones + (wrapped * 0.37) % 1 + wobble;
      const stone = (Math.floor(column) + stones) % stones;
      const edgeX = Math.min(column - Math.floor(column), 1 - (column - Math.floor(column))) / stones * courses;
      const edgeY = Math.min(row - course, 1 - (row - course));
      const joint = 1 - smoothstep(Math.min(edgeX, edgeY), 0.04, 0.16);
      const tone = 0.5 + 0.5 * Math.sin(wrapped * 12.99 + stone * 78.23);
      const grain = fbm2(u * 16, v * 16, 4, 16);
      return [(1 - joint) * (0.8 + 0.2 * tone) + grain * 0.3, 0.45 + tone * 0.2 + grain * 0.2 - joint * 0.2];
    });
    const data = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) data.set([...value(relief, i).map(channel => clamp(channel * 255, 0, 255)), 255], i * 4);
    return data;
  };
  const map = cachedTexture('alpine-masonry', () => ({
    size, pixels: pixels(({ tone }, i) => [tone[i] * 1.04, tone[i], tone[i] * 0.92]),
  }));
  map.colorSpace = THREE.SRGBColorSpace;
  const bumpMap = cachedTexture('alpine-masonry-bump', () => ({
    size, pixels: pixels(({ height }, i) => [height[i] * 0.7 + 0.2, 0, 0]),
  }));
  return { map, bumpMap };
}
