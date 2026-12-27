import * as THREE from 'three';
import { seededRandom } from './Noise';

const { clamp, lerp } = THREE.MathUtils;

type Rgb = readonly [number, number, number];
interface Level { data: Uint8Array<ArrayBuffer>; width: number; height: number }

/** Coverage kept identical at every distance, in line with FoliageMaterial.alphaTest. */
export const ALPHA_TEST = 0.5;

/** Painted once: the menu preview and the race reuse the same pixels. */
const cache = new Map<string, Level[]>();

/** Minimal brush, as foliage must also be generated where no canvas exists (tests). */
class Painter {
  private readonly pixels: Float32Array;

  constructor(private readonly width: number, private readonly height: number, background: Rgb) {
    this.pixels = new Float32Array(width * height * 4);
    // Hidden colour of transparent texels: it bleeds into the edges when filtered.
    for (let i = 0; i < width * height; i++) this.pixels.set([...background, 0], i * 4);
  }

  /** Tapered line; each stroke covers the previous ones. */
  stroke(x0: number, y0: number, x1: number, y1: number, startWidth: number, endWidth: number, color: Rgb): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const lengthSq = dx * dx + dy * dy || 1;
    const margin = Math.max(startWidth, endWidth) / 2 + 1;
    const left = Math.max(0, Math.floor(Math.min(x0, x1) - margin));
    const right = Math.min(this.width - 1, Math.ceil(Math.max(x0, x1) + margin));
    const top = Math.max(0, Math.floor(Math.min(y0, y1) - margin));
    const bottom = Math.min(this.height - 1, Math.ceil(Math.max(y0, y1) + margin));
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const t = clamp(((x - x0) * dx + (y - y0) * dy) / lengthSq, 0, 1);
        const distance = Math.hypot(x - x0 - t * dx, y - y0 - t * dy);
        const coverage = clamp(lerp(startWidth, endWidth, t) / 2 - distance + 0.5, 0, 1);
        if (coverage === 0) continue;
        const i = (y * this.width + x) * 4;
        for (let channel = 0; channel < 3; channel++) {
          this.pixels[i + channel] = lerp(this.pixels[i + channel], color[channel], coverage);
        }
        this.pixels[i + 3] = Math.max(this.pixels[i + 3], coverage);
      }
    }
  }

  /**
   * Mipmaps that keep the share of opaque texels. Plain averages fall under the
   * alpha threshold one after the other, and distant trees lose their foliage.
   */
  levels(): Level[] {
    let { width, height } = this;
    let pixels = this.pixels;
    const covered = (source: Float32Array, scale: number): number => {
      let count = 0;
      for (let i = 3; i < source.length; i += 4) if (source[i] * scale >= ALPHA_TEST) count++;
      return count / (source.length / 4);
    };
    const target = covered(pixels, 1);
    const levels = [encode(pixels, width, height, 1)];
    while (width > 1 || height > 1) {
      const nextWidth = Math.max(1, width >> 1);
      const nextHeight = Math.max(1, height >> 1);
      const next = new Float32Array(nextWidth * nextHeight * 4);
      for (let y = 0; y < nextHeight; y++) {
        for (let x = 0; x < nextWidth; x++) {
          const out = (y * nextWidth + x) * 4;
          let alpha = 0;
          for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
            const i = (Math.min(height - 1, y * 2 + oy) * width + Math.min(width - 1, x * 2 + ox)) * 4;
            // Opaque texels decide of the colour, unless there is none.
            const weight = pixels[i + 3] + 0.001;
            for (let channel = 0; channel < 3; channel++) next[out + channel] += pixels[i + channel] * weight;
            alpha += weight;
          }
          for (let channel = 0; channel < 3; channel++) next[out + channel] /= alpha;
          next[out + 3] = (alpha - 0.004) / 4;
        }
      }
      let low = 0.5;
      let high = 8;
      for (let i = 0; i < 12; i++) {
        const middle = (low + high) / 2;
        if (covered(next, middle) < target) low = middle; else high = middle;
      }
      pixels = next;
      width = nextWidth;
      height = nextHeight;
      levels.push(encode(pixels, width, height, high));
    }
    return levels;
  }
}

function encode(pixels: Float32Array, width: number, height: number, alphaScale: number): Level {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    for (let channel = 0; channel < 3; channel++) data[i + channel] = clamp(pixels[i + channel], 0, 255);
    // Rounded, so that a texel right on the alpha threshold stays on its side of it.
    data[i + 3] = Math.round(clamp(pixels[i + 3] * alphaScale * 255, 0, 255));
  }
  return { data, width, height };
}

function foliageTexture(name: string, paint: () => Painter): THREE.DataTexture {
  let levels = cache.get(name);
  if (!levels) {
    levels = paint().levels();
    cache.set(name, levels);
  }
  const texture = new THREE.DataTexture(levels[0].data, levels[0].width, levels[0].height);
  texture.name = name;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.mipmaps = levels;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

const shade = (color: Rgb, factor: number): Rgb => [color[0] * factor, color[1] * factor, color[2] * factor];
const blend = (a: Rgb, b: Rgb, t: number): Rgb => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/** Share of the spruce texture (from the bottom) that holds bark, for the trunk. */
export const BARK_SHARE = 0.2;

/** Spruce bough seen from above, from the trunk (u = 0) to its tip, over a strip of bark. */
export function createSpruceTexture(): THREE.DataTexture {
  return foliageTexture('alpine-spruce-bough', () => {
    const width = 256;
    const height = 256;
    const painter = new Painter(width, height, [52, 74, 40]);
    const random = seededRandom(5);
    const old: Rgb = [38, 60, 33];
    const young: Rgb = [92, 122, 62];
    const wood: Rgb = [82, 66, 48];
    const barkTop = height * BARK_SHARE - 6;
    for (let y = 0; y < barkTop; y += 3) painter.stroke(0, y, width, y, 5, 5, [104, 88, 72]);
    for (let i = 0; i < 190; i++) {
      const x = random() * width;
      const y = random() * barkTop;
      const tone = 0.62 + random() * 0.62;
      painter.stroke(x, y, x + 8 + random() * 26, y + (random() - 0.5) * 3, 1.5 + random() * 2.5, 1, shade([110, 94, 78], tone));
    }
    const middle = height * (0.5 + BARK_SHARE / 2);
    const halfHeight = height * (1 - BARK_SHARE) / 2 - 7;
    const needles = (x0: number, y0: number, x1: number, y1: number, size: number, light: number): void => {
      const length = Math.hypot(x1 - x0, y1 - y0);
      const angle = Math.atan2(y1 - y0, x1 - x0);
      painter.stroke(x0, y0, x1, y1, 2.2, 1.2, wood);
      for (let along = 0; along < length; along += 1.25) {
        const t = along / length;
        const x = lerp(x0, x1, t);
        const y = lerp(y0, y1, t);
        for (const side of [-1, 1]) {
          const direction = angle + side * (0.75 + random() * 0.4);
          const reach = size * (0.75 + random() * 0.45) * (1 - t * 0.35);
          painter.stroke(x, y, x + Math.cos(direction) * reach, y + Math.sin(direction) * reach, 1.9, 0.8,
            shade(blend(old, young, clamp(light * (0.35 + 0.65 * t) + (random() - 0.5) * 0.35, 0, 1)), 0.85 + random() * 0.3));
        }
      }
    };
    // Side twigs shorten towards the tip, and lean forward.
    for (let i = 0; i < 30; i++) {
      const t = 0.03 + i / 30 * 0.93;
      const side = i % 2 ? 1 : -1;
      const x = t * (width - 14);
      const reach = halfHeight * (1.12 - t * 0.98) * (0.8 + random() * 0.28);
      const angle = side * (0.92 - t * 0.35 + (random() - 0.5) * 0.2);
      needles(x, middle, Math.min(width - 6, x + Math.cos(angle) * reach), middle + Math.sin(angle) * reach, 8.5, 0.35 + t * 0.65);
    }
    needles(0, middle, width - 10, middle, 9, 0.8);
    return painter;
  });
}

/** Whole spruce seen from the side, for the trees that are never seen from close by. */
export function createDistantSpruceTexture(): THREE.DataTexture {
  return foliageTexture('alpine-distant-spruce', () => {
    const width = 128;
    const height = 256;
    const painter = new Painter(width, height, [46, 66, 38]);
    const random = seededRandom(9);
    painter.stroke(width / 2, 0, width / 2, height * 0.92, 5, 1.5, [72, 58, 44]);
    const tiers = 30;
    for (let tier = 0; tier < tiers; tier++) {
      // From the bottom to the top, so that upper boughs overlap the lower ones.
      const t = tier / (tiers - 1);
      const y = height * lerp(0.09, 0.95, t);
      const outline = (width / 2 - 4) * (1 - t) ** 0.8 + 2.5;
      for (let bough = 0; bough < 13; bough++) {
        // Boughs of the same tier end at different distances: the sky shows between them.
        const direction = (random() * 2 - 1);
        const reach = outline * (0.55 + random() * 0.5);
        const root = y + (random() - 0.5) * height * 0.035;
        const drop = reach * (0.16 + random() * 0.34) - t * 5;
        const light = clamp(0.24 + t * 0.25 + Math.abs(direction) * 0.25 + (random() - 0.5) * 0.55, 0, 1);
        painter.stroke(width / 2, root, width / 2 + direction * reach, root - drop, 5, 1.6, blend([28, 45, 27], [80, 108, 56], light));
      }
    }
    painter.stroke(width / 2, height * 0.9, width / 2, height - 3, 3.5, 1, [66, 92, 48]);
    return painter;
  });
}

/** Cluster of small leaves, for broadleaved crowns and bushes. The lower strip is bark. */
export function createLeafTexture(): THREE.DataTexture {
  return foliageTexture('alpine-leaves', () => {
    const size = 256;
    const painter = new Painter(size, size, [78, 100, 48]);
    const random = seededRandom(21);
    const barkTop = size * BARK_SHARE - 6;
    for (let y = 0; y < barkTop; y += 3) painter.stroke(0, y, size, y, 5, 5, [150, 144, 132]);
    for (let i = 0; i < 90; i++) {
      const x = random() * size;
      const y = random() * barkTop;
      painter.stroke(x, y, x + 6 + random() * 18, y, 1 + random() * 3, 1, shade([132, 126, 114], 0.45 + random() * 0.8));
    }
    const centreY = size * (0.5 + BARK_SHARE / 2);
    const radius = size * (1 - BARK_SHARE) / 2 - 8;
    for (let i = 0; i < 10; i++) {
      const angle = random() * Math.PI * 2;
      painter.stroke(size / 2, centreY, size / 2 + Math.cos(angle) * radius * 0.85, centreY + Math.sin(angle) * radius * 0.85, 2.6, 1, [92, 78, 56]);
    }
    for (let i = 0; i < 520; i++) {
      const angle = random() * Math.PI * 2;
      // Ragged outline: some twigs reach further than others.
      const outline = 0.8 + 0.2 * Math.sin(angle * 5 + 1) * Math.cos(angle * 3);
      const distance = Math.sqrt(random()) * radius * outline;
      const x = size / 2 + Math.cos(angle) * distance;
      const y = centreY + Math.sin(angle) * distance;
      const lean = angle + (random() - 0.5) * 2.4;
      const length = 7 + random() * 6;
      const light = clamp(i / 520 * 0.75 + random() * 0.35, 0, 1);
      painter.stroke(x, y, x + Math.cos(lean) * length, y + Math.sin(lean) * length, 6.4, 2.2,
        shade(blend([54, 78, 34], [136, 158, 74], light), 0.88 + random() * 0.24));
    }
    return painter;
  });
}

/** Tuft of tall grass with a few alpine flowers, rooted at the bottom of the texture. */
export function createTuftTexture(): THREE.DataTexture {
  return foliageTexture('alpine-grass-tuft', () => {
    const width = 256;
    const height = 128;
    const painter = new Painter(width, height, [104, 122, 58]);
    const random = seededRandom(33);
    const flowers: Rgb[] = [[238, 236, 226], [232, 200, 84], [150, 116, 190], [238, 236, 226]];
    const blades = 92;
    for (let i = 0; i < blades; i++) {
      const root = width * (0.12 + 0.76 * random());
      const tall = height * (0.38 + random() * 0.56) * (1 - 0.45 * Math.abs(root / width * 2 - 1));
      const lean = (random() - 0.5) * 46 + (root - width / 2) * 0.22;
      const tone = blend([84, 104, 44], [166, 172, 92], i / blades * 0.7 + random() * 0.3);
      let x = root;
      let y = -2;
      const joints = 5;
      for (let joint = 1; joint <= joints; joint++) {
        const t = joint / joints;
        const nextX = root + lean * t * t;
        const nextY = tall * t;
        painter.stroke(x, y, nextX, nextY, 3.4 * (1.15 - t) + 0.9, 3.4 * (1 - t) + 0.9, shade(tone, 0.62 + 0.42 * t));
        x = nextX;
        y = nextY;
      }
      if (i % 11 === 5) {
        const petal = flowers[Math.floor(random() * flowers.length)];
        painter.stroke(x - 2, y, x + 2, y + 1, 6.5, 6.5, petal);
        painter.stroke(x, y, x, y + 1, 2.4, 2.4, [214, 168, 58]);
      }
    }
    return painter;
  });
}
