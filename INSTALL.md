# Installing signalk-weather-routing on a Signal K Server

## Requirements

- Signal K server v2.0+ ([signalk-server](https://github.com/SignalK/signalk-server))
- Node.js 18+
- Internet access (for Open-Meteo weather source) **or** a downloaded GRIB2 file

Tested on:
- Raspberry Pi 5 (Raspberry Pi OS 64-bit, Node 20)
- Intel NUC (Ubuntu 22.04, Node 20)
- macOS (development)

---

## Install

### Option A — From npm (once published)

```bash
cd ~/.signalk
npm install signalk-weather-routing
```

Restart the SK server. The plugin appears under **Admin UI → Plugin Config → Weather Routing**.

### Option B — From source (development / pre-release)

```bash
git clone https://github.com/<your-handle>/signalk-weather-routing
cd signalk-weather-routing
npm install
npm run build

# Link into your SK server
npm link
cd ~/.signalk
npm link signalk-weather-routing
```

Restart the SK server.

---

## Post-install: land mask

The plugin ships with an empty land mask (routing works but ignores land).
Install a real land mask for coastal passage routing:

```bash
cd ~/.signalk/node_modules/signalk-weather-routing
npm run fetch-land-mask
```

This downloads the Natural Earth 1:50m land polygons (~2 MB, public domain) and
installs them at `data/land-simplified.geojson`. Restart the SK server to apply.

For higher-accuracy coastal routing (archipelagos, Danish straits), use GSHHS:

```bash
# Download from https://www.soest.hawaii.edu/pwessel/gshhg/
# Then convert with mapshaper (npm install -g mapshaper):
mapshaper gshhs_l_L1.shp -simplify 5% -o format=geojson \
  ~/.signalk/plugin-config-data/signalk-weather-routing/land-mask.geojson
```

Then set the path in **Admin UI → Plugin Config → Weather Routing → Land Mask Path**.

---

## Enable the plugin

1. Open the SK Admin UI: `http://<your-sk-server>:3000`
2. Go to **Server → Plugin Config → Weather Routing**
3. Enable the plugin
4. Configure defaults (weather source, default polar)
5. Click **Submit** and restart if prompted

---

## Upload a polar

The plugin accepts polar files in [OpenCPN `.pol` format](https://opencpn.org/OpenCPN/plugins/weatherroute.html)
or Expedition CSV format. 700+ polar files are available from OpenCPN's polar library.

```bash
# Upload via curl
curl -X POST http://localhost:3000/plugins/signalk-weather-routing/polar \
  -F "file=@jeanneau53.pol"

# Response:
# { "id": "jeanneau53", "format": "pol", "twsRange": { "min": 6, "max": 20 }, ... }
```

Or use the companion webapp at `http://<sk-server>:3000/signalk-weather-routing/` (Phase 4).

---

## Run a routing job

```bash
# Submit job
curl -X POST http://localhost:3000/plugins/signalk-weather-routing/compute \
  -H "Content-Type: application/json" \
  -d '{
    "polarId": "jeanneau53",
    "weatherSource": "openmeteo",
    "start": { "lat": 55.683, "lon": 12.571, "time": "2025-04-20T06:00:00Z" },
    "end":   { "lat": 57.012, "lon": 9.857 },
    "options": {
      "timeStepMinutes": 60,
      "maxDays": 5,
      "avoidLand": true,
      "routeName": "CPH to Aalborg"
    }
  }'
# → { "jobId": "a3f2b1c9", "status": "pending" }

# Poll for completion
curl http://localhost:3000/plugins/signalk-weather-routing/status/a3f2b1c9
# → { "status": "complete", "routeId": "urn:mrn:signalk:uuid:...", "etaUtc": "...", "distanceNm": 142.3 }
```

The route is now visible in **freeboard-sk** — open the routes list and activate it.

---

## Verify in freeboard-sk

1. Open freeboard-sk: `http://<sk-server>:3000/@signalk/freeboard-sk/`
2. Click the **Routes** layer button
3. The computed route appears as `"CPH to Aalborg"` (or the name you set)
4. Click the route → **Activate** to set it as your destination

---

## Useful URLs

| URL | Description |
|-----|-------------|
| `http://<sk>:3000/plugins/signalk-weather-routing/polars` | List uploaded polars |
| `http://<sk>:3000/plugins/signalk-weather-routing/jobs` | List all jobs |
| `http://<sk>:3000/plugins/signalk-weather-routing/status/<jobId>` | Job status |
| `http://<sk>:3000/plugins/signalk-weather-routing/isochrones/<jobId>` | Isochrone GeoJSON |
| `http://<sk>:3000/doc/openapi/?url=/plugins/signalk-weather-routing/openapi` | OpenAPI spec |

---

## Troubleshooting

**Plugin not appearing in Admin UI**
- Confirm it is listed in `~/.signalk/package.json` dependencies
- Check SK server logs: `journalctl -u signalk -f`

**Job fails with "polar not found"**
- Run `GET /polars` to confirm the polar was uploaded successfully
- Polar IDs are derived from the filename (without extension)

**Job fails with Open-Meteo error**
- Check internet connectivity from the SK server
- Open-Meteo free tier: 10,000 calls/day. A full routing job uses ~64–500 calls.
- Try a smaller bounding box by reducing `maxDays`

**Route not appearing in freeboard-sk**
- Confirm `@signalk/resources-provider` plugin is enabled on the SK server
- Check the SK WebSocket is connected (green indicator in freeboard-sk top bar)

**Land avoidance not working**
- Confirm `data/land-simplified.geojson` exists and is non-empty
- Run `npm run fetch-land-mask` from the plugin directory
- Check the `avoidLand: true` option is set in the routing request

---

## Development workflow

```bash
# Watch TypeScript, link plugin, run SK server with debug logging
npm run watch &
signalk-server --port 3000 --debug signalk-weather-routing

# Run tests
npm test

# Run live integration test (needs internet)
npm run test:integration
```
