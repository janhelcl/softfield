import assert from 'node:assert/strict';
import { fetchLanduse } from '../js/overpass.js';

const p = (lat, lon) => ({ lat, lon });
const outer = [p(0, 0), p(0, 0.1), p(0.1, 0.1), p(0.1, 0), p(0, 0)];
const inner = [p(0.02, 0.02), p(0.02, 0.03), p(0.03, 0.03), p(0.03, 0.02), p(0.02, 0.02)];
globalThis.fetch = async () => ({ ok: true, json: async () => ({ elements: [
  { type: 'way', id: 1, tags: { landuse: 'meadow' }, geometry: outer.slice(0, 4) },
  { type: 'way', id: 2, tags: { landuse: 'meadow' }, geometry: outer },
  { type: 'relation', id: 3, tags: { natural: 'water' }, members: [
    { type: 'way', role: 'outer', geometry: outer.slice(0, 3) },
    { type: 'way', role: 'outer', geometry: outer.slice(2).reverse() },
    { type: 'way', role: 'inner', geometry: inner },
  ] },
] }) });

const result = await fetchLanduse({ south: 0, north: 0.1, west: 0, east: 0.1 });
assert.equal(result.polygons.length, 2);
assert.equal(result.polygons.find((p) => p.id === 'relation/3').holes.length, 1);
assert.equal(result.polygons.some((p) => p.id === 1), false);
console.log('Overpass closed ways and multipolygon assembly passed');
