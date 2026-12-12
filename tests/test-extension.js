/* Entry-point tests: mount, late icons, empty drawer, inert reporting, shutdown.
 *
 * Run with: gjs -m test-extension.js
 */
import {
    resetEnvironment, makePanel, addIcon, addLegacyIcon, removeIcon,
    makeLogger, makeSettings, ok, summary, eq, eqArr, assert,
} from './support.mjs';
import * as Gio from './stubs/gio.js';
import * as GLib from './stubs/glib.js';
import * as Main from './stubs/main.js';
import {logs, resetLogs} from './stubs/extension.js';
import TrayDrawerExtension from './build/extension.js';

const UUID = 'tray-drawer@test';

function setup(ids = [], legacyIds = []) {
    resetEnvironment();
    resetLogs();

    const panel = makePanel();
    for (const id of ids)
        addIcon(panel, id);
    for (const id of legacyIds)
        addLegacyIcon(panel, id);

    const extension = new TrayDrawerExtension({
        uuid: UUID,
        name: 'Tray Drawer',
    });

    return {panel, extension};
}

function teardown({extension}) {
    try {
        extension.disable();
    } catch {
        // The test may already have disabled it.
    }
}

function itemFor(drawer, needle) {
    return drawer._toggleSection._items.find(item => item.text.includes(needle));
}

/* ------------------------------------------------------------------ */
/* Mounting and shutdown                                               */
/* ------------------------------------------------------------------ */

ok('enable: existing icons mount the drawer; disable restores them', () => {
    const env = setup(['alpha', 'beta']);
    const {panel, extension} = env;
    extension.enable();

    assert(extension._drawer, 'the drawer mounted for existing icons');
    eq(extension._store.size, 2);
    eq(panel.statusArea[UUID], extension._drawer._button);

    GLib.flushAll();
    const alpha = panel.statusArea['appindicator-alpha'];
    itemFor(extension._drawer, 'alpha').activate();
    GLib.flushAll();
    eq(alpha.container.get_parent(), extension._drawer._row);

    extension.disable();
    eq(extension._store, null);
    eq(extension._drawer, null);
    eq(panel.statusArea[UUID], undefined, 'the panel role is released');
    eq(alpha.container.get_parent(), panel._rightBox,
        'the icon is homed before the drawer is destroyed');
    eq(alpha.destroyed, false, 'the host icon survives disable');
    eq(Gio.subscriptionCount(), 0);
    eq(GLib.pendingSources(), 0, 'nothing keeps running after disable');
    eqArr(Gio.getHidden(), ['alpha'], 'the user choice is remembered');

    teardown(env);
});

ok('enable: a legacy XEmbed icon mounts and restores like an SNI icon', () => {
    const legacyId = 'legacy:Bitwarden-app:0';
    const env = setup([], [legacyId]);
    const {panel, extension} = env;
    extension.enable();
    GLib.flushAll();

    assert(extension._drawer, 'a legacy-only tray mounts the drawer');
    eq(extension._store.size, 1);
    const legacy = panel.statusArea[`appindicator-${legacyId}`];
    assert(legacy, 'the host role is present');

    itemFor(extension._drawer, legacyId).activate();
    GLib.flushAll();
    eq(legacy.container.get_parent(), extension._drawer._row);
    eqArr(Gio.getHidden(), [legacyId]);

    extension.disable();
    eq(legacy.container.get_parent(), panel._rightBox,
        'disable returns the legacy icon to the panel');
    eq(legacy.destroyed, false, 'the host widget survives disable');
    eqArr(Gio.getHidden(), [legacyId], 'the drawer choice is remembered');
    eq(GLib.pendingSources(), 0);

    teardown(env);
});

ok('enable: no icons means no panel button; a late icon mounts it', () => {
    const env = setup();
    const {panel, extension} = env;
    extension.enable();

    eq(extension._drawer, null);
    eq(panel.statusArea[UUID], undefined);

    addIcon(panel, 'late');
    GLib.flushTimeouts();
    assert(extension._drawer, 'the panel fast path mounted the drawer');
    eq(extension._store.size, 1);
    eq(panel.statusArea[UUID], extension._drawer._button);

    teardown(env);
});

ok('enable: a second enable is a no-op and disable is idempotent', () => {
    const env = setup(['only']);
    const {panel, extension} = env;
    extension.enable();

    const store = extension._store;
    const drawer = extension._drawer;
    extension.enable();
    eq(extension._store, store);
    eq(extension._drawer, drawer);
    eq(panel.statusArea[UUID], drawer._button);

    extension.disable();
    eq(panel.statusArea[UUID], undefined);
    extension.disable(); // must not throw or resurrect anything
    eq(extension._store, null);
    eq(GLib.pendingSources(), 0);

    teardown(env);
});

ok('disable: works when enable never found an icon', () => {
    const env = setup();
    const {panel, extension} = env;
    extension.enable();
    extension.disable();

    eq(extension._store, null);
    eq(panel.statusArea[UUID], undefined);
    eq(GLib.pendingSources(), 0);

    teardown(env);
});

/* ------------------------------------------------------------------ */
/* Empty drawer and inert reporting                                    */
/* ------------------------------------------------------------------ */

ok('empty: losing the last icon closes an open drawer but keeps the button', () => {
    const env = setup(['only']);
    const {panel, extension} = env;
    extension.enable();
    GLib.flushAll();

    extension._drawer._menu.open();
    GLib.flushIdle();
    eq(extension._drawer.isOpen, true);
    eq(Main.modalCount(), 1);

    removeIcon(panel, 'only');
    GLib.flushAll();

    eq(extension._store.size, 0);
    eq(extension._drawer.isOpen, false, 'no empty popup with a modal grab');
    eq(Main.modalCount(), 0);
    eq(extension._drawer._button.sensitive, false,
        'an empty drawer cannot be opened');
    eq(panel.statusArea[UUID], extension._drawer._button);

    teardown(env);
});

ok('inert: a present host with no icons is logged as normal, not as a warning', () => {
    const env = setup();
    const {extension} = env;
    extension.enable();

    GLib.flushSeconds();

    const info = logs.find(entry =>
        entry.level === 'info' &&
        entry.message.includes('has not exposed any tray icons'));
    assert(info, 'the host-installed case is reported at info level');
    assert(!logs.some(entry => entry.level === 'warn'),
        'no warning when the host is simply idle');

    teardown(env);
});

ok('inert: a missing host is reported as a warning with install hints', () => {
    resetEnvironment();
    resetLogs();
    Gio.setSchemaAvailable(false);
    makePanel();

    const extension = new TrayDrawerExtension({uuid: UUID, name: 'Tray Drawer'});
    extension.enable();
    GLib.flushSeconds();

    const warning = logs.find(entry =>
        entry.level === 'warn' &&
        entry.message.includes('No AppIndicator host found'));
    assert(warning, 'the user is told why the extension stays inert');
    assert(warning.message.includes('ubuntu-appindicators@ubuntu.com'));
    assert(warning.message.includes('appindicatorsupport@rgcjonas.gmail.com'));

    extension.disable();
});

/* ------------------------------------------------------------------ */
/* Startup timing                                                      */
/* ------------------------------------------------------------------ */

ok('startup: the startup-complete rescan runs once and is disconnected', () => {
    const env = setup();
    const {panel, extension} = env;
    Main.layoutManager._startingUp = true;

    extension.enable();
    assert(extension._startupId !== 0, 'startup-complete is awaited');

    addIcon(panel, 'starting-up');
    GLib.flushTimeouts();
    eq(extension._store.size, 1);
    eq(extension._drawer !== null, true);

    Main.emitStartupComplete();
    eq(extension._startupId, 0, 'the one-shot handler cleared itself');
    eq(extension._store.size, 1, 'the rescan did not duplicate the icon');

    teardown(env);
});

ok('startup: disabling before startup-complete disconnects the handler', () => {
    const env = setup();
    const {extension} = env;
    Main.layoutManager._startingUp = true;

    extension.enable();
    assert(extension._startupId !== 0);
    extension.disable();

    // Must not call into a destroyed store if the shell finishes starting up
    // after the extension was disabled.
    Main.emitStartupComplete();
    eq(extension._store, null);

    teardown(env);
});

summary();
