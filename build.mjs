// Builds dist/softfield.html: a single self-contained file (Leaflet + CSS + all
// modules inlined) so the app can be hosted/published without a static server.
// Runtime API calls (Overpass, Open-Meteo, OSM tiles) still go to the network —
// that is inherent to the tool.
// Run: node build.mjs

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');

// Dependency order (verified acyclic, no top-level name collisions — see test/scan-collisions.mjs).
const MODULES = [
  'geo.js', 'classify.js', 'grid.js', 'igc.js',
  'overpass.js', 'elevation.js', 'analyze.js', 'mapui.js', 'main.js',
];

const LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
const LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';

const bundle = MODULES.map((f) => {
  let src = read(`js/${f}`);
  src = src.replace(/^import\s*\{[\s\S]*?\}\s*from\s*'\.\/[\w.]+';\s*$/gm, '');
  src = src.replace(/^export\s+/gm, '');
  return `// ---- ${f} ----\n${src.trim()}\n`;
}).join('\n');

const [leafletJs, leafletCss, styleCss, indexHtml] = await Promise.all([
  fetch(LEAFLET_JS).then((r) => { if (!r.ok) throw new Error(`leaflet.js ${r.status}`); return r.text(); }),
  fetch(LEAFLET_CSS).then((r) => { if (!r.ok) throw new Error(`leaflet.css ${r.status}`); return r.text(); }),
  Promise.resolve(read('css/style.css')),
  Promise.resolve(read('index.html')),
]);

// Replacement functions (not strings): bundle content contains `$'` (e.g. regex
// anchors like saltern)$') which String.replace would expand as a $-pattern.
let html = indexHtml
  .replace(/<link rel="stylesheet" href="https:\/\/unpkg\.com[^>]*\/>/, () => `<style>\n${leafletCss}\n</style>`)
  .replace('<link rel="stylesheet" href="css/style.css" />', () => `<style>\n${styleCss}\n</style>`)
  .replace(/<script src="https:\/\/unpkg\.com[^>]*><\/script>/, () => `<script>\n${leafletJs}\n</script>`)
  .replace('<script type="module" src="js/main.js"></script>', () => `<script>\n"use strict";\n${bundle}\n</script>`);

for (const [what, needle] of [
  ['leaflet css link', 'unpkg.com/leaflet@1.9.4/dist/leaflet.css'],
  ['local css link', 'css/style.css'],
  ['leaflet js script', 'unpkg.com/leaflet@1.9.4/dist/leaflet.js'],
  ['module script', 'js/main.js'],
]) {
  if (html.includes(needle)) throw new Error(`replacement failed for ${what}`);
}

mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist', 'softfield.html'), html);
console.log(`built dist/softfield.html (${(html.length / 1024).toFixed(0)} kB)`);

// Body-only fragment for artifact publishing (doctype/html/head/body added at publish time).
const fragment = html
  .replace(/^<!doctype html>\s*/i, '')
  .replace(/<html lang="en">/, '')
  .replace(/<head>/, '')
  .replace(/<\/head>\s*<body>/, '')
  .replace(/<\/body>\s*<\/html>\s*$/, '');
writeFileSync(join(root, 'dist', 'softfield.fragment.html'), fragment);
console.log(`built dist/softfield.fragment.html (${(fragment.length / 1024).toFixed(0)} kB)`);