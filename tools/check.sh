#!/bin/sh
# Run every check that is available on a developer machine.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

missing=0
for tool in gjs python3 node glib-compile-schemas eslint; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        printf 'Missing required tool: %s\n' "$tool" >&2
        missing=1
    fi
done
if [ "$missing" -ne 0 ]; then
    printf 'Install the missing tools before running the checks.\n' >&2
    exit 1
fi

printf '== GSettings schema ==\n'
glib-compile-schemas --strict --dry-run schemas/

printf '== Extension metadata ==\n'
python3 -m json.tool metadata.json >/dev/null

printf '== JavaScript syntax ==\n'
TMP=$(mktemp -d "${TMPDIR:-/tmp}/tray-drawer-check.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
for file in extension.js iconStore.js drawer.js; do
    cp "$file" "$TMP/${file%.js}.mjs"
    node --check "$TMP/${file%.js}.mjs"
done

printf '== ESLint ==\n'
eslint extension.js iconStore.js drawer.js

printf '== Markdown links and fences ==\n'
python3 - "$ROOT" <<'PY'
import pathlib
import re
import sys

root = pathlib.Path(sys.argv[1]).resolve()
errors = []
skip_parts = {'.git', 'build', 'dist', 'node_modules'}

for path in sorted(root.rglob('*.md')):
    relative = path.relative_to(root)
    if skip_parts.intersection(path.parts):
        continue

    text = path.read_text(encoding='utf-8')
    if text.count('```') % 2:
        errors.append(f'{relative}: unbalanced fenced code block')

    for match in re.finditer(r'\[[^\]]*\]\(([^)]+)\)', text):
        target = match.group(1).strip()
        if target.startswith(('http://', 'https://', 'mailto:', '#')):
            continue

        target = target.split('#', 1)[0].split('?', 1)[0]
        if not target:
            continue

        linked = (path.parent / target).resolve()
        try:
            linked.relative_to(root)
        except ValueError:
            errors.append(f'{relative}: link leaves the repository: {target}')
            continue
        if not linked.exists():
            errors.append(f'{relative}: missing link target: {target}')

if errors:
    print('\n'.join(errors), file=sys.stderr)
    sys.exit(1)
print('Markdown links and fences: ok')
PY

printf '== Unit tests and fuzz drill ==\n'
./tests/run.sh

if command -v gnome-shell >/dev/null 2>&1 &&
   gnome-shell --version 2>/dev/null | grep -q '^GNOME Shell 50\.'; then
    printf '== GNOME Shell API surface ==\n'
    ./tools/check-api.sh
else
    printf '== GNOME Shell API surface: skipped (GNOME Shell 50 not available) ==\n'
fi

printf '\nAll available checks passed.\n'
