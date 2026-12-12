# Tray Drawer

**English** · [فارسی](README.fa.md)

A collapsible, Windows-style tray drawer for **GNOME Shell 50**. Tray Drawer moves
application tray icons published by an existing AppIndicator /
StatusNotifierItem host between the panel and a dropdown, including legacy
XEmbed/X11 icons.

Tray Drawer is **not** a tray implementation. It does not speak the
StatusNotifierItem protocol and does not create tray icons. It gives the icons
already published by a host a second place to live: a compact drawer that opens
from a panel chevron.

> **Install:** download the release ZIP and follow
> [INSTALL.md](INSTALL.md), or read the short version below. Log out and back in
> after installing or updating; GNOME Shell caches extension modules for the
> session.

## Screenshots

No screenshots are committed yet. The repository reserves these placeholder
paths for the first real captures:

- `docs/screenshots/panel.png` — the chevron in the panel while icons are in the
  drawer.
- `docs/screenshots/drawer.png` — the open drawer with several tray icons and the
  move list.

Do not add mockups or generated images as documentation screenshots.

## Features

- **Collapsible drawer.** A panel chevron opens a dropdown that holds the tray
  icons you moved out of the panel.
- **StatusNotifierItem and legacy XEmbed/X11 support.** Both icon kinds published
  by a supported host are discovered, moved, remembered and restored through the
  same code path.
- **Two-way movement.** A per-icon menu action moves an icon to the drawer or
  back to the panel. Moving is explicit; there is no hidden hover behaviour.
- **Location indicator.** In the move list, GNOME Shell's standard dot marks the
  icons that are currently in the drawer. Panel icons do not get a dot.
- **Persistent arrangement.** The `hidden-icons` GSettings key keeps the
  arrangement across updates, disable/enable cycles and application restarts
  that reuse the same host identity.
- **Host-aware reconciliation.** If the host re-registers an icon, changes
  `tray-pos`, or rebuilds its widgets, Tray Drawer notices and restores the
  expected arrangement without restarting the application.
- **Explicit closing.** The drawer closes when you click the chevron again,
  press <kbd>Esc</kbd>, or click outside it. It does not close merely because the
  pointer left it, and interacting with an icon's own menu keeps it open.
- **Strict scope.** GNOME's own indicators, quick settings, notifications, the
  clock, and other extensions' panel buttons are never listed, hidden or moved.

## Compatibility

| Item | Status |
| --- | --- |
| GNOME Shell | **50.x only**; metadata declares `"shell-version": ["50"]` |
| Verified Shell version | GNOME Shell **50.1** |
| Session used for verification | Wayland (Ubuntu 26.04) |
| StatusNotifierItem / AppIndicator host | `ubuntu-appindicators@ubuntu.com` or `appindicatorsupport@rgcjonas.gmail.com` |
| Host used in the live verification run | `appindicatorsupport@rgcjonas.gmail.com` |
| Legacy XEmbed/X11 tray icons | Supported through the host; live verification used Wayland and the host's XEmbed bridge |
| X11 session | Not separately verified |

Both hosts are supported through the same public role and `button.container`
contract. The live verification run used
`appindicatorsupport@rgcjonas.gmail.com`; `ubuntu-appindicators@ubuntu.com` was
not the host in that run.

GNOME Shell versions other than 50 are not supported. The extension uses Shell
50 behaviour for panel menus, status-area roles and actor reparenting; loading it
on another major version is not expected to work.

### Requirements

- GNOME Shell 50.x.
- One supported tray host, installed and enabled.
- `gnome-extensions` and `glib-compile-schemas` from the normal GNOME desktop
  tooling.
- No additional runtime packages. The tests need `gjs`, `python3`, `node`,
  `eslint`, `zip` and `unzip`; see [Development](#development).

Check which relevant extensions are enabled:

```sh
gnome-extensions list --enabled | grep -E 'appindicator|tray-drawer'
```

## Installation

The full, step-by-step guide is in [INSTALL.md](INSTALL.md). The verified short
version:

### From the release ZIP

Keep the ZIP and `SHA256SUMS` in the same directory, then:

```sh
sha256sum -c SHA256SUMS
gnome-extensions install --force tray-drawer@local.shell-extension.zip

# The installer normally compiles the schema. This command is idempotent and
# makes the step explicit if your desktop did not do it.
glib-compile-schemas \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/schemas"
```

Log out and log back in so GNOME Shell sees the extension directory. Then enable
it and check its state:

```sh
gnome-extensions enable tray-drawer@local
gnome-extensions info tray-drawer@local
```

`State: ENABLED` (or `ACTIVE` in some builds) is what you want. The chevron
appears only after the host has published at least one tray icon. Applications
that register later are picked up automatically.

### From a checkout

```sh
install -d "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local"
cp metadata.json extension.js iconStore.js drawer.js stylesheet.css \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/"
cp -r schemas \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/"
glib-compile-schemas \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/schemas"
```

Log out and back in, then enable the extension with the command above.

## Updating

```sh
gnome-extensions install --force tray-drawer@local.shell-extension.zip
glib-compile-schemas \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/schemas"
```

Log out and back in. Without the logout, GNOME Shell keeps running the old module
even though the files on disk have changed. The `hidden-icons` preference is
preserved.

## Uninstalling

```sh
gnome-extensions disable tray-drawer@local
gnome-extensions uninstall tray-drawer@local
```

To forget the stored arrangement as well:

```sh
gsettings reset-recursively org.gnome.shell.extensions.traydrawer
```

Disabling restores every moved icon to the panel before the extension is torn
down. If the `gnome-extensions uninstall` command is unavailable in your session,
remove the installed directory manually after disabling the extension:

```sh
rm -rf "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local"
```

## Usage

1. Install and enable Tray Drawer while a supported host is running.
2. Click the `⌄` chevron in the panel. It points up while the drawer is open.
3. Use the icon row to interact with the tray icons in the drawer. Left click,
   middle click, scroll and StatusNotifierItem context menus keep working because
   the icons are still the host's own widgets.
4. Use the move list to send an icon to the panel or into the drawer. A dot next
   to an entry means that icon is currently in the drawer.
5. Close the drawer with the chevron, <kbd>Esc</kbd>, or a click outside it.

The drawer stays open while you interact with it, including while an indicator's
own menu is open.

### Legacy XEmbed icons

Legacy icons keep their normal left/middle click, activation and scroll
forwarding. Their context menu is a native override-redirect X11 window, and
shell chrome is always above client X11 surfaces, so that menu cannot be drawn
above the drawer. While a legacy icon is inside the drawer, secondary clicks on
it are intentionally consumed. Move the icon back to the panel when you need its
context menu. StatusNotifierItem right-click menus are unaffected.

## Configuration

There is no preferences window. All configuration is the extension's GSettings
schema.

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `hidden-icons` | string array (`as`) | `[]` | Host `uniqueId` values for icons kept in the drawer |

```sh
# Read the current arrangement.
gsettings get org.gnome.shell.extensions.traydrawer hidden-icons

# Put the named icons in the drawer.
gsettings set org.gnome.shell.extensions.traydrawer hidden-icons \
  "['example-app', 'legacy:example-app:1234']"

# Return every icon to the panel.
gsettings reset org.gnome.shell.extensions.traydrawer hidden-icons
```

An icon is identified by the host's `uniqueId`: the StatusNotifierItem `Id`, or
`legacy:<wm_class>:<pid>` for an XEmbed/X11 icon. Legacy ids contain the process
id supplied by the host, so a restarted legacy application can receive a new
identity. That is the host's naming scheme; Tray Drawer follows it rather than
rewriting it. Entries for applications that are not running are ignored
harmlessly.

## Troubleshooting

### No chevron in the panel

Tray Drawer stays inert until the host exposes at least one tray icon. Check the
host and the journal:

```sh
gnome-extensions list --enabled | grep -E 'appindicator|tray-drawer'
journalctl --user -b -o cat /usr/bin/gnome-shell | grep -i 'tray drawer'
```

- `Tray Drawer attached to N tray icon(s)` — working.
- `AppIndicator host found, but it has not exposed any tray icons yet` — the host
  is enabled, but no application has registered a tray item. Start or restart a
  tray application.
- `No AppIndicator host found, so Tray Drawer stays inert` — no supported host
  was found during the first 15 seconds. Install and enable one, then log out and
  back in.

### The extension does not appear after installation

GNOME Shell enumerates extension directories at startup. Log out and back in,
then run `gnome-extensions info tray-drawer@local`. `Alt+F2` → `r` is not a
reload command for extensions.

### Changes do not take effect after updating

GNOME Shell caches extension ES modules for the session. A full logout/login is
required after replacing the files. Disabling and re-enabling the extension does
not reload the module.

### An icon is missing or an unexpected item is listed

Only host-published `appindicator-*` roles with a real reparentable
`button.container` are tracked. That covers StatusNotifierItem icons and legacy
XEmbed icons. GNOME's own indicators, notifications, quick settings, the clock,
and panel buttons from other extensions are outside that namespace and are never
offered. An item the host is hiding, such as a passive system indicator, is not
listed until the host shows it. Applications that do not register through either
part of the host will not appear.

### An icon returns to the panel after an update

Log out and back in first. If the host re-registered the icon while the old
module was running, the next reconciliation pass (at most ten seconds) should
put it back. If it does not, check that the icon's `uniqueId` did not change;
legacy ids include a PID.

### Right-click does nothing on a legacy icon inside the drawer

This is intentional. See [Legacy XEmbed icons](#legacy-xembed-icons). Move the
icon back to the panel to use its native context menu.

### Keyboard navigation

The panel button is focusable, but <kbd>Enter</kbd> and <kbd>Space</kbd> do not
open the drawer. Click the chevron to open it; <kbd>Esc</kbd> closes it.

### Notification banners

Opening an indicator menu from the drawer does not suppress notification
banners, because GNOME cannot infer the owning panel box once the icon has been
reparented. This is cosmetic and does not affect clicks or menus.

## Development

### Project structure

| Path | Purpose |
| --- | --- |
| `extension.js` | Extension entry point, enable/disable lifecycle, store–drawer wiring |
| `iconStore.js` | Host discovery, reparenting, ordering, persistence and reconciliation |
| `drawer.js` | Panel button, dropdown row, move list and open/close behaviour |
| `stylesheet.css` | Theme-neutral styles for the drawer and its status icon |
| `schemas/` | `hidden-icons` GSettings schema |
| `tests/` | Real-module test suites, stubs and the fuzz drill |
| `tools/` | Local checks, GNOME Shell API gate and release packaging |
| `docs/` | Architecture notes and screenshot placeholders |
| `.github/` | CI workflow, issue forms and pull-request template |

The internal design and the host contract are documented in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Read it before changing discovery,
reparenting or teardown behaviour.

### Tests

The tests load the real production modules with only their `import` specifiers
rewritten to stubs, so they exercise the shipped code. They cover the model and
host integration, the drawer's open/close contract, the extension lifecycle and a
randomised drill over thousands of operations.

```sh
./tests/run.sh
```

### All local checks

```sh
./tools/check.sh
```

This compiles the schema in strict mode, validates `metadata.json`, checks
JavaScript syntax with Node, runs ESLint (`no-undef` and `no-unused-vars`), checks
Markdown links and fences, runs every test suite and, when GNOME Shell 50 is
available, verifies the extension's API surface against the real Shell modules.

The API gate alone:

```sh
./tools/check-api.sh
```

It extracts the relevant Shell JavaScript modules from the installed
`libshell-*.so`, sets `GI_TYPELIB_PATH` and `LD_LIBRARY_PATH` for the real
typelibs, and runs `tools/gisurface.js` against `extension.js`, `iconStore.js` and
`drawer.js`. It exits with status 2 when GNOME Shell 50 is not available; that is
a skip, not a test failure.

### Packaging

```sh
./tools/package.sh
```

The script builds `dist/tray-drawer@local.shell-extension.zip` with only the
runtime files, verifies the archive and its schema, and writes
`dist/SHA256SUMS`. The ZIP deliberately excludes tests, tools, docs, caches and
generated schema binaries. To publish, attach both files to a GitHub release; the
repository itself is the source distribution.

### CI

`.github/workflows/ci.yml` runs `tools/check.sh` and `tools/package.sh` on pushes
and pull requests, then uploads the built ZIP and checksum as a workflow
artifact. The API-surface gate is skipped on runners that do not have GNOME
Shell 50.

## Limitations

- **No drag and drop.** Moving an icon is a menu action. A drag gesture would race
  the host's own press handling; see the architecture notes.
- **Keyboard opening is not wired up.** The chevron is clickable and
  <kbd>Esc</kbd> closes the drawer, but <kbd>Enter</kbd>/<kbd>Space</kbd> do not
  open it.
- **Legacy context menus only work in the panel.** This is an X11 stacking
  limitation, not a style choice.
- **No preferences window.** The only setting is `hidden-icons`.
- **Host contract dependency.** The host must keep using the upstream
  `appindicator-*` role and `button.container` contract. Both supported hosts do.
- **Identity is the host's `uniqueId`.** Two applications reporting the same id
  would collide, and a restarted legacy application may receive a new id because
  the host includes the PID.
- **Notification banners are not suppressed** for indicator menus opened from the
  drawer. Cosmetic only.
- **Only tray icons are in scope.** GNOME's indicators and panel buttons from
  other extensions are never moved.
- **X11 sessions are not separately verified.** The implementation targets GNOME
  Shell 50 and the host's public actor contract; the live verification was on
  Wayland.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. The short
version: keep changes focused, add tests for behaviour changes, run
`./tools/check.sh`, and update both the English and Persian documentation when
user-facing text changes.

## Documentation

- [INSTALL.md](INSTALL.md) — detailed installation, update and removal
- [CONTRIBUTING.md](CONTRIBUTING.md) — development and review workflow
- [CHANGELOG.md](CHANGELOG.md) — user-visible changes
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — host contract and internals
- [README.fa.md](README.fa.md) — Persian documentation
