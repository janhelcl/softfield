// IGC flight-file parser (pure). Layout per the IGC/FAI flight-recorder spec:
//   B-record: B HHMMSS DDMMmmmN/S DDDMMmmmE/W V PPPPP GGGGG [extensions...]
// PPPPP = pressure altitude (m), GGGGG = GNSS altitude (m, ellipsoidal).
// Extensions (FXA, SIU, ENL, ...) are logger-specific and ignored here.

import { resample, haversine } from './geo.js';

// B HHMMSS DDMMmmmN/S DDDMMmmmE/W V PPPPP GGGGG
const B_RE =
  /^B(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{3})([NS])(\d{3})(\d{2})(\d{3})([EW])([AV])(-?\d{4,5})(-?\d{4,5})/;

export function parseIGC(text) {
  const lines = String(text).split(/\r?\n/);
  const meta = { manufacturer: null, serial: null, date: null };
  const rawFixes = [];

  for (const line of lines) {
    if (!line) continue;
    const tag = line[0];
    if (tag === 'H') {
      if (line.startsWith('HFDTE')) {
        const digits = line.slice(5).replace(/\D/g, '');
        if (digits.length >= 6) meta.date = digits.slice(0, 6);
      }
    } else if (tag === 'A') {
      if (!meta.manufacturer) meta.manufacturer = line.slice(1, 4);
      if (!meta.serial) meta.serial = line.slice(4, 7);
    } else if (tag === 'B') {
      const m = B_RE.exec(line);
      if (!m) continue;
      const [, hh, mm, ss, latD, latM, latDec, ns, lonD, lonM, lonDec, ew, valid, pStr, gStr] = m;
      let lat = parseInt(latD, 10) + (parseInt(latM, 10) + parseInt(latDec, 10) / 1000) / 60;
      if (ns === 'S') lat = -lat;
      let lon = parseInt(lonD, 10) + (parseInt(lonM, 10) + parseInt(lonDec, 10) / 1000) / 60;
      if (ew === 'W') lon = -lon;
      rawFixes.push({
        t: parseInt(hh, 10) * 3600 + parseInt(mm, 10) * 60 + parseInt(ss, 10),
        lat,
        lon,
        valid3D: valid === 'A',
        pressAlt: parseInt(pStr, 10),
        gnssAlt: parseInt(gStr, 10),
      });
    }
  }

  if (rawFixes.length === 0) {
    throw new Error('No valid B-records (GPS fixes) found in this IGC file.');
  }

  // Handle UTC midnight rollover: build a monotonic time axis.
  let dayOffset = 0;
  let prevT = null;
  for (const f of rawFixes) {
    if (prevT !== null && f.t < prevT - 3600) dayOffset += 86400;
    f.time = f.t + dayOffset;
    prevT = f.t;
  }

  // Drop stationary duplicates (logger parked on the ground between flights).
  const fixes = [];
  let last = null;
  for (const f of rawFixes) {
    if (
      last &&
      Math.abs(f.lat - last.lat) < 1e-6 &&
      Math.abs(f.lon - last.lon) < 1e-6 &&
      Math.abs(f.pressAlt - last.pressAlt) < 2
    ) {
      continue;
    }
    fixes.push(f);
    last = f;
  }

  // Stats
  let maxAlt = -Infinity;
  let minAlt = Infinity;
  let maxSpeed = 0;
  for (let i = 0; i < fixes.length; i++) {
    const f = fixes[i];
    if (f.pressAlt > maxAlt) maxAlt = f.pressAlt;
    if (f.pressAlt < minAlt) minAlt = f.pressAlt;
    if (i > 0) {
      const dt = fixes[i].time - fixes[i - 1].time;
      if (dt > 0) {
        const dLat = (f.lat - fixes[i - 1].lat) * 111320;
        const dLon =
          (f.lon - fixes[i - 1].lon) * 111320 * Math.cos(((f.lat + fixes[i - 1].lat) / 2) * (Math.PI / 180));
        const speed = Math.sqrt(dLat * dLat + dLon * dLon) / dt;
        if (speed > maxSpeed && speed < 200) maxSpeed = speed;
      }
    }
  }

  return {
    meta,
    fixes,
    stats: {
      durationS: fixes[fixes.length - 1].time - fixes[0].time,
      maxPressAlt: maxAlt,
      minPressAlt: minAlt,
      maxGroundSpeedMs: maxSpeed,
      fixCount: fixes.length,
      start: { lat: fixes[0].lat, lon: fixes[0].lon },
      end: { lat: fixes[fixes.length - 1].lat, lon: fixes[fixes.length - 1].lon },
    },
  };
}

// Build a smoothed, altitude-carrying track from fixes:
// resample to ~stepM and linearly interpolate pressure altitude onto samples.
// Returns [{lat, lon, d, alt}] with d = cumulative meters from start.
export function buildTrack(fixes, stepM = 250) {
  if (fixes.length < 2) throw new Error('Not enough fixes to build a track.');
  const cum = [0];
  for (let i = 1; i < fixes.length; i++) {
    cum.push(cum[i - 1] + haversine(fixes[i - 1], fixes[i]));
  }
  const rs = resample(fixes.map((f) => ({ lat: f.lat, lon: f.lon })), stepM);
  let j = 0;
  return rs.map((p) => {
    while (j < cum.length - 2 && cum[j + 1] < p.d) j++;
    const d0 = cum[j];
    const d1 = cum[j + 1];
    const f = d1 > d0 ? Math.max(0, Math.min(1, (p.d - d0) / (d1 - d0))) : 0;
    const alt = fixes[j].pressAlt + (fixes[j + 1].pressAlt - fixes[j].pressAlt) * f;
    return { lat: p.lat, lon: p.lon, d: p.d, alt };
  });
}