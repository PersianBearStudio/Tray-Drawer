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
 * handlers to them, so their primary, middle and scroll handling, activation
 * and dbusmenu popups behave exactly as they did in the panel. The only thing
 * that changes is where their St.Bin lives.
 *
 * Legacy XEmbed icons are the one exception to "menus behave as in the panel".
 * Their context menu is a native override-redirect X11 window, which shell
 * actors cannot be stacked above. A secondary click on one while it is inside
 * the drawer is therefore stopped before the host forwards it, so no menu can
 * open underneath the popup. Primary clicks keep working, and the same menu is
 * still available from the panel.
 *
 * Close behaviour is explicit, not hover-driven:
 *   - clicking the panel button toggles the drawer (native PanelMenu.Button
 *     behaviour, which we do not override);
 *   - a click outside the drawer closes it;
 *   - Escape closes it;
 *   - moving the pointer away does NOT close it, and neither does clicking
 *     inside it or opening an indicator menu belonging to one of its icons.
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

        this._toggleSignature = '';

        /** Our own modal grab, replacing the one menuManager would hold. */
        this._grab = 0;

        /** Deferred toggle-list rebuild, so we never rebuild mid-emission. */
        this._rebuildId = 0;
        this._rebuildStore = null;

        /** Deferred close, used to undo a reopen the panel button caused. */
        this._closeId = 0;

        /**
         * Set while handling a press on our own panel button, consumed by the
         * open that the button's click gesture may cause for that same press.
         * See _onCapturedEvent().
         */
        this._chevronPress = false;
        this._chevronPressId = 0;

        /**
         * The model, needed to find the *current* menu of each hidden icon.
         *
         * We deliberately do not cache menus in a set: a host may replace a
         * button's menu when the app changes its D-Bus menu object, and a cached
         * set would then contain a dead menu while the live one is unknown. The
         * symptom is that clicking inside the new menu closes the drawer. Look
         * the menus up on demand instead.
         *
         * @type {?import('./iconStore.js').IconStore}
         */
        this._store = null;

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
        button.set_accessible_name('Open tray drawer');

        const box = new St.BoxLayout({
            style_class: 'panel-status-indicators-box tray-drawer-button-box',
        });
        this._chevron = new St.Icon({
            icon_name: 'pan-down-symbolic',
            style_class: 'system-status-icon tray-drawer-chevron',
        });
        box.add_child(this._chevron);
        button.add_child(box);

        return button;
    }

    _syncButtonState(isOpen) {
        if (this._chevron)
            this._chevron.icon_name = isOpen ? 'pan-up-symbolic' : 'pan-down-symbolic';

        this._button?.set_accessible_name(
            isOpen ? 'Close tray drawer' : 'Open tray drawer');
    }

    _createMenu() {
        this._menu = this._button.menu;
        this._menu.actor.add_style_class_name('tray-drawer-menu');

        // Section whose box *is* the icon row: using a section rather than a
        // PopupMenuItem wrapper avoids the item padding and hover background.
        this._drawerSection = new PopupMenu.PopupMenuSection();
        this._row = this._drawerSection.box;
        this._row.orientation = Clutter.Orientation.HORIZONTAL;
        this._row.x_expand = true;
        this._row.y_expand = false;
        this._row.add_style_class_name('tray-drawer-row');
        this._menu.addMenuItem(this._drawerSection);

        // The drawer has two jobs: showing the tray icons, and moving icons
        // between the drawer and the panel. Separate them without turning the
        // toggle list into a second visual section.
        this._separator = new PopupMenu.PopupSeparatorMenuItem();
        this._menu.addMenuItem(this._separator);

        this._toggleSection = new PopupMenu.PopupMenuSection();
        this._menu.addMenuItem(this._toggleSection);

        // menuManager normally routes key presses and outside clicks here for
        // every panel menu. We are not in menuManager (see _mount), so we do it
        // ourselves, following the same pattern PopupMenuManager uses.
        //
        // Note we deliberately do NOT enable hover tracking or connect to
        // notify::hover any more: the drawer no longer reacts to the pointer
        // leaving.
        this._menu.actor.connectObject('captured-event',
            this._onCapturedEvent.bind(this), this);

        this._menu.connect('open-state-changed', (menu, isOpen) => {
            this._syncButtonState(isOpen);

            // PanelMenu.Button owns a Clutter.ClickGesture whose 'recognize'
            // calls menu.toggle(). For a press on our own panel button we close
            // here and ask for the press to be stopped, but we cannot rely on
            // that stop being honoured for a gesture. So if the button's toggle
            // reopens us for that same press, undo it: the user asked to close.
            if (isOpen && this._chevronPress) {
                this._chevronPress = false;
                this._closeSuppressed();
                return;
            }

            if (isOpen) {
                this._grab = Main.pushModal(this._menu.actor, {
                    actionMode: Shell.ActionMode.POPUP,
                });
            } else if (this._grab) {
                Main.popModal(this._grab);
                this._grab = 0;
                this._closeOpenChildMenus();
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
        // opens (quick settings, the calendar) - because it no longer knows we
        // exist. _onCapturedEvent covers that case directly now: a press on any
        // other panel menu is an outside press as far as we are concerned, so we
        // close and let the press carry on to its real target.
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
        this._store = store;
        store.setDrawerRow(this._row);
        // PanelMenu.Button exposes setSensitive(); there is no set_sensitive().
        this._button.setSensitive(store.size > 0);

        this._rebuildToggles(store);
        store.relayout();
    }

    /** Whether the drawer is currently on screen. */
    get isOpen() {
        return !!this._menu?.isOpen;
    }

    /** Close the drawer, if open. Used when the last tray icon disappears. */
    close() {
        if (this.isOpen)
            this._menu.close(BoxPointer.PopupAnimation.FULL);
    }

    destroy() {
        this._cancelTimers();

        // Same reason as the close path: an indicator popup outlives our row
        // unless we close it, and destroying us leaves nothing to close it.
        this._closeOpenChildMenus();

        this._store = null;
        this._rebuildStore = null;
        this._chevronPress = false;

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
            // Drop our own handlers *before* anything starts tearing down, so we
            // never touch a disposed actor. The captured-event handler is on the
            // menu actor, not on the button, so it needs its own disconnect:
            // relying on the actor being destroyed would work by accident.
            this._menu?.actor?.disconnectObject(this);
            this._button.disconnectObject(this);

            // Do NOT destroy this._menu here. PanelMenu.Button._onDestroy()
            // already calls this.menu.destroy(), so doing it ourselves
            // disposes the BoxPointer and then the button's own teardown
            // touches the disposed object.
            this._button.destroy();
            this._button = null;
            this._menu = null;
        }

        this._chevron = null;
        this._separator = null;
        this._drawerSection = null;
        this._toggleSection = null;
        this._row = null;
    }

    /* ------------------------------------------------------------------ */
    /* Child menus                                                         */
    /* ------------------------------------------------------------------ */

    /**
     * The menus of the icons currently in the drawer, looked up fresh.
     *
     * A host is free to replace `button.menu` at any time (the SNI `Menu`
     * property can change). Reading through the live model means we always see
     * the menu the button actually has now. Nothing is connected to a host
     * object, so there is no handler to leak when an icon disappears.
     */
    *_childMenuObjects() {
        if (!this._store)
            return;

        for (const record of this._store.orderedRecords) {
            if (!record.hidden)
                continue;

            let menu;
            try {
                menu = record.button?.menu;
            } catch {
                // The button was disposed between refresh and this event.
                continue;
            }

            // PopupDummyMenu reuses the button as its actor (legacy tray
            // icons); there is no shell popup to track or close.
            if (!menu || menu.actor === menu.sourceActor)
                continue;

            yield menu;
        }
    }

    /** Is `target` part of the drawer, or of a menu opened by one of its icons? */
    _isOurs(target) {
        if (!target)
            return false;

        if (this._menu?.actor?.contains(target))
            return true;

        for (const menu of this._childMenuObjects()) {
            if (!menu.isOpen)
                continue;
            try {
                if (menu.actor?.contains(target))
                    return true;
            } catch {
                // A menu the host destroyed: isOpen is normally false by then,
                // but never let a disposed actor break event handling.
            }
        }

        return false;
    }

    /**
     * Close any indicator menu still open when the drawer goes away.
     *
     * An indicator menu lives in Main.uiGroup, not inside our popup, so closing
     * the drawer does not take it down with it. Left alone it would hang over a
     * closed drawer with its own modal grab still pushed - a popup that nothing
     * owns any more. `menu.close()` is public and is exactly what
     * PopupMenuManager does on an outside click.
     */
    _closeOpenChildMenus() {
        for (const menu of this._childMenuObjects()) {
            if (!menu.isOpen)
                continue;
            try {
                menu.close(BoxPointer.PopupAnimation.NONE);
            } catch (e) {
                this._logger.debug(`Could not close an indicator menu: ${e.message}`);
            }
        }
    }

    /* ------------------------------------------------------------------ */
    /* Toggle list                                                         */
    /* ------------------------------------------------------------------ */

    _toggleSignatureFor(store) {
        return JSON.stringify(store.orderedRecords.map(record => ({
            id: record.id,
            label: store.labelFor(record),
            hidden: record.hidden,
        })));
    }

    /**
     * Rebuild the toggle list from an idle.
     *
     * Activating an item emits straight back into refresh(), so rebuilding
     * synchronously would destroy the very PopupMenuItem whose 'activate' signal
     * we are still inside. Deferring puts us outside that emission. Only one
     * rebuild is ever queued, and it renders the newest state, so a burst of
     * changes still costs a single pass.
     */
    _rebuildToggles(store) {
        const signature = this._toggleSignatureFor(store);
        if (signature === this._toggleSignature)
            return;

        this._toggleSignature = signature;
        this._rebuildStore = store;

        if (this._rebuildId)
            return;

        this._rebuildId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._rebuildId = 0;
            const latest = this._rebuildStore;
            this._rebuildStore = null;
            this._fillToggles(latest);
            return GLib.SOURCE_REMOVE;
        });
    }

    _fillToggles(store) {
        // The extension may have been disabled between queueing and running.
        if (!store || !this._toggleSection)
            return;

        this._toggleSection.removeAll();

        const hasHidden = store.orderedRecords.some(record => record.hidden);
        if (this._row)
            this._row.visible = hasHidden;
        if (this._separator)
            this._separator.actor.visible = hasHidden;

        for (const record of store.orderedRecords) {
            const id = record.id;
            const hidden = record.hidden;
            const label = store.labelFor(record);

            const text = hidden
                ? `Move “${label}” to the panel`
                : `Move “${label}” to the drawer`;

            const item = new PopupMenu.PopupMenuItem(text);
            // The standard shell ornament is the location indicator: a filled
            // dot appears only while `record.hidden` says this icon is in the
            // drawer, so the panel action stays visually unchanged.
            if (hidden)
                item.setOrnament(PopupMenu.Ornament.DOT);
            item.connect('activate', () => {
                // The list is rebuilt from an idle. If two changes land in one
                // turn, an item from the previous model can still be clicked;
                // ask the model what is true now instead of trusting `hidden`.
                let currentlyHidden = hidden;
                try {
                    const current = store.orderedRecords.find(r => r.id === id);
                    if (current)
                        currentlyHidden = current.hidden;
                } catch {
                    // The store was torn down; fall back to the rendered state.
                }
                this.emit('toggle-requested', id, !currentlyHidden);
            });
            this._toggleSection.addMenuItem(item);
        }
    }

    /* ------------------------------------------------------------------ */
    /* Open / close                                                        */
    /* ------------------------------------------------------------------ */

    /**
     * Is this a secondary click aimed at a legacy XEmbed icon in the drawer?
     *
     * Those icons have no shell menu. The host forwards every click to the
     * application's X11 window, and a secondary click there opens an
     * override-redirect native menu that is stacked below all shell actors. The
     * user would see it under the drawer, or not at all, so the drawer consumes
     * that click before the host can forward it. Primary clicks are deliberately
     * not matched, and a legacy icon in the panel is outside this handler.
     */
    _isLegacySecondaryClick(target, event) {
        if (!target || !this._store ||
            event.get_button?.() !== Clutter.BUTTON_SECONDARY)
            return false;

        for (const record of this._store.orderedRecords) {
            if (!record.hidden || !record.legacy)
                continue;

            try {
                if (record.container?.contains(target))
                    return true;
            } catch {
                // The host disposed the icon between its refresh and this event.
            }
        }

        return false;
    }

    /**
     * Stand-in for the part of PopupMenuManager we gave up: Escape closes, and
     * so does a click outside the drawer.
     *
     * Opening needs no code here at all - PanelMenu.Button already toggles its
     * own menu on click, and that is also what makes a second click close it.
     * The only part we have to own is making sure that second click *stays*
     * closed.
     */
    _onCapturedEvent(actor, event) {
        const menu = this._menu;
        if (!menu?.isOpen)
            return Clutter.EVENT_PROPAGATE;

        const type = event.type();

        if (type === Clutter.EventType.KEY_PRESS) {
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                menu.close(BoxPointer.PopupAnimation.FULL);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        if (type !== Clutter.EventType.BUTTON_PRESS &&
            type !== Clutter.EventType.BUTTON_RELEASE &&
            type !== Clutter.EventType.TOUCH_BEGIN)
            return Clutter.EVENT_PROPAGATE;

        const target = global.stage.get_event_actor(event);

        // A legacy XEmbed icon's native context menu cannot be raised above the
        // drawer. Consume both halves of a secondary click so the host never
        // forwards it to the X11 window. Everything else is left alone.
        if (this._isLegacySecondaryClick(target, event))
            return Clutter.EVENT_STOP;

        if (type === Clutter.EventType.BUTTON_RELEASE)
            return Clutter.EVENT_PROPAGATE;

        // Our own panel button: close, and stop the press reaching the button's
        // click gesture, which would otherwise toggle us straight back open.
        // The flag is the authoritative half of this - it makes the outcome
        // "closed" even if the stop below is not honoured for a gesture.
        //
        // Hit-test the container, not the button: the panel item is the Bin that
        // wraps the button, and its padding is part of the chevron as far as the
        // user is concerned.
        const panelItem = this._button?.container ?? this._button;
        if (panelItem?.contains(target)) {
            this._markChevronPress();
            menu.close(BoxPointer.PopupAnimation.FULL);
            return Clutter.EVENT_STOP;
        }

        // Inside the drawer, or inside a menu belonging to one of its icons:
        // that is the interaction continuing, not an outside click.
        if (this._isOurs(target))
            return Clutter.EVENT_PROPAGATE;

        // Anything else closes us, and the press carries on to whatever is
        // really underneath, which is what a GNOME panel menu does too.
        menu.close(BoxPointer.PopupAnimation.FULL);
        return Clutter.EVENT_PROPAGATE;
    }

    _markChevronPress() {
        this._chevronPress = true;

        // Clear it on the next idle. The button's click gesture, if it fires at
        // all, does so inside this same event dispatch - so by the time the idle
        // runs we already know whether it toggled us, and a flag left behind
        // could never swallow a later, genuine open.
        this._cancelId('_chevronPressId');
        this._chevronPressId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._chevronPressId = 0;
            this._chevronPress = false;
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Close after being reopened by our own panel button.
     *
     * Deferred because this is reached from inside open-state-changed(true),
     * and driving PopupMenu.close() from within its own open-state-changed is
     * a re-entrancy we should not ask for.
     */
    _closeSuppressed() {
        this._cancelId('_closeId');
        this._closeId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._closeId = 0;
            this._menu?.close(BoxPointer.PopupAnimation.NONE);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelId(prop) {
        if (!this[prop])
            return;
        GLib.source_remove(this[prop]);
        this[prop] = 0;
    }

    _cancelTimers() {
        this._cancelId('_rebuildId');
        this._cancelId('_closeId');
        this._cancelId('_chevronPressId');
    }
}
