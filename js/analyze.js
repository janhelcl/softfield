// Core landability analysis (pure — no DOM, no network).
//
// For every sample point along the route we know:
//   agl      — height above ground (m)
//   glide    — distance we could cover at the chosen glide ratio (agl * LD)
//   dToLand  — distance to the nearest LANDABLE cell (from the grid transform)
//   margin   — glide - dToLand  (negative ⇒ a gap: nowhere to put down)
//
// From that we derive: colored route, gaps with the nearest option's bearing,
// and the minimum glide ratio at which the route becomes "survivable".

import { bboxOf, padBbox, bearing, compass, fmtDist, haversine } from './geo.js';
import { buildGrid, classifyGrid, distanceToLandable, cellOf, nearestLandable } from './grid.js';
import { CLASS } from './classify.js';

const MIN_AGL_FOR_ANALYSIS = 30; // m — below this we're effectively on the ground
const MIN_AGL_FOR_REQUIRED_LD = 60; // m — avoid divide-by-noise at the edges

export function analyzeRoute({ route, polygons, groundElev, altitudes, ld, constantAgl = null }) {
  // route: [{lat, lon, d}] already resampled; arrays aligned with route.
  const n = route.length;
  const maxAgl = altitudes
    ? Math.max(...altitudes.map((a, i) => a - groundElev[i]))
    : constantAgl;

  const padM = Math.min(15_000, Math.max(2_000, maxAgl * ld + 1_500));
  const corridor = padBbox(bboxOf(route), padM);
  const grid = buildGrid(corridor, 420);
  const classMap = classifyGrid(grid, polygons || []);
  const dist = distanceToLandable(classMap, grid);

  const samples = [];
  for (let i = 0; i < n; i++) {
    const p = route[i];
    const agl = altitudes ? Math.max(0, altitudes[i] - groundElev[i]) : constantAgl;
    const idx = cellOf(grid, p.lat, p.lon);
    let dToLand = idx >= 0 ? dist[idx] : Infinity;
    if (!Number.isFinite(dToLand)) dToLand = Infinity;
    const glide = agl * ld;
    samples.push({
      lat: p.lat,
      lon: p.lon,
      d: p.d,
      agl,
      glide,
      dToLand,
      margin: glide - dToLand,
      onGround: agl < MIN_AGL_FOR_ANALYSIS,
      hasData: idx >= 0 && classMap[idx] !== CLASS.UNKNOWN,
    });
  }

  // Gaps: contiguous stretches (agl high enough) with negative margin.
  const gaps = [];
  let cur = null;
  for (const s of samples) {
    const bad = !s.onGround && s.margin < 0;
    if (bad && !cur) {
      cur = { startD: s.d, endD: s.d, maxShort: -s.margin, mid: s };
    } else if (bad && cur) {
      cur.endD = s.d;
      if (-s.margin > cur.maxShort) {
        cur.maxShort = -s.margin;
        cur.mid = s;
      }
    } else if (!bad && cur) {
      gaps.push(cur);
      cur = null;
    }
  }
  if (cur) gaps.push(cur);

  for (const g of gaps) {
    const nearest = nearestLandable(classMap, grid, g.mid, Math.min(30_000, g.maxShort + 5_000));
    g.nearest = nearest
      ? { ...nearest, compass: compass(nearest.bearing) }
      : null;
    g.lengthM = g.endD - g.startD;
  }

  // Minimum glide ratio that makes every airborne point survivable.
  let requiredLD = 0;
  let anyFinite = false;
  for (const s of samples) {
    if (s.onGround || s.agl < MIN_AGL_FOR_REQUIRED_LD) continue;
    if (!Number.isFinite(s.dToLand)) continue;
    anyFinite = true;
    const need = s.dToLand / s.agl;
    if (need > requiredLD) requiredLD = need;
  }

  // Data coverage along the route (share of airborne samples with OSM info).
  const airborne = samples.filter((s) => !s.onGround);
  const withData = airborne.filter((s) => s.hasData).length;
  const coverage = airborne.length ? withData / airborne.length : 0;

  const airborneCount = airborne.length || 1;
  const pctWithOption =
    (airborne.filter((s) => s.margin >= 0).length / airborneCount) * 100;

  const totalM = route.length ? route[n - 1].d : 0;
  const gapM = gaps.reduce((acc, g) => acc + g.lengthM, 0);

  return {
    ld,
    samples,
    gaps,
    requiredLD: anyFinite ? requiredLD : Infinity,
    coverage,
    pctWithOption,
    totalM,
    gapM,
    maxAgl,
    grid,
    classMap,
    corridor,
  };
}

// Tiny SVG altitude/margin profile for the results panel. Pure string output.
export function buildProfileSvg(result, width = 640, height = 140) {
  const { samples } = result;
  if (!samples.length) return '';
  const pad = { l: 34, r: 8, t: 8, b: 18 };
  const iw = width - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const maxD = samples[samples.length - 1].d || 1;
  const maxAgl = Math.max(50, ...samples.map((s) => Math.max(s.agl, s.glide)));
  const x = (d) => pad.l + (d / maxD) * iw;
  const y = (v) => pad.t + ih - (v / maxAgl) * ih;

  const aglPath = samples.map((s, i) => `${i ? 'L' : 'M'}${x(s.d).toFixed(1)},${y(s.agl).toFixed(1)}`).join('');
  const glidePath = samples.map((s, i) => `${i ? 'L' : 'M'}${x(s.d).toFixed(1)},${y(Math.min(s.glide, maxAgl)).toFixed(1)}`).join('');

  let gapRects = '';
  for (const g of result.gaps) {
    const gx = x(g.startD);
    const gw = Math.max(2, x(g.endD) - gx);
    gapRects += `<rect x="${gx.toFixed(1)}" y="${pad.t}" width="${gw.toFixed(1)}" height="${ih}" fill="#c62828" opacity="0.18"/>`;
  }

  const gapDots = samples
    .filter((s) => !s.onGround && s.margin < 0)
    .map((s) => `<circle cx="${x(s.d).toFixed(1)}" cy="${y(s.agl).toFixed(1)}" r="1.8" fill="#c62828"/>`)
    .join('');

  return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Altitude profile">
  <rect x="${pad.l}" y="${pad.t}" width="${iw}" height="${ih}" fill="none" stroke="#ccc"/>
  ${gapRects}
  <path d="${glidePath}" fill="none" stroke="#1565c0" stroke-width="1.2" stroke-dasharray="4 3" opacity="0.8"/>
  <path d="${aglPath}" fill="none" stroke="#2e7d32" stroke-width="1.8"/>
  ${gapDots}
  <text x="${pad.l - 4}" y="${pad.t + 8}" font-size="9" text-anchor="end" fill="#666">${Math.round(maxAgl)}m</text>
  <text x="${pad.l - 4}" y="${pad.t + ih}" font-size="9" text-anchor="end" fill="#666">0</text>
  <text x="${pad.l}" y="${height - 5}" font-size="9" fill="#666">0 km</text>
  <text x="${width - pad.r}" y="${height - 5}" font-size="9" text-anchor="end" fill="#666">${(maxD / 1000).toFixed(1)} km</text>
  <text x="${pad.l + 6}" y="${pad.t + 12}" font-size="9" fill="#2e7d32">AGL</text>
  <text x="${pad.l + 40}" y="${pad.t + 12}" font-size="9" fill="#1565c0">glide reach (${result.ld}:1)</text>
</svg>`;
}