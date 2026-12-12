/* Tray Drawer - extension.js
 *
 * Entry point. Wires the icon store (the model, and the integration with the
 * tray host extension) to the drawer (the panel button and the dropdown).
 *
 * Tray Drawer does not implement the tray protocol. It moves the icons that an
 * already running AppIndicator/StatusNotifierItem host has built. If no such
 * host is present there is nothing to move, and we stay inert.
 */

import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {TrayDrawer} from './drawer.js';
import {IconStore, ROLE_PREFIX} from './iconStore.js';

/** How long to wait before complaining that no host was found. */
const INERT_REPORT_SECONDS = 15;

export default class TrayDrawerExtension extends Extension {
    enable() {
        // The shell calls enable() once per user action, but a second call
        // must never leak a store or mount a second panel button.
        if (this._store)
            return;

        this._settings = this.getSettings();
        this._logger = this.getLogger();

        this._drawer = null;
        this._startupId = 0;
        this._inertReportId = 0;
        this._storeId = 0;

        this._store = new IconStore(this._settings, this._logger);
        this._storeId = this._store.connect('changed',
            this._onStoreChanged.bind(this));
        this._store.start();

        // The host may still be registering items while the shell starts, and
        // enabling extensions is order dependent, so try again once the shell
        // is up. The store's own rescan covers hosts enabled later.
        if (Main.layoutManager._startingUp) {
            this._startupId = Main.layoutManager.connect('startup-complete', () => {
                this._startupId = 0;
                this._store?.scan();
            });
        }

        this._inertReportId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, INERT_REPORT_SECONDS, () => {
                this._inertReportId = 0;
                this._reportIfInert();
                return GLib.SOURCE_REMOVE;
            });
    }

    disable() {
        // Safe on a double disable, and on a disable after a failed enable.
        if (!this._store) {
            this._settings = null;
            this._logger = null;
            return;
        }

        if (this._startupId) {
            Main.layoutManager.disconnect(this._startupId);
            this._startupId = 0;
        }
        if (this._inertReportId) {
            GLib.source_remove(this._inertReportId);
            this._inertReportId = 0;
        }

        // Order matters. restoreAll() empties the drawer row, and only then is
        // it safe to destroy the menu that owns that row - otherwise tearing
        // the menu down would destroy the host's icons.
        this._store?.restoreAll();

        if (this._storeId) {
            this._store.disconnect(this._storeId);
            this._storeId = 0;
        }

        this._drawer?.destroy();
        this._drawer = null;

        this._store?.destroy();
        this._store = null;

        this._settings = null;
        this._logger = null;
    }

    _onStoreChanged() {
        if (!this._store)
            return;

        if (!this._drawer) {
            if (this._store.size === 0)
                return;
            this._mountDrawer();
        } else if (this._store.size === 0) {
            // The last icon went away (all apps quit, or the host was disabled).
            // Do not leave an empty drawer holding a modal grab.
            this._drawer.close();
        }
        this._drawer.refresh(this._store);
    }

    _mountDrawer() {
        this._drawer = new TrayDrawer(this.uuid, this._settings, this._logger);
        this._drawer.connect('toggle-requested', (_drawer, id, hidden) => {
            this._store.setHidden(id, hidden);
        });
        this._drawer.refresh(this._store);
        this._logger.info(`Tray Drawer attached to ${this._store.size} tray icon(s)`);
    }

    _reportIfInert() {
        if (this._drawer || !this._store)
            return;

        if (this._store.hostKnown) {
            // The host is installed, it simply has nothing to show yet. That is
            // normal at login before autostart apps register, so it is not a
            // warning. The store attaches the moment an icon appears.
            this._logger.info(
                'AppIndicator host found, but it has not exposed any tray ' +
                'icons yet. Tray Drawer will attach when one appears.');
            return;
        }

        this._logger.warn(
            `No AppIndicator host found, so Tray Drawer stays inert. ` +
            `Looked for "${ROLE_PREFIX}*" roles in Main.panel.statusArea ` +
            '(and the org.kde.StatusNotifierWatcher bus name). Install and ' +
            'enable a tray host such as ubuntu-appindicators@ubuntu.com or ' +
            'appindicatorsupport@rgcjonas.gmail.com, then enable Tray Drawer; ' +
            'it will attach automatically.');
    }
}
