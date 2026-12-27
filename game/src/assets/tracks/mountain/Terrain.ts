import * as THREE from 'three';
import type { MountainLandscape, TrackDefinition } from '../types';
import { trackBankAngle } from '../TrackBanking';
import { fbm2, noise2, ridged2 } from './Noise';
import { PolylineIndex } from './PolylineIndex';
import { sampleRiver, type RiverStation } from './RiverPath';
import { rockWalls, wallStationAt, type RockWall } from './RockWalls';
import { WaterfallProfile } from './Waterfall';

const { clamp, euclideanModulo, lerp, smoothstep } = THREE.MathUtils;

export interface RoadHit {
  /** Horizontal distance to the centreline. */
  distance: number;
  /** Same distance, positive on the left of the driving direction. */
  lateral: number;
  y: number;
  /** Progress along the lap [0..1]. */
  u: number;
  bank: number;
}

export interface WaterHit {
  distance: number;
  /** Distance to the shoreline: negative in the water. */
  shore: number;
  halfWidth: number;
  y: number;
  valleyY: number;
  /** Position in the station list, fractional. */
  station: number;
}

export interface WallHit {
  wall: RockWall;
  distance: number;
  /** Distance behind the foot of the rock face: negative on the open side. */
  behind: number;
  /** Distance to the closest end of the wall, measured along it: 0 beyond the ends. */
  inside: number;
  height: number;
  baseY: number;
}

/** Depth of the ground under the asphalt: no visible dyke, but never poking through. */
const ROAD_BED = 0.45;
/** Flat verge beyond the asphalt, before the natural slope takes over. */
const SHOULDER = 2.6;
/** Horizontal distance over which the roadside joins the natural slope. */
const ROADSIDE = 26;
/** Distance at which the high ground behind a rock face has fully merged with the mountains. */
const WALL_REACH = 330;

/**
 * Remembers the latest answer of a query. Placing a single vertex, tree or stone
 * asks the same question about the same position several times in a row.
 */
function rememberLast<T>(query: (x: number, z: number) => T): (x: number, z: number) => T {
  let last: { x: number; z: number; answer: T } | undefined;
  return (x, z) => {
    if (last?.x !== x || last.z !== z) last = { x, z, answer: query(x, z) };
    return last.answer;
  };
}

/**
 * Height of the valley as a pure function of the plan position. Every visual and
 * physical surface (ground, trees, bridges, water depth) reads the same values.
 */
export class MountainTerrain {
  readonly river: RiverStation[];
  /** Short stream on the plateau, feeding the waterfall. */
  readonly headwater: RiverStation[];
  readonly fall: WaterfallProfile;
  readonly walls: RockWall[];
  readonly halfRoad: number;
  readonly roadAt: (x: number, z: number) => Readonly<RoadHit>;
  /** Closest point of the river. */
  readonly waterAt: (x: number, z: number) => Readonly<WaterHit>;
  /** Closest point of the stream that feeds the waterfall. */
  readonly headwaterAt: (x: number, z: number) => Readonly<WaterHit>;
  /** Nearest rock face, if the position is close enough to one to be shaped by it. Its height may be zero. */
  readonly wallAt: (x: number, z: number) => Readonly<WallHit> | undefined;
  private readonly banks: number[];
  private readonly anchors: THREE.Vector3[];

  constructor(
    readonly samples: readonly THREE.Vector3[],
    landscape: MountainLandscape,
    roadWidth: number,
    banking: TrackDefinition['banking'],
  ) {
    this.halfRoad = roadWidth / 2;
    this.banks = samples.map((_, i) => trackBankAngle(i / samples.length, banking));
    this.anchors = samples.filter((_, i) => i % 14 === 0);
    this.river = sampleRiver(landscape.river);
    this.fall = new WaterfallProfile(landscape.waterfall);
    const lip = this.fall.at(0);
    this.headwater = sampleRiver([90, 60, 30, 0].map(back => {
      const [x, y, z] = this.fall.place(back > 0 ? 7 * Math.sin(back / 19) : 0, lip.forward - back, lip.y + back * 0.06);
      return { x, y, z, halfWidth: this.fall.halfWidth };
    }), 4, 0);
    this.walls = rockWalls(samples, roadWidth, landscape);
    const road = new PolylineIndex(samples, true);
    const river = new PolylineIndex(this.river);
    const headwater = new PolylineIndex(this.headwater);
    const walls = this.walls.map(wall => new PolylineIndex(wall.stations));
    this.roadAt = rememberLast((x, z) => this.roadHit(road, x, z));
    this.waterAt = rememberLast((x, z) => this.waterHit(river, this.river, x, z));
    this.headwaterAt = rememberLast((x, z) => this.waterHit(headwater, this.headwater, x, z));
    this.wallAt = rememberLast((x, z) => this.wallHit(walls, x, z));
  }

  /** Cross-slope of the road at one of its samples. */
  bankAt(index: number): number {
    return this.banks[index];
  }

  private roadHit(road: PolylineIndex, x: number, z: number): RoadHit {
    const { distance, index, t } = road.nearest(x, z);
    const next = (index + 1) % this.samples.length;
    const a = this.samples[index];
    const b = this.samples[next];
    const side = (x - a.x) * (b.z - a.z) - (z - a.z) * (b.x - a.x);
    return {
      distance,
      lateral: side >= 0 ? distance : -distance,
      y: lerp(a.y, b.y, t),
      u: euclideanModulo((index + t) / this.samples.length, 1),
      bank: lerp(this.banks[index], this.banks[next], t),
    };
  }

  private wallHit(indexes: PolylineIndex[], x: number, z: number): WallHit | undefined {
    let closest: WallHit | undefined;
    let closestDistance = WALL_REACH;
    this.walls.forEach((wall, i) => {
      const hit = indexes[i].nearest(x, z);
      if (hit.distance >= closestDistance) return;
      const station = wallStationAt(wall, hit.index + hit.t);
      closestDistance = hit.distance;
      closest = {
        wall,
        distance: hit.distance,
        behind: -((x - station.x) * station.nx + (z - station.z) * station.nz),
        inside: Math.min(station.along, wall.stations[wall.stations.length - 1].along - station.along),
        height: station.height,
        baseY: station.baseY,
      };
    });
    return closest;
  }

  heightAt(x: number, z: number): number {
    const road = this.roadAt(x, z);
    const water = this.waterAt(x, z);
    const roadside = Math.max(0, road.distance - this.halfRoad - SHOULDER);
    const shore = Math.max(0, water.shore);

    let height = this.regional(x, z)
      + smoothstep(roadside, 5, 130) * 15 * fbm2(x / 190, z / 190, 4)
      + smoothstep(roadside, 2, 35) * 1.3 * noise2(x / 27, z / 27)
      + this.mountains(x, z, road.distance) * smoothstep(shore, 40, 190);

    // The river has shaped its valley: land slopes gently down to both banks.
    const valley = lerp(water.y, water.valleyY, smoothstep(shore, 3, 24))
      + 0.6 * smoothstep(shore, 0, 2.5) + 0.1 * shore + 0.0022 * shore * shore;
    height = lerp(valley, height, smoothstep(shore, 18, 115));

    // The verge follows the road plane, including its cross-slope in banked bends.
    const edge = this.halfRoad * Math.cos(road.bank);
    const roadPlane = road.y + clamp(road.lateral, -edge, edge) * Math.tan(road.bank) - ROAD_BED;
    height = lerp(roadPlane, height, smoothstep(roadside, 0, ROADSIDE));

    height = this.raiseWalls(x, z, height, roadside);
    return Math.min(height, channelHeight(water), channelHeight(this.headwaterAt(x, z)));
  }

  private waterHit(index: PolylineIndex, stations: RiverStation[], x: number, z: number): WaterHit {
    const { distance, index: i, t } = index.nearest(x, z);
    const halfWidth = lerp(stations[i].halfWidth, stations[i + 1].halfWidth, t);
    // Small coves and spits, proportionate to the width.
    const irregularity = (0.5 + halfWidth * 0.09) * noise2(x / (5 + halfWidth * 0.6), z / (5 + halfWidth * 0.6));
    // A rapid does not cross the river in a straight line: its front wanders by a few metres.
    const station = clamp(i + t + 1.9 * noise2(x / 5.5 + 3, z / 5.5) + 0.9 * noise2(x / 2.1, z / 2.1), 0, stations.length - 1.001);
    const a = stations[Math.floor(station)];
    const b = stations[Math.floor(station) + 1];
    return {
      distance,
      shore: distance - halfWidth + irregularity,
      halfWidth,
      y: lerp(a.y, b.y, station % 1),
      valleyY: lerp(a.valleyY, b.valleyY, station % 1),
      station,
    };
  }

  /** Smooth altitude through the whole lap: neighbouring sections share a hillside. */
  private regional(x: number, z: number): number {
    let sum = 0;
    let total = 0;
    for (const anchor of this.anchors) {
      const spread = (x - anchor.x) ** 2 + (z - anchor.z) ** 2 + 500;
      const weight = 1 / (spread * spread);
      sum += anchor.y * weight;
      total += weight;
    }
    return sum / total;
  }

  /** Foothills, then ridges, rising away from the circuit. */
  private mountains(x: number, z: number, roadDistance: number): number {
    const start = 120 + 50 * noise2(x / 260 + 4.2, z / 260);
    const rise = smoothstep(roadDistance, start, start + 560);
    if (rise === 0) return 0;
    const warp = 90 * noise2(z / 310, x / 310 + 9);
    return rise * (70 + 400 * ridged2((x + warp) / 620, z / 620 + 3.3, 5));
  }

  /**
   * High ground behind the rock faces. Close to a face the profile follows it exactly;
   * further back every station votes, so that the massif stays smooth where a single
   * nearest station would extrude the outline of the rim across the whole hillside.
   */
  private raiseWalls(x: number, z: number, height: number, roadside: number): number {
    const hit = this.wallAt(x, z);
    if (!hit) return height;
    let crest = 0;
    let massif = 0;
    let total = 0;
    for (const { stations, back } of this.walls) {
      const ridge = back === 'ridge';
      for (let i = 0; i < stations.length; i += 3) {
        const station = stations[i];
        const dx = x - station.x;
        const dz = z - station.z;
        const distanceSq = dx * dx + dz * dz;
        const behind = Math.max(0, -(dx * station.nx + dz * station.nz));
        const reach = ridge ? 1 - smoothstep(behind, 22, 68) : 1 - smoothstep(Math.sqrt(distanceSq), 130, WALL_REACH);
        const top = station.baseY + station.height + (ridge ? 0 : behind * 0.22);
        const weight = 1 / (distanceSq + 14) ** 2;
        const lift = weight * reach * Math.max(0, top - height);
        total += weight;
        crest += lift;
        massif += lift * smoothstep(behind, 0, 25);
      }
    }
    // Kept inside the rock: the detailed face stands in front of this slope.
    const face = crest * smoothstep(hit.behind, 3 + hit.height * 0.1, 9 + hit.height * 0.17)
      * smoothstep(roadside, 0, 6) * smoothstep(hit.inside, 0, 15);
    return height + lerp(face, massif * smoothstep(roadside, 4, 60), smoothstep(hit.distance, 12, 45)) / total;
  }
}

/** Highest ground that leaves room for a watercourse: its bed, then its banks. */
export function channelHeight({ shore, halfWidth, y }: WaterHit): number {
  if (shore >= 0) return y + 0.2 + shore * 1.4;
  const across = clamp(1 + shore / halfWidth, 0, 1);
  return y - (0.5 + halfWidth * 0.085) * Math.sqrt(1 - across * across);
}
