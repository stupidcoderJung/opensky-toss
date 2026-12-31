#!/bin/sh
# A button activation is not authorization to load a profile or show a window.
set -eu
cd "$(dirname "$0")/.."
[ "$#" = 0 ] && [ -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ] || exit 2
scratch=$(mktemp -d "$XDG_RUNTIME_DIR/opensky-flower.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
reply=$(env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$scratch" \
  XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" WAYLAND_DISPLAY="$WAYLAND_DISPLAY" \
  timeout -k 2 10 ./node_modules/electron/dist/electron --ozone-platform=wayland \
  --user-data-dir="$scratch/data" . --toss-flower)
[ "$reply" = 'opensky:flower:accepted' ]
