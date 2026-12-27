import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { buildEnvironment, definition, find, findMesh, halfRoad, instancesOf, landscape, meshesOf, samples, terrain } from './support/alpine.ts';
import { countCracks, Surface } from './support/surface.ts';

const { roadSection } = await import('../src/assets/tracks/mountain/Roadside');
const { Forest } = await import('../src/assets/tracks/mountain/Vegetation');

const { group } = buildEnvironment();
const arch = findMesh(group, 'alpine-gorge-arch');
const walls = meshesOf(find(group, 'alpine-rock-faces')).filter(mesh => mesh !== arch);
const ground = [findMesh(group, 'alpine-valley-terrain'), findMesh(group, 'alpine-road-embankments')];

const { gorge } = landscape;
/** Crest of the jump in the gorge. */
const CREST = 0.3878;
const sampleAt = (u: number): number => Math.round(u * samples.length) % samples.length;
/** Position beside the road, positive on the left. */
function beside(u: number, offset: number): THREE.Vector3 {
  const { centre, lateral } = roadSection(terrain, sampleAt(u));
  return centre.clone().addScaledVector(lateral.setY(0).normalize(), offset);
}

test('a mountain track without its landscape is refused explicitly', () => {
  assert.throws(() => buildEnvironment({ ...definition, landscape: undefined }), /Track track_5: .* needs a landscape/);
});

test('an arch far from the cliffs is refused explicitly', () => {
  const misplaced = { ...landscape, gorge: { ...gorge, arch: { ...gorge.arch, u: 0.75 } } };
  assert.throws(() => buildEnvironment({ ...definition, landscape: misplaced }), /no rock face to rest on at u = 0.75/);
});

test('the landscape is the same at every build', () => {
  const fingerprint = (root: THREE.Object3D): Map<string, ArrayLike<number>> => {
    const arrays = new Map<string, ArrayLike<number>>();
    for (const mesh of meshesOf(root)) {
      const key = `${arrays.size} ${mesh.name}`;
      arrays.set(key, mesh.geometry.getAttribute('position').array);
      if (mesh instanceof THREE.InstancedMesh) arrays.set(`${key} instances`, mesh.instanceMatrix.array);
    }
    return arrays;
  };
  const [first, second] = [fingerprint(group), fingerprint(buildEnvironment().group)];
  assert.deepEqual([...first.keys()], [...second.keys()]);
  for (const [key, values] of first) {
    const other = second.get(key)!;
    assert.equal(values.length, other.length, key);
    for (let i = 0; i < values.length; i++) if (values[i] !== other[i]) assert.fail(`${key} differs at ${i}`);
  }
});

test('the gorge has a high wall on each side, and neither comes over the road', t => {
  const rock = new Surface(...walls.map(wall => wall.geometry));
  const heights: Record<string, number[]> = { left: [], right: [] };
  for (let progress = 0.25; progress <= 0.7; progress += 0.05) {
    const u = THREE.MathUtils.lerp(gorge.startU, gorge.endU, progress);
    for (const [name, side] of [['left', 1], ['right', -1]] as const) {
      let top = -Infinity;
      for (let offset = halfRoad + 3; offset < halfRoad + 26; offset += 0.5) {
        const { x, y, z } = beside(u, side * offset);
        top = Math.max(top, rock.topAt(x, z) - y);
      }
      heights[name].push(top);
    }
  }
  t.diagnostic(`walls above the road: left ${heights.left.map(h => h.toFixed(0)).join(' ')}, right ${heights.right.map(h => h.toFixed(0)).join(' ')} m`);
  assert.ok(Math.min(...heights.left) > 12 && Math.min(...heights.right) > 25);

  let closest = Infinity;
  for (const wall of walls) {
    const position = wall.geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      closest = Math.min(closest, terrain.roadAt(position.getX(i), position.getZ(i)).distance - halfRoad);
    }
  }
  t.diagnostic(`rock stays ${closest.toFixed(1)} m away from the asphalt`);
  assert.ok(closest > 2);
});

test('the arch spans the whole road, out of reach of any car', t => {
  const rock = new Surface(arch.geometry);
  const free: number[] = [];
  for (let offset = -halfRoad - 2; offset <= halfRoad + 2; offset += 0.5) {
    const { x, y, z } = beside(gorge.arch.u, offset);
    const layers = rock.heightsAt(x, z);
    assert.ok(layers.length >= 2, `no rock above the road at ${offset} m from its centre`);
    free.push(Math.min(...layers) - y);
  }
  t.diagnostic(`free height ${Math.min(...free).toFixed(1)} to ${Math.max(...free).toFixed(1)} m`);
  assert.ok(Math.min(...free) > Math.max(10, 0.9 * gorge.arch.clearance));
  // Everywhere else in its shadow, and not only on its axis.
  const position = arch.geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
    const road = terrain.roadAt(x, z);
    if (road.distance < halfRoad) assert.ok(y - samples[sampleAt(road.u)].y > 0.85 * gorge.arch.clearance);
  }
});

/** Share of some places that the driver sees from the road, past the trees, the rock and the ground. */
const inSight = ((): (u: number, targets: THREE.Vector3[]) => number => {
  const obstacles = [...walls, arch, ...ground];
  const trees = ['alpine-spruces', 'alpine-spruce-stands', 'alpine-broadleaves'].flatMap(name => instancesOf(group, name));
  const isVisible = (eye: THREE.Vector3, target: THREE.Vector3): boolean => {
    const [dx, dz] = [target.x - eye.x, target.z - eye.z];
    const hiddenByTree = trees.some(({ x, y, z, radius }) => {
      const along = THREE.MathUtils.clamp(((x - eye.x) * dx + (z - eye.z) * dz) / (dx * dx + dz * dz), 0, 1);
      return Math.hypot(eye.x + dx * along - x, eye.z + dz * along - z) < radius && THREE.MathUtils.lerp(eye.y, target.y, along) < y + radius * 5;
    });
    if (hiddenByTree) return false;
    const direction = target.clone().sub(eye);
    // Stops just before the target, which may lie on one of these surfaces.
    const reach = direction.length() - 1;
    return new THREE.Raycaster(eye, direction.normalize(), 0, reach).intersectObjects(obstacles, false).length === 0;
  };
  return (u, targets) => {
    const eye = samples[sampleAt(u)].clone().add(new THREE.Vector3(0, 2.8, 0));
    return targets.filter(target => isVisible(eye, target)).length / targets.length;
  };
})();
const percent = (share: number): string => `${Math.round(share * 100)}%`;

test('the waterfall stays in sight from the crest of the jump to the exit of the gorge', t => {
  const targets: THREE.Vector3[] = [];
  for (let fallen = 0.05; fallen < 0.95; fallen += 0.1) {
    const { forward, y } = terrain.fall.at(fallen);
    // Just in front of the water: the rock behind it does not matter.
    for (const lateral of [-4, 0, 4]) targets.push(new THREE.Vector3(...terrain.fall.place(lateral, forward + 2, y)));
  }
  for (const u of [CREST, 0.4, 0.41, gorge.endU]) {
    const share = inSight(u, targets);
    t.diagnostic(`${percent(share)} of the fall from u = ${u}`);
    assert.ok(share > 0.9, `only ${percent(share)} of the fall in sight at u = ${u}`);
  }
});

test('the lake stays in sight before the start straight', t => {
  const targets: THREE.Vector3[] = [];
  for (let x = -340; x < -140; x += 14) {
    for (let z = 380; z < 520; z += 14) {
      const water = terrain.waterAt(x, z);
      if (water.halfWidth > 13 && water.shore < -6) targets.push(new THREE.Vector3(x, water.y, z));
    }
  }
  assert.ok(targets.length > 50);
  for (const u of [0.97, 0.98, 0.99]) {
    const share = inSight(u, targets);
    t.diagnostic(`${percent(share)} of the lake from u = ${u}`);
    assert.ok(share > 0.9, `only ${percent(share)} of the lake in sight at u = ${u}`);
  }
});

test('water is drawn over the whole river, at the level that shaped the ground', () => {
  const river = new Surface(findMesh(group, 'alpine-river').geometry);
  const bed = new Surface(ground[0].geometry);
  for (const { x, z } of terrain.river) {
    const surface = river.topAt(x, z);
    // Not the altitude of the station: the front of a rapid wanders by a few metres.
    const { y } = terrain.waterAt(x, z);
    assert.ok(Math.abs(surface - y) < 0.02, `water at ${surface} instead of ${y}`);
    assert.ok(bed.topAt(x, z) < surface - 0.2, `the displayed ground comes out of the water at ${x},${z}`);
  }
});

test('nothing grows or lies on the road, in the water, or on the cliffs', () => {
  const trees = ['alpine-spruces', 'alpine-broadleaves', 'alpine-understory'];
  for (const name of [...trees, 'alpine-roadside-rocks']) {
    const instances = instancesOf(group, name);
    assert.ok(instances.length > 200, `${instances.length} ${name}`);
    for (const { x, z, radius } of instances) {
      assert.ok(terrain.roadAt(x, z).distance - radius > halfRoad + 1.35, `${name} overlaps the road at ${x},${z}`);
      assert.ok(Math.min(terrain.waterAt(x, z).shore, terrain.headwaterAt(x, z).shore) > 0.1, `${name} in the water at ${x},${z}`);
      const wall = terrain.wallAt(x, z);
      if (trees.includes(name) && wall && wall.height > 5) assert.ok(wall.behind < 0 || wall.behind > 8, `${name} on a cliff at ${x},${z}`);
    }
  }
});

test('no position on a cliff can receive a tree', () => {
  // The current random sequence offers none, so the planted trees cannot tell that this rule is needed.
  const forest = new Forest(terrain);
  let checked = 0;
  for (const { name, geometry } of walls) {
    const position = geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      const [x, z] = [position.getX(i), position.getZ(i)];
      const wall = terrain.wallAt(x, z);
      if (!wall || wall.height < 5 || wall.behind > 8) continue;
      checked++;
      assert.ok(!forest.allows(x, z, 1), `${name}: a tree may grow at ${x},${z}`);
    }
  }
  assert.ok(checked > 10_000, `${checked} positions`);
});

test('the ground has no crack', () => {
  assert.equal(countCracks(ground[0].geometry, definition.groundSize), 0);
});

test('rocks lie on the ground, and river stones break the surface of the water', () => {
  const surface = new Surface(ground[0].geometry);
  for (const { x, y, z, radius } of instancesOf(group, 'alpine-roadside-rocks')) {
    const raised = (y - surface.topAt(x, z)) / radius;
    assert.ok(raised > 0 && raised < 0.3, `rock at ${x},${z}: raised by ${raised} of its size`);
  }
  const stones = instancesOf(group, 'alpine-river-stones');
  assert.ok(stones.length > 200);
  for (const { x, y, z, radius } of stones) {
    const level = Math.max(surface.topAt(x, z), terrain.waterAt(x, z).y);
    // Their flattest shape is 0.6 as high as wide: the top is always above the centre by that much.
    assert.ok(y + 0.6 * radius > level && y < level + 0.15 * radius, `stone at ${x},${z}: ${y} for a level of ${level}`);
  }
});

test('plants stand on the ground that is displayed', () => {
  const surface = new Surface(ground[0].geometry);
  for (const name of ['alpine-spruces', 'alpine-broadleaves', 'alpine-understory', 'alpine-tall-grass']) {
    for (const { x, y, z } of instancesOf(group, name)) {
      const sunk = surface.topAt(x, z) - y;
      assert.ok(sunk > 0 && sunk < 0.3, `${name} at ${x},${z}: foot ${sunk} m under the ground`);
    }
  }
});

test('distant versions of an object take exactly its place', () => {
  let squares = 0;
  group.traverse(object => {
    if (!(object instanceof THREE.LOD)) return;
    squares++;
    const [closest, ...others] = object.levels.map(level => level.object).filter(level => level instanceof THREE.InstancedMesh);
    const distances = object.levels.map(level => level.distance);
    assert.deepEqual(distances, [...distances].sort((a, b) => a - b));
    for (const other of others) {
      assert.equal(other.instanceMatrix, closest.instanceMatrix, object.name);
      assert.equal(other.instanceColor, closest.instanceColor, object.name);
      assert.equal(other.count, closest.count, object.name);
      assert.deepEqual(other.position, closest.position, object.name);
    }
  });
  assert.ok(squares > 100);
});

test('everything drawn has finite coordinates, and a reasonable number of triangles', t => {
  let triangles = 0;
  for (const { name, parent, geometry } of meshesOf(group)) {
    for (const attribute of Object.keys(geometry.attributes)) {
      for (const value of geometry.getAttribute(attribute).array) if (!Number.isFinite(value)) assert.fail(`${name}: ${attribute} is not finite`);
    }
    if (!(parent instanceof THREE.LOD)) triangles += geometry.getIndex()!.count / 3;
  }
  t.diagnostic(`${Math.round(triangles / 1000)}k triangles of ground, rock and water`);
  assert.ok(triangles < 700_000);
});
