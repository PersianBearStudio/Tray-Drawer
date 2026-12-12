/* Randomised integration drill for the model and the host contract.
 *
 * Run with: gjs -m fuzz.js
 *
 * Each iteration performs one host or user operation, settles the actor tree
 * with only idles and the 50 ms debounce (the 10 s poll is a separate,
 * occasional operation), then checks the invariants that matter:
 *
 *   - every tracked icon is exactly the button the panel status area holds;
 *   - a hidden icon has its container in the drawer row, a visible one in its
 *     panel box, and nothing appears twice;
 *   - the drawer row is in stable discovery order;
 *   - preferences and per-record flags agree;
 *   - no timers, D-Bus subscriptions or handlers leak across a teardown.
 *
 * No operation may go unexercised.
 */
import {
    resetEnvironment, makePanel, addIcon, addLegacyIcon, removeIcon, reAddAll,
    reAddIcon, makeLogger, makeSettings, eq, assert,
} from './support.mjs';
import * as Gio from './stubs/gio.js';
import * as GLib from './stubs/glib.js';
import {Actor} from './stubs/actor.js';

import {IconStore} from './build/iconStore.js';

const ITERATIONS = 3000;
const IDS = ['a', 'b', 'c', 'd', 'e', 'legacy:one:11', 'legacy:two:22'];
const ROLE_PREFIX = 'appindicator-';

function addAnyIcon(panel, id) {
    if (id.startsWith('legacy:'))
        addLegacyIcon(panel, id);
    else
        addIcon(panel, id);
}

let randomState = 0x9e3779b9;
function rnd(limit) {
    randomState ^= randomState << 13;
    randomState >>>= 0;
    randomState ^= randomState >>> 17;
    randomState ^= randomState << 5;
    randomState >>>= 0;
    return randomState % limit;
}

function liveIds(panel) {
    return Object.keys(panel.statusArea)
        .filter(role => role.startsWith(ROLE_PREFIX))
        .map(role => role.slice(ROLE_PREFIX.length));
}

function validate(panel, store, row, marker, gnomeItem) {
    const ids = liveIds(panel).sort();
    const records = store.orderedRecords;

    eq(store.size, ids.length, `${marker}: tracked count`);
    const tracked = records.map(record => record.id).sort();
    eq(JSON.stringify(tracked), JSON.stringify(ids), `${marker}: tracked ids`);

    // The scope filter must never start tracking GNOME's own indicator.
    assert(gnomeItem.parent === panel._rightBox, `${marker}: GNOME item moved`);
    assert(!gnomeItem.destroyed, `${marker}: GNOME item destroyed`);

    const seenContainers = new Set();
    let hiddenCount = 0;
    let visibleCount = 0;

    for (const record of records) {
        assert(panel.statusArea[record.role] === record.button,
            `${marker}: ${record.id} role points elsewhere`);
        assert(record.button.container === record.container,
            `${marker}: ${record.id} container is stale`);
        assert(!record.button.destroyed,
            `${marker}: ${record.id} button was destroyed by us`);
        assert(record.box, `${marker}: ${record.id} has no home box`);
        eq(record.legacy, record.id.startsWith('legacy:'),
            `${marker}: ${record.id} legacy flag`);
        assert(!seenContainers.has(record.container),
            `${marker}: ${record.id} container appears twice in the model`);
        seenContainers.add(record.container);

        const parent = record.container.get_parent();
        assert(parent, `${marker}: ${record.id} container is parentless`);

        if (record.hidden) {
            hiddenCount++;
            assert(parent === row,
                `${marker}: hidden ${record.id} is not in the drawer row`);
            assert(Gio.getHidden().includes(record.id),
                `${marker}: hidden ${record.id} is not persisted`);
        } else {
            visibleCount++;
            assert(parent === record.box,
                `${marker}: visible ${record.id} is not in its box`);
            assert(record.box === panel._rightBox,
                `${marker}: visible ${record.id} left the right box`);
            assert(!Gio.getHidden().includes(record.id),
                `${marker}: visible ${record.id} is still persisted hidden`);
        }
    }

    eq(row.get_n_children(), hiddenCount, `${marker}: drawer child count`);
    const hiddenInOrder = records.filter(record => record.hidden)
        .map(record => record.container);
    const rowChildren = row.get_children();
    for (let i = 0; i < hiddenInOrder.length; i++) {
        assert(rowChildren[i] === hiddenInOrder[i],
            `${marker}: drawer order changed at ${i}`);
    }

    let inBoxes = 0;
    for (const box of [panel._leftBox, panel._centerBox, panel._rightBox]) {
        for (const child of box.get_children())
            if (seenContainers.has(child))
                inBoxes++;
    }
    eq(inBoxes, visibleCount, `${marker}: panel container count`);
    eq(row.get_n_children() + inBoxes, store.size,
        `${marker}: every container is in exactly one place`);

    eq(Gio.subscriptionCount(), 3, `${marker}: D-Bus subscriptions`);
    eq(GLib.pendingTimeouts(), 0, `${marker}: debounce settled`);
    eq(GLib.pendingIdle(), 0, `${marker}: idle queue settled`);
    eq(GLib.pendingSeconds(), 1, `${marker}: exactly one poll`);
}

/* ------------------------------------------------------------------ */

resetEnvironment();
const panel = makePanel();
const row = new Actor('fuzz-row');
const settings = makeSettings();
const logger = makeLogger();

// A GNOME-owned actor in the same box: it must survive every operation.
const gnomeItem = new Actor('gnome-indicator');
gnomeItem.set_accessible_name?.('GNOME');
panel._rightBox.add_child(gnomeItem);
panel.statusArea['calendar'] = {container: gnomeItem};

let store = null;
function boot() {
    store = new IconStore(settings, logger);
    store.setDrawerRow(row);
    store.start();
}

boot();
GLib.flushAll();
validate(panel, store, row, 'initial', gnomeItem);

const used = new Set();
const operations = ['add', 'remove', 'hide', 'show', 'reAddAll', 'reAddOne',
    'settings', 'scan', 'swap', 'teardown', 'hostReorder', 'poll'];

for (let iteration = 0; iteration < ITERATIONS; iteration++) {
    const ids = liveIds(panel);
    const exists = ids.length > 0;
    const op = operations[rnd(operations.length)];
    used.add(op);

    switch (op) {
    case 'add': {
        const missing = IDS.filter(id => !ids.includes(id));
        if (missing.length > 0)
            addAnyIcon(panel, missing[rnd(missing.length)]);
        break;
    }
    case 'remove':
        if (exists)
            removeIcon(panel, ids[rnd(ids.length)]);
        break;
    case 'hide':
        if (exists)
            store.setHidden(ids[rnd(ids.length)], true);
        break;
    case 'show':
        if (exists)
            store.setHidden(ids[rnd(ids.length)], false);
        break;
    case 'reAddAll':
        if (exists)
            reAddAll(panel);
        break;
    case 'reAddOne':
        if (exists)
            reAddIcon(panel, ids[rnd(ids.length)]);
        break;
    case 'settings': {
        const next = IDS.filter(() => rnd(2) === 0);
        if (rnd(4) === 0)
            next.push('not-installed');
        Gio.setHidden(next);
        Gio.emitChanged();
        break;
    }
    case 'scan':
        store.scan();
        break;
    case 'swap':
        if (exists) {
            const id = ids[rnd(ids.length)];
            removeIcon(panel, id);
            addAnyIcon(panel, id);
        }
        break;
    case 'teardown':
        store.setDrawerRow(null);
        store.restoreAll();
        store.destroy();
        boot();
        break;
    case 'hostReorder':
        if (exists) {
            reAddAll(panel);
            Gio.emitChanged('changed::tray-pos');
        }
        break;
    case 'poll':
        GLib.flushSeconds();
        break;
    default:
        throw new Error(`unhandled operation ${op}`);
    }

    GLib.flushAll();
    validate(panel, store, row, `iteration ${iteration} (${op})`, gnomeItem);
}

for (const op of operations) {
    assert(used.has(op), `fuzz never exercised "${op}"`);
}

store.setDrawerRow(null);
store.restoreAll();
store.destroy();
eq(Gio.subscriptionCount(), 0);
eq(GLib.pendingSources(), 0);

print(`fuzz: ${ITERATIONS} iterations passed; all ${operations.length} operations exercised.`);
