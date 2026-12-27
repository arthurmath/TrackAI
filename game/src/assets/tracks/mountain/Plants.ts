import * as THREE from 'three';
import { BARK_SHARE } from './FoliageTextures';
import { seededRandom } from './Noise';

const { lerp } = THREE.MathUtils;

/**
 * Plant models. All of them stand on y = 0 with a crown of radius 1 and a height
 * of 1: an instance is scaled by its real crown radius and height, in metres.
 */
class PlantBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];

  /** `light` is the share of light that reaches this point of the plant. */
  vertex(position: THREE.Vector3, normal: THREE.Vector3, u: number, v: number, light: number): number {
    this.positions.push(position.x, position.y, position.z);
    this.normals.push(normal.x, normal.y, normal.z);
    this.uvs.push(u, v);
    this.colors.push(light, light, light);
    return this.positions.length / 3 - 1;
  }

  /** Two triangles, from four corners given in order around the outline. */
  quad(corners: readonly number[]): void {
    const [a, b, c, d] = corners;
    this.indices.push(a, b, c, a, c, d);
  }

  /** Tapered trunk mapped on the strip of bark at the bottom of the foliage textures. */
  trunk(radius: number, height: number, sides: number, light: number): void {
    const rows = [0, 0.45, 1].map(t => Array.from({ length: sides + 1 }, (_, i) => {
      const angle = i / sides * Math.PI * 2;
      const outward = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
      const flare = t === 0 ? 1.4 : 1;
      return this.vertex(
        outward.clone().multiplyScalar(radius * flare * (1 - t * 0.85)).setY(t * height),
        outward, t * 3, 0.01 + i / sides * (BARK_SHARE - 0.05), light * (1 - t * 0.4),
      );
    }));
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < sides; i++) {
        this.quad([rows[row][i], rows[row + 1][i], rows[row + 1][i + 1], rows[row][i + 1]]);
      }
    }
  }

  build(name: string): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.name = name;
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    return geometry;
  }
}

/** Height to crown radius ratio for which the boughs have their real proportions. */
const SPRUCE_SLENDERNESS = 5.2;

/**
 * Outline of a bough: position along it, then share of the card width. Following the
 * drawing closely matters: transparent pixels are the main cost of a forest.
 */
const BOUGH_OUTLINE = [[0, 0.42], [0.34, 1], [1, 0.18]] as const;

/** Vertical texture coordinate across a bough, from one edge (-1) to the other (1). */
const boughV = (across: number): number => lerp(BARK_SHARE + 0.015, 0.995, across / 2 + 0.5);

/** Spruce seen from close by: whorls of drooping boughs, each one a card bent under its own weight. */
export function createSpruce(seed: number): THREE.BufferGeometry {
  const random = seededRandom(seed);
  for (let i = 0; i < 6; i++) random();
  const builder = new PlantBuilder();
  builder.trunk(0.062, 0.96, 6, 0.62);
  const whorls = 25;
  for (let whorl = 0; whorl < whorls; whorl++) {
    const t = whorl / (whorls - 1);
    const height = lerp(0.075, 0.94, t ** 0.94);
    const reach = Math.max(0.1, (1 - t) ** 0.78);
    const boughs = t > 0.85 ? 4 : 6;
    for (let bough = 0; bough < boughs; bough++) {
      const azimuth = whorl * 2.4 + (bough + (random() - 0.5) * 0.7) / boughs * Math.PI * 2;
      const outward = new THREE.Vector3(Math.cos(azimuth), 0, Math.sin(azimuth));
      const across = new THREE.Vector3(-outward.z, 0, outward.x);
      const length = reach * (0.74 + random() * 0.26);
      const root = height + (random() - 0.5) * 0.045;
      // Young boughs point to the sky, old ones hang under their own weight.
      const rise = lerp(-0.3, 0.85, t ** 1.4) + (random() - 0.5) * 0.18;
      const sag = lerp(0.34, 0.04, t);
      const roll = (random() < 0.5 ? -1 : 1) * (0.35 + random() * 0.55);
      const halfWidth = length * 0.52 + 0.05;
      const rows = BOUGH_OUTLINE.map(([s, width]) => {
        const middle = outward.clone().multiplyScalar(length * s)
          .setY(root + length * (rise * s - sag * s * s) / SPRUCE_SLENDERNESS);
        const spread = across.clone().multiplyScalar(Math.cos(roll) * halfWidth)
          .setY(Math.sin(roll) * halfWidth / SPRUCE_SLENDERNESS);
        // Lit as a full cone rather than as separate cards.
        const normal = outward.clone().multiplyScalar(0.3 + 0.6 * s).setY(0.55).normalize();
        const light = lerp(0.46, 1.08, s) * lerp(0.8, 1, t);
        return [width, -width].map(side => builder.vertex(
          middle.clone().addScaledVector(spread, side), normal, s, boughV(side), light,
        ));
      });
      for (let i = 0; i < 2; i++) builder.quad([rows[i][0], rows[i + 1][0], rows[i + 1][1], rows[i][1]]);
    }
  }
  // Leading shoot: one last bough, pointing straight up.
  for (const angle of [0.4, 0.4 + Math.PI / 2]) {
    const across = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
    builder.quad([[0, 1], [1, 1], [1, -1], [0, -1]].map(([s, side]) => builder.vertex(
      across.clone().multiplyScalar(side * 0.085).setY(lerp(0.9, 1, s)),
      across.clone().multiplyScalar(side * 0.4).setY(0.8).normalize(), s, boughV(side), 1,
    )));
  }
  return builder.build(`spruce-${seed}`);
}

/** Crossed pictures of a whole spruce, standing at a position of the model. */
function addSprucePicture(
  builder: PlantBuilder, x: number, z: number, radius: number, height: number, planes: number, turn: number,
): void {
  for (let plane = 0; plane < planes; plane++) {
    const angle = turn + plane * Math.PI / planes;
    const across = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
    // Narrower at the top, like the tree: see BOUGH_OUTLINE.
    builder.quad([[-1, 0], [1, 0], [0.22, 1], [-0.22, 1]].map(([side, top]) => builder.vertex(
      across.clone().multiplyScalar(side * radius).add(new THREE.Vector3(x, top * height, z)),
      across.clone().multiplyScalar(Math.sign(side) * 0.75).setY(0.5).normalize(),
      side / 2 + 0.5, top, lerp(0.6, 1, top),
    )));
  }
}

/** Spruce seen from a distance. */
export function createSpruceImpostor(): THREE.BufferGeometry {
  const builder = new PlantBuilder();
  addSprucePicture(builder, 0, 0, 1.05, 1, 3, 0.4);
  return builder.build('spruce-impostor');
}

/** Dense group of spruces, for the wooded mountainsides. The whole group has a radius of 1. */
export function createSpruceStand(seed: number): THREE.BufferGeometry {
  const random = seededRandom(seed);
  for (let i = 0; i < 6; i++) random();
  const builder = new PlantBuilder();
  const trees = 7;
  for (let tree = 0; tree < trees; tree++) {
    const angle = tree * 2.4 + random() * 0.8;
    const distance = Math.sqrt((tree + 0.35) / trees) * 0.95;
    const size = 0.72 + random() * 0.42;
    addSprucePicture(builder, Math.cos(angle) * distance, Math.sin(angle) * distance, 0.36 * size, size, 2, random() * Math.PI);
  }
  return builder.build(`spruce-stand-${seed}`);
}

export interface LeafyShape {
  /** Number of leaf clusters, and their half size compared to the crown radius. */
  clusters: number;
  size: number;
  /** Rounded masses that make up the crown. */
  lobes: number;
  /** Share of the height without leaves: no trunk at all when it is zero. */
  bareTrunk: number;
  /** Usual height of the plant compared to its crown radius. */
  slenderness: number;
}

/** Broadleaved tree or bush: clusters of leaves around a few rounded masses. */
export function createLeafyPlant(seed: number, { clusters, size, lobes, bareTrunk, slenderness }: LeafyShape): THREE.BufferGeometry {
  const random = seededRandom(seed);
  for (let i = 0; i < 6; i++) random();
  const builder = new PlantBuilder();
  if (bareTrunk > 0) builder.trunk(0.07, 0.72, 6, 0.8);
  // Worked out in crown radii, then flattened to a height of 1.
  const crownHeight = (1 - bareTrunk) * slenderness;
  const masses = Array.from({ length: lobes }, (_, i) => {
    // Wide in the middle, narrower at the top and at the bottom.
    const level = (i + 0.5) / lobes;
    const radius = lerp(0.34, 0.5, random());
    const angle = i * 2.4 + random() * 0.9;
    const out = (1 - radius) * Math.sin(Math.PI * lerp(0.14, 0.92, level)) * (0.72 + random() * 0.28);
    return {
      centre: new THREE.Vector3(
        Math.cos(angle) * out, bareTrunk * slenderness + radius * 0.8 + level * (crownHeight - radius * 1.8), Math.sin(angle) * out,
      ),
      radius,
    };
  });
  for (let i = 0; i < clusters; i++) {
    const { centre, radius } = masses[i % masses.length];
    const azimuth = random() * Math.PI * 2;
    const sine = random() * 1.7 - 0.7;
    const cosine = Math.sqrt(1 - sine * sine);
    const outward = new THREE.Vector3(Math.cos(azimuth) * cosine, sine, Math.sin(azimuth) * cosine);
    const depth = Math.sqrt(0.3 + random() * 0.7);
    const position = centre.clone().addScaledVector(outward, radius * depth * 0.85);
    position.y = Math.max(position.y, size * 0.6);
    const facing = outward.clone().add(new THREE.Vector3(random() - 0.5, random() - 0.2, random() - 0.5)).normalize();
    const tangent = new THREE.Vector3(facing.z, 0, -facing.x).normalize().applyAxisAngle(facing, random() * Math.PI);
    const bitangent = facing.clone().cross(tangent);
    const half = size * (0.75 + random() * 0.5);
    // Shadow gathers under each mass and at the heart of the crown.
    const light = lerp(0.45, 1, depth) * lerp(0.62, 1, outward.y * 0.5 + 0.5) * lerp(0.8, 1, position.y / slenderness);
    const normal = outward.clone().setY(outward.y * 0.8 + 0.4).normalize();
    builder.quad([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
      const corner = position.clone().addScaledVector(tangent, a * half).addScaledVector(bitangent, b * half);
      corner.y /= slenderness;
      return builder.vertex(corner, normal, a / 2 + 0.5, lerp(BARK_SHARE + 0.015, 0.995, b / 2 + 0.5), light);
    }));
  }
  return builder.build(`leafy-${seed}`);
}

/** Three crossed cards of tall grass, lit like the ground they grow on. */
export function createTuft(): THREE.BufferGeometry {
  const builder = new PlantBuilder();
  const up = new THREE.Vector3(0, 1, 0);
  for (let plane = 0; plane < 3; plane++) {
    const angle = plane * Math.PI / 3 + 0.3;
    const across = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
    builder.quad([[-1, 0], [1, 0], [1, 1], [-1, 1]].map(([side, top]) => builder.vertex(
      across.clone().multiplyScalar(side).setY(top), up, side / 2 + 0.5, top * 0.98 + 0.01, lerp(0.55, 1, top),
    )));
  }
  return builder.build('grass-tuft');
}
