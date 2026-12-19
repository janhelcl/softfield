// Dev utility: checks for top-level name collisions if modules were concatenated.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'js');
const files = ['geo.js', 'classify.js', 'grid.js', 'igc.js', 'overpass.js', 'elevation.js', 'analyze.js', 'mapui.js', 'main.js'];
const seen = new Map();
for (const f of files) {
  const src = readFileSync(join(dir, f), 'utf8');
  const names = [];
  for (const m of src.matchAll(/^(?:export\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)) names.push(m[1]);
  for (const m of src.matchAll(/^export\s*\{([^}]+)\}/gm)) names.push(...m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop()));
  for (const n of names) {
    if (seen.has(n)) console.log('COLLISION:', n, seen.get(n), '<->', f);
    else seen.set(n, f);
  }
  for (const m of src.matchAll(/^import\s*\{([^}]+)\}\s*from\s*'\.\/([\w.]+)';/gm)) {
    console.log(f, 'imports', m[2], ':', m[1].trim());
  }
}
console.log('total top-level names:', seen.size);