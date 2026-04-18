# signalk-weather-routing

[![CI](https://github.com/<your-handle>/signalk-weather-routing/actions/workflows/ci.yml/badge.svg)](https://github.com/<your-handle>/signalk-weather-routing/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Isochrone-based passage routing plugin for [Signal K](https://signalk.org) servers.

Given a departure position, destination, departure time, and boat polar, the plugin computes the fastest sailing route using real wind forecast data and publishes it as a standard Signal K route resource — visible immediately on [freeboard-sk](https://github.com/SignalK/freeboard-sk) and any other SK-compatible chartplotter.

---

## Features

- **Open-Meteo weather** — free, no API key, hourly wind data from GFS/ICON/ECMWF (primary source)
- **GRIB2 file support** — upload a local GRIB2 file for offline/offshore use (secondary)
- **OpenCPN `.pol` polars** — uses the same polar format as weather_routing_pi; 700+ boat polars available
- **Expedition CSV polars** — also supported
- **signalk-polar integration** — can use polars recorded from your own sailing data
- **Standard SK route output** — computed route appears in freeboard-sk chart automatically
- **Isochrone rings** — published as SK region resources (Phase 3)
- **Companion map UI** — standalone Angular + OpenLayers webapp (Phase 4)
- **Generic** — runs on any Signal K v2 server: Raspberry Pi 5, Intel NUC, Ubuntu, macOS

---

## Requirements

- Signal K server v2.0+
- Node.js 18+
- Internet access (for Open-Meteo) **or** a downloaded GRIB2 file (for offline use)

---

## Installation

```bash
# From the Signal K server admin UI: Appstore → Install → search "weather-routing"

# Or manually:
cd ~/.signalk
npm install signalk-weather-routing
```

Restart the Signal K server. The plugin appears under **Admin UI → Plugin Config → Weather Routing**.

---

## Quick Start

### 1. Upload a polar

```bash
curl -X POST http://localhost:3000/plugins/signalk-weather-routing/polar \
  -F "file=@jeanneau53.pol"
# → { "id": "jeanneau53", "twsRange": { "min": 6, "max": 20 }, ... }
```

### 2. Submit a routing job

```bash
curl -X POST http://localhost:3000/plugins/signalk-weather-routing/compute \
  -H "Content-Type: application/json" \
  -d '{
    "polarId": "jeanneau53",
    "weatherSource": "openmeteo",
    "start": { "lat": 55.683, "lon": 12.571, "time": "2025-04-20T06:00:00Z" },
    "end":   { "lat": 57.012, "lon": 9.857 },
    "options": { "timeStepMinutes": 60, "routeName": "CPH to Aalborg" }
  }'
# → { "jobId": "a3f2b1c9", "status": "pending" }
```

### 3. Poll for completion

```bash
curl http://localhost:3000/plugins/signalk-weather-routing/status/a3f2b1c9
# → { "status": "complete", "routeId": "urn:mrn:signalk:uuid:...", "etaUtc": "...", "distanceNm": 142.3 }
```

The route is now visible in freeboard-sk. Open it, select the route, and activate it as your destination.

---

## API Reference

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/polar` | Upload a polar file (multipart/form-data, field: `file`) |
| `GET`  | `/polars` | List available polars |
| `DELETE` | `/polar/:id` | Delete a polar |
| `POST` | `/compute` | Submit a routing job → returns `jobId` immediately |
| `GET`  | `/status/:jobId` | Poll job status (`pending` / `running` / `complete` / `failed`) |
| `DELETE` | `/compute/:jobId` | Abort a running job |
| `GET`  | `/jobs` | List all jobs |

Full OpenAPI spec available in the Signal K Admin UI under **Documentation → OpenAPI**.

---

## Configuration

Set defaults in **Admin UI → Plugin Config → Weather Routing**:

| Setting | Description | Default |
|---------|-------------|---------|
| `weatherSource` | `openmeteo` or `grib` | `openmeteo` |
| `defaultPolarId` | Pre-selected polar for new jobs | _(none)_ |
| `landMaskPrecision` | `low` (bundled, fast) or `high` (GSHHS, accurate) | `low` |
| `signalKPolarPlugin` | Use `signalk-polar` plugin as an additional polar source | `false` |

---

## Display in freeboard-sk

### Optimised Route (Phase 1 — works now)
The computed fastest route is published to `/signalk/v2/api/resources/routes` as a GeoJSON LineString. freeboard-sk renders it automatically as a route layer on the chart.

### Isochrone Rings (Phase 3)
Isochrone rings are published as SK `regions` resources, displayed as polygon overlays in freeboard-sk.

### Companion Map UI (Phase 4)
A standalone Angular + OpenLayers webapp served from the SK server provides a dedicated routing interface with full isochrone visualisation, a routing form, and progress tracking. Built with the same OpenLayers library used by freeboard-sk.

### Wind Overlay (Phase 3)
The plugin can register as a WMS chart provider, serving wind vector tiles from the active GRIB or Open-Meteo data directly into freeboard-sk's chart layer stack.

---

## Development

```bash
git clone https://github.com/<your-handle>/signalk-weather-routing
cd signalk-weather-routing
npm install

# Build
npm run build

# Test
npm test

# Watch mode
npm run watch          # TypeScript compilation
npm run test:watch     # Jest

# Link to local SK server for live testing
npm run dev
cd ~/.signalk
signalk-server --port 3000 --debug signalk-weather-routing
```

### Branching

```
main      — always releasable
develop   — integration branch
feature/* — feature branches (e.g. feature/grib-adapter)
```

---

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full system design, data flow diagrams, and phase plan.

Key modules:

| Module | Responsibility |
|--------|---------------|
| `src/polar/PolarTable.ts` | Parse `.pol`/CSV polars, bilinear interpolation |
| `src/polar/PolarStore.ts` | Persist and retrieve polar files |
| `src/weather/WeatherAdapter.ts` | Strategy interface for wind data sources |
| `src/weather/OpenMeteoAdapter.ts` | Open-Meteo API client with prefetch cache |
| `src/weather/GribAdapter.ts` | Local GRIB2 file reader (Phase 2) |
| `src/engine/IsochroneEngine.ts` | Core isochrone routing algorithm |
| `src/resources/RoutePublisher.ts` | Publish routes to SK Resources API |
| `src/index.ts` | SK plugin entry point, Express router |

---

## Polar Files

The plugin uses the same `.pol` format as OpenCPN's weather_routing_pi plugin. Sources:

- **OpenCPN polar library** — 700+ polars for production sailboats
- **signalk-polar** plugin — polars built from your own recorded sailing data
- **signalk-polar-recorder** — records empirical polars from live SK instrument data

---

## License

Apache-2.0 — see [LICENSE](LICENSE).
