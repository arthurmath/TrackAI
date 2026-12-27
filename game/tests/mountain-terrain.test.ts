import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { halfRoad, landscape, samples, terrain } from './support/alpine.ts';
import { countCracks, Surface } from './support/surface.ts';

const { riverCrossings } = await import('../src/assets/tracks/mountain/Bridges');
const { roadSection } = await import('../src/assets/tracks/mountain/Roadside');
const { buildTerrainMesh } = await import('../src/assets/tracks/mountain/TerrainMesh');

/** Unit vector across the river at a station, in plan. */
function across(i: number): { x: number; z: number } {
  const { river } = terrain;
  const before = river[Math.max(0, i - 1)];
  const after = river[Math.min(river.length - 1, i + 1)];
  const length = Math.hypot(after.x - before.x, after.z - before.z);
  return { x: (after.z - before.z) / length, z: -(after.x - before.x) / length };
}

test('the river runs down from the foot of the waterfall to the lake', () => {
  const { river } = terrain;
  const { pool } = landscape.waterfall;
  assert.ok(terrain.waterAt(pool.x, pool.z).shore < 0, 'the water falls into the river');
  river.slice(1).forEach((station, i) => assert.ok(station.y <= river[i].y + 1e-9, `uphill at station ${i + 1}`));
  assert.ok(river[0].y - river.at(-1)!.y > 40);
  assert.ok(Math.max(...river.slice(-40).map(({ halfWidth }) => halfWidth)) > 40, 'it ends in a lake');
});

test('its bed is under water and both banks contain it, all the way', () => {
  const { river } = terrain;
  for (let i = 0; i < river.length; i++) {
    const { x, z } = river[i];
    const water = terrain.waterAt(x, z);
    assert.ok(terrain.heightAt(x, z) < water.y - 0.4, `dry bed at station ${i}`);
    const direction = across(i);
    for (const side of [-1, 1]) {
      // Walk out of the water, then two metres further.
      let distance = 0;
      const at = (): [number, number] => [x + direction.x * side * distance, z + direction.z * side * distance];
      while (terrain.waterAt(...at()).shore < 2) distance += 0.5;
      assert.ok(terrain.heightAt(...at()) > terrain.waterAt(...at()).y + 0.3, `overflow at station ${i}, side ${side}`);
    }
  }
});

test('it only passes under the road at two bridges, with headroom', t => {
  const crossings = riverCrossings(terrain);
  assert.equal(crossings.length, 2);
  const nearBridge = (i: number): boolean => crossings.some(({ index, halfSpan }) => Math.abs(i - index) <= halfSpan + 1);
  samples.forEach((_, i) => {
    const { centre, lateral } = roadSection(terrain, i);
    for (const offset of [-halfRoad, 0, halfRoad]) {
      const p = centre.clone().addScaledVector(lateral, offset);
      const water = terrain.waterAt(p.x, p.z);
      if (water.shore < 1) assert.ok(nearBridge(i), `water under the road without a bridge at sample ${i}`);
    }
  });
  for (const { index } of crossings) {
    const { x, y, z } = samples[index];
    const headroom = y - terrain.waterAt(x, z).y;
    t.diagnostic(`bridge at u = ${(index / samples.length).toFixed(3)}, ${headroom.toFixed(1)} m above the water`);
    assert.ok(headroom > 2.5);
  }
});

test('a question about one place does not depend on the previous ones', () => {
  const places = [[0, 0], [-277, -395], [160, -430], [900, 900]] as const;
  const ask = (): string => JSON.stringify(places.map(([x, z]) => [
    terrain.heightAt(x, z), terrain.roadAt(x, z), terrain.waterAt(x, z), terrain.wallAt(x, z)?.behind,
  ]));
  const first = ask();
  for (let i = 0; i < 200; i++) terrain.heightAt(i * 7 - 700, 500 - i * 5);
  assert.equal(ask(), first);
});

test('the refined mesh has no crack, and tells the height of the triangle it displays', () => {
  const height = (x: number, z: number): number => 9 * Math.sin(x / 13) + 6 * Math.cos(z / 17);
  const color = new THREE.Color(1, 1, 1);
  const size = 400;
  const mesh = buildTerrainMesh(
    size,
    // From the smallest cell available to the largest one: each size has its own way to crack.
    (x, z) => (Math.hypot(x, z) < 8 ? 0 : Math.hypot(x, z) < 40 ? 2 : Math.hypot(x, z) < 90 ? 5 : 20),
    (x, z) => ({ height: height(x, z), solidHeight: height(x, z) - 3, color, surface: [0, 0, 1] }),
  );
  assert.equal(countCracks(mesh.geometry, size), 0);

  const [displayed, solid] = [new Surface(mesh.geometry), new Surface(mesh.solid)];
  for (let i = 0; i < 500; i++) {
    const [x, z] = [Math.sin(i * 12.9) * 199, Math.sin(i * 78.2) * 199];
    assert.ok(Math.abs(mesh.heightAt(x, z) - displayed.topAt(x, z)) < 1e-4);
    assert.ok(Math.abs(mesh.heightAt(x, z) - 3 - solid.topAt(x, z)) < 1e-4);
  }
  const normals = mesh.geometry.getAttribute('normal');
  for (let i = 0; i < normals.count; i++) assert.ok(normals.getY(i) > 0, 'the ground faces the sky');
  assert.throws(() => mesh.heightAt(NaN, 0), /no ground at/);
});
