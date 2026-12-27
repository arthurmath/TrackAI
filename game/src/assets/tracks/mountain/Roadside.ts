import * as THREE from 'three';
import { trackLateral } from '../TrackBanking';
import type { MountainTerrain } from './Terrain';

/** Strip along each edge of the asphalt: gravel shoulder, then a slope down to the ground. */
const OFFSETS = [0, 2.5, 5];

/** Road cross-section at a sample: its centre and the unit vector towards its left edge. */
export function roadSection(terrain: MountainTerrain, index: number): { centre: THREE.Vector3; lateral: THREE.Vector3; forward: THREE.Vector3 } {
  const { samples } = terrain;
  const n = samples.length;
  const i = THREE.MathUtils.euclideanModulo(index, n);
  const forward = samples[(i + 1) % n].clone().sub(samples[(i - 1 + n) % n]).normalize();
  return { centre: samples[i], lateral: trackLateral(forward, terrain.bankAt(i)), forward };
}

/** Exact junction between the banked asphalt and the coarser mesh of the ground. */
export function buildVerges(terrain: MountainTerrain, material: THREE.Material): THREE.Mesh {
  const n = terrain.samples.length;
  const positions: number[] = [];
  const surfaces: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const tint = new THREE.Color(0x737d45);
  for (const side of [1, -1]) {
    const start = positions.length / 3;
    const open: boolean[] = [];
    for (let i = 0; i <= n; i++) {
      const { centre, lateral } = roadSection(terrain, i);
      const edge = centre.clone().addScaledVector(lateral, side * terrain.halfRoad);
      const outward = lateral.clone().multiplyScalar(side).setY(0).normalize();
      OFFSETS.forEach((offset, band) => {
        const x = edge.x + outward.x * offset;
        const z = edge.z + outward.z * offset;
        positions.push(x, band < 2 ? edge.y - 0.06 - band * 0.02 : terrain.heightAt(x, z) - 0.15, z);
        surfaces.push(band < 2 ? 1 : 0.75, 0, 1);
        colors.push(tint.r, tint.g, tint.b);
      });
      // Above a river only the shoulder remains, carried by the bridge.
      open.push(terrain.waterAt(edge.x + outward.x * 4, edge.z + outward.z * 4).shore < 4);
    }
    for (let i = 0; i < n; i++) {
      for (let band = 0; band < OFFSETS.length - 1; band++) {
        if (band === 1 && (open[i] || open[i + 1])) continue;
        const a = start + i * OFFSETS.length + band;
        const b = a + OFFSETS.length;
        if (side === 1) indices.push(a, b, a + 1, a + 1, b, b + 1);
        else indices.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('surface', new THREE.Float32BufferAttribute(surfaces, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const verges = new THREE.Mesh(geometry, material);
  verges.name = 'alpine-road-embankments';
  verges.receiveShadow = true;
  return verges;
}
