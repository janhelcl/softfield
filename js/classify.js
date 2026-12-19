// Maps OpenStreetMap tags to a landing-surface class (pure).
//
// landable  — open, soft ground: you can probably put the wing down and walk out.
// caution   — possible but risky or uncomfortable (rough, wet, obstacles, people).
// hard      — you will regret it: forest, buildings, water, rock, mud.
// unknown   — no OSM data for this spot; treat conservatively as NOT landable.

export const CLASS = { UNKNOWN: 0, LANDABLE: 1, CAUTION: 2, HARD: 3 };
export const RANK = { unknown: 0, landable: 1, caution: 2, hard: 3 };

const LANDABLE_LANDUSE = new Set(['meadow', 'farmland', 'grass', 'sand', 'farmland']);
const CAUTION_LANDUSE = new Set([
  'garden', 'park', 'pitch', 'golf_course', 'village_green', 'playground',
  'recreation_ground', 'common', 'nature_reserve', 'conservation', 'brownfield',
  'construction', 'cemetery', 'vineyard', 'orchard', 'beach', 'saltern',
  'salt_marsh', 'tidalflat', 'grass', 'allotments',
]);
const HARD_LANDUSE = new Set([
  'forest', 'residential', 'commercial', 'industrial', 'retail', 'military',
  'quarry', 'reservoir', 'basin', 'landfill', 'garages', 'railway', 'cemetery',
]);

const LANDABLE_NATURAL = new Set(['sand']);
const CAUTION_NATURAL = new Set([
  'beach', 'shingle', 'scrub', 'heath', 'dune', 'gravel', 'wet_meadow',
]);
const HARD_NATURAL = new Set([
  'water', 'wood', 'wetland', 'mud', 'bare_rock', 'rock', 'stone', 'scree',
  'bare_scree', 'glacier', 'snow', 'ice_shelf', 'sinkhole', 'volcano',
]);

const CAUTION_LEISURE = new Set([
  'park', 'garden', 'pitch', 'golf_course', 'nature_reserve', 'common',
  'playground', 'recreation_ground', 'sports_centre', 'marina',
]);

export function classifyWay(tags) {
  const found = [];
  if (tags.landuse) {
    const v = tags.landuse;
    if (LANDABLE_LANDUSE.has(v)) found.push('landable');
    else if (CAUTION_LANDUSE.has(v)) found.push('caution');
    else if (HARD_LANDUSE.has(v)) found.push('hard');
  }
  if (tags.natural) {
    const v = tags.natural;
    if (LANDABLE_NATURAL.has(v)) found.push('landable');
    else if (CAUTION_NATURAL.has(v)) found.push('caution');
    else if (HARD_NATURAL.has(v)) found.push('hard');
  }
  if (tags.leisure && CAUTION_LEISURE.has(tags.leisure)) found.push('caution');
  if (tags.waterway === 'riverbank') found.push('hard');
  if (tags.aerodrome) found.push('caution'); // grass strips are soft but occupied

  if (found.length === 0) return 'unknown';
  // Most restrictive class wins where polygons overlap.
  return found.reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
}

export const CLASS_COLOR = {
  landable: '#2e7d32',
  caution: '#f9a825',
  hard: '#c62828',
  unknown: '#9e9e9e',
};

export const CLASS_LABEL = {
  landable: 'Landable',
  caution: 'Caution',
  hard: 'Hard / no-go',
  unknown: 'No data',
};