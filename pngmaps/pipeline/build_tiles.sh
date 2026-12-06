#!/usr/bin/env bash
# Builds data/png.pmtiles (your own Papua New Guinea map) on YOUR computer. Free.
# Needs: Java 21+ (https://adoptium.net) and about 2 GB free RAM. Run from the project folder:
#   bash pipeline/build_tiles.sh
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p data pipeline/work
JAR=pipeline/work/planetiler.jar
if [ ! -f "$JAR" ]; then
  echo "Downloading Planetiler..."
  curl -L -o "$JAR" https://github.com/onthegomap/planetiler/releases/latest/download/planetiler.jar
fi
echo "Building tiles for Papua New Guinea (downloads map data from Geofabrik, ~100 MB)..."
java -Xmx2g -jar "$JAR" --download --area=papua-new-guinea --output=data/png.pmtiles --force \
     --download_dir=pipeline/work/sources --tmpdir=pipeline/work/tmp --maxzoom=14
ls -lh data/png.pmtiles
echo "Done. The app will use data/png.pmtiles automatically."
PBF=$(find pipeline/work/sources -name '*.osm.pbf' | head -1 || true)
if [ -n "$PBF" ] && python3 -c "import osmium" 2>/dev/null; then
  echo "Building search index from $PBF ..."; python3 pipeline/build_places.py "$PBF"
else
  echo "To build the full search index: pip install osmium && python3 pipeline/build_places.py <the .osm.pbf under pipeline/work/sources>"
fi
