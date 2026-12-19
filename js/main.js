// SoftField app wiring: UI state, fetch pipeline, results rendering.

import { parseIGC, buildTrack } from './igc.js';
import { resample, bboxOf, padBbox, fmtDist, fmtKm, compass, haversine } from './geo.js';
import { fetchElevations } from './elevation.js';
import { fetchLanduse } from './overpass.js';
import { analyzeRoute, buildProfileSvg } from './analyze.js';
import {
  createMap, createDrawer, renderLanduse, renderAnalyzedRoute, renderGaps, fitRoute,
} from './mapui.js';

// Synthetic demo route across Lake Geneva (not a real flight — just to try the tool).
const DEMO_ROUTE = [
  { lat: 46.4100, lon: 6.3500 },
  { lat: 46.4040, lon: 6.3300 },
  { lat: 46.3980, lon: 6.3100 },
  { lat: 46.3920, lon: 6.2900 },
  { lat: 46.3870, lon: 6.2700 },
  { lat: 46.3830, lon: 6.2500 },
  { lat: 46.3800, lon: 6.2350 },
];

const $ = (id) => document.getElementById(id);

const state = {
  map: null,
  drawer: null,
  layers: null,
  // route source
  mode: null, // 'draw' | 'igc' | 'demo'
  igc: null,
  track: null, // [{lat, lon, d, alt?}] resampled
  // cached fetch results (so the glide slider doesn't re-fetch)
  groundElev: null,
  polygons: null,
  polygonCorridor: null,
  fetchWarning: '',
  result: null,
  abort: null,
};

init();

function init() {
  state.map = createMap('map');
  state.layers = {
    landuse: L.layerGroup().addTo(state.map),
    route: L.layerGroup().addTo(state.map),
    gaps: L.layerGroup().addTo(state.map),
  };
  state.drawer = createDrawer(state.map, {
    onRouteChange: (verts) => updateAnalyzeButton(),
    onFinish: (verts) => {
      if (verts.length >= 2) {
        setTrackFromVertices(verts, 'draw');
      } else {
        setStatus('Add at least 2 points (double-click to finish).');
      }
    },
  });

  $('drawBtn').addEventListener('click', startDraw);
  $('undoBtn').addEventListener('click', () => state.drawer.undo());
  $('clearBtn').addEventListener('click', clearAll);
  $('demoBtn').addEventListener('click', loadDemo);
  $('igcFile').addEventListener('change', onIgcFile);
  $('analyzeBtn').addEventListener('click', () => runAnalysis(false));
  $('cancelBtn').addEventListener('click', () => state.abort?.abort());
  $('exportBtn').addEventListener('click', exportJson);

  const ldSlider = $('ldSlider');
  ldSlider.addEventListener('input', () => {
    $('ldValue').textContent = Number(ldSlider.value).toFixed(1);
    if (state.result) runAnalysis(true); // cached — no refetch
  });

  updateAnalyzeButton();

  // Deep link: ?demo=1 auto-loads the demo route (&analyze=1 runs it right away).
  const params = new URLSearchParams(location.search);
  if (params.has('demo')) {
    loadDemo();
    if (params.has('analyze')) runAnalysis(false);
  }
}

function setStatus(msg, isError = false) {
  const el = $('status');
  el.textContent = msg;
  el.classList.toggle('error', isError);
}

function setProgress(fraction, label) {
  const wrap = $('progress');
  if (fraction === null) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  $('progressBar').style.width = `${Math.round(fraction * 100)}%`;
  $('progressLabel').textContent = label;
}

function updateAnalyzeButton() {
  $('analyzeBtn').disabled = !state.track;
}

function clearAll() {
  state.drawer.clear();
  state.mode = null;
  state.igc = null;
  state.track = null;
  state.groundElev = null;
  state.polygons = null;
  state.polygonCorridor = null;
  state.fetchWarning = '';
  state.result = null;
  state.layers.landuse.clearLayers();
  state.layers.route.clearLayers();
  state.layers.gaps.clearLayers();
  $('results').hidden = true;
  $('routeInfo').textContent = '';
  setProgress(null);
  setStatus('Draw a route on the map, upload an IGC file, or load the demo.');
  updateAnalyzeButton();
}

function startDraw() {
  clearAll();
  state.drawer.start();
  setStatus('Click the map to add route points. Double-click to finish.');
}

function loadDemo() {
  clearAll();
  state.drawer.setVertices(DEMO_ROUTE);
  setTrackFromVertices(DEMO_ROUTE, 'demo');
  setStatus('Demo route loaded (synthetic — a ~10 km line across Lake Geneva). Press Analyze.');
}

function setTrackFromVertices(verts, mode) {
  state.mode = mode;
  state.track = resample(verts, 250);
  state.groundElev = null;
  state.polygons = null;
  state.polygonCorridor = null;
  state.fetchWarning = '';
  state.result = null;
  state.layers.landuse.clearLayers();
  state.layers.route.clearLayers();
  state.layers.gaps.clearLayers();
  $('results').hidden = true;
  fitRoute(state.map, verts);

  const dist = state.track.length ? state.track[state.track.length - 1].d : 0;
  const aglRow = $('aglRow');
  if (mode === 'draw' || mode === 'demo') {
    aglRow.hidden = false;
    if (mode === 'demo') $('aglInput').value = 900;
  } else {
    aglRow.hidden = true;
  }
  if (mode !== 'demo') {
    $('routeInfo').textContent =
      `${fmtKm(dist)} route · ${state.track.length} samples · constant-altitude mode`;
  }
  updateAnalyzeButton();
}

async function onIgcFile(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const igc = parseIGC(text);
    state.igc = igc;
    state.drawer.clear();
    state.mode = 'igc';
    state.track = buildTrack(igc.fixes, 250);
    state.groundElev = null;
    state.polygons = null;
    state.polygonCorridor = null;
    state.fetchWarning = '';
    state.result = null;
    state.layers.landuse.clearLayers();
    state.layers.route.clearLayers();
    state.layers.gaps.clearLayers();
    $('results').hidden = true;
    $('aglRow').hidden = true;
    fitRoute(state.map, igc.fixes.map((f) => ({ lat: f.lat, lon: f.lon })));
    const s = igc.stats;
    $('routeInfo').textContent =
      `${fmtKm(s.durationS > 0 ? haversine(s.start, s.end) : 0)} point-to-point · ` +
      `${Math.round(s.durationS / 60)} min · ${s.fixCount} fixes · ` +
      `alt ${s.minPressAlt}–${s.maxPressAlt} m${igc.meta.date ? ` · ${igc.meta.date}` : ''}`;
    setStatus(`Loaded ${file.name}. Press Analyze.`);
    updateAnalyzeButton();
  } catch (err) {
    setStatus(`Could not parse IGC: ${err.message}`, true);
  } finally {
    ev.target.value = '';
  }
}

function getConstantAgl() {
  const v = parseFloat($('aglInput').value);
  return Number.isFinite(v) && v > 0 ? v : 600;
}

async function runAnalysis(cachedOnly) {
  if (!state.track || state.track.length < 2) return;
  const ld = parseFloat($('ldSlider').value) || 10;
  const constantAgl = state.mode === 'igc' ? null : getConstantAgl();

  $('results').hidden = true;
  state.abort = new AbortController();
  $('cancelBtn').hidden = false;
  $('analyzeBtn').disabled = true;
  $('ldSlider').disabled = true;

  try {
    let groundElev = state.groundElev;
    let polygons = state.polygons;
    if (!cachedOnly && state.fetchWarning) polygons = null;

    {
      if (!groundElev) {
        setProgress(0, 'Fetching ground elevations…');
        groundElev = await fetchElevations(state.track, {
          signal: state.abort.signal,
          onProgress: (f) => setProgress(f * 0.5, `Fetching ground elevations… ${Math.round(f * 100)}%`),
        });
      }
      const maxAgl = state.mode === 'igc'
        ? Math.max(...state.track.map((p, i) => p.alt - groundElev[i]))
        : constantAgl;
      const padM = Math.min(15_000, Math.max(2_000, maxAgl * ld + 1_500));
      const corridor = padBbox(bboxOf(state.track), padM);
      const old = state.polygonCorridor;
      if (!old || old.south > corridor.south || old.north < corridor.north || old.west > corridor.west || old.east < corridor.east) polygons = null;
      if (!polygons) {
        setProgress(0.5, 'Fetching landuse data (OpenStreetMap)…');
        const res = await fetchLanduse(corridor, {
          signal: state.abort.signal,
          onProgress: (f, info) =>
            setProgress(0.5 + f * 0.45, `Fetching landuse data… ${Math.round(f * 100)}%${info?.coarse ? ' (coarse cells)' : ''}`),
        });
        polygons = res.polygons;
        state.polygonCorridor = corridor;
        state.fetchWarning = res.failures > 0 ? ` Warning: ${res.failures} of ${res.queries} landuse queries failed; results are partial.` : '';
      }
      state.groundElev = groundElev;
      state.polygons = polygons;
      renderLanduse(state.layers.landuse, polygons);
    }

    setProgress(0.97, 'Building landing grid…');
    // Let the UI paint the progress bar before the (synchronous) grid work.
    await new Promise((r) => setTimeout(r, 30));

    const result = analyzeRoute({
      route: state.track,
      polygons,
      groundElev,
      altitudes: state.mode === 'igc' ? state.track.map((t) => t.alt) : null,
      ld,
      constantAgl,
    });
    state.result = result;

    renderAnalyzedRoute(state.layers.route, result.samples);
    renderGaps(state.layers.gaps, result.gaps);
    renderResults(result);
    setProgress(null);
    setStatus(`Analysis done at glide ratio ${ld}:1.${state.fetchWarning}`, !!state.fetchWarning);
  } catch (err) {
    if (err.name === 'AbortError') {
      setStatus('Analysis cancelled.');
    } else {
      setStatus(err.message || String(err), true);
    }
  } finally {
    state.abort = null;
    $('cancelBtn').hidden = true;
    $('ldSlider').disabled = false;
    updateAnalyzeButton();
  }
}

function renderResults(result) {
  $('results').hidden = false;

  // Headline metric
  const req = result.requiredLD;
  const reqEl = $('reqLd');
  if (!Number.isFinite(req)) {
    reqEl.textContent = 'No landing option found anywhere in the corridor';
    reqEl.className = 'metric warn';
  } else if (req <= result.ld) {
    reqEl.textContent = `No sampled gaps at ${result.ld}:1 (${req.toFixed(1)}:1 estimated)`;
    reqEl.className = 'metric ok';
  } else {
    reqEl.textContent = `Needs ≥ ${req.toFixed(1)}:1 — your ${result.ld}:1 setting is not enough`;
    reqEl.className = 'metric bad';
  }

  $('statOption').textContent = `${Math.round(result.pctWithOption)}%`;
  $('statGap').textContent = result.gaps.length
    ? `${result.gaps.length} gap${result.gaps.length > 1 ? 's' : ''} · ${fmtKm(result.gapM)}`
    : 'none';
  $('statCoverage').textContent = `${Math.round(result.coverage * 100)}%`;
  $('gridNote').textContent = `Grid cell size: ${result.grid.cell} m. Small fields may be missed. Search extends at most 15 km beyond the route bounding box.`;

  const coverNote = $('coverNote');
  if (result.coverage < 0.9) {
    coverNote.hidden = false;
    coverNote.textContent =
      `Only ${Math.round(result.coverage * 100)}% of airborne route samples have classified OpenStreetMap data. ` +
      'Areas without data are conservatively treated as NOT landable — real options may exist.';
  } else {
    coverNote.hidden = true;
  }

  // Gap list
  const list = $('gapList');
  list.innerHTML = '';
  if (result.gaps.length === 0) {
    const li = document.createElement('li');
      li.textContent = 'No gaps found among airborne route samples.';
    list.appendChild(li);
  } else {
    for (const g of result.gaps) {
      const li = document.createElement('li');
      const km = (m) => (m / 1000).toFixed(1);
      let txt = `km ${km(g.startD)}–${km(g.endD)} (${fmtDist(g.lengthM)}, short by ${fmtDist(g.maxShort)})`;
      if (g.nearest) {
        txt += ` → nearest landable ${g.nearest.compass} at ${fmtDist(g.nearest.dist)}`;
      } else {
        txt += ' → no landable area found within 30 km';
      }
      li.textContent = txt;
      list.appendChild(li);
    }
  }

  $('profile').innerHTML = buildProfileSvg(result);
}

function exportJson() {
  if (!state.result) return;
  const r = state.result;
  const payload = {
    tool: 'SoftField',
    generated: new Date().toISOString(),
    glideRatio: r.ld,
    mode: state.mode,
    igc: state.igc ? { meta: state.igc.meta, stats: state.igc.stats } : null,
    requiredGlideRatio: Number.isFinite(r.requiredLD) ? r.requiredLD : null,
    pctRouteWithLandingOption: r.pctWithOption,
    dataCoverage: r.coverage,
    gaps: r.gaps.map((g) => ({
      startKm: g.startD / 1000,
      endKm: g.endD / 1000,
      lengthM: g.lengthM,
      shortfallM: g.maxShort,
      nearest: g.nearest
        ? { bearing: g.nearest.bearing, compass: g.nearest.compass, distM: g.nearest.dist, lat: g.nearest.lat, lon: g.nearest.lon }
        : null,
    })),
    samples: r.samples.map((s) => ({
      km: +(s.d / 1000).toFixed(3),
      lat: +s.lat.toFixed(5),
      lon: +s.lon.toFixed(5),
      aglM: Math.round(s.agl),
      distToLandableM: Number.isFinite(s.dToLand) ? Math.round(s.dToLand) : null,
      marginM: Math.round(s.margin),
    })),
    disclaimer: 'Landability derived from OpenStreetMap landuse + open digital elevation data (~90 m). Unknown areas are treated as not landable. Not for navigation or safety-of-life use.',
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'softfield-analysis.json';
  a.click();
  URL.revokeObjectURL(a.href);
}
