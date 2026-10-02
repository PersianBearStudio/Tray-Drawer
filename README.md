# Tray Drawer

A Windows-style collapsible drawer for tray icons on GNOME Shell 50.1.

Tray Drawer does **not** implement the tray protocol. It moves the icons that an
already-running AppIndicator / StatusNotifierItem host has built, between the
visible panel and a dropdown. If no such host is present, Tray Drawer stays
inert and says so in the log.

## How the integration works

GNOME Shell 50.1 ships no tray support at all: `ui/status/tray.js` is gone, and
the only native piece left is the C-level `Shell.TrayManager`, which handles the
X11 tray. Tray icons on this machine come from a separate extension —
`ubuntu-appindicators@ubuntu.com` or `appindicatorsupport@rgcjonas.gmail.com` —
which owns `org.kde.StatusNotifierWatcher` and builds every widget itself.

Tray Drawer piggybacks on that host using three properties of the contract:

1. **Discovery.** The host registers each icon as
   `Main.panel.addToStatusArea(`appindicator-${uniqueId}`, button, 1, pos)`, so
   every host icon is a `appindicator-*` key in the shared
   `Main.panel.statusArea` registry. Icons are matched by that string, never by
   class: `instanceof` cannot cross extension module instances.

2. **The movable actor is `button.container`**, the `St.Bin` created by
   `PanelMenu.ButtonBox._init()`. `Panel._addToPanelBox()` only ever does
   `box.insert_child_at_index(container, position)`, so reparenting that Bin is
   exactly the operation the panel itself performs. No host cooperation needed.

3. **The host keeps working.** `Main.panel.statusArea[role]` still points at the
   button for as long as it lives, and `PanelMenu.Button` holds no reference to
   `Main.panel` — its menu actor lives in `Main.uiGroup`. So dbusmenu popups,
   activation, scroll and the host's own lookups keep working after the move. We
   add no handlers to the host's widgets.

## Files

| File | Role |
| --- | --- |
| `extension.js` | Entry point: enable/disable, store↔drawer wiring, teardown order |
| `iconStore.js` | Model and host integration: discovery, reparenting, restore |
| `drawer.js` | Panel button, dropdown row, toggle list, hover open/close |
| `stylesheet.css` | Compensates for GNOME's `#panel`-scoped status-icon styling |
| `schemas/` | `hidden-icons`, `open-delay`, `close-delay` |

## Settings

`org.gnome.shell.extensions.traydrawer`

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `hidden-icons` | `as` | `[]` | Tray icon ids moved into the drawer |
| `open-delay` | `i` | `250` | ms of hover before the drawer opens |
| `close-delay` | `i` | `400` | ms after the pointer leaves before it closes |

```sh
# Put every tray icon in the drawer
gsettings set org.gnome.shell.extensions.traydrawer hidden-icons \
  "['WhiteVPN', 'spotify_client']"

# Back to nothing hidden
gsettings reset org.gnome.shell.extensions.traydrawer hidden-icons
```

Icons are identified by the StatusNotifierItem `Id`, or by
`legacy:<wm_class>:<pid>` for legacy X11 tray icons.

## Install

### From a checkout

```sh
cd tray-drawer
glib-compile-schemas schemas/
mkdir -p ~/.local/share/gnome-shell/extensions/tray-drawer@local
cp -r metadata.json extension.js iconStore.js drawer.js stylesheet.css schemas \
      ~/.local/share/gnome-shell/extensions/tray-drawer@local/
```

GNOME Shell enumerates extension directories **only at startup** — there is no
directory monitor and `Alt+F2 → r` does not rescan. Log out and back in.

### As a zip

```sh
gnome-extensions pack --force \
  --extra-source="$PWD/drawer.js" \
  --extra-source="$PWD/iconStore.js" \
  "$PWD"
gnome-extensions install --force tray-drawer@local.shell-extension.zip
```

`--extra-source` is required for `drawer.js` and `iconStore.js`: `pack` only
auto-includes `metadata.json`, `extension.js`, `stylesheet.css` and
`schemas/*.xml`.

## Enable

```sh
gnome-extensions enable tray-drawer@local
gnome-extensions info tray-drawer@local     # check State
```

A tray host must be enabled too (`ubuntu-appindicators@ubuntu.com` is active on
this machine). Tray Drawer attaches by itself once icons appear, so it can be
enabled before or after the host.

### Logging

```sh
journalctl --user -f -o cat /usr/bin/gnome-shell | grep -i 'tray drawer'
```

Look for `Tray Drawer attached to N tray icon(s)`. If you instead see
`No AppIndicator host found, so Tray Drawer stays inert`, no host is registering
`appindicator-*` roles.

Routine messages are logged at `debug` level, which GJS suppresses unless
`G_MESSAGES_DEBUG=all` is set on the shell's environment. Only genuine problems
are logged at `warn`. If you need the debug lines, export that variable before
logging in.

## Using it

Hover the `⌄` button in the panel to open the drawer (click also works).
Inside the menu:

- **Icon row** — the hidden icons. Their click, middle-click, scroll and right
  click behave exactly as they did in the panel.
- **Toggle list** — `Hide "<name>" in the drawer` / `Show "<name>" in the panel`
  moves an icon in either direction.

## Behaviour notes

- **Host `tray-pos` changes.** Changing it makes the host re-insert its icons at
  index 1, pulling them out of the drawer. Tray Drawer re-applies its state on an
  idle callback so it runs after the host's per-icon handlers. Tray Drawer only
  ever *reads* that setting.
- **Icon lifetime.** When an app quits, its record is dropped and its container
  leaves the drawer, but the hidden preference is kept — so a restarted app comes
  back hidden, like a Windows taskbar.
- **Disable.** Every reparented container is returned to the panel box it came
  from before the drawer is destroyed. Preferences survive, so re-enabling
  restores the drawer. This ordering matters: destroying the menu while icons
  are still inside it would destroy the host's widgets.

## Known limitations

Understood and accepted for now; none are being chased.

- **Non-indicator entries appear in the toggle list.** The list is built from
  every tracked `appindicator-*` role, including ones whose widget has no icon
  worth moving. The store does not yet filter by SNI `Category`, or by whether
  the host reported a usable icon.
- **Moving icons means clicking a toggle.** There is no drag and drop.
- **Clipboard Indicator is not detected.** It does not register as an
  `appindicator-*` role, so the store never sees it.
- **Opening a hidden icon's menu no longer suppresses notification banners.**
  GNOME's `Panel._onMenuSet()` derives `boxAlignment` from which panel box holds
  the indicator; outside those boxes it cannot tell, so `bannerBlocked` is never
  set. Cosmetic only.
- **Icons that self-hide via `status == PASSIVE` keep doing so.** That is the
  host's behaviour and we deliberately do not override it.
- **Identified by `Id`,** so two apps reporting the same `Id` would collide.
- Depends on the host extension using the upstream role naming and
  `button.container`. Both forks on this machine do.
- Not started: preferences window, settings UI for the delays.

## Design notes

Three details worth knowing before changing anything here.

**The drawer is not in `Main.panel.menuManager`.** That manager treats all panel
menus as siblings and closes whichever was active when another opens
(`PopupMenuManager._onMenuOpenState`, `js/ui/popupMenu.js`). An indicator's menu
is therefore a continuation of the drawer rather than a competitor: it opens over
the drawer and leaves it open. We hold our own grab with
`Main.pushModal`/`popModal` and reimplement the click-outside and Escape handling
that opting out cost us. The trade-off: an unrelated panel menu opening no longer
closes the drawer, and `_onHoverChanged` covers that by closing on pointer-leave.

**Panel slots are captured on scan, never during a layout pass.** Moving icons
out of a box shifts the remaining ones down, so capturing mid-pass would record
transient positions as homes and scramble the restore order. Capture happens in
`scan()` and after a host `tray-pos` change.

**Teardown order in `disable()` is load-bearing.** `store.restoreAll()` runs
before `drawer.destroy()`, because destroying the menu while icons are still
inside it destroys the host's widgets. `restoreAll()` deliberately emits no
`changed` signal, or a `refresh()` would re-home icons into a row being torn
down.

## Development

```sh
glib-compile-schemas --strict --dry-run schemas/

for f in extension.js iconStore.js drawer.js; do
  cp "$f" "/tmp/${f%.js}.mjs" && node --check "/tmp/${f%.js}.mjs"
done

eslint extension.js iconStore.js drawer.js
```

