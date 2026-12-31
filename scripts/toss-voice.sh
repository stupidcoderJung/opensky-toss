#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
runtime=/run/user/$(id -u)
profile=${OHANA_OPENSKY_PROFILE:?}
test -S "$runtime/wayland-1"
test -d "$profile/data"
exec env -i HOME="$profile" USER="$(id -un)" PATH=/usr/local/bin:/usr/bin:/bin \
  LANG=C.UTF-8 XDG_RUNTIME_DIR="$runtime" WAYLAND_DISPLAY=wayland-1 \
  OHANA_SOCK="${OHANA_SOCK:-}" OHANA_DESKTOP_CLI="${OHANA_DESKTOP_CLI:-}" \
  OHANA_DESKTOP_HAX="${OHANA_DESKTOP_HAX:-}" \
  OHANA_DESKTOP_FLOW="${OHANA_DESKTOP_FLOW:-}" \
  XDG_SESSION_TYPE=wayland OPENSKY_TOSS_SETUP=1 \
  ./node_modules/electron/dist/electron --ozone-platform=wayland --touch-events=enabled \
  --user-data-dir="$profile/data" . --toss-voice
