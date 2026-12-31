#!/bin/sh
# Run only this fork, with a separate profile and the existing Electron runtime.
set -eu
cd "$(dirname "$0")/.."
runtime=/run/user/$(id -u)
profile=$HOME/.local/share/opensky-toss
[ "$(uname -sm)" = "Linux aarch64" ] && [ -S "$runtime/wayland-1" ] &&
  [ -x node_modules/electron/dist/electron ] || {
    echo "Expected ARM64, wayland-1 and the existing Electron runtime." >&2
    exit 1
  }
[ "$#" = 0 ] || exit 2
umask 077
mkdir -p "$profile"
exec env -i HOME="$profile" USER="$(id -un)" PATH=/usr/local/bin:/usr/bin:/bin \
  LANG=C.UTF-8 XDG_RUNTIME_DIR="$runtime" WAYLAND_DISPLAY=wayland-1 \
  XDG_SESSION_TYPE=wayland OPENSKY_TOSS_SETUP=1 \
  ./node_modules/electron/dist/electron --ozone-platform=wayland --touch-events=enabled \
  --user-data-dir="$profile/data" .
