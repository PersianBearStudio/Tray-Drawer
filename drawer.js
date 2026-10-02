/* Tray Drawer - drawer.js
 *
 * The panel button and the dropdown that holds the hidden tray icons.
 *
 * Layout of the dropdown:
 *
 *   PopupMenu
 *     |- drawerSection (a PopupMenuSection whose box is a horizontal row)
 *     |     `- the tray icon containers we reparented, in panel order
 *     `- toggleSection
 *           `- one PopupMenuItem per tracked icon, to hide/show it
 *
 * The icons inside drawerSection are the host's own widgets. We never add
 * handlers to them, so their click handling, activation, scroll and dbusmenu
 * popups behave exactly as they did in the panel. The only thing that changes
 * is where their St.Bin lives.
 *
 * Modality: the drawer opts out of Main.panel.menuManager and owns its own
 * grab. See _mount() for why.
 */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

// The gresource path is lowercase 'boxpointer.js'.
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

import {CLOSE_DELAY_KEY, OPEN_DELAY_KEY} from './iconStore.js';

export class TrayDrawer extends Signals.EventEmitter {
    /**
     * @param {string} uuid Extension uuid, used as the panel role.
     * @param {Gio.Settings} settings Our own settings.
     * @param {object} logger Extension logger.
     */
    constructor(uuid, settings, logger) {
        super();

        this._uuid = uuid;
        this._settings = settings;
        this._logger = logger;

        this._openId = 0;
        this._closeId = 0;
        this._toggleSignature = '';

        /** Our own modal grab, replacing the one menuManager would hold. */
        this._grab = 0;

        /**
         * Menus belonging to the icons currently in the drawer, keyed by the
         * menu object. Tracked only to observe their open state: opening one of
         * them is a continuation of interacting with the drawer, not a reason
         * to close it.
         *
         * @type {Map<object, number>} menu -> handler id
         */
        this._childMenus = new Map();

        this._button = this._createButton();
        this._createMenu();
        this._mount();
    }

    /* ------------------------------------------------------------------ */
    /* Construction                                                        */
    /* ------------------------------------------------------------------ */

    _createButton() {
        // A leftover entry means a previous instance was not cleaned up;
        // Main.panel.addToStatusArea() refuses to overwrite a role.
        const stale = Main.panel.statusArea[this._uuid];
        if (stale) {
            this._logger.warn(`Clearing leftover panel role "${this._uuid}"`);
            stale.destroy();
            delete Main.panel.statusArea[this._uuid];
        }

        const button = new PanelMenu.Button(0.5, 'Tray Drawer', false);

        const box = new St.BoxLayout({
            style_class: 'panel-status-indicators-box',
        });
        box.add_child(new St.Icon({
            icon_name: 'pan-down-symbolic',
            style_class: 'system-status-icon',
        }));
        button.add_child(box);

        return button;
    }

    _createMenu() {
        this._menu = this._button.menu;

        // Section whose box *is* the icon row: using a section rather than a
        // PopupMenuItem wrapper avoids the item padding and hover background.
        this._drawerSection = new PopupMenu.PopupMenuSection();
        this._row = this._drawerSection.box;
        this._row.orientation = Clutter.Orientation.HORIZONTAL;
        this._row.x_expand = true;
        this._row.y_expand = false;
        this._row.add_style_class_name('tray-drawer-row');
        this._menu.addMenuItem(this._drawerSection);

        this._toggleSection = new PopupMenu.PopupMenuSection();
        this._menu.addMenuItem(this._toggleSection);

        // PopupMenu does not enable hover tracking on itself; we need it to
        // know when the pointer is inside the open drawer.
        this._menu.actor.track_hover = true;

        this._button.connectObject('notify::hover',
            () => this._onHoverChanged(), this);
        this._menu.actor.connectObject('notify::hover',
            () => this._onHoverChanged(), this);

        // menuManager normally routes key presses and outside clicks here for
        // every panel menu. We are not in menuManager (see _mount), so we do it
        // ourselves.
        this._menu.actor.connectObject('captured-event',
            this._onCapturedEvent.bind(this), this);

        this._menu.connect('open-state-changed', (menu, isOpen) => {
            this._cancelTimers();

            if (isOpen) {
                this._grab = Main.pushModal(this._menu.actor, {
                    actionMode: Shell.ActionMode.POPUP,
                });
            } else if (this._grab) {
                Main.popModal(this._grab);
                this._grab = 0;
                // Note the icons went with us: closing the drawer hides the
                // row, and PanelMenu.Button.vfunc_hide() closes the button's
                // own menu, so no child menu can survive this. Their handlers
                // stay connected so a reopen does not need a store change to
                // pick them up again.
            }

            this.emit('opened', isOpen);
        });
    }

    _mount() {
        Main.panel.addToStatusArea(this._uuid, this._button, 0, 'right');

        // Panel._onMenuSet() registers every panel button's menu with
        // Main.panel.menuManager, and that manager treats all of those menus as
        // siblings: opening one closes whichever was active
        // (PopupMenuManager._onMenuOpenState, js/ui/popupMenu.js).
        //
        // That is wrong for us. The indicator menus inside the drawer are not
        // siblings of the drawer, they are its contents: right-clicking an icon
        // must open that icon's menu over the drawer without destroying it.
        //
        // So we opt out and hold our own modal grab instead. The trade-off is
        // that menuManager no longer closes us when some *other* panel menu
        // opens (quick settings, the calendar); _onHoverChanged compensates by
        // closing us when the pointer leaves and no child menu is open.
        Main.panel.menuManager.removeMenu(this._menu);
    }

    /* ------------------------------------------------------------------ */
    /* Public API                                                          */
    /* ------------------------------------------------------------------ */

    /**
     * Pull the model into the UI: hand the store our row so it can home icons
     * here, re-home everything, and rebuild the toggle list.
     *
     * @param {import('./iconStore.js').IconStore} store
     */
    refresh(store) {
        store.setDrawerRow(this._row);
        // PanelMenu.Button exposes setSensitive(); there is no set_sensitive().
        this._button.setSensitive(store.size > 0);

        this._trackChildMenus(store);
        this._rebuildToggles(store);
        store.relayout();

        this._logger.warn(
            `DIAG refresh: tracked=${store.size} hidden=${store.hiddenCount} ` +
            `rowChildren=${this._row.get_n_children()} ` +
            `toggleItems=${this._toggleSection.box.get_n_children()} ` +
            `menuNumItems=${this._menu.numMenuItems} menuIsEmpty=${this._menu.isEmpty()} ` +
            `childMenus=${this._childMenus.size} grab=${this._grab} ` +
            `inMenuManager=${Main.panel.menuManager._menus.includes(this._menu)} ` +
            `buttonMapped=${this._button.mapped} ` +
            `inStatusArea=${Main.panel.statusArea[this._uuid] === this._button}`);
    }

    destroy() {
        this._cancelTimers();
        this._cancelChildMenus();

        // Defensive: the store restores icons before we are destroyed, but if
        // anything is still parented here we must not let tearing down the
        // menu destroy icons that belong to the host.
        if (this._row) {
            const strays = this._row.get_children();
            if (strays.length > 0) {
                this._logger.warn(
                    `${strays.length} container(s) still in the drawer at teardown; ` +
                    'returning them to the panel');
                for (const child of strays) {
                    this._row.remove_child(child);
                    Main.panel?._rightBox?.add_child(child);
                }
            }
        }

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = 0;
        }

        if (this._button) {
            // disconnectObject() drops the hover and captured-event handlers
            // before the button starts tearing down.
            this._button.disconnectObject(this);

            // Do NOT destroy this._menu here. PanelMenu.Button._onDestroy()
            // already calls this.menu.destroy(), so doing it ourselves
            // disposes the BoxPointer and then the button's own teardown
            // touches the disposed object.
            this._button.destroy();
            this._button = null;
            this._menu = null;
        }
    }

    /* ------------------------------------------------------------------ */
    /* Child menus                                                         */
    /* ------------------------------------------------------------------ */

    /**
     * Follow the menus of the icons currently sitting in the drawer.
     *
     * Read-only observation: we connect to `open-state-changed` on the host's
     * menu objects so we can tell "the pointer left the drawer" apart from "the
     * pointer moved from an icon into that icon's own menu". Nothing about the
     * host's behaviour changes.
     */
    _trackChildMenus(store) {
        const wanted = new Set();

        for (const record of store.orderedRecords) {
            if (!record.hidden)
                continue;

            const menu = record.button.menu;
            // PopupDummyMenu reuses the button as its actor (legacy tray icons);
            // those have no popup of their own to track.
            if (!menu || menu.actor === menu.sourceActor)
                continue;

            wanted.add(menu);
            if (this._childMenus.has(menu))
                continue;

            this._childMenus.set(menu,
                menu.connect('open-state-changed',
                    (m, isOpen) => this._onChildMenuOpenState(m, isOpen)));
        }

        for (const [menu, id] of [...this._childMenus]) {
            if (wanted.has(menu))
                continue;
            menu.disconnect(id);
            this._childMenus.delete(menu);
        }
    }

    _onChildMenuOpenState(menu, isOpen) {
        if (isOpen) {
            // The pointer is about to travel off our actors and into the
            // indicator's popup, which lives in Main.uiGroup rather than in our
            // row. Cancelling here is what makes that path count as one
            // continuous interaction instead of a leave.
            this._cancelId('_closeId');
            this._logger.warn(`DIAG childMenu open=${menu.isOpen} ` +
                `id=${menu.sourceActor?.accessible_name ?? '?'}`);
            return;
        }

        // The child menu closed. If the pointer is not back over us, we are
        // now genuinely idle and should close.
        if (!this._isPointerWithin())
            this._scheduleClose();
    }

    _cancelChildMenus() {
        for (const [menu, id] of this._childMenus)
            menu.disconnect(id);
        this._childMenus.clear();
    }

    _hasOpenChildMenu() {
        for (const menu of this._childMenus.keys()) {
            if (menu.isOpen)
                return true;
        }
        return false;
    }

    /* ------------------------------------------------------------------ */
    /* Toggle list                                                         */
    /* ------------------------------------------------------------------ */

    _rebuildToggles(store) {
        const entries = store.orderedRecords.map(record => ({
            id: record.id,
            label: store.labelFor(record),
            hidden: record.hidden,
        }));

        const signature = JSON.stringify(entries);
        if (signature === this._toggleSignature)
            return;
        this._toggleSignature = signature;

        // Activation emits straight back into refresh(), so rebuilding here
        // would destroy the very item whose signal we are still handling.
        // Deferring to an idle callback puts us outside that emission.
        this._toggleSection.removeAll();

        for (const {id, label, hidden} of entries) {
            const text = hidden
                ? `Show "${label}" in the panel`
                : `Hide "${label}" in the drawer`;

            const item = new PopupMenu.PopupMenuItem(text);
            item.connect('activate', () => {
                this.emit('toggle-requested', id, !hidden);
            });
            this._toggleSection.addMenuItem(item);
        }
    }

    /* ------------------------------------------------------------------ */
    /* Open / close                                                        */
    /* ------------------------------------------------------------------ */

    /** Is the pointer over anything we own: the panel button or the drawer? */
    _isPointerWithin() {
        return this._button.hover || this._menu?.actor.hover;
    }

    _onHoverChanged() {
        if (this._isPointerWithin()) {
            this._cancelId('_closeId');
            this._cancelId('_openId');
            if (this._menu?.isOpen)
                return;

            const delay = this._settings.get_int(OPEN_DELAY_KEY);
            if (delay <= 0) {
                this._openMenu();
                return;
            }
            this._openId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
                this._openId = 0;
                this._openMenu();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }

        this._cancelId('_openId');
        this._scheduleClose();
    }

    _scheduleClose() {
        if (this._hasOpenChildMenu())
            return;

        this._cancelId('_closeId');

        // The gap between the panel button and the dropdown would close the
        // menu immediately, so wait a little.
        const delay = this._settings.get_int(CLOSE_DELAY_KEY);
        this._closeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._closeId = 0;
            // Re-check rather than trusting the state at schedule time: the
            // pointer may have come back, or an indicator menu may have opened
            // in the meantime.
            if (this._isPointerWithin() || this._hasOpenChildMenu())
                return GLib.SOURCE_REMOVE;
            this._menu?.close(BoxPointer.PopupAnimation.NONE);
            return GLib.SOURCE_REMOVE;
        });
    }

    _openMenu() {
        if (!this._menu || this._menu.isOpen)
            return;

        // No animation on hover; it feels sluggish otherwise.
        this._menu.open(BoxPointer.PopupAnimation.NONE);

        // TEMPORARY diagnostics.
        const pos = this._menu.actor.get_transformed_position();
        this._logger.warn(
            `DIAG openMenu: isOpen=${this._menu.isOpen} ` +
            `isEmpty=${this._menu.isEmpty()} ` +
            `actorVisible=${this._menu.actor.visible} ` +
            `boxPointerVisible=${this._menu._boxPointer?.visible} ` +
            `rowChildren=${this._row.get_n_children()} ` +
            `grab=${this._grab} ` +
            `pos=${Math.round(pos.x)},${Math.round(pos.y)} ` +
            `alloc=${this._menu.actor.get_allocated_width()}x` +
            `${this._menu.actor.get_allocated_height()}`);
    }

    /**
     * Stand-in for the part of PopupMenuManager we gave up: Escape closes, and
     * so does a click outside the drawer.
     */
    _onCapturedEvent(actor, event) {
        if (event.type() === Clutter.EventType.KEY_PRESS) {
            if (event.get_key_symbol() === Clutter.KEY_Escape && this._menu.isOpen) {
                this._menu.close(BoxPointer.PopupAnimation.FULL);
                return Clutter.EVENT_STOP;
            }
        } else if ((event.type() === Clutter.EventType.BUTTON_PRESS ||
                    event.type() === Clutter.EventType.TOUCH_BEGIN) &&
                   !actor.contains(global.stage.get_event_actor(event))) {
            this._menu.close(BoxPointer.PopupAnimation.FULL);
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _cancelId(prop) {
        if (!this[prop])
            return;
        GLib.source_remove(this[prop]);
        this[prop] = 0;
    }

    _cancelTimers() {
        this._cancelId('_openId');
        this._cancelId('_closeId');
    }
}