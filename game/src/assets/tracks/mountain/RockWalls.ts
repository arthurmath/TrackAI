import * as THREE from 'three';
import type { MountainLandscape } from '../types';
import { noise2 } from './Noise';

const { clamp, degToRad, lerp, smoothstep } = THREE.MathUtils;

export interface RockWallStation {
  /** Foot of the rock face, in plan. */
  x: number;
  z: number;
  /** Unit direction from the rock towards the open side. */
  nx: number;
  nz: number;
  baseY: number;
  height: number;
  /** Distance from the first station (m). */
  along: number;
}

/**
 * Plan and height of a cliff. The terrain rises behind these stations and the
 * detailed rock face is modelled in front of them, so both always agree.
 */
export interface RockWall {
  name: string;
  /** Ordered with the open side on the left. */
  stations: RockWallStation[];
  /** Behind the rim: a mountainside that keeps rising, or a free-standing ridge. */
  back: 'mountain' | 'ridge';
}

type Outline = Pick<RockWallStation, 'x' | 'z' | 'baseY' | 'height'>;

/** Space kept between the asphalt edge and the foot of the gorge walls (m). */
export const GORGE_CLEARANCE = 5;

/**
 * Two cliffs: a ridge on the left of the pass, and a mountain on its right that
 * carries on beyond the pass and closes around the plunge pool of the waterfall.
 */
export function rockWalls(
  samples: readonly THREE.Vector3[], roadWidth: number, { gorge, waterfall }: MountainLandscape,
): RockWall[] {
  const right = gorgeSide(samples, roadWidth, gorge, -1);
  const cirque = cirqueOutline(waterfall);
  return [
    createWall('alpine-gorge-ridge', gorgeSide(samples, roadWidth, gorge, 1).reverse(), 'ridge'),
    createWall('alpine-gorge-mountain', [...right, ...link(right, cirque), ...cirque], 'mountain'),
  ];
}

function gorgeSide(
  samples: readonly THREE.Vector3[], roadWidth: number, gorge: MountainLandscape['gorge'], sign: 1 | -1,
): Outline[] {
  const n = samples.length;
  const first = Math.ceil(gorge.startU * n);
  const last = Math.floor(gorge.endU * n);
  const height = sign === 1 ? gorge.leftHeight : gorge.rightHeight;
  const outline: Outline[] = [];
  for (let i = first; i <= last; i++) {
    const p = samples[i % n];
    const before = samples[(i - 1 + n) % n];
    const after = samples[(i + 1) % n];
    const length = Math.hypot(after.x - before.x, after.z - before.z);
    const progress = (i - first) / (last - first);
    // Flared entrance; only the ridge comes down again at the exit.
    const envelope = smoothstep(progress, 0, 0.17) * (sign === 1 ? 1 - smoothstep(progress, 0.76, 1) : 1);
    const offset = roadWidth / 2 + GORGE_CLEARANCE
      + 1.8 * (0.5 + 0.5 * noise2(i * 0.05, sign * 7.3)) + (1 - envelope) * 9;
    // Left of the driving direction for a positive sign, as in trackLateral().
    outline.push({
      x: p.x + (after.z - before.z) / length * sign * offset,
      z: p.z - (after.x - before.x) / length * sign * offset,
      baseY: p.y - 0.7,
      height: envelope * height * (0.86 + 0.34 * noise2(i * 0.031, sign * 21.7)),
    });
  }
  return outline;
}

/** Amphitheatre around the plunge pool, highest beside the lip of the waterfall. */
function cirqueOutline({ lip, pool }: MountainLandscape['waterfall']): Outline[] {
  const axis = Math.atan2(lip.z - pool.z, lip.x - pool.x);
  const radius = Math.hypot(lip.x - pool.x, lip.z - pool.z);
  const from = degToRad(112);
  const to = degToRad(-84);
  const count = 60;
  const baseY = pool.y - 1.5;
  return Array.from({ length: count + 1 }, (_, i): Outline => {
    const offset = lerp(from, to, i / count);
    // The rock stands back from the fall on both sides, without moving the lip itself.
    const beside = 1 - Math.exp(-((offset * radius / 11) ** 2));
    const foot = radius + beside * (2.5 + 3.5 * noise2(offset * 2.4, 5.1));
    const crest = lip.y - baseY + beside * (8 + 9 * noise2(offset * 3.1, 11.4));
    const falloff = offset < 0 ? smoothstep(-offset, degToRad(18), -to) : 0.22 * smoothstep(offset, degToRad(35), from);
    return {
      x: pool.x + Math.cos(axis + offset) * foot,
      z: pool.z + Math.sin(axis + offset) * foot,
      baseY,
      height: crest * (1 - falloff),
    };
  });
}

/** Smooth connection between the end of one outline and the start of the next. */
function link(from: Outline[], to: Outline[]): Outline[] {
  const point = ({ x, z }: Outline): THREE.Vector3 => new THREE.Vector3(x, 0, z);
  const [beforeStart, start] = from.slice(-2);
  const [end, afterEnd] = to;
  const reach = point(start).distanceTo(point(end)) * 0.4;
  const curve = new THREE.CubicBezierCurve3(
    point(start),
    point(start).add(point(start).sub(point(beforeStart)).setLength(reach)),
    point(end).sub(point(afterEnd).sub(point(end)).setLength(reach)),
    point(end),
  );
  const count = Math.ceil(curve.getLength() / 2.5);
  return Array.from({ length: count - 1 }, (_, i): Outline => {
    const t = (i + 1) / count;
    const { x, z } = curve.getPointAt(t);
    const eased = smoothstep(t, 0, 1);
    return {
      x,
      z,
      baseY: lerp(start.baseY, end.baseY, eased),
      height: lerp(start.height, end.height, eased) * (1 + 0.12 * Math.sin(Math.PI * t) * noise2(t * 5, 3.7)),
    };
  });
}

function createWall(name: string, outline: Outline[], back: RockWall['back']): RockWall {
  let along = 0;
  const stations = outline.map((point, i): RockWallStation => {
    if (i > 0) along += Math.hypot(point.x - outline[i - 1].x, point.z - outline[i - 1].z);
    // A wide baseline keeps small irregularities of the foot out of the direction.
    const before = outline[Math.max(0, i - 2)];
    const after = outline[Math.min(outline.length - 1, i + 2)];
    const length = Math.hypot(after.x - before.x, after.z - before.z);
    return { ...point, nx: (after.z - before.z) / length, nz: -(after.x - before.x) / length, along };
  });
  return { name, stations, back };
}

/** Station interpolated between two neighbours, with its open-side direction renormalised. */
export function wallStationAt(wall: RockWall, position: number): RockWallStation {
  const index = clamp(Math.floor(position), 0, wall.stations.length - 2);
  const t = clamp(position - index, 0, 1);
  const a = wall.stations[index];
  const b = wall.stations[index + 1];
  const nx = lerp(a.nx, b.nx, t);
  const nz = lerp(a.nz, b.nz, t);
  const length = Math.hypot(nx, nz);
  return {
    x: lerp(a.x, b.x, t),
    z: lerp(a.z, b.z, t),
    nx: nx / length,
    nz: nz / length,
    baseY: lerp(a.baseY, b.baseY, t),
    height: lerp(a.height, b.height, t),
    along: lerp(a.along, b.along, t),
  };
}
