#!/bin/sh
# Check that the GNOME Shell/Clutter API used by the extension exists.
#
# This check is only meaningful on the GNOME Shell major version the extension
# targets (50). It extracts the relevant Shell JavaScript modules from the
# installed libshell and runs tools/gisurface.js against the real typelibs.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

if ! command -v gnome-shell >/dev/null 2>&1; then
    printf 'gnome-shell is not installed; cannot check the Shell API surface.\n' >&2
    exit 2
fi

version=$(gnome-shell --version 2>/dev/null || true)
case "$version" in
    'GNOME Shell 50.'*) ;;
    *)
        printf 'Shell API check requires GNOME Shell 50; found: %s\n' \
            "${version:-unknown}" >&2
        exit 2
        ;;
esac

if ! command -v gresource >/dev/null 2>&1 || ! command -v gjs >/dev/null 2>&1; then
    printf 'gresource and gjs are required for the Shell API check.\n' >&2
    exit 2
fi

SHELL_LIB=${SHELL_LIB:-}
if [ -z "$SHELL_LIB" ]; then
    SHELL_LIB=$(find /usr/lib/gnome-shell -maxdepth 1 -name 'libshell-*.so' \
        -print -quit 2>/dev/null || true)
fi
if [ -z "$SHELL_LIB" ]; then
    printf 'Could not find /usr/lib/gnome-shell/libshell-*.so.\n' >&2
    exit 2
fi

MUTTER_TYPELIB_DIR=$(find /usr/lib -type f -name 'Clutter-*.typelib' \
    -printf '%h\n' 2>/dev/null | head -n 1 || true)
if [ -z "$MUTTER_TYPELIB_DIR" ]; then
    printf 'Could not find the Clutter typelib directory.\n' >&2
    exit 2
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/tray-drawer-shelljs.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

for module in panelMenu popupMenu boxpointer main panel; do
    gresource extract "$SHELL_LIB" \
        "/org/gnome/shell/ui/$module.js" > "$TMP/$module.js"
done
gresource extract "$SHELL_LIB" \
    /org/gnome/shell/misc/signalTracker.js > "$TMP/signalTracker.js"

GI_TYPELIB_PATH="/usr/lib/gnome-shell:$MUTTER_TYPELIB_DIR" \
LD_LIBRARY_PATH="/usr/lib/gnome-shell${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
gjs -m tools/gisurface.js "$TMP" extension.js iconStore.js drawer.js
