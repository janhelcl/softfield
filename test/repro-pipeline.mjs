// Dev repro: runs the same pipeline as the ?demo=1&analyze=1 flow in Node.
import { resample, bboxOf, padBbox } from '../js/geo.js';
import { fetchElevations } from '../js/elevation.js';
import { fetchLanduse } from '../js/overpass.js';
import { analyzeRoute } from '../js/analyze.js';

const DEMO_ROUTE = [
  { lat: 46.4100, lon: 6.3500 },
  { lat: 46.4040, lon: 6.3300 },
  { lat: 46.3980, lon: 6.3100 },
  { lat: 46.3920, lon: 6.2900 },
  { lat: 46.3870, lon: 6.2700 },
  { lat: 46.3830, lon: 6.2500 },
  { lat: 46.3800, lon: 6.2350 },
];

const track = resample(DEMO_ROUTE, 250);
console.log('track points:', track.length);

const groundElev = await fetchElevations(track);
console.log('elevations ok, sample:', groundElev[0]);

const ld = 10;
const maxAgl = 900;
const padM = Math.min(15_000, Math.max(2_000, maxAgl * ld + 1_500));
const corridor = padBbox(bboxOf(track), padM);
const res = await fetchLanduse(corridor);
console.log('polygons:', res.polygons.length, 'failures:', res.failures);

const result = analyzeRoute({ route: track, polygons: res.polygons, groundElev, altitudes: null, ld, constantAgl: 900 });
console.log('requiredLD:', result.requiredLD, 'gaps:', result.gaps.length, 'coverage:', result.coverage.toFixed(3));
for (const g of result.gaps) {
  console.log('gap', g.startD, '-', g.endD, 'mid:', g.mid && [g.mid.lat, g.mid.lon], 'nearest:', g.nearest);
}