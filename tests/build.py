#!/usr/bin/env python3
"""Copy the extension sources into tests/build with imports pointed at stubs.

GJS cannot resolve resource:///org/gnome/shell/... outside a running shell, so
the tests exercise the real source files after a mechanical import rewrite. No
production logic is changed - only the module specifiers.
"""
import pathlib
import re
import shutil

ROOT = pathlib.Path(__file__).resolve().parent.parent
TESTS = ROOT / 'tests'
BUILD = TESTS / 'build'

IMPORTS = {
    'gi://Clutter': '../stubs/clutter.js',
    'gi://Gio': '../stubs/gio.js',
    'gi://GLib': '../stubs/glib.js',
    'gi://Shell': '../stubs/shell.js',
    'gi://St': '../stubs/st.js',
    'resource:///org/gnome/shell/ui/boxpointer.js': '../stubs/boxpointer.js',
    'resource:///org/gnome/shell/ui/main.js': '../stubs/main.js',
    'resource:///org/gnome/shell/ui/panelMenu.js': '../stubs/panelMenu.js',
    'resource:///org/gnome/shell/ui/popupMenu.js': '../stubs/popupMenu.js',
    'resource:///org/gnome/shell/misc/signals.js': '../stubs/signals.js',
    'resource:///org/gnome/shell/extensions/extension.js': '../stubs/extension.js',
}

SOURCES = ['extension.js', 'drawer.js', 'iconStore.js']
IMPORT_RE = re.compile(r"""from\s+(['"])([^'"]+)\1""")


def rewrite(source: str) -> tuple[str, int]:
    count = 0

    def replace(match):
        nonlocal count
        quote, specifier = match.group(1), match.group(2)
        replacement = IMPORTS.get(specifier)
        if replacement is None:
            return match.group(0)
        count += 1
        return f'from {quote}{replacement}{quote}'

    return IMPORT_RE.sub(replace, source), count


def main():
    if BUILD.exists():
        shutil.rmtree(BUILD)
    BUILD.mkdir()

    total = 0
    for name in SOURCES:
        source = (ROOT / name).read_text()
        rewritten, count = rewrite(source)
        (BUILD / name).write_text(rewritten)
        total += count
        print(f'  {name}: {count} import(s) redirected')

    print(f'built {len(SOURCES)} module(s) in {BUILD} ({total} rewrites)')


if __name__ == '__main__':
    main()
