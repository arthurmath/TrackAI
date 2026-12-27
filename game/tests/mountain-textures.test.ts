import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import './support/typescript-loader.ts';

const textures = await import('../src/assets/tracks/mountain/Textures');
const foliage = await import('../src/assets/tracks/mountain/FoliageTextures');

interface Pixels { data: Uint8Array; width: number; height: number }

const pixelsOf = (texture: THREE.Texture): Pixels => texture.image as Pixels;

/** Mean contrast of a channel between every column and the previous one (or every row). */
function contrasts({ data, width, height }: Pixels, channel: number, axis: 'columns' | 'rows'): number[] {
  const [count, length] = axis === 'columns' ? [width, height] : [height, width];
  const texel = (line: number, along: number): number => (
    data[(axis === 'columns' ? along * width + line : line * width + along) * 4 + channel]
  );
  return Array.from({ length: count }, (_, line) => {
    let sum = 0;
    for (let along = 0; along < length; along++) sum += Math.abs(texel(line, along) - texel((line - 1 + count) % count, along));
    return sum / length;
  });
}

const repeating: Record<string, () => THREE.Texture[]> = {
  rock: () => [textures.createRockTexture()],
  massif: () => [textures.createMassifTexture()],
  grass: () => [textures.createGrassTexture()],
  gravel: () => [textures.createGravelTexture()],
  water: () => [textures.createWaterTexture()],
  masonry: () => Object.values(textures.createMasonryTextures()),
};

for (const [name, create] of Object.entries(repeating)) {
  test(`${name}: the texture repeats without a visible seam`, () => {
    for (const texture of create()) {
      const { width, height } = pixelsOf(texture);
      assert.ok(THREE.MathUtils.isPowerOfTwo(width) && THREE.MathUtils.isPowerOfTwo(height));
      assert.equal(texture.wrapS, THREE.RepeatWrapping);
      assert.equal(texture.wrapT, THREE.RepeatWrapping);
      for (const axis of ['columns', 'rows'] as const) {
        for (let channel = 0; channel < 4; channel++) {
          // The first line follows the last one: it must not stand out from all the others.
          const [seam, ...inside] = contrasts(pixelsOf(texture), channel, axis);
          assert.ok(seam <= Math.max(...inside), `${texture.name}, channel ${channel}: seam between ${axis}`);
        }
      }
    }
  });

  test(`${name}: two landscapes share the pixels but never the texture objects`, () => {
    const [first, second] = [create(), create()];
    first.forEach((texture, i) => {
      assert.notEqual(texture, second[i]);
      assert.equal(pixelsOf(texture).data, pixelsOf(second[i]).data);
    });
  });
}

const plants = {
  spruce: foliage.createSpruceTexture,
  'distant spruce': foliage.createDistantSpruceTexture,
  leaves: foliage.createLeafTexture,
  'tall grass': foliage.createTuftTexture,
};

for (const [name, create] of Object.entries(plants)) {
  test(`${name}: foliage keeps its density when seen from afar`, t => {
    const levels = create().mipmaps as Pixels[];
    const coverage = levels.map(({ data }) => {
      let opaque = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] >= foliage.ALPHA_TEST * 255) opaque++;
      return opaque / (data.length / 4);
    });
    t.diagnostic(coverage.map(share => share.toFixed(2)).join(' '));
    assert.ok(coverage[0] > 0.1 && coverage[0] < 0.95, `${coverage[0]} of the picture is opaque`);
    levels.forEach(({ width, height, data }, i) => {
      assert.equal(data.length, width * height * 4);
      assert.ok(coverage[i] > coverage[0] - 0.01, `level ${i} is thinner: ${coverage[i]}`);
      // The last levels only have a few texels: their share cannot be adjusted finely.
      if (width >= 16 && height >= 16) assert.ok(coverage[i] < coverage[0] + 0.05, `level ${i} is denser: ${coverage[i]}`);
    });
    assert.deepEqual([levels.at(-1)!.width, levels.at(-1)!.height], [1, 1]);
  });
}
