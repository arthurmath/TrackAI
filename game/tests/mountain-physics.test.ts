/** Alpine Wilds as the game builds it: road, signs, landscape and colliders together. */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { BuiltTrack } from '../src/assets/tracks/TrackConstructor';
import { definition, find, findMesh, halfRoad, instancesOf, landscape, meshesOf, samples, terrain } from './support/alpine.ts';
import './support/fake-canvas.ts';
import { Surface } from './support/surface.ts';

const { TrackConstructor } = await import('../src/assets/tracks/TrackConstructor');
const { trackBankAngle, trackOrientation } = await import('../src/assets/tracks/TrackBanking');
const { roadSection } = await import('../src/assets/tracks/mountain/Roadside');
const { CARS } = await import('../src/assets/cars');
const {
  CAR_INTERACTION_GROUP, SCENERY_INTERACTION_GROUP, SENSOR_INTERACTION_GROUP, VehicleController,
} = await import('../src/physics/VehicleController');

let world: RAPIER.World;
let track: BuiltTrack;

before(async () => {
  await RAPIER.init();
  world = new RAPIER.World(definition.gravity);
  track = await new TrackConstructor(world, new THREE.Scene()).build(definition);
  // Rays find nothing until the world has made a step.
  world.step();
});
after(() => world.free());

/** Distance to the first collider hit, or undefined. */
function cast(from: THREE.Vector3, direction: THREE.Vector3, reach: number, groups?: number): number | undefined {
  return world.castRay(new RAPIER.Ray(from, direction), reach, true, undefined, groups)?.timeOfImpact;
}
const DOWN = new THREE.Vector3(0, -1, 0);
/** Higher than every summit (m). */
const SKY = 600;

test('the car touches the ground where it is drawn', () => {
  const drawn = new Surface(
    ...['alpine-valley-terrain', 'alpine-road-embankments'].map(name => findMesh(track.group, name).geometry),
    ...['alpine-rock-faces', 'alpine-bridges'].flatMap(name => meshesOf(find(track.group, name)).map(mesh => mesh.geometry)),
  );
  let checked = 0;
  for (let x = -780; x <= 780; x += 23) {
    for (let z = -780; z <= 780; z += 23) {
      if (terrain.roadAt(x, z).distance < halfRoad + 1.5) continue;
      const hit = cast(new THREE.Vector3(x, SKY, z), DOWN, 2 * SKY, CAR_INTERACTION_GROUP);
      assert.ok(hit !== undefined, `nothing solid at ${x},${z}`);
      assert.ok(Math.abs(SKY - hit - drawn.topAt(x, z)) < 0.03, `solid at ${SKY - hit}, drawn at ${drawn.topAt(x, z)} (${x},${z})`);
      checked++;
    }
  }
  assert.ok(checked > 4000, `${checked} positions`);
});

test('no ground is within reach of the suspension under the asphalt', t => {
  const depths: number[] = [];
  samples.forEach((_, i) => {
    const { centre, lateral, forward } = roadSection(terrain, i);
    for (const offset of [-6.4, -3.7, 0.3, 3.7, 6.4]) {
      // Not on the edge between two triangles, where a ray may slip through.
      const above = centre.clone().addScaledVector(lateral, offset).addScaledVector(forward, 0.4).add(new THREE.Vector3(0, 1, 0));
      const road = cast(above, DOWN, 3);
      assert.ok(road !== undefined, `no asphalt at sample ${i}`);
      above.y -= road + 0.02;
      depths.push(cast(above, DOWN, 30, CAR_INTERACTION_GROUP) ?? 30);
    }
  });
  const reach = Math.max(...CARS.map(({ suspensionRestLength, wheelRadius }) => suspensionRestLength + wheelRadius));
  t.diagnostic(`free depth under the asphalt: at least ${Math.min(...depths).toFixed(2)} m, for wheels that reach ${reach.toFixed(2)} m`);
  assert.ok(Math.min(...depths) > reach);
});

test('sensors measure the limits of the track, not the scenery that stops the car', () => {
  let shielded = 0;
  for (let progress = 0.3; progress <= 0.7; progress += 0.1) {
    const u = THREE.MathUtils.lerp(landscape.gorge.startU, landscape.gorge.endU, progress);
    const { centre, lateral } = roadSection(terrain, Math.round(u * samples.length));
    for (const side of [-1, 1]) {
      const outward = lateral.clone().setY(0).normalize().multiplyScalar(side);
      // Above the barrier, where only the cliff can be hit.
      const from = centre.clone().add(new THREE.Vector3(0, definition.barrierHeight + 3, 0));
      const cliff = cast(from, outward, 50, CAR_INTERACTION_GROUP);
      assert.ok(cliff !== undefined && cliff > halfRoad + 2, `cliff at ${cliff} m`);
      assert.equal(cast(from, outward, 50, SENSOR_INTERACTION_GROUP), undefined);
      // At the height of the car, both see the barrier first.
      const low = centre.clone().add(new THREE.Vector3(0, 0.5, 0));
      const barrier = cast(low, outward, 50, SENSOR_INTERACTION_GROUP);
      assert.ok(barrier !== undefined && barrier < halfRoad + 0.5, `barrier at ${barrier} m`);
      assert.equal(cast(low, outward, 50, CAR_INTERACTION_GROUP), barrier);
      shielded++;
    }
  }
  assert.equal(shielded, 10);
  let scenery = 0;
  world.forEachCollider(collider => { if (collider.collisionGroups() === SCENERY_INTERACTION_GROUP) scenery++; });
  assert.ok(scenery > 5, `${scenery} colliders of scenery`);
});

test('a car that leaves the track rests on the landscape', () => {
  const places = [[60, 60], [-120, 40], [0, -300]] as const;
  for (const [x, z] of places) {
    const height = terrain.heightAt(x, z);
    const vehicle = new VehicleController(world, CARS[0], {
      position: new THREE.Vector3(x, height + 2, z), quaternion: new THREE.Quaternion(),
    });
    try {
      for (let i = 0; i < 180; i++) {
        vehicle.update({ throttle: 0, brake: 1, steer: 0, handbrake: true, reset: false }, world.timestep);
        world.step();
      }
      const position = vehicle.body.translation();
      const ground = terrain.heightAt(position.x, position.z);
      assert.ok(Math.abs(position.y - ground) < 2, `the car is at ${position.y}, the ground at ${ground}`);
      assert.ok(vehicle.wheelsInContact() >= 2, `${vehicle.wheelsInContact()} wheels on the ground at ${x},${z}`);
    } finally {
      vehicle.dispose();
    }
  }
});

test('the driver can read every turn sign from 45 m away', t => {
  const obstacles = ['alpine-spruces', 'alpine-broadleaves', 'alpine-understory', 'alpine-roadside-rocks']
    .flatMap(name => instancesOf(track.group, name));
  track.group.updateMatrixWorld(true);
  const panels = meshesOf(find(track.group, 'raceway-circuit-furniture'))
    .filter(({ geometry }) => geometry instanceof THREE.PlaneGeometry && geometry.parameters.width === 4.6);
  assert.equal(panels.length, 11);

  const hides = (eye: THREE.Vector3, target: THREE.Vector3): boolean => {
    const [dx, dz] = [target.x - eye.x, target.z - eye.z];
    return obstacles.some(({ x, y, z, radius }) => {
      const along = THREE.MathUtils.clamp(((x - eye.x) * dx + (z - eye.z) * dz) / (dx * dx + dz * dz), 0, 1);
      const height = THREE.MathUtils.lerp(eye.y, target.y, along);
      // The outer part of a crown lets the light through; no tree is higher than six times its radius.
      return Math.hypot(eye.x + dx * along - x, eye.z + dz * along - z) < radius * 0.6 && height > y - 1 && height < y + radius * 6;
    });
  };
  for (const panel of panels) {
    const centre = panel.getWorldPosition(new THREE.Vector3());
    const u = track.getProgress(centre);
    for (const distance of [15, 25, 35, 45]) {
      const eye = track.curve.getPointAt(THREE.MathUtils.euclideanModulo(u - distance / track.length, 1)).add(new THREE.Vector3(0, 2.5, 0));
      const points = Array.from({ length: 12 }, (_, i) => panel.localToWorld(new THREE.Vector3(-2.2 + i * 0.4, 0, 0)));
      const hidden = points.filter(point => hides(eye, point)).length / points.length;
      assert.ok(hidden < 0.1, `${Math.round(hidden * 100)}% of the sign at u = ${u.toFixed(3)} is hidden from ${distance} m`);
    }
    // Nor does the sign itself disappear into the ground.
    assert.ok(centre.y - 0.6 > terrain.heightAt(centre.x, centre.z), `buried sign at u = ${u.toFixed(3)}`);
  }
  t.diagnostic(`signs at u = ${panels.map(panel => track.getProgress(panel.getWorldPosition(new THREE.Vector3())).toFixed(3)).join(' ')}`);
});

test('leaving the track frees every texture, geometry and collider', async () => {
  const [colliders, bodies] = [world.colliders.len(), world.bodies.len()];
  const other = await new TrackConstructor(world, new THREE.Scene()).build(definition);
  const alive = new Set<string>();
  const watch = (resource: THREE.Texture | THREE.BufferGeometry | THREE.Material, label: string): void => {
    const key = `${label} ${resource.uuid}`;
    if (alive.has(key)) return;
    alive.add(key);
    (resource as THREE.EventDispatcher<{ dispose: object }>).addEventListener('dispose', () => alive.delete(key));
  };
  let shaderTextures = 0;
  for (const mesh of meshesOf(other.group)) {
    watch(mesh.geometry, `geometry of ${mesh.name}`);
    for (const material of [mesh.material].flat()) {
      watch(material, `material ${material.name}`);
      // Textures sampled by a custom shader are only known once it is compiled.
      const uniforms: Record<string, { value: unknown }> = {};
      material.onBeforeCompile({
        uniforms, vertexShader: '', fragmentShader: '', defines: {},
      } as unknown as THREE.WebGLProgramParametersWithUniforms, undefined as unknown as THREE.WebGLRenderer);
      const sampled = Object.values(uniforms).map(({ value }) => value).filter(value => value instanceof THREE.Texture);
      const maps = Object.values(material).filter((value): value is THREE.Texture => value instanceof THREE.Texture);
      for (const texture of [...maps, ...sampled]) watch(texture, `texture ${texture.name}`);
      shaderTextures += sampled.length;
    }
  }
  assert.ok(alive.size > 50 && shaderTextures > 4, `${alive.size} resources, ${shaderTextures} in shaders`);
  other.dispose();
  assert.deepEqual([...alive], []);
  assert.deepEqual([world.colliders.len(), world.bodies.len()], [colliders, bodies]);
});

test('the slope of banked bends is the one of the road', () => {
  for (const { startU, endU } of definition.banking ?? []) {
    const u = (startU + endU) / 2;
    const i = Math.round(u * samples.length);
    const expected = new THREE.Vector3(1, 0, 0).applyQuaternion(trackOrientation(track.curve.getTangentAt(u), trackBankAngle(u, definition.banking)));
    assert.ok(Math.abs(Math.abs(roadSection(terrain, i).lateral.dot(expected)) - 1) < 1e-3);
  }
});
