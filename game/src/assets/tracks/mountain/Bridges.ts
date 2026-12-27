import * as THREE from 'three';
import { seededRandom } from './Noise';
import { roadSection } from './Roadside';
import type { MountainTerrain } from './Terrain';
import { createMasonryTextures } from './Textures';

const { clamp, lerp } = THREE.MathUtils;

/** The deck carries the gravel shoulder on both sides of the asphalt (m). */
const SHOULDER = 2.5;
const PARAPET = { height: 0.62, thickness: 0.42 };
/** Thickness of masonry between the road and the crown of the arch (m). */
const CROWN = 0.95;
/** Length of wall anchored in each bank (m). */
const ABUTMENT = 5.5;
const RING = { stones: 17, depth: 0.62, proud: 0.14 };
/** Metres covered by one repetition of the masonry texture. */
const TILE = 3.2;

export interface Crossing {
  /** Road sample closest to the middle of the river. */
  index: number;
  /** Samples covered by the opening on each side of that index. */
  halfSpan: number;
}

/** Every place where the river passes under the road. */
export function riverCrossings(terrain: MountainTerrain): Crossing[] {
  const { samples } = terrain;
  const n = samples.length;
  const distances = samples.map(({ x, z }) => terrain.waterAt(x, z).distance);
  const crossings: Crossing[] = [];
  for (let i = 0; i < n; i++) {
    if (distances[i] > 2 || distances[i] > distances[(i + n - 1) % n] || distances[i] >= distances[(i + 1) % n]) continue;
    const covers = (step: number): boolean => {
      const { centre, lateral } = roadSection(terrain, i + step);
      return [-1, 0, 1].some(side => {
        const p = centre.clone().addScaledVector(lateral, side * (terrain.halfRoad + SHOULDER));
        return terrain.waterAt(p.x, p.z).shore < 0.6;
      });
    };
    let halfSpan = 1;
    while (halfSpan < 20 && (covers(halfSpan) || covers(-halfSpan))) halfSpan++;
    crossings.push({ index: i, halfSpan });
  }
  return crossings;
}

/** Collects quads with masonry coordinates in metres, so that courses stay level. */
class MasonryBuilder {
  private readonly positions: number[] = [];
  private readonly uvs: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];

  /** Counter-clockwise seen from outside. `uv` gives the metres covered along and up. */
  quad(corners: readonly THREE.Vector3[], uv: readonly (readonly [number, number])[], shades: readonly number[]): void {
    const base = this.positions.length / 3;
    corners.forEach((corner, i) => {
      this.positions.push(corner.x, corner.y, corner.z);
      this.uvs.push(uv[i][0] / TILE, uv[i][1] / TILE);
      this.colors.push(shades[i], shades[i], shades[i] * 0.98);
    });
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    geometry.computeVertexNormals();
    return geometry;
  }
}

/** One stone arch per crossing, following the curve and the cross-slope of the road. */
export function buildBridges(terrain: MountainTerrain): THREE.Group {
  const group = new THREE.Group();
  group.name = 'alpine-bridges';
  const material = new THREE.MeshStandardMaterial({
    ...createMasonryTextures(), bumpScale: 2.4, vertexColors: true, roughness: 0.94, metalness: 0,
  });
  material.name = 'alpine-masonry';
  riverCrossings(terrain).forEach((crossing, i) => {
    const mesh = new THREE.Mesh(bridgeGeometry(terrain, crossing), material);
    mesh.name = `alpine-stone-bridge-${i}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  });
  return group;
}

function bridgeGeometry(terrain: MountainTerrain, { index, halfSpan }: Crossing): THREE.BufferGeometry {
  const builder = new MasonryBuilder();
  const random = seededRandom(900 + index);
  const { x, z } = terrain.samples[index];
  const waterY = terrain.waterAt(x, z).y;
  const spacing = terrain.samples[index].distanceTo(terrain.samples[index + 1]);
  const span = halfSpan * spacing;
  const reach = span + ABUTMENT;
  const halfWidth = terrain.halfRoad + SHOULDER;

  /** Point of the deck plane at a distance along the road and a side offset. */
  const deck = (along: number, across: number): THREE.Vector3 => {
    const position = index + along / spacing;
    const whole = Math.floor(position);
    const a = roadSection(terrain, whole);
    const b = roadSection(terrain, whole + 1);
    const t = position - whole;
    return a.centre.clone().lerp(b.centre, t).addScaledVector(a.lateral.clone().lerp(b.lateral, t).normalize(), across);
  };
  // The arch springs from just above the water, whatever the slope of the deck.
  const springing = waterY + 0.35;
  const crown = Math.min(deck(0, halfWidth).y, deck(0, -halfWidth).y) - CROWN;
  const arch = (along: number): number => springing + (crown - springing) * Math.sqrt(Math.max(0, 1 - (along / span) ** 2));
  const underside = (along: number, across: number): number => Math.abs(along) < span
    ? arch(along)
    : terrain.heightAt(deck(along, across).x, deck(along, across).z) - 1.5;
  /** Damp, mossy stone near the water; clean stone under the parapet. */
  const shade = (y: number): number => lerp(0.5, 1, clamp((y - waterY) / 2.6, 0, 1));

  const stations: number[] = [];
  for (let along = -reach; along < -span; along += ABUTMENT / 3) stations.push(along);
  const steps = 24;
  // Denser near the springing, where the curve is steepest.
  for (let i = 0; i <= steps; i++) stations.push(-span * Math.cos(Math.PI * i / steps));
  for (let i = 1; i <= 3; i++) stations.push(span + ABUTMENT * i / 3);

  for (const side of [1, -1]) {
    const face = (corners: THREE.Vector3[], uv: [number, number][]): void => {
      const order = side === 1 ? [0, 1, 2, 3] : [1, 0, 3, 2];
      builder.quad(order.map(i => corners[i]), order.map(i => uv[i]), order.map(i => shade(corners[i].y)));
    };
    const outer = side * halfWidth;
    const inner = side * (halfWidth - PARAPET.thickness);
    for (let i = 0; i < stations.length - 1; i++) {
      const [a, b] = [stations[i], stations[i + 1]];
      const top = [deck(a, outer), deck(b, outer)];
      const bottom = top.map((point, k) => point.clone().setY(
        Math.min(point.y - 0.2, underside(clamp([a, b][k], Math.abs(a + b) / 2 < span ? -span : -reach, Math.abs(a + b) / 2 < span ? span : reach), outer)),
      ));
      const coping = top.map(point => point.clone().setY(point.y + PARAPET.height));
      face([bottom[1], bottom[0], coping[0], coping[1]], [[b, bottom[1].y], [a, bottom[0].y], [a, coping[0].y], [b, coping[1].y]]);
      const back = [deck(a, inner), deck(b, inner)];
      const ridge = back.map(point => point.clone().setY(point.y + PARAPET.height));
      const foot = back.map(point => point.clone().setY(point.y - 0.12));
      face([coping[1], coping[0], ridge[0], ridge[1]], [[b, 0], [a, 0], [a, PARAPET.thickness], [b, PARAPET.thickness]]);
      face([ridge[1], ridge[0], foot[0], foot[1]], [[b, PARAPET.height], [a, PARAPET.height], [a, 0], [b, 0]]);
    }
    // Squared ends of the parapet.
    for (const end of [-1, 1]) {
      const along = end * reach;
      const [p, q] = [deck(along, outer), deck(along, inner)];
      const corners = [p.clone().setY(p.y - 0.4), q.clone().setY(q.y - 0.4), q.clone().setY(q.y + PARAPET.height), p.clone().setY(p.y + PARAPET.height)];
      const order = side * end === 1 ? [0, 1, 2, 3] : [1, 0, 3, 2];
      builder.quad(order.map(i => corners[i]), order.map(i => [i % 3 ? PARAPET.thickness : 0, corners[i].y] as const), [1, 1, 1, 1]);
    }
    // Voussoirs: the cut stones that carry the arch, slightly proud of the wall.
    for (let stone = 0; stone < RING.stones; stone++) {
      const angles = [stone, stone + 1].map(k => Math.PI * (k + (k === stone ? 0.03 : -0.03)) / RING.stones);
      const tone = 0.92 + random() * 0.3;
      const point = (angle: number, depth: number, across: number): THREE.Vector3 => {
        const along = -Math.cos(angle) * (span + depth);
        return deck(along, across).setY(springing + Math.sin(angle) * (crown - springing + depth));
      };
      const proud = side * (halfWidth + RING.proud);
      const [a, b] = angles;
      const front = [point(b, 0, proud), point(a, 0, proud), point(a, RING.depth, proud), point(b, RING.depth, proud)];
      const rear = [point(b, 0, outer), point(a, 0, outer), point(a, RING.depth, outer), point(b, RING.depth, outer)];
      const block = (corners: THREE.Vector3[]): void => {
        const order = side === 1 ? [0, 1, 2, 3] : [1, 0, 3, 2];
        const offset = stone * 0.77;
        const uv: [number, number][] = [[offset + 0.5, 0.05], [offset, 0.05], [offset, 0.35], [offset + 0.5, 0.35]];
        builder.quad(order.map(i => corners[i]), order.map(i => uv[i]), order.map(i => tone * shade(corners[i].y)));
      };
      block(front);
      block([front[3], front[2], rear[2], rear[3]]);
      block([rear[0], rear[1], front[1], front[0]]);
    }
  }
  // Underside of the arch, then the end walls hidden in the banks.
  for (let i = 0; i < stations.length - 1; i++) {
    const [a, b] = [stations[i], stations[i + 1]];
    if (Math.abs(a + b) / 2 >= span) continue;
    const corners = [[a, halfWidth], [b, halfWidth], [b, -halfWidth], [a, -halfWidth]].map(([along, across]) => deck(along, across).setY(arch(along)));
    builder.quad(corners, [[0, a], [0, b], [2 * halfWidth, b], [2 * halfWidth, a]], corners.map(corner => 0.8 * shade(corner.y)));
  }
  return builder.build();
}
