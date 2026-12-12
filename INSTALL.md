# Installing Tray Drawer

**English** · [فارسی](INSTALL.fa.md)

Tray Drawer is a GNOME Shell 50 extension. It does **not** implement the tray
protocol: it needs an existing AppIndicator / StatusNotifierItem host that
publishes `appindicator-*` panel items. The supported hosts also handle legacy
XEmbed/X11 tray icons through `Shell.TrayManager`, and Tray Drawer tracks those
through the same contract.

For a feature overview and usage, see [README.md](README.md).

## Requirements

- GNOME Shell **50.x** (verified against 50.1).
- One supported tray host, installed and enabled:
  - `ubuntu-appindicators@ubuntu.com` (Ubuntu's default), or
  - `appindicatorsupport@rgcjonas.gmail.com`.
- `gnome-extensions` and `glib-compile-schemas` (part of a normal GNOME desktop
  installation).
- `sha256sum` if you want to verify the release archive.

Check what is enabled:

```sh
gnome-extensions list --enabled | grep -E 'appindicator|tray-drawer'
```

## Install from the release ZIP

Put `tray-drawer@local.shell-extension.zip` and `SHA256SUMS` in the same
directory, then verify the archive:

```sh
sha256sum -c SHA256SUMS
```

The expected line is:

```text
tray-drawer@local.shell-extension.zip: OK
```

Install it:

```sh
gnome-extensions install --force tray-drawer@local.shell-extension.zip
```

`gnome-extensions install` normally compiles the GSettings schema into the
installed directory. To make that step explicit and to recover from an installer
that did not do it:

```sh
glib-compile-schemas \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/schemas"
```

Now **log out and log back in**. GNOME Shell enumerates extension directories
only at startup, and GNOME 50 caches extension ES modules for the whole session.
Disabling and re-enabling is not enough after a first install or an update.

After logging back in, enable the extension and check its state:

```sh
gnome-extensions enable tray-drawer@local
gnome-extensions info tray-drawer@local
```

`Enabled: Yes` and `State: ENABLED` (or `ACTIVE`) are what you want. The chevron
appears in the panel only after the host publishes at least one tray icon.
Applications that register later are picked up automatically.

## Install from a checkout

From the repository root:

```sh
install -d "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local"
cp metadata.json extension.js iconStore.js drawer.js stylesheet.css \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/"
cp -r schemas \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/"
glib-compile-schemas \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/schemas"
```

Log out and back in, then:

```sh
gnome-extensions enable tray-drawer@local
gnome-extensions info tray-drawer@local
```

The checkout method copies only runtime files. Tests, tools and documentation
stay in the repository.

## Updating

Install the new ZIP over the old one:

```sh
gnome-extensions install --force tray-drawer@local.shell-extension.zip
glib-compile-schemas \
  "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local/schemas"
```

Log out and back in. Without the logout, the shell keeps running the old module
even though the files on disk changed.

Your `hidden-icons` preference is kept across updates and across disable/enable
cycles. A restarted application returns to the same place when the host reuses
the same `uniqueId`.

## Uninstalling

Disable first so the extension returns every moved icon to the panel, then
uninstall:

```sh
gnome-extensions disable tray-drawer@local
gnome-extensions uninstall tray-drawer@local
```

To forget the stored arrangement as well:

```sh
gsettings reset-recursively org.gnome.shell.extensions.traydrawer
```

If the CLI cannot uninstall in your session, remove the installed directory after
disabling the extension:

```sh
rm -rf "$HOME/.local/share/gnome-shell/extensions/tray-drawer@local"
```

Log out and back in if the panel button is still visible after removal; the
running session may still have the old module loaded.

## Troubleshooting

### No chevron in the panel

Tray Drawer stays inert until the host exposes at least one tray icon. Check the
host and read the journal:

```sh
gnome-extensions list --enabled | grep -E 'appindicator|tray-drawer'
journalctl --user -b -o cat /usr/bin/gnome-shell | grep -i 'tray drawer'
```

- `Tray Drawer attached to N tray icon(s)` — working.
- `AppIndicator host found, but it has not exposed any tray icons yet` — the host
  is installed and enabled, but no application has registered a tray item. Start
  or restart a tray application.
- `No AppIndicator host found, so Tray Drawer stays inert` — no supported host
  was found during the first 15 seconds. Install and enable a host, then restart
  the session.

### The extension is not listed after installation

GNOME Shell scans extension directories at startup. Log out and back in before
running `gnome-extensions info tray-drawer@local`. `Alt+F2` → `r` does not rescan
extension directories.

### Changes do not take effect after reinstalling

GNOME 50 caches extension modules per session. A full logout/login is required;
disabling and re-enabling the extension does not reload the module.

### The drawer lists something unexpected, or misses an application

Every host icon published under an `appindicator-*` role **with a real
`button.container`** is tracked. That includes StatusNotifierItem items and legacy
XEmbed/X11 icons. GNOME's own indicators, notifications, quick settings, the
clock, and other extensions' buttons are deliberately outside scope. Applications
that do not register with either part of the host will not appear.

An item the host is hiding is not listed until the host shows it. That is how
passive system indicators stay out of the drawer.

### Right-click does nothing on a legacy icon inside the drawer

Legacy XEmbed icons keep their normal left/middle click and scroll behaviour, but
their context menu is a native override-redirect X11 window. It cannot be drawn
above GNOME shell UI, so secondary clicks on one are consumed while it is in the
drawer. Move the icon back to the panel to use its context menu. The restriction
is based on the host's `legacy:` id prefix; StatusNotifierItem right-click menus
are unaffected.

### An icon appears in the panel after an update even though it was in the drawer

Log out and back in: the old module may still be running, or the host
re-registered the icon and the next 10-second reconciliation has not run yet.

### Keyboard navigation

The panel button is focusable, but <kbd>Enter</kbd>/<kbd>Space</kbd> do not open
the drawer. Clicking the chevron and <kbd>Esc</kbd> to close are the supported
interactions.

### Notification banners

An indicator menu opened from the drawer does not suppress notification banners.
GNOME cannot infer the owning panel box once the icon has been reparented. This
is cosmetic.

## Packaging notes

The UUID `tray-drawer@local` is intentionally a local/manual-install id. This
release is distributed through GitHub, not extensions.gnome.org; publishing there
would require a globally unique UUID and a matching settings schema id.

The release ZIP is built from this repository with:

```sh
./tools/package.sh
```

It contains only runtime files and the schema source; the tests, tools, docs,
caches and compiled schema are not shipped. The script verifies the archive,
checks its file list and writes `SHA256SUMS`.
