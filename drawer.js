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
 */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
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
            () => this._onHoverChanged(this._button), this);
        this._menu.actor.connectObject('notify::hover',
            () => this._onHoverChanged(this._menu.actor), this);

        this._menu.connect('open-state-changed', (menu, isOpen) => {
            this._cancelTimers();
            if (!isOpen)
                return;
            this.emit('opened');
        });
    }

    _mount() {
        Main.panel.addToStatusArea(this._uuid, this._button, 0, 'right');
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
        this._button.set_sensitive(store.size > 0);
        this._rebuildToggles(store);
        store.relayout();
    }

    destroy() {
        this._cancelTimers();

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

        if (this._button) {
            // disconnectObject() drops the hover handlers before the button
            // starts tearing down.
            this._button.disconnectObject(this);
            this._menu?.destroy();
            this._button.destroy();
            this._button = null;
            this._menu = null;
        }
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
    /* Hover open / close                                                  */
    /* ------------------------------------------------------------------ */

    _onHoverChanged(actor) {
        if (actor.hover) {
            this._cancelId('_closeId');
            if (this._menu.isOpen)
                return;
            this._cancelId('_openId');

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
        } else {
            this._cancelId('_openId');
            this._cancelId('_closeId');

            // The gap between the panel button and the dropdown would close the
            // menu immediately, so wait a little.
            const delay = this._settings.get_int(CLOSE_DELAY_KEY);
            this._closeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
                this._closeId = 0;
                this._menu.close();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _openMenu() {
        if (!this._menu || this._menu.isOpen)
            return;
        // No animation on hover; it feels sluggish otherwise.
        this._menu.open(BoxPointer.PopupAnimation.NONE);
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