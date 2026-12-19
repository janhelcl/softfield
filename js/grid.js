// Corridor rasterization + distance-to-nearest-landable engine (pure).
//
// The route corridor is rasterized into a lat/lon grid. Each cell center is
// classified by point-in-polygon against the fetched OSM ways. A chamfer
// distance transform then gives, for every cell, the straight-line distance
// to the nearest LANDABLE cell — that single number drives the whole analysis.

import { DEG, M_PER_DEG_LAT, pointInRing, bboxOf, bboxIntersects } from './geo.js';
import { classifyWay, CLASS, RANK } from './classify.js';

export function buildGrid(bbox, targetCellsPerAxis = 420) {
  const midLat = (bbox.north + bbox.south) / 2;
  const widthM = (bbox.east - bbox.west) * M_PER_DEG_LAT * Math.cos(midLat * DEG);
  const heightM = (bbox.north - bbox.south) * M_PER_DEG_LAT;
  // Round cell size up to the next 10 m so grids are reproducible.
  let cell = Math.ceil(Math.max(widthM, heightM) / targetCellsPerAxis / 10) * 10;
  if (!Number.isFinite(cell) || cell <= 0) cell = 100;
  const cols = Math.max(1, Math.ceil(widthM / cell));
  const rows = Math.max(1, Math.ceil(heightM / cell));
  return { bbox, cell, cols, rows, lat0: bbox.north, lon0: bbox.west, midLat };
}

export function cellOf(grid, lat, lon) {
  const c = Math.floor(((lon - grid.lon0) * M_PER_DEG_LAT * Math.cos(lat * DEG)) / grid.cell);
  const r = Math.floor(((grid.lat0 - lat) * M_PER_DEG_LAT) / grid.cell);
  if (r < 0 || r >= grid.rows || c < 0 || c >= grid.cols) return -1;
  return r * grid.cols + c;
}

export function cellCenter(grid, idx) {
  const r = Math.floor(idx / grid.cols);
  const c = idx % grid.cols;
  const lat = grid.lat0 - ((r + 0.5) * grid.cell) / M_PER_DEG_LAT;
  const lon = grid.lon0 + ((c + 0.5) * grid.cell) / (M_PER_DEG_LAT * Math.cos(lat * DEG));
  return { lat, lon };
}

// Rasterize classified polygons into the grid. Later/more-restrictive
// polygons overwrite less restrictive ones (max rank wins).
export function classifyGrid(grid, polygons) {
  const map = new Uint8Array(grid.rows * grid.cols);
  for (const poly of polygons) {
    const ring = poly.ring;
    if (!ring || ring.length < 3) continue;
    const cls = classifyWay(poly.tags || {});
    const rank = RANK[cls];
    if (rank === 0) continue; // unknown adds no information
    const pb = bboxOf(ring.map(([lat, lon]) => ({ lat, lon })));
    // Skip polygons far outside the grid.
    if (!bboxIntersects(pb, grid.bbox)) continue;
    const pad = grid.cell * 1.5;
    const c0 = Math.max(0, Math.floor(cellColOf(grid, pb.west) - pad / grid.cell));
    const c1 = Math.min(grid.cols - 1, Math.ceil(cellColOf(grid, pb.east) + pad / grid.cell));
    const r0 = Math.max(0, Math.floor(cellRowOf(grid, pb.north) - pad / grid.cell));
    const r1 = Math.min(grid.rows - 1, Math.ceil(cellRowOf(grid, pb.south) + pad / grid.cell));
    for (let r = r0; r <= r1; r++) {
      const lat = grid.lat0 - ((r + 0.5) * grid.cell) / M_PER_DEG_LAT;
      for (let c = c0; c <= c1; c++) {
        const lon = grid.lon0 + ((c + 0.5) * grid.cell) / (M_PER_DEG_LAT * Math.cos(lat * DEG));
        if (pointInRing(lat, lon, ring)) {
          const idx = r * grid.cols + c;
          if (rank > map[idx]) map[idx] = rank;
        }
      }
    }
  }
  return map;
}

function cellColOf(grid, lon) {
  return ((lon - grid.lon0) * M_PER_DEG_LAT * Math.cos(grid.midLat * DEG)) / grid.cell;
}

function cellRowOf(grid, lat) {
  return ((grid.lat0 - lat) * M_PER_DEG_LAT) / grid.cell;
}

// Two-pass chamfer distance transform (8-neighbor, octile weights).
// Returns Float32Array of meters to nearest LANDABLE cell (Infinity if none).
export function distanceToLandable(map, grid) {
  const n = map.length;
  const dist = new Float32Array(n);
  const cs = grid.cell;
  const diag = cs * Math.SQRT2;
  for (let i = 0; i < n; i++) dist[i] = map[i] === CLASS.LANDABLE ? 0 : Infinity;

  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.cols; c++) {
      const i = r * grid.cols + c;
      let d = dist[i];
      if (r > 0) {
        const up = i - grid.cols;
        if (dist[up] + cs < d) d = dist[up] + cs;
        if (c > 0 && dist[up - 1] + diag < d) d = dist[up - 1] + diag;
        if (c < grid.cols - 1 && dist[up + 1] + diag < d) d = dist[up + 1] + diag;
      }
      if (c > 0 && dist[i - 1] + cs < d) d = dist[i - 1] + cs;
      dist[i] = d;
    }
  }
  for (let r = grid.rows - 1; r >= 0; r--) {
    for (let c = grid.cols - 1; c >= 0; c--) {
      const i = r * grid.cols + c;
      let d = dist[i];
      if (r < grid.rows - 1) {
        const down = i + grid.cols;
        if (dist[down] + cs < d) d = dist[down] + cs;
        if (c > 0 && dist[down - 1] + diag < d) d = dist[down - 1] + diag;
        if (c < grid.cols - 1 && dist[down + 1] + diag < d) d = dist[down + 1] + diag;
      }
      if (c < grid.cols - 1 && dist[i + 1] + cs < d) d = dist[i + 1] + cs;
      dist[i] = d;
    }
  }
  return dist;
}

// Ray-march from a point to find the nearest landable cell (for gap reporting).
// Returns {bearing, dist, lat, lon} or null.
export function nearestLandable(map, grid, from, maxDistM) {
  const dirs = 36;
  const step = Math.max(grid.cell * 0.6, 25);
  for (let k = 0; k < dirs; k++) {
    const brg = (k * 360) / dirs;
    for (let d = step; d <= maxDistM; d += step) {
      // Inline destination via local math to avoid circular imports.
      const dr = d / 6371008.8;
      const br = brg * DEG;
      const lat1 = from.lat * DEG;
      const lon1 = from.lon * DEG;
      const lat2 = Math.asin(
        Math.sin(lat1) * Math.cos(dr) + Math.cos(lat1) * Math.sin(dr) * Math.cos(br)
      );
      const lon2 =
        lon1 +
        Math.atan2(
          Math.sin(br) * Math.sin(dr) * Math.cos(lat1),
          Math.cos(dr) - Math.sin(lat1) * Math.sin(lat2)
        );
      const lat = lat2 / DEG;
      const lon = ((lon2 / DEG) + 540) % 360 - 180;
      const idx = cellOf(grid, lat, lon);
      if (idx >= 0 && map[idx] === CLASS.LANDABLE) {
        return { bearing: brg, dist: d, lat, lon };
      }
      if (idx < 0 && d > maxDistM * 0.5) break; // left the corridor
    }
  }
  return null;
}