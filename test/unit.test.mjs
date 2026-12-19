// Unit tests for SoftField's pure logic (no DOM, no network).
// Run: node test/unit.test.mjs

import assert from 'node:assert/strict';
import { haversine, resample, pointInRing, bboxOf, padBbox, compass, destination, bearing } from '../js/geo.js';
import { parseIGC, buildTrack } from '../js/igc.js';
import { classifyWay, RANK, CLASS } from '../js/classify.js';
import { buildGrid, classifyGrid, distanceToLandable, cellOf, cellCenter, nearestLandable } from '../js/grid.js';
import { analyzeRoute } from '../js/analyze.js';

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

console.log('geo.js');

test('haversine: 1 degree of latitude ≈ 111.2 km', () => {
  const d = haversine({ lat: 0, lon: 0 }, { lat: 1, lon: 0 });
  assert.ok(Math.abs(d - 111195) < 500, `got ${d}`);
});

test('haversine: symmetric & zero', () => {
  const a = { lat: 46.4, lon: 6.3 };
  const b = { lat: 46.5, lon: 6.4 };
  assert.equal(haversine(a, b), haversine(b, a));
  assert.equal(haversine(a, a), 0);
});

test('bearing/destination roundtrip', () => {
  const a = { lat: 46.4, lon: 6.3 };
  const b = destination(a, 90, 5000);
  // Great circle from a vertex dips slightly in latitude over 5 km — allow 0.002°.
  assert.ok(Math.abs(b.lat - a.lat) < 2e-3, `due east ~keeps latitude (Δ=${b.lat - a.lat})`);
  assert.ok(b.lon > a.lon);
  assert.ok(Math.abs(bearing(a, b) - 90) < 0.5, `bearing ${bearing(a, b)}`);
  assert.ok(Math.abs(haversine(a, b) - 5000) < 5);
});

test('resample: 1 km line at 250 m step → 5 points, cumulative d correct', () => {
  const a = { lat: 46.4, lon: 6.3 };
  const b = { lat: 46.4 + 1000 / 111320, lon: 6.3 };
  const rs = resample([a, b], 250);
  assert.equal(rs.length, 5);
  assert.equal(rs[0].d, 0);
  for (let i = 1; i < rs.length; i++) {
    assert.ok(Math.abs(rs[i].d - i * 250) < 2, `d[${i}]=${rs[i].d}`);
  }
  assert.ok(Math.abs(haversine(rs[4], b)) < 2, 'last point at endpoint');
});

test('pointInRing: inside/outside a box', () => {
  const ring = [[46.0, 6.0], [46.0, 6.1], [46.1, 6.1], [46.1, 6.0]];
  assert.equal(pointInRing(46.05, 6.05, ring), true);
  assert.equal(pointInRing(46.2, 6.05, ring), false);
  assert.equal(pointInRing(46.05, 6.2, ring), false);
});

test('bboxOf/padBbox', () => {
  const bb = bboxOf([{ lat: 46.0, lon: 6.0 }, { lat: 46.1, lon: 6.2 }]);
  assert.deepEqual(bb, { south: 46.0, north: 46.1, west: 6.0, east: 6.2 });
  const padded = padBbox(bb, 1000);
  assert.ok(padded.south < 46.0 && padded.north > 46.1);
  assert.ok(padded.west < 6.0 && padded.east > 6.2);
  // 1000 m of longitude at 46°N is less than 1000 m of latitude in degrees
  const dLon = padded.east - 6.2;
  const dLat = 46.1 - padded.north;
  assert.ok(dLon > dLat, `lon pad ${dLon} vs lat pad ${dLat}`);
});

test('compass labels', () => {
  assert.equal(compass(0), 'N');
  assert.equal(compass(90), 'E');
  assert.equal(compass(180), 'S');
  assert.equal(compass(270), 'W');
  assert.equal(compass(359), 'N');
});

console.log('igc.js');

const B1 = 'B' + '160240' + '5407121N' + '00249342W' + 'A' + '00280' + '00421';
const B2 = 'B' + '160300' + '5408121N' + '00259342W' + 'A' + '00300' + '00440';
const B3 = 'B' + '235950' + '5409121N' + '00269342W' + 'V' + '00310' + '00000';
const B4 = 'B' + '000010' + '5410121N' + '00279342W' + 'A' + '00320' + '00460';

const sampleIgc = [
  'AALP123FLS1SoftField Test Flight',
  'HFDTE 010124',
  'HFDTEGMWGS84',
  B1,
  B2,
  B3,
  B4,
  'GAF010124',
].join('\r\n');

test('parseIGC: header, date, fixes', () => {
  const parsed = parseIGC(sampleIgc);
  assert.equal(parsed.meta.manufacturer, 'ALP');
  assert.equal(parsed.meta.date, '010124');
  assert.equal(parsed.fixes.length, 4);
  const f1 = parsed.fixes[0];
  assert.ok(Math.abs(f1.lat - (54 + 7.121 / 60)) < 1e-9);
  assert.ok(Math.abs(f1.lon + (2 + 49.342 / 60)) < 1e-9);
  assert.equal(f1.pressAlt, 280);
  assert.equal(f1.gnssAlt, 421);
  assert.equal(f1.valid3D, true);
  assert.equal(parsed.fixes[2].valid3D, false); // V = 2D fix
});

test('parseIGC: midnight rollover produces monotonic time', () => {
  const parsed = parseIGC(sampleIgc);
  const times = parsed.fixes.map((f) => f.time);
  for (let i = 1; i < times.length; i++) {
    assert.ok(times[i] > times[i - 1], `times not monotonic at ${i}`);
  }
  assert.equal(parsed.stats.durationS, times[3] - times[0]);
});

test('parseIGC: southern/western hemisphere signs', () => {
  const line = 'B' + '120000' + '3350000S' + '07040000E' + 'A' + '00100' + '00150';
  const parsed = parseIGC(line);
  const f = parsed.fixes[0];
  assert.ok(f.lat < 0, 'south latitude negative');
  assert.ok(f.lon > 0, 'east longitude positive');
  assert.ok(Math.abs(f.lat + (33 + 50 / 60)) < 1e-9);
});

test('parseIGC: rejects file without B records', () => {
  assert.throws(() => parseIGC('AALP123\nHFDTE 010124\n'), /No valid B-records/);
});

test('buildTrack: resamples and interpolates altitude', () => {
  const parsed = parseIGC(sampleIgc);
  const track = buildTrack(parsed.fixes, 100);
  assert.ok(track.length >= 2);
  assert.equal(track[0].d, 0);
  assert.equal(track[0].alt, parsed.fixes[0].pressAlt);
  // monotonic distance, altitude within observed range
  for (let i = 1; i < track.length; i++) assert.ok(track[i].d > track[i - 1].d);
  const alts = track.map((t) => t.alt);
  assert.ok(Math.min(...alts) >= parsed.stats.minPressAlt - 1);
  assert.ok(Math.max(...alts) <= parsed.stats.maxPressAlt + 1);
});

console.log('classify.js');

test('classifyWay basics', () => {
  assert.equal(classifyWay({ landuse: 'farmland' }), 'landable');
  assert.equal(classifyWay({ landuse: 'meadow' }), 'landable');
  assert.equal(classifyWay({ natural: 'sand' }), 'landable');
  assert.equal(classifyWay({ natural: 'wood' }), 'hard');
  assert.equal(classifyWay({ landuse: 'forest' }), 'hard');
  assert.equal(classifyWay({ landuse: 'residential' }), 'hard');
  assert.equal(classifyWay({ natural: 'water' }), 'hard');
  assert.equal(classifyWay({ waterway: 'riverbank' }), 'hard');
  assert.equal(classifyWay({ leisure: 'park' }), 'caution');
  assert.equal(classifyWay({ natural: 'scrub' }), 'caution');
  assert.equal(classifyWay({ aerodrome: 'grass_strip' }), 'caution');
  assert.equal(classifyWay({ landuse: 'retail' }), 'hard');
  assert.equal(classifyWay({ amenity: 'parking' }), 'unknown'); // tags we don't map
  assert.equal(classifyWay({}), 'unknown');
});

test('classifyWay: most restrictive wins on overlap', () => {
  assert.equal(classifyWay({ landuse: 'meadow', leisure: 'park' }), 'caution');
  assert.equal(classifyWay({ landuse: 'forest', leisure: 'park' }), 'hard');
  assert.ok(RANK.hard > RANK.caution && RANK.caution > RANK.landable);
});

console.log('grid.js');

function smallGrid() {
  // ~4.4 km × 4.4 km box at 46.4°N
  const bbox = { south: 46.38, north: 46.42, west: 6.28, east: 6.36 };
  return buildGrid(bbox, 100); // force ~100 cells per axis
}

test('buildGrid/cellOf/cellCenter roundtrip', () => {
  const grid = smallGrid();
  assert.ok(grid.cell > 0 && grid.cols > 0 && grid.rows > 0);
  const idx = cellOf(grid, 46.4, 6.32);
  assert.ok(idx >= 0, 'center cell exists');
  const c = cellCenter(grid, idx);
  assert.ok(Math.abs(c.lat - 46.4) < grid.cell / 111320 * 1.5);
  assert.equal(cellOf(grid, 50, 10), -1, 'outside grid returns -1');
});

test('classifyGrid marks polygon cells; distanceToLandable is sane', () => {
  const grid = smallGrid();
  // 500 m square in the middle of the grid
  const clat = 46.4, clon = 6.32;
  const dlat = 250 / 111320, dlon = 250 / (111320 * Math.cos(46.4 * Math.PI / 180));
  const ring = [
    [clat - dlat, clon - dlon], [clat - dlat, clon + dlon],
    [clat + dlat, clon + dlon], [clat + dlat, clon - dlon],
  ];
  const map = classifyGrid(grid, [{ id: 1, tags: { landuse: 'meadow' }, ring }]);
  const centerIdx = cellOf(grid, clat, clon);
  assert.equal(map[centerIdx], CLASS.LANDABLE, 'center classified landable');

  const dist = distanceToLandable(map, grid);
  assert.equal(dist[centerIdx], 0, 'landable cell distance 0');

  // A point ~2 km east of the square should be ~1750 m from it (chamfer ≈ exact on axes)
  const eastIdx = cellOf(grid, clat, clon + 2000 / (111320 * Math.cos(46.4 * Math.PI / 180)));
  const d = dist[eastIdx];
  assert.ok(d > 1500 && d < 2100, `distance ${d} not in expected range`);

  // Forest polygon overriding meadow
  const map2 = classifyGrid(grid, [
    { id: 1, tags: { landuse: 'meadow' }, ring },
    { id: 2, tags: { natural: 'wood' }, ring },
  ]);
  assert.equal(map2[centerIdx], CLASS.HARD, 'hard beats landable');
});

console.log('analyze.js');

test('nearest landable chooses the closest cell, not the first direction', () => {
  const grid = smallGrid();
  const from = { lat: 46.4, lon: 6.32 };
  const map = new Uint8Array(grid.rows * grid.cols);
  const north = cellOf(grid, 46.41, 6.32);
  const east = cellOf(grid, 46.4, 6.325);
  map[north] = map[east] = CLASS.LANDABLE;
  const nearest = nearestLandable(map, grid, from, 5000);
  assert.ok(nearest.bearing > 45 && nearest.bearing < 135);
  assert.ok(nearest.dist < 500);
});

test('polygon holes remain unclassified', () => {
  const grid = smallGrid();
  const ring = [[46.39, 6.30], [46.39, 6.34], [46.41, 6.34], [46.41, 6.30]];
  const hole = [[46.399, 6.319], [46.399, 6.321], [46.401, 6.321], [46.401, 6.319]];
  const map = classifyGrid(grid, [{ tags: { landuse: 'meadow' }, ring, holes: [hole] }]);
  assert.equal(map[cellOf(grid, 46.4, 6.32)], CLASS.UNKNOWN);
  assert.equal(map[cellOf(grid, 46.395, 6.31)], CLASS.LANDABLE);
});

test('analyzeRoute: constant-AGL route with one field → gaps at the ends, requiredLD sane', () => {
  // ~20 km east-west route at 46.4°N
  const start = { lat: 46.4, lon: 6.22 };
  const end = { lat: 46.4, lon: 6.22 + 20000 / (111320 * Math.cos(46.4 * Math.PI / 180)) };
  const route = resample([start, end], 250);

  // One 800 m landable square at the midpoint
  const mid = { lat: 46.4, lon: (start.lon + end.lon) / 2 };
  const dlat = 400 / 111320, dlon = 400 / (111320 * Math.cos(46.4 * Math.PI / 180));
  const polygons = [{
    id: 1,
    tags: { landuse: 'meadow' },
    ring: [
      [mid.lat - dlat, mid.lon - dlon], [mid.lat - dlat, mid.lon + dlon],
      [mid.lat + dlat, mid.lon + dlon], [mid.lat + dlat, mid.lon - dlon],
    ],
  }];

  const ld = 10;
  const constantAgl = 300; // glide reach 3 km, field is ~10 km away → big gaps
  const result = analyzeRoute({ route, polygons, groundElev: null, altitudes: null, ld, constantAgl });

  assert.ok(result.gaps.length >= 2, `expected ≥2 gaps, got ${result.gaps.length}`);
  const totalGap = result.gapM;
  assert.ok(totalGap > 10000, `gap length ${totalGap} should exceed 10 km`);
  assert.ok(result.requiredLD > 20, `requiredLD ${result.requiredLD} should be > 20`);
  assert.ok(result.pctWithOption >= 0 && result.pctWithOption <= 100);

  // Gap at the west end should point east-ish; gap at the east end west-ish.
  const westGap = result.gaps[0];
  const eastGap = result.gaps[result.gaps.length - 1];
  assert.ok(westGap.nearest && westGap.nearest.bearing > 45 && westGap.nearest.bearing < 135,
    `west gap nearest bearing ${westGap.nearest?.bearing}`);
  assert.ok(eastGap.nearest && eastGap.nearest.bearing > 225 && eastGap.nearest.bearing < 315,
    `east gap nearest bearing ${eastGap.nearest?.bearing}`);

  // Samples: margin = glide - dToLand
  const s = result.samples[Math.floor(result.samples.length / 2)];
  assert.ok(Math.abs(s.margin - (s.glide - s.dToLand)) < 1e-6);
});

test('analyzeRoute: IGC-style altitude profile marks ground contact', () => {
  const start = { lat: 46.4, lon: 6.3 };
  const end = { lat: 46.45, lon: 6.35 };
  const route = resample([start, end], 250);
  const ground = route.map(() => 500);
  const alts = route.map((_, i) => {
    const phase = i / (route.length - 1);
    return 500 + Math.sin(Math.PI * phase) * 1000; // takeoff & landing at ground level
  });
  const result = analyzeRoute({
    route, polygons: [], groundElev: ground, altitudes: alts, ld: 10, constantAgl: null,
  });
  const onGround = result.samples.filter((s) => s.onGround);
  assert.ok(onGround.length >= 2, 'takeoff and landing should be on-ground');
  assert.equal(result.requiredLD, Infinity, 'no landable data → infinite requirement');
});

test('required glide includes airborne samples below 60 m', () => {
  const route = resample([{ lat: 46.4, lon: 6.3 }, { lat: 46.4, lon: 6.31 }], 250);
  const ring = [[46.399, 6.309], [46.399, 6.312], [46.401, 6.312], [46.401, 6.309]];
  const result = analyzeRoute({ route, polygons: [{ tags: { landuse: 'meadow' }, ring }], groundElev: null, altitudes: null, ld: 5, constantAgl: 40 });
  assert.ok(result.gaps.length > 0);
  assert.ok(result.requiredLD > 5);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.error(`FAILED: ${f.name}: ${f.err.stack}`);
  process.exit(1);
}
