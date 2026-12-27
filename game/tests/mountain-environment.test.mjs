import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { instancesOf } from './support/alpine.ts';
import { Surface } from './support/surface.ts';

const { track_5 } = await import('../src/assets/tracks/data/track_5');
const { TrackConstructor } = await import('../src/assets/tracks/TrackConstructor');
await RAPIER.init();
let world;
let track;
let surfaces;
let displayed;
let samples;
before(async () => {
  world = new RAPIER.World(track_5.gravity);
  // Without its road style, which draws on a canvas; the complete landscape and physics run.
  track = await new TrackConstructor(world, new THREE.Scene()).build({ ...track_5, roadStyle: undefined });
  surfaces = ['alpine-valley-terrain', 'alpine-road-embankments'].map(name => track.group.getObjectByName(name));
  displayed = new Surface(...surfaces.map(mesh => mesh.geometry));
  samples = Array.from({ length: track_5.segments }, (_, i) => track.curve.getPointAt(i / track_5.segments));
  world.step();
});
after(() => { track?.dispose(); world?.free(); });

const visualHeight = (x, z) => {
  const height = displayed.topAt(x, z);
  assert.ok(Number.isFinite(height), `landscape at ${x},${z}`);
  return height;
};
const physicalHeight = (x, z) => {
  const hit = world.castRay(new RAPIER.Ray({ x, y: 600, z }, { x: 0, y: -1, z: 0 }), 1200, true);
  assert.ok(hit, `physics ray at ${x},${z}`);
  return 600 - hit.timeOfImpact;
};
const roadDistance = (x, z) => {
  let minimum = Infinity;
  for (let i = 0; i < samples.length; i++) {
    const a = samples[i];
    const b = samples[(i + 1) % samples.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const t = THREE.MathUtils.clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz), 0, 1);
    minimum = Math.min(minimum, (x - a.x - dx * t) ** 2 + (z - a.z - dz * t) ** 2);
  }
  return Math.sqrt(minimum);
};

test('the full mountain landscape contains finite geometry and instanced forests', () => {
  let meshCount = 0;
  track.group.traverse(object => {
    if (!object.isMesh) return;
    meshCount++;
    for (const value of object.geometry.getAttribute('position').array) assert.ok(Number.isFinite(value), object.name);
    if (object.isInstancedMesh) for (const value of object.instanceMatrix.array) assert.ok(Number.isFinite(value), object.name);
  });
  assert.ok(meshCount > 15);
  assert.ok(instancesOf(track.group, 'alpine-spruces').length > 1500);
  assert.ok(instancesOf(track.group, 'alpine-roadside-rocks').length > 300);
  for (const name of ['alpine-gorge-ridge-0', 'alpine-gorge-mountain-0', 'alpine-gorge-arch', 'alpine-river', 'alpine-waterfall']) {
    assert.ok(track.group.getObjectByName(name), name);
  }
  // Mountains close the horizon in every direction.
  for (let angle = 0; angle < Math.PI * 2; angle += Math.PI / 12) {
    let summit = -Infinity;
    for (let radius = 500; radius < 880; radius += 10) summit = Math.max(summit, visualHeight(Math.cos(angle) * radius, Math.sin(angle) * radius));
    assert.ok(summit > 90, `summit of ${summit} m at ${angle.toFixed(2)} rad`);
  }
});

test('terrain stays below the asphalt all along the lap, banked bends and jumps included', () => {
  const road = track.group.getObjectByName('track-road').geometry.getAttribute('position');
  for (let i = 0; i < track_5.segments; i++) {
    const left = new THREE.Vector3().fromBufferAttribute(road, i * 2);
    const right = new THREE.Vector3().fromBufferAttribute(road, i * 2 + 1);
    for (const fraction of [0.05, 0.3, 0.52, 0.7, 0.95]) {
      const point = left.clone().lerp(right, fraction);
      assert.ok(visualHeight(point.x, point.z) < point.y - 0.05, `terrain above asphalt at ${i / track_5.segments}`);
    }
  }
  const locations = track_5.banking.map(bank => (bank.startU + bank.endU) / 2);
  for (const controlIndex of [24, 43, 59]) {
    const point = track_5.centerline[controlIndex];
    locations.push(track.getProgress(new THREE.Vector3(point.x, point.y, point.z)));
  }
  for (const u of locations) {
    const i = Math.round(u * track_5.segments) % track_5.segments;
    const left = new THREE.Vector3().fromBufferAttribute(road, i * 2);
    const right = new THREE.Vector3().fromBufferAttribute(road, i * 2 + 1);
    for (const fraction of [0.05, 0.5, 0.95]) {
      const point = left.clone().lerp(right, fraction);
      const above = new RAPIER.Ray({ x: point.x, y: point.y + 2, z: point.z }, { x: 0, y: -1, z: 0 });
      assert.ok(Math.abs(world.castRay(above, 4, true).timeOfImpact - 2) < 0.04, `asphalt collider at ${u}`);
    }
  }
});

test('the valley terrain and both road embankments have matching physical surfaces', () => {
  for (const [x, z] of [[0, 0], [350, 250], [-350, -90], [800, 150]]) {
    assert.ok(roadDistance(x, z) > track_5.roadWidth / 2 + 15);
    assert.ok(Math.abs(physicalHeight(x, z) - visualHeight(x, z)) < 0.03);
  }
  const positions = surfaces[1].geometry.getAttribute('position');
  // Three points per station: edge of the asphalt, shoulder, foot of the slope.
  const stride = (track_5.segments + 1) * 3;
  assert.equal(positions.count, stride * 2);
  for (const side of [0, 1]) for (const u of [0.06, 0.19, 0.275, 0.53, 0.82]) {
    const i = Math.round(u * track_5.segments);
    const a = new THREE.Vector3().fromBufferAttribute(positions, side * stride + i * 3);
    const b = new THREE.Vector3().fromBufferAttribute(positions, side * stride + i * 3 + 1);
    const point = a.lerp(b, 0.5);
    assert.ok(Math.abs(physicalHeight(point.x, point.z) - point.y) < 0.03, `embankment collider ${side},${u}`);
  }
});

test('tree crowns and rocks stay clear of the road while close trees sit on the embankment', t => {
  const half = track_5.roadWidth / 2;
  for (const name of ['alpine-spruces', 'alpine-broadleaves', 'alpine-roadside-rocks']) {
    for (const { x, z, radius } of instancesOf(track.group, name)) {
      assert.ok(roadDistance(x, z) - radius > half + 1.35, `${name} overlaps road`);
    }
  }
  let closeTrees = 0;
  for (const { x, y, z } of instancesOf(track.group, 'alpine-spruces')) {
    const distance = roadDistance(x, z);
    if (distance < half + 5.8 || distance > half + 11.5) continue;
    const ground = visualHeight(x, z);
    assert.ok(Math.abs(y - ground) < 0.65, `tree base ${y}, embankment ${ground}`);
    closeTrees++;
  }
  assert.ok(closeTrees >= 40, 'forest trees reach the immediate roadside');
  t.diagnostic(`${closeTrees} close tree bases checked against the visible embankment`);
});
