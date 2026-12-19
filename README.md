# SoftField 🛬

**Know where you can land — before you need to.**

SoftField is a paragliding *landability analyzer*. Give it a route (drawn on a map,
or an IGC flight log) and it answers one question no other free tool answers:
**along this route, is there a landable field within glide reach at every point —
and if not, where are the gaps?**

It is deliberately *not* a flight instrument, an XC planner, or a wind/thermal
forecaster. It complements tools like [glideator](https://github.com/) (which
answers *when and where to fly*): SoftField answers *what happens if I have to
put down along the way*.

## What it shows

- **Route colored by survivability** — green (landing option in reach), amber
  (marginal), red (gap: nowhere to land within glide reach).
- **Required glide ratio** — the single number that matters: the minimum LD at
  which every airborne point of the route has a landable area in reach.
  "Your wing glides 10:1, this route demands 11.4:1" is actionable information.
- **Gap list with escape bearings** — for each gap: where along the route it is,
  how short you are, and the compass bearing/distance to the nearest landable area.
- **Altitude profile** with glide-reach envelope and gap bands (inline SVG).
- **Data coverage warning** — how much of the corridor OpenStreetMap actually
  covers, so you know when "no option" might mean "no data".

## How it works

```
route (drawn / IGC)
  → resample to 250 m samples
  → ground elevation per sample      [Open-Meteo DTM ~90 m, fallback Open-Elevation]
  → landuse polygons in corridor     [OpenStreetMap via Overpass API]
  → classify polygons: landable / caution / hard / unknown
  → rasterize to a ~10 m grid (equirectangular local frame)
  → two-pass chamfer distance transform → distance-to-nearest-landable per cell
  → per sample: AGL, glide reach (AGL × LD), margin = glide − distance
  → gaps = contiguous negative-margin stretches; requiredLD = max(distance/AGL)
```

IGC parsing follows the FAI flight-recorder spec (B-records, UTC midnight
rollover, stationary-fix dedupe). Pressur-altitude is interpolated onto the
resampled track. For drawn routes there is no altitude data, so a constant
cruising-AGL is assumed instead.

### Safety semantics (deliberately conservative)

- **Unknown ground is treated as NOT landable.** Missing OSM data can only make
  results worse-case, never falsely reassuring.
- On overlapping polygons the **most restrictive class wins** (hard > caution > landable).
- Coverage below 90% surfaces an explicit warning in the results.

## Usage

No build step, no accounts, no keys — everything runs in your browser.

**Option A — single file:** open `dist/softfield.html` directly (or host it anywhere).

**Option B — source folder:** serve the folder with any static server, because
browsers block ES modules over `file://`:

```sh
python3 -m http.server 8000
# → http://localhost:8000
```

Deep links: `?demo=1` loads the built-in demo route, `?demo=1&analyze=1` also
runs the analysis immediately.

### Workflow

1. **Get a route** — draw points on the map (double-click to finish), upload an
   `.igc` file from your flight recorder, or press *Demo route*.
2. **Set your glide ratio** (5–15:1 slider; typical values: ~9–10:1 trim,
   ~11:1 speed-bar, ~7–8:1 buggy/heavy). Dragging it re-analyzes instantly from
   cached data — no refetch.
3. **Analyze** — fetches elevation + landuse for the corridor (a few seconds to
   a minute depending on route length), then renders everything.
4. **Export JSON** if you want the numbers for your records.

Rebuild the single-file version after changing source:

```sh
node build.mjs   # → dist/softfield.html
```

## Data sources & licensing

| Data | Source | License |
|---|---|---|
| Landuse polygons | OpenStreetMap via Overpass API (mirrors: overpass-api.de, overpass.osm.ch, kumi.systems) | ODbL |
| Ground elevation | Open-Meteo DTM (~90 m), fallback Open-Elevation | CC-BY 4.0 / ODbL |
| Map tiles | OpenStreetMap tile server | ODbL |

OpenTopoData was evaluated and dropped: it does not send CORS headers, so
browsers block it for client-side apps.

## Limitations (read before trusting it)

- **Planning aid only. Not for navigation or safety-of-life use.**
- OSM landuse coverage is patchy worldwide; low-coverage regions produce
  pessimistic results (flagged in the UI).
- Large water bodies mapped as multipolygon *relations* are not fetched (way
  queries only) — they show up as "no data". This is safe (water is never
  landable) but lowers the coverage percentage near big lakes.
- Elevation is ~90 m DTM, not local terrain detail; ridge/valley AGL can be off
  by tens of meters.
- Glide reach is straight-line and ignores wind, thermals, sink, and terrain
  shielding. A "gap" is a *data* statement, not a flight prediction.
- Public API rate limits apply (notably Open-Meteo: 600 elevation points/min);
  very long routes may hit backoff, which the client handles by waiting.

## Development

```sh
node test/unit.test.mjs        # 18 unit tests for the pure logic (geo, IGC, classify, grid, analyze)
node test/scan-collisions.mjs  # verifies module concatenation safety for build.mjs
node test/repro-pipeline.mjs   # runs the full fetch→analyze pipeline in Node (needs network)
node build.mjs                 # rebuild dist/softfield.html
```

The algorithms live in DOM-free modules (`js/geo.js`, `igc.js`, `classify.js`,
`grid.js`, `analyze.js`) so they are unit-testable in Node; network and DOM code
is isolated in `overpass.js`, `elevation.js`, `mapui.js`, and `main.js`.