# Architecture

**English** · [فارسی](ARCHITECTURE.fa.md)

This document describes how Tray Drawer attaches to a tray host, why it moves
actors instead of recreating icons, and which invariants future changes must
preserve. It is the longer companion to the development section in
[README.md](../README.md).

## Scope

GNOME Shell 50.1 ships no tray UI: `ui/status/tray.js` is gone. The only native
piece left is the C-level `Shell.TrayManager` for legacy X11 tray icons. Tray
icons under GNOME 50 come from a separate extension:

- `ubuntu-appindicators@ubuntu.com`, or
- `appindicatorsupport@rgcjonas.gmail.com`.

That host owns `org.kde.StatusNotifierWatcher` for StatusNotifierItem (SNI)
icons, uses `Shell.TrayManager` for legacy XEmbed icons, and builds every panel
widget itself.

Tray Drawer does not speak the SNI protocol, own a bus name, or create tray
icons. It operates only on host-published `appindicator-*` status-area roles that
have a real `button.container`. That namespace contains both SNI and legacy
XEmbed icons. Everything else in the panel is out of scope.

## Host contract

The integration relies on three public properties of the panel/host contract:

1. **Discovery.** The host registers each icon through
   `Main.panel.addToStatusArea('appindicator-<uniqueId>', button, 1, pos)`.
   Every host icon is therefore an `appindicator-*` key in the shared
   `Main.panel.statusArea` registry. Icons are matched by that role string, never
   by `instanceof`, because classes cannot cross extension module instances.

2. **The movable actor is `button.container`.** That `St.Bin` is created by
   `PanelMenu.ButtonBox._init()`. `Panel._addToPanelBox()` only performs
   `box.insert_child_at_index(container, position)`, so reparenting the Bin is
   exactly the operation the panel itself performs. No host cooperation is
   needed.

3. **The host keeps working after the move.** `Main.panel.statusArea[role]`
   still points at the button for as long as it lives. `PanelMenu.Button` holds
   no reference to `Main.panel`; its menu actor lives in `Main.uiGroup`.
   dbusmenu popups, activation, scroll and the host's own lookups therefore keep
   working. Tray Drawer adds no handlers to the host's icon widgets.

The mutable shell contract is checked by `tools/gisurface.js`: it verifies that
the `PanelMenu`, `PopupMenu`, `BoxPointer` and related members used by the
extension exist in the installed GNOME Shell 50 module set. A stub can invent a
method; this gate cannot.

## Data model

`IconStore` keeps one record per host icon:

| Field | Meaning |
| --- | --- |
| `id` | Host `uniqueId` with the role prefix removed |
| `role` | Full `appindicator-*` status-area key |
| `button` | Host `PanelMenu.Button` |
| `container` | Reparentable `button.container` |
| `box` | Panel box the icon came from |
| `index` | Stable rank within that box, not a live child index |
| `order` | Discovery order, used by the drawer row and move list |
| `hidden` | Whether the icon belongs in the drawer right now |
| `legacy` | Whether the id starts with `legacy:` |
| `destroyId` | Handler id for the host button's `destroy` signal |

`hidden-icons` is the source of truth for the arrangement. The in-memory set is
initialized from GSettings and updated when the setting changes from any source.
An icon's `uniqueId` is the SNI `Id`, or `legacy:<wm_class>:<pid>` for an XEmbed
icon. Entries for applications that are not running are ignored harmlessly.

`labelFor()` uses the button's accessible name and falls back to the id. No
application-name table exists.

## Discovery and visibility

`scan()` walks `Main.panel.statusArea` and considers only roles with the
`appindicator-` prefix. A candidate must also look like a host button: it needs a
truthy `container`, a `connect()` method, and `container.get_parent()`.

A newly discovered button that the host is hiding is **not** added to the model.
Instead, the store watches `notify::visible` until the host shows it. This single
rule keeps passive system indicators out of the drawer without naming
update-notifier or guessing at SNI categories, while still adopting an
application whose SNI properties are loading. An icon that is already tracked is
not dropped merely because the host blinks it invisible; that would make a drawer
entry vanish while an application reloads its properties.

Discovery is driven by:

- the initial `scan()` in `start()`;
- the `StatusNotifierItemRegistered` / `StatusNotifierItemUnregistered` D-Bus
  signals from the watcher;
- `child-added` / `child-removed` on the panel boxes, debounced by 50 ms;
- `startup-complete`, because an item can register before the watcher
  subscription exists;
- a 10-second poll as the backstop.

## Layout and reconciliation

The actor tree is shared, so the store reconciles rather than assumes:

- `scan()` always checks where every tracked container actually is. If the model
  says an icon belongs in the drawer and the container is in a panel box, it is
  moved back; if it belongs in the panel and is in the drawer, it is moved home.
  This is the backstop that makes a wrong-looking icon heal without restarting
  the application.
- The panel-box child signals catch the host's own re-insertion within 50 ms.
  They trigger a full `scan()`, not just a layout pass, because a child we have
  never seen is exactly the login case.
- `tray-pos` changes are read-only for us. The host reacts by re-running
  `addIconToStatusArea()`; the store captures the new host order, then re-applies
  the drawer layout on an idle callback.
- `_moveTo()` returns early when a container is already at the requested parent
  and index, so re-applying is idempotent and cannot loop with the host.

Ranks are assigned when an icon is discovered, not during a layout pass. Moving
icons out of a box shifts the remaining children down, so capturing live indices
mid-pass would record transient positions as homes. A new icon gets a stable rank
in its box by shifting later siblings down, like an array insert. Ordinary
rescans never renumber anybody. Ranks are recaptured only when the host itself
reorders its icons after a `tray-pos` change.

Homing an icon in the panel means showing it. `Panel._addToPanelBox()` calls
`container.show()` while inserting, and so does the store. Without that, a
container something else had hidden would sit in the panel mapped, clickable and
invisible. For the same reason, if no panel box is available for an icon that
should be visible, the store detaches it from the drawer rather than leaving it
inside a closed popup.

## Drawer UI

The panel button is a `PanelMenu.Button` with a symbolic `pan-down-symbolic`
chevron. It points up while the menu is open. The accessible name follows the
state ("Open tray drawer" / "Close tray drawer").

The menu has two jobs:

- a horizontal `PopupMenuSection` whose box is the icon row, containing the
  reparented host containers in panel order;
- a second section with one `PopupMenuItem` per tracked icon, used to move it
  between the drawer and the panel.

A tracked icon gets a `PopupMenu.Ornament.DOT` in the move list only while it is
in the drawer. Panel entries have no ornament. This is the drawer's location
indicator; it does not add a second click target.

The drawer is deliberately **not** registered in `Main.panel.menuManager`. That
manager treats all panel menus as siblings and closes the previous one when
another opens. An indicator's own menu is a continuation of the drawer, not a
competitor, so it must open above the drawer and leave it open. The drawer holds
its own grab with `Main.pushModal` / `Main.popModal` and reimplements the
click-outside and Escape handling that opting out cost it, using the same
`captured-event` pattern as `PopupMenuManager`.

Consequences:

- The drawer is open only while the user asked it to be. It does not close on
  pointer leave.
- A press on the panel chevron closes the drawer, even if `PanelMenu.Button`'s
  click gesture also toggles it during the same press. A short-lived flag makes
  the close win; it is cleared on the next idle so it cannot swallow a later
  open.
- A press outside the drawer closes it and then continues to the real target.
- Escape closes it.
- Open indicator menus are closed when the drawer closes or is destroyed, using
  the public `menu.close()`.
- Child menus are looked up live from `record.button.menu`; they are not cached,
  because a host can replace a menu when the application changes its dbusmenu
  object.

## Legacy XEmbed clicks

Legacy icons have no shell menu. Their host handler forwards every release to
the application's X11 window. A secondary click can therefore open an
override-redirect X11 menu that is stacked below all shell actors. The drawer's
own `captured-event` handler recognizes a secondary press/release whose target is
inside a hidden legacy container and consumes it before the host sees it. The
rule keys only on the host's `legacy:` id prefix.

Primary, middle, scroll and keyboard events are untouched in the drawer. The same
icon in the panel is outside this handler, so its native context menu works
normally there. This is a policy about what can be displayed above the popup, not
a stacking hack: no z-index is changed and no native menu is recreated.

## Lifecycle and teardown

`enable()` is idempotent: a second call returns if a store already exists.
`disable()` tolerates a double call and a failed enable.

The teardown order is load-bearing:

1. `store.restoreAll()` returns every reparented container to its panel box and
   clears the in-memory hidden flags while keeping the preference.
2. `drawer.destroy()` tears down the menu, its grab, its timers and its handlers.
3. `store.destroy()` disconnects D-Bus subscriptions, panel-box signals,
   visibility watches, settings handlers and per-icon `destroy` handlers.

Restoring first matters: destroying the menu while host widgets are still inside
it would destroy the host's widgets. `restoreAll()` deliberately emits no
`changed` signal, or a refresh would re-home icons into a row being torn down.

No handler is connected to a host menu or icon button by the drawer, so there is
nothing to leak when an icon disappears. The store does connect to host buttons
for two narrow purposes: `destroy` on tracked icons, and `notify::visible` on
newly discovered hidden buttons. `IconStore.destroy()` releases all of them.

## Drag and drop

There is no drag and drop, and no UI element suggesting otherwise. A drag that
starts on an icon necessarily races the host's own press handling: Clutter
gestures propagate from the event target up the actor tree, so a gesture on an
icon sees the same press the host sees. For most indicators the host schedules a
double-click timer and toggles the menu when it fires; cancelling it requires a
host-private field. For passive-capable indicators the host toggles the menu
synchronously inside its press handler, with no timer to intercept.

A disjoint drag grip was prototyped and worked as a gesture, but with no drop
handling behind it it was a strip that looked draggable and did nothing. It was
removed rather than shipped. The move list remains the supported way to move an
icon in both directions.

## Tests and packaging

`tests/build.py` copies the three production modules into `tests/build/` and
rewrites only their import specifiers to stubs. The suites then load the real
code. `tests/run.sh` runs the model/host suite, the drawer suite, the extension
lifecycle suite and the randomised fuzz drill.

`tools/check.sh` adds schema validation, metadata validation, Node syntax
checking, ESLint (`no-undef`, `no-unused-vars`), Markdown link/fence checks and,
when GNOME Shell 50 is installed, the API-surface gate.

`tools/package.sh` builds a runtime-only ZIP. The manifest is explicit:
`metadata.json`, `extension.js`, `iconStore.js`, `drawer.js`, `stylesheet.css`
and the schema XML. Tests, tools, docs, caches and compiled schema binaries are
never packaged. The script verifies archive integrity, the exact file list and
the schema before writing `SHA256SUMS`.
