#!/usr/bin/env bash
# Baut die Orte-Kacheln für ganz Europa: je Land den Geofabrik-Extrakt laden, mit osmium auf unsere Kategorien filtern,
# auf Kacheln verteilen und den Extrakt gleich wieder löschen (so reicht der Platz eines GitHub-Runners).
# Braucht: osmium-tool, node, curl. Ergebnis in ${OUT:-out}: t/<Kachel>.json und index.json.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="${WORK:-work}"; OUT="${OUT:-out}"
mkdir -p "$WORK" "$OUT"
# Parallele Teile nicht gleichzeitig bei Geofabrik anklopfen lassen (Teil i wartet i × 20 s)
if [[ "${POI_SHARD:-}" =~ ^([0-9]+)/ ]]; then sleep $(( BASH_REMATCH[1] * 20 )); fi
curl -fsSL --retry 6 --retry-all-errors --retry-delay 20 -o "$WORK/geofabrik.json" https://download.geofabrik.de/index-v1.json
# Was die App braucht (siehe osmCat in js/core.js); osmEl filtert danach genau
FILTER=(
  nwr/amenity=drinking_water,water_point,fast_food,restaurant,pub,biergarten,food_court,fuel,cafe,grave_yard,fountain,toilets
  nwr/shop=bakery,pastry,butcher,supermarket,convenience,general
  n/man_made=water_tap,water_well
  n/natural=spring
  n/place=city,town,village,hamlet
  nwr/drinking_water:refill=yes nwr/refill=yes
  wr/landuse=cemetery
)
node "$HERE/build.mjs" regions "$WORK/geofabrik.json" | while read -r id url; do
  ok=0
  for try in 1 2 3; do
    if curl -fsSL --retry 5 --retry-all-errors --retry-delay 30 -o "$WORK/r.osm.pbf" "$url" \
      && osmium tags-filter --overwrite -o "$WORK/f.osm.pbf" "$WORK/r.osm.pbf" "${FILTER[@]}" \
      && osmium export --overwrite -f geojsonseq -x print_record_separator=false -a type,id --geometry-types=point,polygon -o "$WORK/f.geojsonseq" "$WORK/f.osm.pbf" 2>/dev/null; then ok=1; break; fi
    echo "::warning::$id: Versuch $try fehlgeschlagen"; sleep $((try * 30))
  done
  if [ "$ok" = 1 ]; then node "$HERE/build.mjs" ingest "$id" "$WORK/f.geojsonseq" "$WORK"; else echo "::warning::$id ausgelassen"; fi
  rm -f "$WORK/r.osm.pbf" "$WORK/f.osm.pbf" "$WORK/f.geojsonseq"
done
# Teil eines parallelen Baus (POI_SHARD): zusammengeführt wird erst im Workflow-Schritt „merge“
if [ -z "${POI_SHARD:-}" ]; then node "$HERE/build.mjs" finish "$WORK/geofabrik.json" "$WORK" "$OUT"; fi
