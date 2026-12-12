/* Model and host-integration tests.
 *
 * Run with: gjs -m test-iconStore.js
 *
 * These exercise the real iconStore.js (with module specifiers rewritten to
 * the stubs by tests/build.py). The GLib stub deliberately separates the
 * 50 ms panel-signal debounce from the 10 s reconciliation poll, so a test
 * that claims to cover the fast path cannot silently pass because the poll
 * happened to run.
 */
import {
    resetEnvironment, makePanel, addIcon, addLegacyIcon, removeIcon, reAddAll,
    childNames, makeLogger, makeSettings, ok, summary, eq, eqArr, assert,
} from './support.mjs';
import * as Gio from './stubs/gio.js';
import * as GLib from './stubs/glib.js';
import * as Main from './stubs/main.js';
import {Actor} from './stubs/actor.js';
import {Button} from './stubs/panelMenu.js';
import {IconStore} from './build/iconStore.js';

function newStore(settings = makeSettings()) {
    const store = new IconStore(settings, makeLogger());
    store.start();
    return store;
}

function containerOf(panel, id) {
    return panel.statusArea[`appindicator-${id}`]?.container ?? null;
}

function recordFor(store, id) {
    return store.orderedRecords.find(record => record.id === id) ?? null;
}

/* ------------------------------------------------------------------ */
/* Scope                                                               */
/* ------------------------------------------------------------------ */

ok('scope: only appindicator-* buttons with a real container are tracked', () => {
    resetEnvironment();
    const panel = makePanel();

    addIcon(panel, 'real', {label: 'Real'});

    // GNOME's own status area entries: they have containers but no prefix.
    panel.statusArea['calendar'] = {container: new Actor('calendar-container')};
    panel.statusArea['quick-settings'] = {container: new Actor('qs-container')};

    // Another extension's panel item.
    panel.statusArea['clipboard-indicator'] = new Button(0.5, 'clipboard');

    // Malformed host entries. Each used to be a way to list something the
    // drawer could not actually move, or to crash a scan.
    panel.statusArea['appindicator-'] = new Button(0.5, 'empty-id');
    panel.statusArea['appindicator-nocontainer'] = {connect: () => 1};
    panel.statusArea['appindicator-shaped'] = {container: new Actor('shaped')};
    panel.statusArea['appindicator-null'] = null;

    const store = newStore();
    eq(store.size, 1, 'only the real host icon is tracked');
    eqArr(store.orderedRecords.map(record => record.id), ['real']);

    store.destroy();
});

ok('scope: legacy XEmbed icons are tracked like any other host icon', () => {
    resetEnvironment();
    Gio.setHidden(['legacy:Bitwarden-app:0']);
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();

    addIcon(panel, 'spotify', {label: 'Spotify'});
    const legacy = addLegacyIcon(panel, 'legacy:Bitwarden-app:0',
        {label: 'Bitwarden'});
    GLib.flushTimeouts();

    eq(store.size, 2);
    eqArr(store.orderedRecords.map(record => record.id),
        ['spotify', 'legacy:Bitwarden-app:0']);

    const record = recordFor(store, 'legacy:Bitwarden-app:0');
    assert(record, 'the legacy icon has a record');
    eq(record.legacy, true, 'the record knows it is an XEmbed icon');
    eq(record.hidden, true, 'the persisted preference applies to it');
    eq(store.labelFor(record), 'Bitwarden');
    eq(record.button.menu.actor, legacy,
        'the host provides a dummy menu actor for legacy buttons');

    store.setDrawerRow(row);
    store.relayout();
    eq(legacy.container.get_parent(), row,
        'a legacy icon moves into the drawer like an SNI icon');
    eq(containerOf(panel, 'spotify').get_parent(), panel._rightBox);

    store.destroy();
});

ok('layout: multiple legacy and SNI icons keep discovery order', () => {
    resetEnvironment();
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();

    addIcon(panel, 'sni-one');
    addLegacyIcon(panel, 'legacy:app-one:11');
    addIcon(panel, 'sni-two');
    addLegacyIcon(panel, 'legacy:app-two:22');
    GLib.flushTimeouts();
    eq(store.size, 4);

    store.setDrawerRow(row);
    for (const id of ['legacy:app-two:22', 'sni-one',
        'legacy:app-one:11', 'sni-two'])
        store.setHidden(id, true);

    eqArr(childNames(row), [
        'container:sni-one', 'container:legacy:app-one:11',
        'container:sni-two', 'container:legacy:app-two:22',
    ], 'the drawer follows discovery order, not host insertion order');

    store.destroy();
});

ok('scope: host-hidden items are watched, not offered, until the host shows them', () => {
    resetEnvironment();
    const panel = makePanel();

    // These are update-notifier's three passive SNI items. Their dynamic
    // accessible descriptions used to become drawer rows.
    const software = addIcon(panel, 'software-update-available',
        {label: 'There are 239 updates available'});
    const livepatch = addIcon(panel, 'livepatch', {label: 'update-notifier'});
    const unattended = addIcon(panel, 'unattended-upgrade',
        {label: 'System updates are being applied in the background'});
    for (const button of [software, livepatch, unattended])
        button.hide();

    addIcon(panel, 'spotify', {label: 'Spotify'});

    const store = newStore();
    eq(store.size, 1, 'only the visible application icon is adopted');
    eqArr(store.orderedRecords.map(record => record.id), ['spotify']);
    eq(software.handlerCount('notify::visible'), 1);
    eq(livepatch.handlerCount('notify::visible'), 1);
    eq(unattended.handlerCount('notify::visible'), 1);

    // A hidden item that is later shown is a real tray icon after all: adopt
    // it on the queued scan, then stop watching it.
    livepatch.show();
    eq(GLib.pendingTimeouts(), 1, 'visibility change uses the scan debounce');
    GLib.flushTimeouts();

    eq(store.size, 2);
    eq(recordFor(store, 'livepatch')?.hidden, false);
    eq(livepatch.handlerCount('notify::visible'), 0);
    eq(software.handlerCount('notify::visible'), 1,
        'the still-hidden update items remain out of the model');

    store.destroy();
});

ok('scope: visibility watches are released when a candidate disappears', () => {
    resetEnvironment();
    const panel = makePanel();
    addIcon(panel, 'visible');
    const passive = addIcon(panel, 'passive');
    passive.hide();

    const store = newStore();
    eq(store.size, 1);
    eq(store._visibilityWatches.size, 1);

    passive.destroy();
    GLib.flushTimeouts();

    eq(store.size, 1);
    eq(store._visibilityWatches.size, 0);
    store.destroy();
});

/* ------------------------------------------------------------------ */
/* Discovery                                                           */
/* ------------------------------------------------------------------ */

ok('discovery: a panel child signal adopts a late icon without the poll', () => {
    resetEnvironment();
    const panel = makePanel();
    const store = newStore();
    let changed = 0;
    store.connect('changed', () => changed++);

    eq(store.size, 0);
    eq(GLib.pendingSeconds(), 1, 'the slow poll is the only queued source');

    addIcon(panel, 'late');
    eq(GLib.pendingTimeouts(), 1, 'the panel box queued the fast path');
    eq(GLib.pendingSeconds(), 1, 'the poll has not run');

    // Deliberately do not run flushSeconds(): this is the assertion that the
    // 10 s backstop is not what made discovery work.
    GLib.flushTimeouts();
    eq(store.size, 1);
    eq(changed, 1);
    eq(GLib.pendingSeconds(), 1, 'poll still pending, so it did not save us');

    // Now let the poll run: it must be idempotent and not re-announce.
    GLib.flushSeconds();
    eq(store.size, 1);
    eq(changed, 1);
    store.destroy();
});

ok('discovery: scan() is idempotent and keeps discovery order', () => {
    resetEnvironment();
    const panel = makePanel();
    addIcon(panel, 'one');
    addIcon(panel, 'two');

    const store = newStore();
    let changed = 0;
    store.connect('changed', () => changed++);

    eq(store.size, 2);
    eqArr(store.orderedRecords.map(record => record.id), ['one', 'two']);
    eq(changed, 0, 'scanning at start did not re-announce a new model');

    store.scan();
    store.scan();
    eq(store.size, 2);
    eqArr(store.orderedRecords.map(record => record.id), ['one', 'two']);
    store.destroy();
});

/* ------------------------------------------------------------------ */
/* Host interference                                                   */
/* ------------------------------------------------------------------ */

ok('host re-add: a hidden icon returns to the drawer after tray-pos re-registration', () => {
    resetEnvironment();
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();
    addIcon(panel, 'mail');
    GLib.flushTimeouts();

    store.setDrawerRow(row);
    store.setHidden('mail', true);
    eq(containerOf(panel, 'mail').get_parent(), row);

    // The host's addIconToStatusArea() pulls every container back into the
    // panel at index 1 before it re-inserts. The panel-box signal must put
    // the hidden one back without waiting for the poll.
    reAddAll(panel);
    eq(containerOf(panel, 'mail').get_parent(), panel._rightBox);

    GLib.flushTimeouts();
    eq(containerOf(panel, 'mail').get_parent(), row);
    eq(row.get_n_children(), 1);
    eq(recordFor(store, 'mail')?.hidden, true);
    store.destroy();
});

ok('layout: restoring icons keeps host order when earlier siblings were hidden', () => {
    resetEnvironment();
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();

    for (const id of ['a', 'b', 'c'])
        addIcon(panel, id);
    GLib.flushTimeouts();
    eq(store.size, 3);

    // The host inserts each icon at position 1, so the box order is not the
    // discovery order. Assert it rather than assuming it.
    const hostOrder = childNames(panel._rightBox);
    eqArr(hostOrder, ['container:a', 'container:c', 'container:b']);

    store.setDrawerRow(row);

    // Hide the first and last host icons. Only b is left in the panel.
    store.setHidden('a', true);
    store.setHidden('c', true);
    eqArr(childNames(panel._rightBox), ['container:b']);

    // Let the panel-signal rescan run while both icons are hidden. That scan
    // must not renumber b to 0 behind our backs; otherwise the later restore
    // can no longer tell where c belongs.
    GLib.flushTimeouts();

    // Absolute-index insertion would give [b, c] then [a, b, c] here, which
    // swaps b and c. Anchoring to live neighbours must preserve the host
    // order [a, c, b].
    store.setHidden('c', false);
    eqArr(childNames(panel._rightBox), ['container:c', 'container:b']);
    GLib.flushTimeouts();

    store.setHidden('a', false);
    eqArr(childNames(panel._rightBox), hostOrder);
    eq(row.get_n_children(), 0);
    store.destroy();
});

ok('layout: an icon added while a sibling is hidden keeps host order', () => {
    resetEnvironment();
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();
    for (const id of ['a', 'b', 'c'])
        addIcon(panel, id);
    GLib.flushTimeouts();
    store.setDrawerRow(row);

    // Host order is [a, c, b]; hide c, let the rescan see the shortened box.
    store.setHidden('c', true);
    eqArr(childNames(panel._rightBox), ['container:a', 'container:b']);
    GLib.flushTimeouts();

    // A fourth app starts. The host inserts it at position 1, before b.
    addIcon(panel, 'd');
    GLib.flushTimeouts();
    eqArr(childNames(panel._rightBox), ['container:a', 'container:d', 'container:b']);

    // Restoring c must place it after d (the host put d in front of c's old
    // slot) and before b, not back at a stale absolute index.
    store.setHidden('c', false);
    GLib.flushTimeouts();
    eqArr(childNames(panel._rightBox),
        ['container:a', 'container:d', 'container:c', 'container:b']);

    store.destroy();
});

ok('layout: the drawer keeps stable discovery order regardless of host moves', () => {
    resetEnvironment();
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();
    for (const id of ['first', 'second', 'third'])
        addIcon(panel, id);
    GLib.flushTimeouts();
    store.setDrawerRow(row);

    for (const id of ['third', 'first', 'second'])
        store.setHidden(id, true);

    eqArr(childNames(row),
        ['container:first', 'container:second', 'container:third']);
    store.destroy();
});

/* ------------------------------------------------------------------ */
/* App restarts and host restarts                                      */
/* ------------------------------------------------------------------ */

ok('lifecycle: an app that restarts with the same id comes back hidden', () => {
    resetEnvironment();
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();
    addIcon(panel, 'chat');
    GLib.flushTimeouts();

    store.setDrawerRow(row);
    store.setHidden('chat', true);
    eq(containerOf(panel, 'chat').get_parent(), row);

    // The app quits: the host destroys the PanelMenu.Button.
    removeIcon(panel, 'chat');
    eq(store.size, 0);
    eq(row.get_n_children(), 0);
    eqArr(Gio.getHidden(), ['chat'], 'the preference survives the app');

    // The app autostarts again. The host re-registers the same unique id.
    addIcon(panel, 'chat');
    GLib.flushTimeouts();
    eq(store.size, 1);
    eq(recordFor(store, 'chat')?.hidden, true);
    eq(containerOf(panel, 'chat').get_parent(), row);
    store.destroy();
});

ok('lifecycle: a re-registered legacy icon comes back hidden', () => {
    resetEnvironment();
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();
    const id = 'legacy:Bitwarden-app:0';

    const first = addLegacyIcon(panel, id, {label: 'Bitwarden'});
    GLib.flushTimeouts();
    store.setDrawerRow(row);
    store.setHidden(id, true);
    eq(first.container.get_parent(), row);

    // The tray manager rebuilds the legacy widget with the same host uniqueId.
    removeIcon(panel, id);
    eq(store.size, 0);
    eq(row.get_n_children(), 0);
    eqArr(Gio.getHidden(), [id], 'the preference survives the host widget');

    const replacement = addLegacyIcon(panel, id, {label: 'Bitwarden'});
    GLib.flushTimeouts();

    eq(store.size, 1);
    const record = recordFor(store, id);
    eq(record?.button, replacement);
    eq(record?.legacy, true);
    eq(record?.hidden, true);
    eq(replacement.container.get_parent(), row, 'it is re-homed in the drawer');
    store.destroy();
});

ok('lifecycle: a host button replaced for the same id is re-adopted', () => {
    resetEnvironment();
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();
    addIcon(panel, 'swap');
    GLib.flushTimeouts();
    store.setDrawerRow(row);
    store.setHidden('swap', true);

    removeIcon(panel, 'swap');
    addIcon(panel, 'swap');
    GLib.flushTimeouts();

    eq(store.size, 1);
    const record = recordFor(store, 'swap');
    eq(record.button, panel.statusArea['appindicator-swap']);
    eq(record.hidden, true);
    eq(record.container.get_parent(), row);
    store.destroy();
});

ok('lifecycle: a missed event is repaired by an explicit scan', () => {
    resetEnvironment();
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();
    addIcon(panel, 'quiet');
    GLib.flushTimeouts();
    store.setDrawerRow(row);
    store.setHidden('quiet', true);

    // Simulate an event that never reached us: yank the container into the
    // panel without letting the box signals run.
    const container = containerOf(panel, 'quiet');
    row.remove_child(container);
    panel._rightBox.insert_child_at_index(container, 0);

    store.scan();
    eq(container.get_parent(), row);
    store.destroy();
});

/* ------------------------------------------------------------------ */
/* Preferences                                                         */
/* ------------------------------------------------------------------ */

ok('settings: an external hidden-icons change is applied live', () => {
    resetEnvironment();
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();
    addIcon(panel, 'a');
    addIcon(panel, 'b');
    GLib.flushTimeouts();
    store.setDrawerRow(row);

    Gio.setHidden(['b']);
    Gio.emitChanged();
    eq(recordFor(store, 'b')?.hidden, true);
    eq(containerOf(panel, 'b').get_parent(), row);
    eq(containerOf(panel, 'a').get_parent(), panel._rightBox);

    Gio.setHidden([]);
    Gio.emitChanged();
    eq(recordFor(store, 'b')?.hidden, false);
    eqArr(childNames(row), []);
    eq(containerOf(panel, 'b').get_parent(), panel._rightBox);
    store.destroy();
});

ok('settings: a preference for an app that is not running yet is honoured', () => {
    resetEnvironment();
    Gio.setHidden(['future']);
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();
    store.setDrawerRow(row);
    eq(store.size, 0, 'an unknown id is not an icon');

    addIcon(panel, 'future');
    GLib.flushTimeouts();
    eq(store.size, 1);
    eq(recordFor(store, 'future')?.hidden, true);
    eq(containerOf(panel, 'future').get_parent(), row);
    store.destroy();
});

ok('settings: restoreAll() returns icons to the panel but keeps preferences', () => {
    resetEnvironment();
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();
    addIcon(panel, 'keep');
    GLib.flushTimeouts();
    store.setDrawerRow(row);
    store.setHidden('keep', true);
    eq(store.hiddenCount, 1);

    store.restoreAll();
    eq(store.hiddenCount, 0);
    eq(recordFor(store, 'keep')?.hidden, false);
    eqArr(childNames(row), []);
    eq(containerOf(panel, 'keep').get_parent(), panel._rightBox);
    eqArr(Gio.getHidden(), ['keep'], 'the user choice is still persisted');
    store.destroy();
});

ok('settings: restoreAll() returns legacy icons and keeps their preference', () => {
    resetEnvironment();
    const panel = makePanel();
    const row = new Actor('row');
    const store = newStore();
    const id = 'legacy:mail-app:7';
    const legacy = addLegacyIcon(panel, id, {label: 'Mail'});
    GLib.flushTimeouts();
    store.setDrawerRow(row);
    store.setHidden(id, true);
    eq(legacy.container.get_parent(), row);

    store.restoreAll();

    eq(store.hiddenCount, 0);
    eq(recordFor(store, id)?.hidden, false);
    eq(legacy.container.get_parent(), panel._rightBox,
        'disable-time restoration covers legacy icons too');
    eqArr(Gio.getHidden(), [id], 'the user choice is still persisted');
    store.destroy();
});

/* ------------------------------------------------------------------ */
/* Lifetime and degraded environments                                  */
/* ------------------------------------------------------------------ */

ok('lifetime: destroying the store releases legacy destroy handlers', () => {
    resetEnvironment();
    const panel = makePanel();
    const legacy = addLegacyIcon(panel, 'legacy:editor:3');
    const store = newStore();
    eq(store.size, 1);

    // One handler comes from the test panel's status-area registration, one
    // from the store tracking the icon. Only ours may disappear on teardown.
    const before = legacy.handlerCount('destroy');
    assert(before >= 2, 'the store connected its destroy handler');
    store.destroy();
    eq(legacy.handlerCount('destroy'), before - 1,
        'the legacy button is not kept alive by the store');
    eq(store.size, 0);
});

ok('lifetime: start and destroy are idempotent and release every source', () => {
    resetEnvironment();
    const panel = makePanel();
    const settings = makeSettings();
    const store = new IconStore(settings, makeLogger());
    store.start();
    eq(Gio.subscriptionCount(), 3, 'watcher name, registered, unregistered');
    eq(GLib.pendingSeconds(), 1, 'the poll');

    store.start();
    eq(Gio.subscriptionCount(), 3, 'a second start subscribes nothing new');
    eq(GLib.pendingSeconds(), 1, 'a second start does not add a poll');

    store.destroy();
    eq(Gio.subscriptionCount(), 0);
    eq(GLib.pendingSeconds(), 0);
    eq(GLib.pendingTimeouts(), 0);
    eq(settings.handlerCount(), 0);
    eq(store.scan(), 0);

    // A late icon after disable must not be adopted by a dead store.
    addIcon(panel, 'late');
    GLib.flushAll();
    eq(store.size, 0);
    store.destroy(); // double destroy
});

ok('lifetime: hostKnown reflects whether the host schema is installed', () => {
    resetEnvironment();
    const panel = makePanel();
    addIcon(panel, 'a');

    const known = newStore();
    eq(known.hostKnown, true, 'stub schema is present by default');
    known.destroy();

    resetEnvironment();
    Gio.setSchemaAvailable(false);
    const panel2 = makePanel();
    addIcon(panel2, 'a');
    const unknown = newStore();
    eq(unknown.hostKnown, false);
    eq(unknown.size, 1, 'icons still work without the schema');
    unknown.destroy();
});

ok('degraded: a shell without a panel does not throw', () => {
    resetEnvironment();
    Main.setPanel(null);

    const store = new IconStore(makeSettings(), makeLogger());
    store.start();
    eq(store.size, 0);
    eq(store.scan(), 0);
    store.destroy();
});

ok('degraded: a missing session bus falls back to panel signals and polling', () => {
    resetEnvironment();
    const panel = makePanel();
    const session = Gio.DBus.session;
    Gio.DBus.session = null;

    let store;
    try {
        store = newStore();
        addIcon(panel, 'offline');
        GLib.flushTimeouts();
        eq(store.size, 1);
        eq(GLib.pendingSeconds(), 1, 'the poll is still installed');
    } finally {
        Gio.DBus.session = session;
        store?.destroy();
    }
});

summary();
