#!/bin/sh
# Build the installable GNOME Shell extension archive and its checksum.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

DIST="$ROOT/dist"
ZIP_NAME=tray-drawer@local.shell-extension.zip
ZIP="$DIST/$ZIP_NAME"
FILES='metadata.json extension.js iconStore.js drawer.js stylesheet.css schemas/org.gnome.shell.extensions.traydrawer.gschema.xml'

for tool in zip unzip sha256sum glib-compile-schemas python3; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        printf 'Missing required packaging tool: %s\n' "$tool" >&2
        exit 1
    fi
done

rm -rf "$DIST"
mkdir -p "$DIST"

# -X removes user-specific archive attributes; -9 maximizes compression.
# shellcheck disable=SC2086
zip -q -X -9 "$ZIP" $FILES

TMP=$(mktemp -d "${TMPDIR:-/tmp}/tray-drawer-package.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
unzip -q "$ZIP" -d "$TMP"

python3 -m json.tool "$TMP/metadata.json" >/dev/null
glib-compile-schemas --strict --dry-run "$TMP/schemas"

actual=$(unzip -Z1 "$ZIP" | grep -v '/$' | LC_ALL=C sort)
expected=$(printf '%s\n' $FILES | LC_ALL=C sort)
if [ "$actual" != "$expected" ]; then
    printf 'Package file list does not match the release manifest.\n' >&2
    printf 'Expected:\n%s\nActual:\n%s\n' "$expected" "$actual" >&2
    exit 1
fi

if unzip -Z1 "$ZIP" | grep -Eq \
    '(^|/)(tests|tools|docs|\.github|dist)(/|$)|\.zip$|gschemas\.compiled$'; then
    printf 'Package contains a development-only or generated file.\n' >&2
    exit 1
fi

if ! unzip -tqq "$ZIP" >/dev/null; then
    printf 'Archive integrity check failed.\n' >&2
    exit 1
fi

(
    cd "$DIST"
    sha256sum "$ZIP_NAME" > SHA256SUMS
)

printf 'Built %s\n' "$ZIP"
printf 'Wrote %s\n' "$DIST/SHA256SUMS"
printf 'Contents:\n'
unzip -Z1 "$ZIP" | sed 's/^/  /'
printf 'SHA-256:\n'
sha256sum "$ZIP"
