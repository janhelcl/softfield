// Pure geo math. No DOM access — importable from Node tests too.

export const R_EARTH = 6371008.8;
export const DEG = Math.PI / 180;
export const M_PER_DEG_LAT = 111320;

export function metersToDegLat(m) {
  return m / M_PER_DEG_LAT;
}

export function metersToDegLon(m, latDeg) {
  return m / (M_PER_DEG_LAT * Math.cos(latDeg * DEG));
}

export function haversine(a, b) {
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(s)));
}

// Initial bearing from a to b, degrees clockwise from north (0-360).
export function bearing(a, b) {
  const y = Math.sin((b.lon - a.lon) * DEG) * Math.cos(b.lat * DEG);
  const x =
    Math.cos(a.lat * DEG) * Math.sin(b.lat * DEG) -
    Math.sin(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.cos((b.lon - a.lon) * DEG);
  return (Math.atan2(y, x) / DEG + 360) % 360;
}

// Point at `distM` meters from p along `brgDeg`.
export function destination(p, brgDeg, distM) {
  const br = brgDeg * DEG;
  const lat1 = p.lat * DEG;
  const lon1 = p.lon * DEG;
  const dr = distM / R_EARTH;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(dr) + Math.cos(lat1) * Math.sin(dr) * Math.cos(br)
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(br) * Math.sin(dr) * Math.cos(lat1),
      Math.cos(dr) - Math.sin(lat1) * Math.sin(lat2)
    );
  return { lat: lat2 / DEG, lon: lon2 / DEG };
}

export function pathLength(pts) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += haversine(pts[i - 1], pts[i]);
  return total;
}

// Resample a polyline to ~stepM spacing. Returns [{lat, lon, d}] where d is
// cumulative distance in meters from the start. Endpoints are preserved.
export function resample(pts, stepM) {
  if (pts.length < 2) return pts.map((p) => ({ ...p, d: 0 }));
  const out = [{ lat: pts[0].lat, lon: pts[0].lon, d: 0 }];
  let cum = 0; // path distance at the start of the current segment
  let next = stepM; // path distance of the next sample
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const segLen = haversine(a, b);
    if (segLen === 0) continue;
    while (next <= cum + segLen + 1e-9) {
      const f = (next - cum) / segLen;
      out.push({
        lat: a.lat + (b.lat - a.lat) * f,
        lon: a.lon + (b.lon - a.lon) * f,
        d: next,
      });
      next += stepM;
    }
    cum += segLen;
  }
  const last = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (Math.abs(cum - tail.d) > 1e-6) {
    out.push({ lat: last.lat, lon: last.lon, d: cum });
  }
  return out;
}

// Ray-casting point-in-polygon. ring: [[lat, lon], ...] (open or closed).
export function pointInRing(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [latI, lonI] = ring[i];
    const [latJ, lonJ] = ring[j];
    const intersects =
      lonI > lon !== lonJ > lon &&
      lat < ((latJ - latI) * (lon - lonI)) / (lonJ - lonI) + latI;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function bboxOf(pts) {
  let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
  for (const p of pts) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }
  return { south: minLat, west: minLon, north: maxLat, east: maxLon };
}

export function padBbox(bbox, meters) {
  const midLat = (bbox.north + bbox.south) / 2;
  const dLat = metersToDegLat(meters);
  const dLon = metersToDegLon(meters, midLat);
  return {
    south: bbox.south - dLat,
    north: bbox.north + dLat,
    west: bbox.west - dLon,
    east: bbox.east + dLon,
  };
}

export function bboxIntersects(a, b) {
  return !(a.east < b.west || a.west > b.east || a.north < b.south || a.south > b.north);
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
                 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

export function compass(deg) {
  return COMPASS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
}

export function fmtDist(m) {
  if (!Number.isFinite(m)) return '—';
  if (m < 950) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(1)} km`;
}

export function fmtKm(m) {
  return `${(m / 1000).toFixed(1)} km`;
}