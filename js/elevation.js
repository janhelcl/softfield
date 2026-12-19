// Ground elevation lookup with provider fallback. Browser-only (fetch).
// Primary: Open-Meteo (CORS-enabled, no key, ~90 m DTM, rate-limited 600 pts/min).
// Fallback: Open-Elevation (SRTM; CORS-enabled but often overloaded).
// NOTE: OpenTopoData was dropped — it does not send CORS headers, so browsers block it.

const PROVIDERS = [
  {
    name: 'Open-Meteo',
    url: (pts) =>
      `https://api.open-meteo.com/v1/elevation?latitude=${pts.map((p) => p.lat.toFixed(5)).join(',')}` +
      `&longitude=${pts.map((p) => p.lon.toFixed(5)).join(',')}`,
    parse: (d) => d.elevation,
  },
  {
    name: 'Open-Elevation',
    url: (pts) =>
      `https://api.open-elevation.com/api/v1/lookup?locations=${pts.map((p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`).join('|')}`,
    parse: (d) => (d.results || []).map((r) => r.elevation),
  },
];

const CHUNK = 100;

async function fetchChunk(prov, pts, outerSignal) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30_000);
  const onAbort = () => ac.abort();
  outerSignal?.addEventListener('abort', onAbort);
  try {
    const res = await fetch(prov.url(pts), { signal: ac.signal });
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get('Retry-After')) || 10;
      const err = new Error('rate limited');
      err.retryAfterS = Math.min(retryAfter, 60);
      throw err;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const elev = prov.parse(data);
    if (!Array.isArray(elev) || elev.length !== pts.length) throw new Error('bad response shape');
    if (!elev.every((v) => Number.isFinite(v))) throw new Error('non-finite elevation');
    return elev;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onAbort);
  }
}

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
  });

// points: [{lat, lon}] → Promise<number[]> (meters, aligned with input).
export async function fetchElevations(points, { onProgress, signal } = {}) {
  const out = new Array(points.length);
  let done = 0;
  for (let i = 0; i < points.length; i += CHUNK) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const chunk = points.slice(i, i + CHUNK);
    let elev = null;
    for (const prov of PROVIDERS) {
      for (let attempt = 0; attempt < 3 && !elev; attempt++) {
        try {
          elev = await fetchChunk(prov, chunk, signal);
        } catch (err) {
          if (signal?.aborted) throw err;
          const wait = err.retryAfterS ? err.retryAfterS * 1000 : 700 * (attempt + 1);
          if (attempt === 2) {
            // exhausted retries for this provider; fall through to next
          } else {
            await sleep(wait, signal);
          }
        }
      }
      if (elev) break;
    }
    if (!elev) {
      throw new Error(
        `Elevation lookup failed near ${chunk[0].lat.toFixed(3)}, ${chunk[0].lon.toFixed(3)}. ` +
          'Check your connection and retry.'
      );
    }
    for (let j = 0; j < elev.length; j++) out[i + j] = elev[j];
    done += chunk.length;
    onProgress?.(done / points.length);
  }
  return out;
}