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
export const OPEN_DELAY_KEY = 'open-delay';
export const CLOSE_DELAY_KEY = 'close-delay';

const WATCHER_BUS_NAME = 'org.kde.StatusNotifierWatcher';
const WATCHER_INTERFACE = 'org.kde.StatusNotifierWatcher';
const WATCHER_PATH = '/StatusNotifierWatcher';

const DBUS_INTERFACE = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';
const NAME_OWNER_CHANGED = 'NameOwnerChanged';

/** Low-frequency reconciliation; also the only trigger for legacy X11 icons. */
const RESCAN_SECONDS = 10;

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
        this._relayoutIdleId = 0;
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
        const name = record.button.get_accessible_name?.() ?? '';
        return name || record.id;
    }

    /* ------------------------------------------------------------------ */
    /* Lifecycle                                                           */
    /* ------------------------------------------------------------------ */

    /**
     * Attach to the running host. Safe to call before the host has registered
     * anything: we simply find nothing and keep listening.
     */
    start() {
        this._subscribeHostSignals();
        this._subscribeHostSettings();
        this._rescanId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, RESCAN_SECONDS, () => {
                this.scan();
                return GLib.SOURCE_CONTINUE;
            });
        this.scan();
    }

    destroy() {
        this._unsubscribeHostSignals();
        if (this._relayoutIdleId) {
            GLib.Source.remove(this._relayoutIdleId);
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
     * Returns the number of host icons currently known. Emits `changed` only
     * when the set of known icons actually differs.
     */
    scan() {
        const statusArea = Main.panel?.statusArea;
        if (!statusArea) {
            this._logger.warn('Main.panel.statusArea is unavailable; staying inert');
            return 0;
        }

        const seen = new Set();

        for (const role of Object.keys(statusArea)) {
            if (!role.startsWith(ROLE_PREFIX))
                continue;

            const button = statusArea[role];
            const container = button?.container;
            if (!container)
                continue;

            const id = role.slice(ROLE_PREFIX.length);
            seen.add(id);

            const existing = this._records.get(id);
            if (existing?.button === button) {
                // Stay in sync with the persisted set. restoreAll() clears the
                // in-memory flags while keeping preferences, so without this the
                // icon would never find its way back to the drawer.
                existing.hidden = this._hidden.has(id);
                continue;
            }

            // Either brand new, or the host swapped the widget for this id.
            if (existing)
                this._discard(existing);

            this._records.set(id, {
                id,
                role,
                button,
                container,
                box: null,
                index: 0,
                order: this._nextOrder++,
                hidden: this._hidden.has(id),
                destroyId: 0,
            });

            const record = this._records.get(id);
            record.destroyId = button.connect('destroy',
                () => this._onIconDestroyed(id, button));
        }

        for (const [id, record] of [...this._records]) {
            if (!seen.has(id))
                this._discard(record);
        }

        // Capture slots while the panel still reflects the host's own
        // placement. Doing this on every layout pass would corrupt the indices:
        // as we move icons out, the remaining ones shift down, and those
        // transient indices would be recorded as if they were their homes.
        this._captureSlots();

        const signature = this._currentSignature();
        const changed = signature !== this._signature;
        this._signature = signature;

        if (changed) {
            this._logModel('scan');
            this._applyLayout();
            this._logModel('after layout');
            this.emit('changed');
        }

        return this._records.size;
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

        const toPanel = [];
        const toDrawer = [];

        for (const record of this._records.values()) {
            if (record.hidden && this._drawerRow)
                toDrawer.push(record);
            else
                toPanel.push(record);
        }

        // Ascending slot order: re-inserting in this order reproduces the
        // original ordering even though earlier insertions shift later indices.
        // Sort is stable, so icons sharing a slot (multiple boxes collapsed to
        // one, or never captured) keep their discovery order.
        toPanel.sort((a, b) => a.index - b.index);
        for (const record of toPanel) {
            const box = record.box ?? Main.panel?._rightBox;
            if (box)
                this._moveTo(record.container, box, record.index);
            else
                this._logger.warn(`No panel box known for "${record.id}"; leaving in place`);
        }

        if (this._drawerRow) {
            toDrawer.sort((a, b) => a.order - b.order);
            toDrawer.forEach((record, index) => {
                this._moveTo(record.container, this._drawerRow, index);
            });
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
        this._logger.warn('Host tray-pos changed; re-applying drawer layout');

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
     * Only called at points where the panel still reflects the host's own
     * placement: the initial/reconciliation scan, and the moment the host has
     * finished re-inserting everything after a `tray-pos` change. Calling this
     * from inside _applyLayout() would corrupt the record, because as icons are
     * moved out of a box the remaining ones shift down, and those transient
     * positions would be mistaken for their homes.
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
     * TEMPORARY diagnostics: dump what we discovered and where each container
     * actually is. Removed once the drawer is verified working.
     */
    _logModel(phase) {
        const roles = Main.panel?.statusArea ? Object.keys(Main.panel.statusArea) : [];
        const hostRoles = roles.filter(r => r.startsWith(ROLE_PREFIX));

        this._logger.warn(
            `DIAG ${phase}: ${roles.length} statusArea role(s), ` +
            `${hostRoles.length} appindicator-* role(s), ${this._records.size} record(s), ` +
            `drawerRow=${this._drawerRow ? this._drawerRow.constructor.name : 'null'}`);

        for (const record of this.orderedRecords) {
            const parent = record.container?.get_parent();
            this._logger.warn(
                `DIAG ${phase} id=${record.id} ` +
                `container=${record.container?.constructor?.name ?? 'null'} ` +
                `parent=${parent?.constructor?.name ?? 'null'} ` +
                `isPanelBox=${this._panelBoxes().includes(parent)} ` +
                `inDrawer=${parent === this._drawerRow} ` +
                `visible=${record.container?.visible} hidden=${record.hidden} ` +
                `slot=${record.box?.constructor?.name ?? 'null'}@${record.index} ` +
                `label=${this.labelFor(record)}`);
        }
    }

    _currentSignature() {
        return [...this._records.keys()].sort().join('\u0000');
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

        this._logger.warn(`Host icon "${id}" went away`);
        this._discard(record);
        this._signature = this._currentSignature();
        this.emit('changed');
    }

    _discard(record) {
        if (record.destroyId && record.button)
            record.button.disconnect(record.destroyId);
        this._records.delete(record.id);
    }

    /* ------------------------------------------------------------------ */
    /* Host notifications                                                  */
    /* ------------------------------------------------------------------ */

    _subscribeHostSignals() {
        const bus = Gio.DBus.session;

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
        for (const id of this._dbusSubscriptions)
            Gio.DBus.session.signal_unsubscribe(id);
        this._dbusSubscriptions = [];
    }

    _subscribeHostSettings() {
        const source = Gio.SettingsSchemaSource.get_default();
        const schema = source?.lookup(HOST_SCHEMA_ID, true);
        if (!schema) {
            this._logger.warn(`${HOST_SCHEMA_ID} not installed; not watching tray-pos`);
            return;
        }

        this._hostSettings = new Gio.Settings({settings_schema: schema});
        this._hostSettingsId = this._hostSettings.connect('changed::tray-pos',
            () => this.onHostLayoutChanged());
    }
}