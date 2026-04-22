#!/usr/bin/env bash
# scripts/fetch-land-mask.sh
#
# Downloads and installs a simplified GSHHS land polygon GeoJSON
# for the signalk-weather-routing plugin's land avoidance feature.
#
# Requires: curl, python3 (with shapely and geojson, or just wget)
#
# Usage:
#   bash scripts/fetch-land-mask.sh [output-dir]
#   bash scripts/fetch-land-mask.sh ~/.signalk/plugin-config-data/signalk-weather-routing
#
# The land mask is taken from Natural Earth Data (public domain):
# https://www.naturalearthdata.com/downloads/10m-physical-vectors/

set -euo pipefail

OUTPUT_DIR="${1:-./data}"
OUTPUT_FILE="${OUTPUT_DIR}/land-simplified.geojson"

echo "==> Fetching land mask to: ${OUTPUT_FILE}"

# Natural Earth 1:50m land polygons (simplified, ~2 MB GeoJSON, public domain)
URL="https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_land.geojson"

mkdir -p "${OUTPUT_DIR}"
curl -fsSL --progress-bar "${URL}" -o "${OUTPUT_FILE}"

echo "==> Done. Land mask installed at: ${OUTPUT_FILE}"
echo "    Features: $(python3 -c "import json,sys; d=json.load(open('${OUTPUT_FILE}')); print(len(d['features']))" 2>/dev/null || echo '(install python3 to count)')"
echo ""
echo "    Restart the Signal K server to apply the new land mask."
