/* Tray Drawer - iconStore.js
 *
 * Integration layer with the tray *host* extension that already owns the
 * AppIndicator/StatusNotifierItem icons (e.g. ubuntu-appindicators@ubuntu.com
 * or appindicatorsupport@rgcjonas.gmail.com).
 *
 * Tray Drawer does not implement the tray protocol and never speaks the SNI
 * protocol itself. The host does that, and it is the only party allowed to own
 * the org.kde.StatusNotifierWatcher bus name. All we do is move the icons the
 * host has already built.
 *
 * Verified contract against GNOME Shell 50.1 (js/ui/panel.js,
 * js/ui/panelMenu.js) and the AppIndicator host (indicatorStatusIcon.js):
 *
 *   1. The host registers each icon with
 *        Main.panel.addToStatusArea(`appindicator-${uniqueId}`, button, 1, pos)
 *      so every host icon is reachable as a `appindicator-*` key of the shared
 *      Main.panel.statusArea registry.
 *
 *   2. The actor that actually sits in the panel is `button.container`, an
 *      St.Bin created by PanelMenu.ButtonBox._init(). Panel._addToPanelBox()
 *      only ever does `box.insert_child_at_index(container, position)`, so
 *      moving that Bin between boxes is exactly the operation the panel itself
 *      performs. Reparenting it needs no cooperation from the host.
 *
 *   3. Main.panel.statusArea[role] keeps pointing at the button for as long as
 *      the button lives (it is only cleared by the button's own `destroy`).
 *      The host's lookups, its dbusmenu wiring and its popup menus therefore
 *      keep working after we move the icon. PanelMenu.Button itself holds no
 *      reference to Main.panel - its menu actor lives in Main.uiGroup.
 *
 * Consequences we deliberately rely on:
 *   - `instanceof` cannot cross extension module instances, so icons are
 *     identified by their role string, never by their class.
 *   - We must not touch the button, its menu, or the host's GSettings.
 *
 * Scope. The only thing we operate on is an icon the host published under an
 * `appindicator-*` role with a real `container`. That namespace contains both
 * StatusNotifierItem icons and XEmbed/X11 legacy tray icons, and the host gives
 * both the same movable `container`. Everything else in the panel - GNOME's own
 * indicators, other extensions' buttons - is none of our business and is never
 * presented to the user. See _isSupportedIcon().
 *
 * The host also moves icons behind our back. Panel._addToPanelBox() pulls the
 * container out of whatever parent it has and re-inserts it at index 1, and it
 * does that on every tray-pos change and every re-registration of the same
 * indicator. So the actor tree is not ours alone to maintain: see reconcile()
 * and the panel-box child signals.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

/** Prefix the AppIndicator host uses for every Main.panel.statusArea role. */
export const ROLE_PREFIX = 'appindicator-';

/** GSettings schema id shared by every AppIndicator host fork. */
export const HOST_SCHEMA_ID = 'org.gnome.shell.extensions.appindicator';

export const HIDDEN_KEY = 'hidden-icons';

/**
 * Prefix the host uses for XEmbed/X11 legacy tray icons.
 *
 * They are not StatusNotifierItems: the host forwards their clicks to the
 * original X11 window, and any menu belongs to the application, not to the
 * shell. That menu is a client override-redirect window, so it cannot be
 * stacked above shell surfaces. The icon itself is still a normal host panel
 * entry with a reparentable `button.container`, and Tray Drawer moves it like
 * any other. The drawer suppresses secondary clicks only while a legacy icon is
 * inside the drawer, where its native menu would open underneath the popup; the
 * panel and all non-secondary clicks keep the host's native behaviour.
 */
export const LEGACY_PREFIX = 'legacy:';

const WATCHER_BUS_NAME = 'org.kde.StatusNotifierWatcher';
const WATCHER_INTERFACE = 'org.kde.StatusNotifierWatcher';
const WATCHER_PATH = '/StatusNotifierWatcher';

const DBUS_INTERFACE = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';
const NAME_OWNER_CHANGED = 'NameOwnerChanged';

/**
 * Reconciliation poll. This is the *backstop*, not the primary mechanism: the
 * panel-box child signals below react within a frame, and the D-Bus watcher
 * signals react immediately. This exists so that anything the events miss is
 * still repaired, and so an icon that appears during login converges even if
 * its registration happened before we were listening.
 */
const RESCAN_SECONDS = 10;

/**
 * Debounce for the panel-box child signals.
 *
 * The host re-inserts every icon in a burst when it re-registers them all, and
 * our own reparenting fires the same signals, so reacting per-event would
 * thrash. One idle after the burst sees the settled state.
 */
const RECONCILE_DELAY_MS = 50;

/**
 * One tracked tray icon.
 *
 * @typedef {object} IconRecord
 * @property {string} id        Stable identity: uniqueId, taken from the role.
 * @property {string} role      The Main.panel.statusArea key.
 * @property {object} button    The host's PanelMenu.Button. Never modified.
 * @property {object} container The St.Bin we reparent.
 * @property {?object} box      Panel box the container was last seen in.
 * @property {number} index     Child index inside that box.
 * @property {number} order     Discovery order, used to keep the drawer stable.
 * @property {boolean} hidden   Whether the icon belongs in the drawer.
 * @property {boolean} legacy   Whether this is an XEmbed/X11 legacy icon.
 * @property {number} destroyId Handler id for the button's `destroy` signal.
 */

export class IconStore extends Signals.EventEmitter {
    constructor(settings, logger) {
        super();

        this._settings = settings;
        this._logger = logger;

        /** @type {Map<string, IconRecord>} */
        this._records = new Map();
        this._hidden = new Set(settings.get_strv(HIDDEN_KEY));
        this._drawerRow = null;
        this._nextOrder = 0;
        this._signature = '';

        this._dbusSubscriptions = [];
        this._rescanId = 0;
        this._hostSettingsId = 0;
        this._settingsId = 0;
        this._relayoutIdleId = 0;
        this._reconcileId = 0;
        this._boxSignals = [];

        /**
         * Host buttons that are currently invisible, mapped to the handler
         * watching for them to be shown. The host hides passive SNI items and
         * items whose properties have not loaded; only the latter should ever
         * join the drawer, and only once they become visible.
         *
         * @type {Map<object, number>}
         */
        this._visibilityWatches = new Map();

        /** Lifecycle guards. The shell should not call these twice, but a
         *  double enable/disable must never double-subscribe or throw. */
        this._started = false;
        this._destroyed = false;

        /** Whether the host's own GSettings schema is installed. */
        this._hostSchemaFound = false;
    }

    /* ------------------------------------------------------------------ */
    /* Introspection                                                       */
    /* ------------------------------------------------------------------ */

    /** Number of host icons currently known. */
    get size() {
        return this._records.size;
    }

    /** How many of the known icons are homed in the drawer. */
    get hiddenCount() {
        let count = 0;
        for (const record of this._records.values()) {
            if (record.hidden)
                count++;
        }
        return count;
    }

    /** All known icons, in stable discovery order. */
    get orderedRecords() {
        return [...this._records.values()].sort((a, b) => a.order - b.order);
    }

    /** Human readable name for a record, falling back to its identifier. */
    labelFor(record) {
        try {
            const name = record.button.get_accessible_name?.() ?? '';
            if (name)
                return name;
        } catch {
            // The host destroyed the button between our scan and this read. The
            // record is about to be discarded; an id is still a usable label.
        }
        return record.id;
    }

    /** True when an AppIndicator host's schema is installed. */
    get hostKnown() {
        return this._hostSchemaFound;
    }

    /* ------------------------------------------------------------------ */
    /* Lifecycle                                                           */
    /* ------------------------------------------------------------------ */

    /**
     * Attach to the running host. Safe to call before the host has registered
     * anything: we simply find nothing and keep listening.
     */
    start() {
        if (this._started || this._destroyed)
            return;

        this._started = true;
        this._subscribeHostSignals();
        this._subscribeHostSettings();
        this._subscribeOwnSettings();
        this._subscribePanelBoxes();
        this._rescanId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, RESCAN_SECONDS, () => {
                this.scan();
                return GLib.SOURCE_CONTINUE;
            });
        this.scan();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._started = false;

        this._unsubscribeHostSignals();
        this._unsubscribePanelBoxes();
        this._clearVisibilityWatches();

        if (this._reconcileId) {
            GLib.source_remove(this._reconcileId);
            this._reconcileId = 0;
        }

        if (this._settingsId) {
            this._settings.disconnect(this._settingsId);
            this._settingsId = 0;
        }

        // Let go of the per-icon destroy handlers we installed on the host's
        // buttons. Each one is a closure over `this`, so a handler left behind
        // keeps this object alive and keeps it firing after disable(), when the
        // drawer and the row it points at are long gone.
        for (const record of this._records.values()) {
            try {
                if (record.destroyId && record.button) {
                    record.button.disconnect(record.destroyId);
                    record.destroyId = 0;
                }
            } catch {
                // The host already disposed the button; the handler went with it.
            }
        }
        this._records.clear();
        this._drawerRow = null;

        if (this._relayoutIdleId) {
            GLib.source_remove(this._relayoutIdleId);
            this._relayoutIdleId = 0;
        }
        if (this._rescanId) {
            GLib.source_remove(this._rescanId);
            this._rescanId = 0;
        }
        if (this._hostSettingsId) {
            this._hostSettings.disconnect(this._hostSettingsId);
            this._hostSettingsId = 0;
            this._hostSettings = null;
        }
        this.emit('destroy');
    }

    /**
     * Put every reparented container back into the panel box it came from.
     *
     * The persisted hidden set is deliberately *kept*, so re-enabling the
     * extension brings the icons back into the drawer where the user left
     * them. Only the in-memory `hidden` flags are cleared, which is what makes
     * _applyLayout() send everything home.
     *
     * Must run before the drawer is torn down: destroying the drawer would
     * destroy any container still parented inside it.
     */
    restoreAll() {
        if (this.hiddenCount > 0)
            this._logger.info(`Restoring ${this.hiddenCount} icon(s) to the panel`);

        for (const record of this._records.values())
            record.hidden = false;

        // Detach from the drawer row without destroying it, so that whatever is
        // still in there is not collateral damage of the layout pass below.
        if (this._drawerRow) {
            for (const child of this._drawerRow.get_children())
                this._drawerRow.remove_child(child);
        }

        this._applyLayout();
        this._signature = this._currentSignature();

        // Deliberately no 'changed' emission: this runs from disable(), and the
        // drawer's refresh() would re-home icons into a row we are about to
        // destroy.
    }

    /* ------------------------------------------------------------------ */
    /* Drawer wiring                                                       */
    /* ------------------------------------------------------------------ */

    /**
     * Declare the actor that hidden containers are reparented into. Passing
     * null detaches the drawer without destroying the icons.
     */
    setDrawerRow(row) {
        this._drawerRow = row;
    }

    /**
     * Re-home every container to match the current hidden set.
     *
     * Emits nothing: this is what the drawer calls after pointing us at its row,
     * and emitting would loop back into the drawer's own refresh().
     */
    relayout() {
        this._applyLayout();
    }

    /* ------------------------------------------------------------------ */
    /* Model changes                                                       */
    /* ------------------------------------------------------------------ */

    /** Move one icon in or out of the drawer. Returns true if state changed. */
    setHidden(id, hidden) {
        hidden = !!hidden;
        if (this._hidden.has(id) === hidden)
            return false;

        if (hidden)
            this._hidden.add(id);
        else
            this._hidden.delete(id);
        this._settings.set_strv(HIDDEN_KEY, [...this._hidden]);

        const record = this._records.get(id);
        if (record)
            record.hidden = hidden;

        this._applyLayout();
        this.emit('changed');
        return true;
    }

    /**
     * Re-read Main.panel.statusArea and reconcile it with our model.
     *
     * Returns the number of host icons currently known. This is a *reconciler*,
     * not a discovery pass: it always checks that every tracked container is
     * where the model says it should be, and puts it back if it is not, whether
     * or not the set of known icons changed. The host re-inserts icons on its
     * own schedule (tray-pos changes, re-registration of the same indicator,
     * host enable/disable), and an icon quietly put back in the panel would
     * otherwise sit in the wrong place until the next user action - or, at
     * login, until the user restarted the application.
     */
    scan() {
        if (this._destroyed)
            return 0;

        const statusArea = Main.panel?.statusArea;
        if (!statusArea) {
            this._logger.warn('Main.panel.statusArea is unavailable; staying inert');
            return 0;
        }

        const boxes = this._panelBoxes();
        const seen = new Set();
        const invisibleCandidates = new Set();

        for (const role of Object.keys(statusArea)) {
            const id = role.startsWith(ROLE_PREFIX)
                ? role.slice(ROLE_PREFIX.length) : null;
            if (id === null)
                continue;

            const button = statusArea[role];

            if (!this._isSupportedIcon(id, button))
                continue;

            const existing = this._records.get(id);
            const visible = button.visible !== false;

            // The host hides passive SNI items and items whose properties have
            // not loaded yet. An item that is already tracked stays tracked
            // (visibility can flap while the app runs), but a brand-new
            // invisible item is only remembered so it can be adopted if the
            // host later shows it. This is what keeps update-notifier's passive
            // system items out of the drawer without naming them.
            if (!existing && !visible) {
                invisibleCandidates.add(button);
                this._watchVisibility(button);
                continue;
            }

            this._unwatchVisibility(button);

            const container = button.container;
            seen.add(id);

            if (existing?.button === button) {
                // Stay in sync with the persisted set. restoreAll() clears the
                // in-memory flags while keeping preferences, so without this the
                // icon would never find its way back to the drawer.
                existing.hidden = this._hidden.has(id);
                continue;
            }

            let record;
            if (existing) {
                // Same uniqueId, new widget (the app restarted, or the host
                // rebuilt the item). Keep its rank and discovery order so the
                // icon does not jump merely because it re-registered; only the
                // widget references change.
                this._discard(existing);
                record = existing;
                this._records.set(id, record);
            } else {
                // A genuinely new icon. Its live box position is how the host
                // placed it; turn that into a stable rank by shifting the ranks
                // of later siblings, exactly like an array insert.
                record = {
                    id,
                    role,
                    button,
                    container,
                    box: null,
                    index: 0,
                    order: this._nextOrder++,
                    hidden: this._hidden.has(id),
                    legacy: id.startsWith(LEGACY_PREFIX),
                    destroyId: 0,
                };
                this._records.set(id, record);
            }

            record.button = button;
            record.container = container;
            record.role = role;
            record.hidden = this._hidden.has(id);
            record.legacy = id.startsWith(LEGACY_PREFIX);

            if (!record.box) {
                const parent = container.get_parent();
                const box = boxes.find(candidate => candidate === parent) ?? null;
                if (box) {
                    record.box = box;
                    record.index = box.get_children().indexOf(container);
                    this._shiftRanksFrom(box, record.index, record);
                }
            }

            record.destroyId = button.connect('destroy',
                () => this._onIconDestroyed(id, button));
        }

        for (const button of [...this._visibilityWatches.keys()]) {
            if (!invisibleCandidates.has(button))
                this._unwatchVisibility(button);
        }

        for (const [id, record] of [...this._records]) {
            if (!seen.has(id))
                this._discard(record);
        }

        // Ranks are assigned once, when an icon is discovered or the host
        // explicitly reorders (onHostLayoutChanged). Deliberately no
        // _captureSlots() here: every scan caused by our own layout pass would
        // otherwise renumber the icons we left in the box, and a hidden icon's
        // frozen rank would then collide with theirs.

        const signature = this._currentSignature();
        const modelChanged = signature !== this._signature;
        this._signature = signature;

        if (modelChanged) {
            this._logger.debug(`Tracking ${this._records.size} host icon(s)`);
            this._applyLayout();
            this.emit('changed');
            return this._records.size;
        }

        // The set of icons and their hidden flags are unchanged, but the host
        // may still have moved something since we last looked - it does so on
        // tray-pos changes, on re-registration, and on host enable/disable.
        // Repair quietly: nothing the user asked for changed, so nothing needs
        // telling the drawer about.
        this.reconcile();

        return this._records.size;
    }

    /**
     * Is this something we can actually operate on?
     *
     * The scope boundary, stated once so it cannot drift. We operate an icon
     * only if the host published it under an `appindicator-*` role *and* it has
     * a real container for us to reparent. Anything else in the status area -
     * GNOME's own indicators, other extensions' buttons, roles a future host
     * might invent - is not listed in the drawer's toggle section and not moved,
     * rather than being offered as an action that does nothing.
     *
     * Visibility is handled separately in scan(): an already tracked icon is
     * not dropped merely because the host temporarily hides it, but a new
     * invisible item is watched and only adopted once the host shows it. This
     * is deliberate. Passive status items (such as update-notifier's system
     * indicators) are hidden by the host and must not become drawer entries,
     * while an application whose properties are still loading is adopted as
     * soon as it is ready.
     *
     * The host publishes both StatusNotifierItem icons and XEmbed/X11 legacy
     * icons within this same role namespace. They are tracked identically here;
     * the only difference is the click policy inside the drawer, which the
     * drawer applies to records whose id carries LEGACY_PREFIX.
     *
     * @param {string} id UniqueId, with the role prefix already stripped.
     * @param {?object} button Whatever Main.panel.statusArea holds for the role.
     * @returns {boolean} whether Tray Drawer supports this entry.
     */
    _isSupportedIcon(id, button) {
        // An empty id would collide with every other malformed role.
        if (id.length === 0)
            return false;

        return this._isTrayButton(button);
    }

    /**
     * Does this look like a host button we can reparent and watch?
     *
     * A role can map to something that merely looks button-shaped if an
     * unrelated extension writes into statusArea. Require the small part of
     * the PanelMenu.Button surface we rely on, so such a role is skipped
     * instead of throwing halfway through a scan.
     */
    _isTrayButton(button) {
        return !!button && !!button.container &&
            typeof button.connect === 'function' &&
            typeof button.container.get_parent === 'function';
    }

    /**
     * Watch an invisible host button until it is shown.
     *
     * The host hides an indicator while its SNI properties load. It also hides
     * passive indicators permanently. We cannot tell those apart through the
     * public panel contract, so we wait: if the button is never shown, it never
     * enters the model; if it is shown, the queued scan adopts it.
     */
    _watchVisibility(button) {
        if (this._visibilityWatches.has(button))
            return;

        const id = button.connect('notify::visible', () => {
            if (this._destroyed || button.visible === false)
                return;

            // Reuse the panel-signal debounce. It is already the coalescing
            // point for host changes, and this avoids running a scan from
            // inside a GObject property notification.
            this._onPanelChildrenChanged();
        });

        this._visibilityWatches.set(button, id);
    }

    _unwatchVisibility(button) {
        const id = this._visibilityWatches.get(button);
        if (id === undefined)
            return;

        this._visibilityWatches.delete(button);
        try {
            button.disconnect(id);
        } catch {
            // The host disposed the button; its handlers went with it.
        }
    }

    _clearVisibilityWatches() {
        for (const button of [...this._visibilityWatches.keys()])
            this._unwatchVisibility(button);
    }

    /**
     * Put every tracked container where the model says it belongs.
     *
     * Called from scan() even when nothing about the model changed, because the
     * actor tree is shared: the host moves icons on its own schedule and we are
     * the only thing that knows the intended arrangement.
     */
    reconcile() {
        if (this._records.size === 0)
            return;

        this._applyLayout();
    }

    /**
     * React to the host inserting or removing an icon in a panel box.
     *
     * This is the fast path. The host's re-registration path re-inserts
     * containers into Main.panel's boxes, which fires child-added/child-removed
     * on the box, so an icon the host moved is noticed within 50 ms instead of
     * waiting for the poll. Our own reparenting fires the same signals, which is
     * why this is debounced and why a repeat scan settles without moving
     * anything.
     */
    _onPanelChildrenChanged() {
        if (this._reconcileId)
            return;

        this._reconcileId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, RECONCILE_DELAY_MS, () => {
                this._reconcileId = 0;
                // Disabled in between? The handler is disconnected in destroy(),
                // but a timeout already queued is still ours to honour.
                if (this._destroyed)
                    return GLib.SOURCE_REMOVE;

                // scan(), not _applyLayout(): a child we have never seen is
                // precisely the login case. An app registering during startup
                // reaches us here even if its D-Bus registration happened
                // before our watcher subscription existed. scan() both adopts
                // the new icon and repairs anything the host moved.
                this.scan();
                return GLib.SOURCE_REMOVE;
            });
    }

    /* ------------------------------------------------------------------ */
    /* Layout                                                              */
    /* ------------------------------------------------------------------ */

    /**
     * Move containers so that hidden icons live in the drawer row and visible
     * icons live in the panel box the host last used for them.
     */
    _applyLayout() {
        if (this._records.size === 0)
            return;

        const boxes = this._panelBoxes();
        const fallbackBox = Main.panel?._rightBox ?? boxes[0] ?? null;
        const toPanel = new Map();

        for (const record of this._records.values()) {
            if (record.hidden && this._drawerRow)
                continue;

            const box = record.box && boxes.includes(record.box)
                ? record.box : fallbackBox;
            if (!box) {
                // Never leave an icon that should be visible inside a closed
                // drawer. Detach it rather than pretend it is on the panel.
                this._logger.warn(
                    `No panel box known for "${record.id}"; detaching from the drawer`);
                this._detachFromDrawer(record);
                continue;
            }

            if (!toPanel.has(box))
                toPanel.set(box, []);
            toPanel.get(box).push(record);
        }

        /*
         * Insert by relationship, not by absolute index.
         *
         * The recorded index is a snapshot from the last time the panel was in
         * the host's own arrangement. Hiding an icon that sat before its
         * siblings shifts every later sibling down by one, so re-inserting a
         * sibling at its recorded index on the way back would move it past the
         * wrong neighbour - with three icons, hiding the first one and then
         * restoring it can swap the other two.
         *
         * Instead, walk each box's icons in their recorded order and anchor each
         * one that is not yet there to the nearest neighbour that is. Icons
         * already in the box keep their relative order, which is what the host
         * established.
         */
        for (const [box, records] of toPanel) {
            records.sort((a, b) => a.index - b.index || a.order - b.order);

            for (let i = 0; i < records.length; i++) {
                const record = records[i];
                const container = record.container;

                if (container.get_parent() === box) {
                    container.show();
                    continue;
                }

                let index = -1;

                // Prefer directly after the previous icon that belongs here.
                for (let j = i - 1; j >= 0; j--) {
                    if (records[j].container.get_parent() === box) {
                        index = box.get_children().indexOf(records[j].container) + 1;
                        break;
                    }
                }

                // Otherwise directly before the next one that is here.
                if (index < 0) {
                    for (let j = i + 1; j < records.length; j++) {
                        if (records[j].container.get_parent() === box) {
                            index = box.get_children().indexOf(records[j].container);
                            break;
                        }
                    }
                }

                if (index < 0)
                    index = record.index;

                this._moveTo(container, box, index);
                // Panel._addToPanelBox() shows a container it homes in the
                // panel. We are doing the same job for one we took out; without
                // it a container someone hid would sit in the panel mapped,
                // clickable and invisible.
                container.show();
            }
        }

        if (this._drawerRow) {
            const toDrawer = [...this._records.values()]
                .filter(record => record.hidden)
                .sort((a, b) => a.order - b.order);

            toDrawer.forEach((record, index) => {
                this._moveTo(record.container, this._drawerRow, index);
            });
        }
    }

    /** Remove a container from our row without touching its ownership. */
    _detachFromDrawer(record) {
        if (!this._drawerRow || !record.container)
            return;
        try {
            if (record.container.get_parent() === this._drawerRow)
                this._drawerRow.remove_child(record.container);
        } catch {
            // Already disposed by the host; nothing left to detach.
        }
    }

    /**
     * Re-apply our state after the host changed where it puts its icons.
     *
     * The host reacts to `tray-pos` by re-running addIconToStatusArea() on
     * every icon, which pulls the containers out of the drawer and back into a
     * panel box at index 1. Its handler is connected per icon, at icon creation
     * time, so relative ordering with our handler is not something we can rely
     * on. Deferring to an idle callback puts us after every handler that is
     * already queued for this settings change.
     *
     * We only ever read that setting, never write it.
     */
    onHostLayoutChanged() {
        this._logger.debug('Host tray-pos changed; re-applying drawer layout');

        if (this._relayoutIdleId)
            return;

        this._relayoutIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._relayoutIdleId = 0;
            // The host has just re-inserted everything, so this is a moment
            // where recorded slots can be refreshed from real panel state.
            this._captureSlots();
            this._applyLayout();
            this.emit('changed');
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Record each container's home slot from live panel state.
     *
     * Only called after the host has finished a deliberate reorder (currently
     * `tray-pos`), at which point every container is back in a panel box and
     * the live positions are the host's new intent. Ordinary scans must not
     * call this: they see the panel after some icons were moved into the
     * drawer, so the remaining icons' positions are compressed, and recording
     * them would make restoring a hidden icon ambiguous.
     */
    _captureSlots() {
        const boxes = this._panelBoxes();

        for (const record of this._records.values()) {
            const parent = record.container.get_parent();
            if (boxes.includes(parent)) {
                record.box = parent;
                record.index = parent.get_children().indexOf(record.container);
            }
        }
    }

    /**
     * Make room in the rank sequence for a new icon at `index`.
     *
     * `record.index` is a stable rank per panel box, not a live child index.
     * It is assigned at discovery and only renumbered when the host reorders.
     * Every later sibling at or after the insertion point moves down by one,
     * which is exactly what inserting into the live box did to them.
     */
    _shiftRanksFrom(box, index, exclude = null) {
        for (const record of this._records.values()) {
            if (record === exclude || record.box !== box)
                continue;
            if (record.index >= index)
                record.index++;
        }
    }

    _panelBoxes() {
        const panel = Main.panel;
        if (!panel)
            return [];
        return [panel._leftBox, panel._centerBox, panel._rightBox].filter(b => !!b);
    }

    /** Reparent an actor, skipping the move when it is already in place. */
    _moveTo(actor, parent, index) {
        const current = actor.get_parent();

        if (current === parent) {
            const currentIndex = parent.get_children().indexOf(actor);
            if (currentIndex === index)
                return;
        }

        if (current)
            current.remove_child(actor);

        parent.insert_child_at_index(actor,
            Math.max(0, Math.min(index, parent.get_n_children())));
    }

    /* ------------------------------------------------------------------ */
    /* Bookkeeping                                                         */
    /* ------------------------------------------------------------------ */

    /**
     * A fingerprint of the model: which icons exist, and where each belongs.
     *
     * The hidden flag is part of it on purpose. restoreAll() clears the in-memory
     * flags while deliberately keeping preferences, and GSettings can be changed
     * from outside us; if the fingerprint ignored that, the actor tree would
     * keep the old arrangement and an icon would sit in the drawer (or the
     * panel) against the user's wishes until something else forced a relayout.
     */
    _currentSignature() {
        return [...this._records.values()]
            .map(r => `${r.id}\u0000${r.hidden ? '1' : '0'}`)
            .sort()
            .join('\u0001');
    }

    /**
     * The host destroyed this icon. Drop the record but keep the persisted
     * hidden flag, so an app that restarts comes back hidden as the user left
     * it. This mirrors what a Windows taskbar does.
     */
    _onIconDestroyed(id, button) {
        const record = this._records.get(id);
        if (!record || record.button !== button)
            return;

        this._logger.debug(`Host icon "${id}" went away`);
        this._discard(record);
        this._signature = this._currentSignature();
        this.emit('changed');
    }

    _discard(record) {
        this._detachFromDrawer(record);

        try {
            if (record.destroyId && record.button)
                record.button.disconnect(record.destroyId);
        } catch {
            // The host's button is already gone; its handlers went with it.
        }
        record.destroyId = 0;
        this._records.delete(record.id);
    }

    /* ------------------------------------------------------------------ */
    /* Host notifications                                                  */
    /* ------------------------------------------------------------------ */

    _subscribeHostSignals() {
        const bus = Gio.DBus?.session;
        if (!bus) {
            this._logger.debug('No session bus; relying on panel signals and polling');
            return;
        }

        // The watcher tells us when SNI items appear or disappear. Plain GIO
        // signal subscription, so no cross-extension imports are needed.
        this._dbusSubscriptions.push(bus.signal_subscribe(
            WATCHER_BUS_NAME,
            WATCHER_INTERFACE,
            'StatusNotifierItemRegistered',
            WATCHER_PATH,
            null,
            Gio.DBusSignalFlags.NONE,
            () => this.scan()));

        this._dbusSubscriptions.push(bus.signal_subscribe(
            WATCHER_BUS_NAME,
            WATCHER_INTERFACE,
            'StatusNotifierItemUnregistered',
            WATCHER_PATH,
            null,
            Gio.DBusSignalFlags.NONE,
            () => this.scan()));

        // Watcher name appearing or vanishing means the host itself was
        // enabled or disabled.
        this._dbusSubscriptions.push(bus.signal_subscribe(
            WATCHER_BUS_NAME,
            DBUS_INTERFACE,
            NAME_OWNER_CHANGED,
            DBUS_PATH,
            WATCHER_BUS_NAME,
            Gio.DBusSignalFlags.NONE,
            () => this.scan()));
    }

    _unsubscribeHostSignals() {
        const bus = Gio.DBus?.session;
        if (bus) {
            for (const id of this._dbusSubscriptions)
                bus.signal_unsubscribe(id);
        }
        this._dbusSubscriptions = [];
    }

    /**
     * Watch the three panel boxes for icons appearing or disappearing.
     *
     * Panel._addToPanelBox() inserts with insert_child_at_index(), so every time
     * the host publishes or re-publishes an indicator we get a signal on the box.
     * That is how we learn about an icon appearing during login without waiting
     * for the poll, and how we learn that the host moved one of ours.
     *
     * We deliberately do not filter by role here: the box does not know or care
     * whose child it is, and reconciling is cheap and idempotent. Filtering
     * would only risk missing a re-insertion whose role we failed to match.
     */
    _subscribePanelBoxes() {
        this._unsubscribePanelBoxes();

        for (const box of this._panelBoxes()) {
            for (const signal of ['child-added', 'child-removed']) {
                const id = box.connect(signal,
                    () => this._onPanelChildrenChanged());
                this._boxSignals.push({box, id});
            }
        }
    }

    _unsubscribePanelBoxes() {
        for (const {box, id} of this._boxSignals) {
            // The box outlives us, so a stale connection would keep calling a
            // destroyed store. Guard anyway: a box destroyed with the shell
            // would otherwise throw here.
            try {
                box.disconnect(id);
            } catch {
                // Already gone; nothing to release.
            }
        }
        this._boxSignals = [];
    }

    _subscribeHostSettings() {
        const source = Gio.SettingsSchemaSource.get_default();
        const schema = source?.lookup(HOST_SCHEMA_ID, true);
        if (!schema) {
            this._logger.debug(`${HOST_SCHEMA_ID} not installed; not watching tray-pos`);
            return;
        }

        this._hostSchemaFound = true;
        try {
            this._hostSettings = new Gio.Settings({settings_schema: schema});
            this._hostSettingsId = this._hostSettings.connect('changed::tray-pos',
                () => this.onHostLayoutChanged());
        } catch (e) {
            // A schema from an incompatible host fork must not take the whole
            // extension down. The panel-box signals and the poll still work.
            this._logger.warn(`Cannot watch the host tray-pos setting: ${e.message}`);
            this._hostSettings = null;
            this._hostSettingsId = 0;
        }
    }

    /**
     * Follow hidden-icons if something other than setHidden() changes it.
     *
     * The preference is the source of truth for what belongs in the drawer. A
     * settings editor, a reset, or a second management tool can change it while
     * we run; without this the actor tree would keep the old arrangement until
     * re-enable. Our own writes land here too and are a no-op because the sets
     * already match.
     */
    _subscribeOwnSettings() {
        this._settingsId = this._settings.connect('changed::hidden-icons',
            () => this._reloadHidden());
    }

    _reloadHidden() {
        if (this._destroyed)
            return;

        const next = new Set(this._settings.get_strv(HIDDEN_KEY));
        if (next.size === this._hidden.size &&
            [...next].every(id => this._hidden.has(id)))
            return;

        this._hidden = next;
        for (const [id, record] of this._records)
            record.hidden = next.has(id);

        this._applyLayout();
        this._signature = this._currentSignature();
        this.emit('changed');
    }
}
