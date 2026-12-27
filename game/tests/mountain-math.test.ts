import assert from 'node:assert/strict';
import test from 'node:test';
import './support/typescript-loader.ts';

const { CellField, fbm2, noise2, noise3, ridged2, seededRandom } = await import('../src/assets/tracks/mountain/Noise');
const { PolylineIndex } = await import('../src/assets/tracks/mountain/PolylineIndex');
const { sampleRiver } = await import('../src/assets/tracks/mountain/RiverPath');

test('the random sequence is repeatable and stays in [0, 1)', () => {
  const [a, b, other] = [seededRandom(7), seededRandom(7), seededRandom(8)];
  const sequence = Array.from({ length: 500 }, () => a());
  assert.deepEqual(sequence, Array.from({ length: 500 }, () => b()));
  assert.notDeepEqual(sequence.slice(0, 5), Array.from({ length: 5 }, () => other()));
  assert.ok(sequence.every(value => value >= 0 && value < 1));
  const mean = sequence.reduce((sum, value) => sum + value, 0) / sequence.length;
  assert.ok(Math.abs(mean - 0.5) < 0.05, `mean ${mean}`);
});

test('noise is bounded, continuous, and tiles on its period', () => {
  const random = seededRandom(1);
  for (let i = 0; i < 2000; i++) {
    const [x, y, z] = [random() * 60 - 30, random() * 60 - 30, random() * 60 - 30];
    for (const value of [noise2(x, y), noise3(x, y, z), fbm2(x, y, 4)]) assert.ok(Math.abs(value) <= 1.1, `${value}`);
    const ridge = ridged2(x, y, 4);
    assert.ok(ridge >= 0 && ridge <= 1, `${ridge}`);
    assert.ok(Math.abs(noise2(x + 1e-4, y) - noise2(x, y)) < 1e-3);
    assert.ok(Math.abs(noise2(x + 8, y - 16, 8) - noise2(x, y, 8)) < 1e-9);
    assert.ok(Math.abs(noise2(x + 8, y + 4, 8, 4) - noise2(x, y, 8, 4)) < 1e-9);
    assert.ok(Math.abs(fbm2(x + 16, y, 3, 16) - fbm2(x, y, 3, 16)) < 1e-9);
  }
});

test('noise refuses a period that it cannot repeat', () => {
  assert.throws(() => noise2(0.5, 0.5, 24, 4), /24 x 4 is not a pair of powers of two/);
  assert.throws(() => noise2(0.5, 0.5, 4, 22), RangeError);
});

test('irregular cells repeat, and their border is where the nearest centre changes', () => {
  const field = new CellField(5, 3, 42);
  let changes = 0;
  let previous = { index: -1, border: 0 };
  for (let i = 0; i < 6000; i++) {
    const [x, y] = [i * 0.002, i * 0.0013];
    const { index, distance, border } = field.locate(x, y);
    const repeated = { ...field.locate(x - 5, y + 6) };
    assert.equal(repeated.index, index);
    assert.ok(Math.abs(repeated.distance - distance) < 1e-9);
    assert.ok(border >= 0 && field.traits(index).every(trait => trait >= 0 && trait < 1));
    if (previous.index >= 0 && previous.index !== index) {
      changes++;
      assert.ok(Math.min(previous.border, border) < 0.006, `border ${border} where the cell changes`);
    }
    previous = { index, border };
  }
  assert.ok(changes > 5, `${changes} cells crossed`);
});

test('the nearest point matches an exhaustive search, whatever the previous question was', () => {
  const random = seededRandom(3);
  const points = Array.from({ length: 230 }, (_, i) => ({
    x: Math.cos(i / 230 * Math.PI * 2) * (300 + 90 * Math.sin(i / 11)), z: Math.sin(i / 230 * Math.PI * 2) * 260,
  }));
  // Two identical points in a row must not break anything.
  points.splice(100, 0, { ...points[100] });
  for (const closed of [false, true]) {
    const index = new PolylineIndex(points, closed);
    for (let i = 0; i < 1500; i++) {
      const [x, z] = [random() * 1200 - 600, random() * 1200 - 600];
      let expected = Infinity;
      for (let k = 0; k < points.length - (closed ? 0 : 1); k++) {
        const a = points[k];
        const b = points[(k + 1) % points.length];
        const lengthSq = (b.x - a.x) ** 2 + (b.z - a.z) ** 2;
        const t = lengthSq ? Math.max(0, Math.min(1, ((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / lengthSq)) : 0;
        expected = Math.min(expected, Math.hypot(x - a.x - t * (b.x - a.x), z - a.z - t * (b.z - a.z)));
      }
      const hit = index.nearest(x, z);
      assert.ok(Math.abs(hit.distance - expected) < 1e-9, `${hit.distance} instead of ${expected}`);
      const a = points[hit.index];
      const b = points[(hit.index + 1) % points.length];
      const found = Math.hypot(x - a.x - hit.t * (b.x - a.x), z - a.z - hit.t * (b.z - a.z));
      assert.ok(Math.abs(found - expected) < 1e-9, 'the segment and the distance describe the same point');
    }
  }
});

test('a river never flows uphill, even through an abrupt drop, and alternates pools and rapids', () => {
  const stations = sampleRiver([
    { x: 0, y: 60, z: 0, halfWidth: 10 }, { x: 40, y: 59.9, z: 12, halfWidth: 6 },
    { x: 80, y: 40, z: -10, halfWidth: 5 }, { x: 200, y: 32, z: 30, halfWidth: 14 },
  ]);
  stations.slice(1).forEach((station, i) => {
    assert.ok(station.y <= stations[i].y + 1e-9, `station ${i + 1} is higher than the one before`);
    assert.ok(station.along > stations[i].along);
    assert.ok(station.grade >= 0 && station.halfWidth >= 5 && station.halfWidth <= 14);
  });
  // The last stretch drops by 8 m over about 125 m: still water, then slopes well above the average.
  const grades = stations.filter(({ x }) => x > 100 && x < 180).map(({ grade }) => grade);
  assert.ok(grades.some(grade => grade < 0.005) && grades.some(grade => grade > 0.1), `pools and rapids: ${grades.join(' ')}`);
});

test('lines with a single point are refused explicitly', () => {
  assert.throws(() => new PolylineIndex([{ x: 0, z: 0 }]), /at least two points/);
  assert.throws(() => sampleRiver([{ x: 0, y: 0, z: 0, halfWidth: 3 }]), /at least two points/);
});
