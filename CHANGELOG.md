# Changelog

User-visible changes are recorded here. The metadata version for this release is
`2`.

## 2 — 2026-12-12

### Added

- **Location indicator in the move list.** Icons currently in the drawer now get
  GNOME Shell's standard `PopupMenu.Ornament.DOT` next to their move action.
  Icons in the panel have no ornament, so the list shows where each icon lives
  without adding another control.
- **Generic legacy XEmbed/X11 support.** Host-published `legacy:` icons are
  discovered, moved, reordered, remembered and restored by the same path as
  StatusNotifierItem icons. No application name or id is special-cased. Native
  left/middle clicks and scroll forwarding keep working.

### Fixed

- **Passive system items no longer appear in the drawer.** A newly discovered
  host icon that the host is hiding is watched instead of listed, and is adopted
  only if the host later shows it. This is a generic visibility rule, not an
  application-name special case, so no update-notifier-specific code or label
  strings exist.
- **Late icons are discovered immediately.** A new `appindicator-*` panel item
  now triggers a full reconciling scan (debounced by 50 ms), not just a layout
  re-apply. Applications that register during login or shortly after the
  extension starts no longer wait for the 10-second poll.
- **Startup registration is covered twice.** The store also rescans on the
  shell's `startup-complete`, so an item registered before the watcher
  subscription existed is still picked up.
- **Restoring icons preserves host order.** Panel positions are treated as
  stable per-box ranks assigned at discovery; restoring a hidden icon anchors it
  to its live neighbours instead of a stale absolute index. Hiding an earlier
  sibling and rescanning no longer swaps the remaining icons.
- **A restarted app comes back where the user left it.** The hidden preference
  survives icon destruction and is applied to the replacement widget when the
  host reuses the same unique id. Tray Drawer follows the host's identity.
- **Host re-registration is repaired quickly.** `tray-pos` changes and individual
  re-insertions that pull containers out of the drawer are noticed by panel-box
  child signals and put back without waiting for the poll.
- **Child indicator menus are followed live.** The drawer looks up each hidden
  icon's current `button.menu` rather than caching menus, so a host menu
  replacement does not turn clicks inside the new menu into "outside" clicks.
- **No child popup outlives the drawer.** Open indicator menus are closed when
  the drawer closes or is destroyed, and a drawer teardown returns any stray
  containers to the panel.
- **An empty drawer closes.** Losing the last tray icon closes an open drawer so
  it cannot keep a modal grab with nothing to show.
- **Legacy secondary clicks are contained.** A legacy icon keeps its primary,
  middle, scroll and keyboard behaviour, but its native override-redirect X11
  context menu cannot be stacked above the drawer. Secondary clicks are therefore
  consumed only while that icon is in the drawer; the menu remains available in
  the panel.

### Changed

- **Drawer presentation refreshed.** The icon row and the move list are
  separated by a single divider when the row has icons in it, the chevron points
  up while the drawer is open, and its accessible name follows the open/closed
  state. Move actions read `Move “<name>” to the panel` /
  `Move “<name>” to the drawer` instead of the old hide/show wording. Styling
  uses theme-neutral hover and focus states that work in both light and dark
  colour schemes, with no extra controls.
- **Strict tray scope.** Only host-published `appindicator-*` roles with a
  reparentable `button.container` are tracked, covering both StatusNotifierItem
  and legacy XEmbed icons. GNOME's own indicators, other extensions,
  notifications, quick settings, and malformed status-area entries are never
  listed or moved. SNI category is deliberately not a filter; the host's own
  visibility decision is used instead.
- **Inert reporting is accurate.** A host that is installed but has not exposed
  icons yet is reported at info level; only a genuinely missing host produces a
  warning.
- **Test suite in `tests/`.** 24 model/host tests, 22 drawer UX tests, 10
  extension lifecycle tests, and a 3000-iteration randomised drill covering mixed
  SNI and legacy identities. The GLib stub keeps the 50 ms fast path separate
  from the 10 s poll so fast-path tests cannot pass by accident. All 12 fuzz
  operations are exercised.
- **Local validation.** `tools/check.sh` runs schema, metadata, JavaScript
  syntax, ESLint, Markdown link/fence and test checks, plus the GNOME Shell 50
  API-surface gate when that Shell version is installed. `tools/package.sh`
  builds and verifies the release archive.
- **Runtime-only release archive.** The ZIP now contains only `metadata.json`,
  `extension.js`, `iconStore.js`, `drawer.js`, `stylesheet.css` and the schema
  source. Tests, tools, documentation, caches and compiled schema files are not
  shipped.
- Lifecycle guards: double enable/disable, double store start/destroy, missing
  session bus, missing host schema, and missing panel are all tolerated.
- Removed the unused drag/grip spike and its styles; the move list is the only
  way icons move.

### Compatibility

- GNOME Shell 50.1 (metadata declares Shell 50).
- `ubuntu-appindicators@ubuntu.com` and
  `appindicatorsupport@rgcjonas.gmail.com`.
- No dependency on host-private imports; both hosts are matched through the
  documented panel role and `button.container` contract.

### Known limitations

- Opening the drawer by keyboard is not supported.
- Moving icons is toggle-based; there is no drag and drop.
- Legacy XEmbed context menus are available only while the icon is in the panel;
  secondary clicks inside the drawer are intentionally suppressed because the
  native X11 menu cannot be stacked above shell UI. Primary/middle clicks and all
  other drawer features work.
- An indicator menu opened from the drawer does not suppress notification
  banners (GNOME cannot infer the owning panel box once the icon is reparented).
- Icons are identified by the host's `uniqueId`; two applications reporting the
  same id would collide. Legacy ids include the process id, so a restarted
  legacy app may receive a different id.
- X11 sessions are not separately verified.

## 0.1.0 — initial baseline

- First working release: panel chevron, drawer row, toggle list, explicit
  close/outside-click/Escape behaviour, persistence, and disable-time restore.
