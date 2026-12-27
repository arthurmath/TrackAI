import * as THREE from 'three';
import type { RiverPoint } from '../types';

export interface RiverStation {
  x: number;
  z: number;
  /** Altitude of the water surface. */
  y: number;
  /** Altitude of the valley floor: the same descent without its pools and rapids. */
  valleyY: number;
  halfWidth: number;
  /** Distance from the source (m). */
  along: number;
  /** Downward slope of the surface (0 = still water). */
  grade: number;
}

/** Share of each pool-and-rapid step that is still water; the drop fits in the remainder. */
const POOL_SHARE = 0.55;

/**
 * A mountain stream does not slope evenly: it alternates still pools and short
 * rapids. Steep stretches become a staircase of cascades, gentle ones stay calm.
 */
function stepped(altitude: number, stepHeight: number): number {
  const step = Math.floor(altitude / stepHeight);
  const fraction = altitude / stepHeight - step;
  return stepHeight * (step + THREE.MathUtils.smoothstep(fraction, POOL_SHARE, 1));
}

function smoothed(values: number[], reach: number): number[] {
  return values.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, i - reach); k <= Math.min(values.length - 1, i + reach); k++) {
      sum += values[k];
      count++;
    }
    return sum / count;
  });
}

/**
 * Dense stations along the control points of a watercourse, from source to mouth.
 * A `stepHeight` of 0 keeps the exact altitudes, without pools and rapids.
 */
export function sampleRiver(points: readonly RiverPoint[], spacing = 2.5, stepHeight = 1.4): RiverStation[] {
  if (points.length < 2) throw new Error('A river needs at least two points.');
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(p.x, 0, p.z)), false, 'centripetal');
  const divisions = 40;
  curve.arcLengthDivisions = (points.length - 1) * divisions;
  const lengths = curve.getLengths();
  const total = lengths[lengths.length - 1];
  const count = Math.max(2, Math.round(total / spacing));

  // Altitude and width are interpolated linearly, then averaged: unlike a spline,
  // this can never overshoot into water flowing uphill.
  const altitudes: number[] = [];
  const widths: number[] = [];
  const positions: THREE.Vector3[] = [];
  let segment = 0;
  for (let i = 0; i <= count; i++) {
    const along = i / count * total;
    while (segment < points.length - 2 && lengths[(segment + 1) * divisions] < along) segment++;
    const start = lengths[segment * divisions];
    const t = THREE.MathUtils.clamp((along - start) / (lengths[(segment + 1) * divisions] - start), 0, 1);
    altitudes.push(THREE.MathUtils.lerp(points[segment].y, points[segment + 1].y, t));
    widths.push(THREE.MathUtils.lerp(points[segment].halfWidth, points[segment + 1].halfWidth, t));
    positions.push(curve.getPointAt(i / count));
  }
  const slope = smoothed(altitudes, 4);
  const surface = stepHeight > 0 ? smoothed(slope.map(altitude => stepped(altitude, stepHeight)), 1) : slope;
  const halfWidths = smoothed(widths, 4);
  return positions.map((position, i) => {
    const before = Math.max(0, i - 1);
    const after = Math.min(count, i + 1);
    return {
      x: position.x,
      z: position.z,
      y: surface[i],
      valleyY: slope[i],
      halfWidth: halfWidths[i],
      along: i / count * total,
      grade: Math.max(0, (surface[before] - surface[after]) / ((after - before) * total / count)),
    };
  });
}
