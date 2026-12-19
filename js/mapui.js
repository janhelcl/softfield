// Leaflet map layers: route drawing, landuse overlay, analyzed route, gaps.
// All render functions take a Leaflet LayerGroup so callers can clear layers
// independently (landuse stays visible while the route is re-analyzed).

import { classifyWay, CLASS_COLOR } from './classify.js';

export function createMap(elId) {
  const map = L.map(elId, { zoomControl: true, worldCopyJump: true }).setView([46.4, 6.4], 9);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  return map;
}

const routeRenderer = () => L.canvas({ padding: 0.25 });

export function renderLanduse(group, polygons) {
  group.clearLayers();
  for (const poly of polygons) {
    const cls = classifyWay(poly.tags || {});
    if (cls === 'unknown') continue;
    const ring = poly.ring.map(([lat, lon]) => [lat, lon]);
    if (ring.length < 3) continue;
    ring.push(ring[0]);
    L.polygon([ring, ...(poly.holes || [])], {
      color: CLASS_COLOR[cls],
      weight: 0.5,
      fillColor: CLASS_COLOR[cls],
      fillOpacity: cls === 'landable' ? 0.4 : 0.3,
      interactive: false,
    }).addTo(group);
  }
}

export function renderAnalyzedRoute(group, samples) {
  group.clearLayers();
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    let color = '#9e9e9e';
    if (!b.onGround) {
      if (b.margin >= 500) color = '#2e7d32';
      else if (b.margin >= 0) color = '#7cb342';
      else if (b.margin >= -300) color = '#f9a825';
      else color = '#c62828';
    }
    L.polyline([[a.lat, a.lon], [b.lat, b.lon]], {
      color,
      weight: 4,
      renderer: routeRenderer(),
      opacity: 0.95,
    }).addTo(group);
  }
  if (samples.length) {
    const s0 = samples[0];
    const sN = samples[samples.length - 1];
    L.circleMarker([s0.lat, s0.lon], { radius: 6, color: '#1565c0', fillColor: '#fff', fillOpacity: 1, weight: 2 })
      .bindTooltip('Start')
      .addTo(group);
    L.circleMarker([sN.lat, sN.lon], { radius: 6, color: '#6a1b9a', fillColor: '#fff', fillOpacity: 1, weight: 2 })
      .bindTooltip('Finish')
      .addTo(group);
  }
}

export function renderGaps(group, gaps) {
  group.clearLayers();
  for (const g of gaps) {
    if (!g.nearest) continue;
    L.polyline([[g.mid.lat, g.mid.lon], [g.nearest.lat, g.nearest.lon]], {
      color: '#1565c0',
      weight: 2,
      dashArray: '6 6',
      renderer: routeRenderer(),
    }).addTo(group);
    L.circleMarker([g.mid.lat, g.mid.lon], {
      radius: 7,
      color: '#c62828',
      fillColor: '#c62828',
      fillOpacity: 0.85,
    })
      .bindTooltip(
        `<b>Gap</b> — nowhere to land within glide reach<br>` +
          `Short by ${Math.round(g.maxShort)} m<br>` +
          `Nearest landable: ${g.nearest.compass}, ` +
          `${g.nearest.dist >= 1000 ? (g.nearest.dist / 1000).toFixed(1) + ' km' : Math.round(g.nearest.dist) + ' m'}`,
        { sticky: true }
      )
      .addTo(group);
    L.circleMarker([g.nearest.lat, g.nearest.lon], {
      radius: 6,
      color: '#2e7d32',
      fillColor: '#2e7d32',
      fillOpacity: 0.9,
    })
      .bindTooltip('Nearest landable area')
      .addTo(group);
  }
}

// --- Route drawing mode ---

export function createDrawer(map, { onRouteChange, onFinish }) {
  let active = false;
  let vertices = [];
  let preview = null;
  const markerGroup = L.layerGroup().addTo(map);

  function redraw() {
    markerGroup.clearLayers();
    if (preview) {
      map.removeLayer(preview);
      preview = null;
    }
    if (vertices.length >= 2) {
      L.polyline(vertices.map((v) => [v.lat, v.lon]), {
        color: '#1565c0',
        weight: 3,
        dashArray: '8 6',
      }).addTo(markerGroup);
    }
    vertices.forEach((v, i) => {
      L.circleMarker([v.lat, v.lon], {
        radius: 5,
        color: '#1565c0',
        fillColor: '#fff',
        fillOpacity: 1,
        weight: 2,
      })
        .bindTooltip(i === 0 ? 'Start — click to add points, double-click to finish' : `Point ${i + 1}`)
        .addTo(markerGroup);
    });
    onRouteChange?.(vertices.slice());
  }

  function onClick(e) {
    if (!active) return;
    vertices.push({ lat: e.latlng.lat, lon: e.latlng.lng });
    redraw();
  }

  function onDblClick(e) {
    if (!active) return;
    L.DomEvent.stopPropagation(e);
    active = false;
    map.getContainer().style.cursor = '';
    redraw();
    onFinish?.(vertices.slice());
  }

  function onMouseMove(e) {
    if (!active || vertices.length === 0) return;
    if (preview) map.removeLayer(preview);
    const last = vertices[vertices.length - 1];
    preview = L.polyline(
      [[last.lat, last.lon], [e.latlng.lat, e.latlng.lng]],
      { color: '#1565c0', weight: 2, dashArray: '3 5', opacity: 0.6 }
    ).addTo(map);
  }

  map.on('click', onClick);
  map.on('dblclick', onDblClick);
  map.on('mousemove', onMouseMove);

  return {
    start() {
      active = true;
      vertices = [];
      redraw();
      map.getContainer().style.cursor = 'crosshair';
    },
    stop() {
      active = false;
      map.getContainer().style.cursor = '';
    },
    undo() {
      vertices.pop();
      redraw();
    },
    clear() {
      active = false;
      vertices = [];
      map.getContainer().style.cursor = '';
      redraw();
      onRouteChange?.([]);
    },
    setVertices(vs) {
      vertices = vs.slice();
      redraw();
    },
    get active() {
      return active;
    },
    get vertices() {
      return vertices.slice();
    },
  };
}

export function fitRoute(map, pts) {
  if (!pts || pts.length === 0) return;
  map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lon])).pad(0.15));
}
