// Fetches landuse/landcover polygons around a bbox from the Overpass API.
// Browser-only (uses fetch + AbortController).
import { pointInRing } from './geo.js';

// Tried in order; mirrors come and go, and some networks get 406 from overpass-api.de.
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.osm.ch/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const NATURAL_RE =
  '^(water|wood|beach|sand|scrub|heath|wetland|mud|bare_rock|rock|stone|scree|glacier|snow|dune|shingle|gravel|saltern)$';
const LEISURE_RE =
  '^(park|garden|pitch|golf_course|nature_reserve|common|playground|recreation_ground|sports_centre|marina)$';

// Split a bbox into query cells of ~targetDeg; if that yields too many cells,
// grow the cells so the request count stays bounded (coarser, but survivable).
export function splitBbox(bbox, targetDeg = 0.2, maxCells = 60) {
  const spanLat = bbox.north - bbox.south;
  const spanLon = bbox.east - bbox.west;
  let deg = targetDeg;
  let nLat = Math.max(1, Math.ceil(spanLat / deg));
  let nLon = Math.max(1, Math.ceil(spanLon / deg));
  while (nLat * nLon > maxCells) {
    deg *= 1.5;
    nLat = Math.max(1, Math.ceil(spanLat / deg));
    nLon = Math.max(1, Math.ceil(spanLon / deg));
  }
  const cells = [];
  for (let i = 0; i < nLat; i++) {
    for (let j = 0; j < nLon; j++) {
      cells.push({
        south: bbox.south + (i * spanLat) / nLat,
        north: bbox.south + ((i + 1) * spanLat) / nLat,
        west: bbox.west + (j * spanLon) / nLon,
        east: bbox.west + ((j + 1) * spanLon) / nLon,
      });
    }
  }
  return { cells, coarse: deg > targetDeg * 1.01 };
}

function buildQuery(c) {
  const bb = `${c.south.toFixed(5)},${c.west.toFixed(5)},${c.north.toFixed(5)},${c.east.toFixed(5)}`;
  return `[out:json][timeout:60];(
way["landuse"](${bb});
way["natural"~"${NATURAL_RE}"](${bb});
way["leisure"~"${LEISURE_RE}"](${bb});
way["waterway"="riverbank"](${bb});
way["aerodrome"](${bb});
relation["type"="multipolygon"]["landuse"](${bb});
relation["type"="multipolygon"]["natural"~"${NATURAL_RE}"](${bb});
relation["type"="multipolygon"]["leisure"~"${LEISURE_RE}"](${bb});
relation["type"="multipolygon"]["waterway"="riverbank"](${bb});
relation["type"="multipolygon"]["aerodrome"](${bb});
);out geom;`;
}

const samePoint = (a, b) => a && b && a.lat === b.lat && a.lon === b.lon;

// Join relation member ways at their endpoints. Discard incomplete rings.
function relationRings(members, role) {
  const parts = members.filter((m) => m.type === 'way' && (m.role || 'outer') === role && m.geometry?.length >= 2)
    .map((m) => m.geometry.filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon)));
  const rings = [];
  while (parts.length) {
    const ring = parts.pop();
    while (ring.length >= 2 && !samePoint(ring[0], ring[ring.length - 1])) {
      const i = parts.findIndex((p) => samePoint(ring[ring.length - 1], p[0]) || samePoint(ring[ring.length - 1], p[p.length - 1]));
      if (i < 0) break;
      const next = parts.splice(i, 1)[0];
      if (!samePoint(ring[ring.length - 1], next[0])) next.reverse();
      ring.push(...next.slice(1));
    }
    if (ring.length < 4 || !samePoint(ring[0], ring[ring.length - 1])) return null;
    rings.push(ring.map((p) => [p.lat, p.lon]));
  }
  return rings;
}

async function queryOverpass(endpoint, query, outerSignal) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 75_000);
  const onAbort = () => ac.abort();
  outerSignal?.addEventListener('abort', onAbort);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `data=${encodeURIComponent(query)}`,
      signal: ac.signal,
    });
    if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onAbort);
  }
}

// Returns [{id, tags, ring:[[lat,lon],...]}] for closed ways only.
export async function fetchLanduse(bbox, { onProgress, signal } = {}) {
  const { cells, coarse } = splitBbox(bbox);
  const waysById = new Map();
  let done = 0;
  let failures = 0;

  for (const cell of cells) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const query = buildQuery(cell);
    let data = null;
    for (const ep of ENDPOINTS) {
      try {
        data = await queryOverpass(ep, query, signal);
        break;
      } catch (err) {
        if (signal?.aborted) throw err;
        // try next endpoint
      }
    }
    if (data === null) {
      failures++;
      // Continue with remaining cells; partial data is still useful.
    } else {
      for (const el of data.elements || []) {
        if (el.type !== 'way' && el.type !== 'relation') continue;
        const key = `${el.type}/${el.id}`;
        if (!waysById.has(key)) waysById.set(key, el);
      }
    }
    done++;
    onProgress?.(done / cells.length, { coarse, failures });
  }

  const polygons = [];
  for (const el of waysById.values()) {
    if (el.type === 'relation') {
      const outers = relationRings(el.members || [], 'outer');
      const inners = relationRings(el.members || [], 'inner');
      if (!outers || !inners) continue;
      for (const ring of outers) {
        const holes = inners.filter((hole) => pointInRing(hole[0][0], hole[0][1], ring));
        polygons.push({ id: `relation/${el.id}`, tags: el.tags || {}, ring, holes });
      }
      continue;
    }
    // `out geom` can yield geometry:null or sparse point lists for relation members.
    const ring = (el.geometry || []).filter(
      (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon)
    );
    if (ring.length < 4 || !samePoint(ring[0], ring[ring.length - 1])) continue;
    polygons.push({ id: el.id, tags: el.tags || {}, ring: ring.map((p) => [p.lat, p.lon]) });
  }
  return { polygons, coarse, failures, queries: cells.length };
}
