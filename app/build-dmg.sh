#!/bin/bash
# Builds the installer disk image: a designed Finder window with Marlin.app and a
# shortcut to Applications. The layout is written straight into the image, so no
# Finder window opens while it builds.
#   bash app/build-dmg.sh <Marlin.app> <version> <output.dmg>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ "$#" -eq 3 ] || { echo "Usage: build-dmg.sh <Marlin.app> <version> <output.dmg>" >&2; exit 1; }
APP="$(cd "$1" && pwd)"; VERSION="$2"; OUT="$3"
for tool in python3 rsvg-convert hdiutil tiffutil; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing build tool: $tool" >&2; exit 1; }
done
[ -f "$APP/Contents/Resources/app.icns" ] || { echo "$APP is not a built Marlin.app" >&2; exit 1; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/marlin-dmg.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
sed "s/{{VERSION}}/$VERSION/" "$ROOT/app/dmg/background.svg" > "$WORK/background.svg"
rsvg-convert -w 660 -h 400 "$WORK/background.svg" -o "$WORK/background.png"
rsvg-convert -w 1320 -h 800 "$WORK/background.svg" -o "$WORK/background@2x.png"

python3 -m venv "$WORK/venv"
"$WORK/venv/bin/python" -m pip install --quiet --disable-pip-version-check --require-hashes -r "$ROOT/app/dmg/requirements.txt"

rm -f "$OUT"
"$WORK/venv/bin/dmgbuild" -s "$ROOT/app/dmg/settings.py" -D app="$APP" -D background="$WORK/background.png" "Marlin $VERSION" "$OUT"
