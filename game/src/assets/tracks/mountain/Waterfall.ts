import * as THREE from 'three';
import type { MountainLandscape } from '../types';

const { lerp, smoothstep } = THREE.MathUtils;

/** Height of the ledge that breaks the fall, as a share of the drop. */
const LEDGE = 0.3;
/** How far the water leaves the top of the cliff behind its foot (m). */
const SETBACK = 8.6;

export interface FallPoint {
  /** Distance in front of the foot of the cliff (m): negative behind it. */
  forward: number;
  y: number;
  /** Time since the lip (s): the texture follows the water as it accelerates. */
  time: number;
}

/**
 * Path of the water, shared by the rock that stays behind it and by the sheets of
 * water themselves: a free fall down to a ledge, then a shorter one into the pool.
 */
export class WaterfallProfile {
  readonly drop: number;
  readonly ledgeY: number;
  /** Unit direction of the fall in plan. */
  readonly forwardX: number;
  readonly forwardZ: number;
  readonly halfWidth: number;
  private readonly upper: { duration: number; speed: number };
  private readonly lower: { duration: number; speed: number };

  constructor(private readonly waterfall: MountainLandscape['waterfall']) {
    const { lip, pool, width } = waterfall;
    const reach = Math.hypot(pool.x - lip.x, pool.z - lip.z);
    this.forwardX = (pool.x - lip.x) / reach;
    this.forwardZ = (pool.z - lip.z) / reach;
    this.halfWidth = width / 2;
    this.drop = lip.y - pool.y;
    this.ledgeY = pool.y + this.drop * LEDGE;
    // Spray and friction: the water falls slower than a stone would.
    const gravity = 7.2;
    const upperDuration = Math.sqrt(2 * this.drop * (1 - LEDGE) / gravity);
    const lowerDuration = Math.sqrt(2 * this.drop * LEDGE / gravity);
    this.upper = { duration: upperDuration, speed: (SETBACK - 0.6) / upperDuration };
    this.lower = { duration: lowerDuration, speed: 3.6 / lowerDuration };
  }

  /** Position of the water at a share of the total height already fallen [0..1]. */
  at(fallen: number): FallPoint {
    const y = this.waterfall.lip.y - this.drop * fallen;
    const split = 1 - LEDGE;
    if (fallen <= split) {
      const time = this.upper.duration * Math.sqrt(fallen / split);
      return { forward: -SETBACK + this.upper.speed * time, y, time };
    }
    const time = this.lower.duration * Math.sqrt((fallen - split) / LEDGE);
    return { forward: -0.6 + this.lower.speed * time, y, time: this.upper.duration + time };
  }

  /** Position in the frame of the fall: distance to its axis, and in front of its foot. */
  locate(x: number, z: number): { lateral: number; forward: number } {
    const dx = x - this.waterfall.lip.x;
    const dz = z - this.waterfall.lip.z;
    return {
      lateral: dx * -this.forwardZ + dz * this.forwardX,
      forward: dx * this.forwardX + dz * this.forwardZ,
    };
  }

  /** World position from the frame of the fall. */
  place(lateral: number, forward: number, y: number): [number, number, number] {
    const { lip } = this.waterfall;
    return [
      lip.x - this.forwardZ * lateral + this.forwardX * forward,
      y,
      lip.z + this.forwardX * lateral + this.forwardZ * forward,
    ];
  }

  /**
   * Furthest position of the rock under the water at a given altitude, or undefined
   * outside the fall. Only the ledge touches the water, and breaks it.
   */
  rockLimit(lateral: number, y: number): number | undefined {
    const beside = Math.abs(lateral) - this.halfWidth;
    if (beside > 5) return undefined;
    const fallen = THREE.MathUtils.clamp((this.waterfall.lip.y - y) / this.drop, 0, 1);
    const ledge = Math.exp(-(((y - this.ledgeY + 1.2) / 1.6) ** 2));
    return lerp(this.at(fallen).forward - 1.5 + ledge * 1.3, 2.6, smoothstep(beside, 0, 5));
  }
}
