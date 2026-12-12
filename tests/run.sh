#!/bin/sh
# Run every suite against the real production modules.
set -eu

cd "$(dirname "$0")"

python3 build.py

for suite in test-iconStore.js test-drawer.js test-extension.js fuzz.js; do
    printf '\n== %s ==\n' "$suite"
    gjs -m "$suite"
done

printf '\nAll suites passed.\n'
