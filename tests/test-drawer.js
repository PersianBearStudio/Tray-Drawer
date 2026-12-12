/* Drawer UI tests: panel button wiring, explicit-close behaviour, child menus.
 *
 * Run with: gjs -m test-drawer.js
 */
import {
    resetEnvironment, makePanel, addIcon, addLegacyIcon, removeIcon, childNames,
    makeLogger, makeSettings, ok, summary, eq, eqArr, assert,
    pressOn, releaseOn, keyEvent, eventFor,
} from './support.mjs';
import * as Gio from './stubs/gio.js';
import * as GLib from './stubs/glib.js';
import * as Main from './stubs/main.js';
import * as PopupMenuStub from './stubs/popupMenu.js';
import {Actor} from './stubs/actor.js';
import Clutter from './stubs/clutter.js';
import {IconStore} from './build/iconStore.js';
import {TrayDrawer} from './build/drawer.js';

const UUID = 'tray-drawer@test';

function setup(ids = ['alpha', 'beta'], legacyIds = []) {
    resetEnvironment();
    const panel = makePanel();
    const settings = makeSettings();
    const store = new IconStore(settings, makeLogger());
    store.start();

    for (const id of ids)
        addIcon(panel, id, {label: id});

    for (const id of legacyIds)
        addLegacyIcon(panel, id, {label: id});

    GLib.flushTimeouts();

    const drawer = new TrayDrawer(UUID, settings, makeLogger());
    drawer.connect('toggle-requested', (_drawer, id, hidden) => {
        store.setHidden(id, hidden);
    });
    drawer.refresh(store);
    GLib.flushAll();

    return {panel, settings, store, drawer};
}

function teardown({store, drawer}) {
    // Same order as extension.disable(): home the icons while the row still
    // exists, tear the UI down, then drop the model. Detach the row first in
    // case a test already destroyed the drawer.
    try {
        store.setDrawerRow(null);
        store.restoreAll();
    } catch {
        // The test may already have destroyed the store.
    }
    try {
        drawer.destroy();
    } catch {
        // Already destroyed.
    }
    try {
        store.destroy();
    } catch {
        // Already destroyed.
    }
}

function openDrawer(drawer) {
    drawer._menu.open();
    GLib.flushIdle();
}

function emitCaptured(drawer, event) {
    return drawer._menu.actor.emit('captured-event', event);
}

function itemFor(drawer, needle) {
    return drawer._toggleSection._items.find(item => item.text.includes(needle));
}

function buttonFor(panel, id) {
    return panel.statusArea[`appindicator-${id}`];
}

/* ------------------------------------------------------------------ */
/* Mounting                                                            */
/* ------------------------------------------------------------------ */

ok('mount: the panel button is registered and the menu opts out of menuManager', () => {
    const env = setup();
    const {panel, drawer} = env;

    eq(panel.statusArea[UUID], drawer._button);
    assert(panel._rightBox.get_children().includes(drawer._button.container),
        'the panel item container is in the panel');
    assert(!panel.menuManager.menus.has(drawer._menu),
        'the drawer must not be a menuManager sibling of indicator menus');
    eq(drawer._button.sensitive, true, 'the button is sensitive while icons exist');
    eq(drawer.isOpen, false);

    teardown(env);
});

ok('mount: the toggle list lists every tracked indicator', () => {
    const env = setup(['alpha', 'beta']);
    const {drawer} = env;

    const items = drawer._toggleSection._items;
    eq(items.length, 2);
    assert(items[0].text.includes('alpha'));
    assert(items[1].text.includes('beta'));

    teardown(env);
});

ok('mount: the chevron and accessible name track the open state', () => {
    const env = setup();
    const {drawer} = env;

    eq(drawer._chevron.icon_name, 'pan-down-symbolic');
    eq(drawer._button.get_accessible_name(), 'Open tray drawer');

    openDrawer(drawer);
    eq(drawer._chevron.icon_name, 'pan-up-symbolic');
    eq(drawer._button.get_accessible_name(), 'Close tray drawer');

    drawer.close();
    GLib.flushAll();
    eq(drawer._chevron.icon_name, 'pan-down-symbolic');
    eq(drawer._button.get_accessible_name(), 'Open tray drawer');

    teardown(env);
});

ok('mount: the icon row and the move list are separated only when needed', () => {
    const env = setup();
    const {store, drawer} = env;

    eq(drawer._menu._items[0], drawer._drawerSection);
    eq(drawer._menu._items[1], drawer._separator);
    eq(drawer._menu._items[2], drawer._toggleSection);
    eq(drawer._separator.actor.get_parent(), drawer._menu.box);
    eq(drawer._row.visible, false, 'an empty icon row takes no space');
    eq(drawer._separator.actor.visible, false,
        'no divider without a row to separate');

    store.setHidden('alpha', true);
    drawer.refresh(store);
    GLib.flushAll();

    eq(drawer._row.visible, true);
    eq(drawer._separator.actor.visible, true);
    eq(drawer._toggleSection._items.length, 2,
        'the move list remains available in both states');

    teardown(env);
});

/* ------------------------------------------------------------------ */
/* Toggling                                                           */
/* ------------------------------------------------------------------ */

ok('toggles: activating an item hides and then shows the icon', () => {
    const env = setup();
    const {panel, store, drawer} = env;

    itemFor(drawer, 'alpha').activate();
    GLib.flushAll();

    const record = store.orderedRecords.find(r => r.id === 'alpha');
    eq(record.hidden, true);
    eq(record.container.get_parent(), drawer._row);
    eqArr(childNames(drawer._row), ['container:alpha']);

    itemFor(drawer, 'alpha').activate();
    GLib.flushAll();
    eq(record.hidden, false);
    eq(record.container.get_parent(), panel._rightBox);

    teardown(env);
});

ok('toggles: a stale item asks the model for the current state', () => {
    const env = setup();
    const {panel, store, drawer} = env;

    // The rendered item still says "Hide alpha", but alpha is already hidden
    // by a change that has not been rendered yet. Activating it must ask to
    // show alpha, not blindly invert the stale text.
    const stale = itemFor(drawer, 'alpha');
    store.setHidden('alpha', true);
    GLib.flushAll();

    let requested = null;
    drawer.connect('toggle-requested', (_drawer, id, hidden) => {
        requested = {id, hidden};
    });
    stale.activate();

    eq(requested?.id, 'alpha');
    eq(requested?.hidden, false);
    eq(store.orderedRecords.find(r => r.id === 'alpha').hidden, false);
    eq(buttonFor(panel, 'alpha').container.get_parent(), panel._rightBox);

    teardown(env);
});

ok('toggles: the location dot marks exactly the action for a drawer icon', () => {
    const env = setup(['alpha', 'beta']);
    const {store, drawer} = env;

    const panelItem = itemFor(drawer, 'alpha');
    eq(panelItem.text, 'Move “alpha” to the drawer');
    eq(panelItem._ornament, PopupMenuStub.Ornament.HIDDEN);
    eq(panelItem._ornamentIcon.visible, false,
        'a panel icon has no dot');
    eq(panelItem._ornamentIcon.get_parent(), panelItem.actor,
        'the dot lives in the standard menu ornament slot');

    panelItem.activate();
    drawer.refresh(store);
    GLib.flushAll();

    const drawerItem = itemFor(drawer, 'alpha');
    eq(drawerItem.text, 'Move “alpha” to the panel');
    eq(drawerItem._ornament, PopupMenuStub.Ornament.DOT);
    eq(drawerItem._ornamentIcon.visible, true,
        'a drawer icon carries the dot');
    eq(drawerItem._ornamentIcon.icon_name, 'ornament-dot-checked-symbolic');
    eq(itemFor(drawer, 'beta')._ornament, PopupMenuStub.Ornament.HIDDEN,
        'a different panel icon still has no dot');

    // Reopening the menu must not accumulate stale indicators.
    openDrawer(drawer);
    drawer.close();
    GLib.flushAll();
    openDrawer(drawer);
    eq(itemFor(drawer, 'alpha')._ornament, PopupMenuStub.Ornament.DOT);
    eq(itemFor(drawer, 'beta')._ornament, PopupMenuStub.Ornament.HIDDEN);

    const ornaments = itemFor(drawer, 'alpha').actor.get_children()
        .filter(child => child.name.startsWith('ornament:'));
    eq(ornaments.length, 1, 'reopening leaves one ornament slot, not duplicates');
    drawer.close();
    GLib.flushAll();

    // The menu action itself moves the icon; refresh() is what the extension
    // does on the store's 'changed' signal, and the dot follows the model.
    itemFor(drawer, 'alpha').activate();
    drawer.refresh(store);
    GLib.flushAll();
    eq(itemFor(drawer, 'alpha')._ornament, PopupMenuStub.Ornament.HIDDEN,
        'moving the icon back to the panel removes the dot');
    eq(itemFor(drawer, 'alpha').text, 'Move “alpha” to the drawer');

    teardown(env);
});

ok('toggles: legacy icons are listed and move in both directions', () => {
    const legacyId = 'legacy:Bitwarden-app:0';
    const env = setup(['alpha'], [legacyId]);
    const {panel, store, drawer} = env;

    const item = itemFor(drawer, legacyId);
    assert(item, 'the legacy icon has a move row');
    assert(item.text.includes('to the drawer'));

    item.activate();
    GLib.flushAll();
    const record = store.orderedRecords.find(r => r.id === legacyId);
    eq(record.hidden, true);
    eq(record.container.get_parent(), drawer._row);
    eqArr(Gio.getHidden(), [legacyId]);

    itemFor(drawer, legacyId).activate();
    GLib.flushAll();
    eq(record.hidden, false);
    eq(record.container.get_parent(), panel._rightBox);
    eqArr(Gio.getHidden(), []);

    teardown(env);
});

/* ------------------------------------------------------------------ */
/* Explicit close                                                      */
/* ------------------------------------------------------------------ */

ok('close: the chevron closes and suppresses the same-press reopen', () => {
    const env = setup();
    const {drawer} = env;

    openDrawer(drawer);
    eq(drawer.isOpen, true);
    eq(Main.modalCount(), 1);

    const result = emitCaptured(drawer, pressOn(drawer._button));
    eq(result, Clutter.EVENT_STOP, 'the chevron press is consumed');
    eq(drawer.isOpen, false);
    eq(Main.modalCount(), 0);
    assert(drawer._chevronPress, 'the gesture-reopen guard is armed');

    // PanelMenu.Button's click gesture may still toggle the menu open for the
    // same press. That open must be undone and must not leave a grab behind.
    drawer._menu.open();
    eq(drawer.isOpen, true, 'the gesture did reopen us in this simulation');
    eq(Main.modalCount(), 0, 'a suppressed open pushes no grab');
    GLib.flushIdle();
    eq(drawer.isOpen, false, 'the suppressed open is closed again');
    eq(Main.modalCount(), 0);

    // A later, genuine open is not swallowed by the guard.
    openDrawer(drawer);
    eq(drawer.isOpen, true);
    eq(Main.modalCount(), 1);

    teardown(env);
});

ok('close: an outside press closes and the press continues', () => {
    const env = setup();
    const {drawer} = env;
    openDrawer(drawer);

    const outside = new Actor('desktop');
    const result = emitCaptured(drawer, pressOn(outside));
    eq(result, Clutter.EVENT_PROPAGATE, 'the press is not swallowed');
    eq(drawer.isOpen, false);
    eq(Main.modalCount(), 0);

    teardown(env);
});

ok('close: pressing inside the drawer or a toggle row does not close it', () => {
    const env = setup();
    const {store, drawer} = env;
    store.setHidden('alpha', true);
    drawer.refresh(store);
    GLib.flushAll();
    openDrawer(drawer);

    const iconContainer = store.orderedRecords
        .find(r => r.id === 'alpha').container;
    eq(emitCaptured(drawer, pressOn(iconContainer)), Clutter.EVENT_PROPAGATE);
    eq(drawer.isOpen, true);

    const toggleActor = drawer._toggleSection.box.get_children()[0];
    eq(emitCaptured(drawer, pressOn(toggleActor)), Clutter.EVENT_PROPAGATE);
    eq(drawer.isOpen, true);

    // Pointer-leave is deliberately not a close gesture any more.
    drawer._row.emit('notify::hover');
    eq(drawer.isOpen, true);
    eq(drawer._row.handlerCount('notify::hover'), 0);

    teardown(env);
});

ok('close: Escape closes the drawer', () => {
    const env = setup();
    const {drawer} = env;
    openDrawer(drawer);

    const result = emitCaptured(drawer, keyEvent(Clutter.KEY_Escape));
    eq(result, Clutter.EVENT_STOP);
    eq(drawer.isOpen, false);
    eq(Main.modalCount(), 0);

    teardown(env);
});

/* ------------------------------------------------------------------ */
/* Legacy icon clicks                                                  */
/* ------------------------------------------------------------------ */

ok('legacy clicks: primary and middle clicks still reach the host', () => {
    const legacyId = 'legacy:Bitwarden-app:0';
    const env = setup(['alpha'], [legacyId]);
    const {panel, store, drawer} = env;
    store.setHidden(legacyId, true);
    drawer.refresh(store);
    GLib.flushAll();
    openDrawer(drawer);

    const button = buttonFor(panel, legacyId);
    eq(button.nativeClicks.length, 0);

    eq(emitCaptured(drawer, pressOn(button)), Clutter.EVENT_PROPAGATE);
    const primary = releaseOn(button);
    eq(emitCaptured(drawer, primary), Clutter.EVENT_PROPAGATE);
    button.emit('button-release-event', primary);
    eqArr(button.nativeClicks, [Clutter.BUTTON_PRIMARY],
        'the host still receives a normal left click');

    eq(emitCaptured(drawer, pressOn(button, Clutter.BUTTON_MIDDLE)),
        Clutter.EVENT_PROPAGATE);
    const middle = releaseOn(button, Clutter.BUTTON_MIDDLE);
    eq(emitCaptured(drawer, middle), Clutter.EVENT_PROPAGATE);
    button.emit('button-release-event', middle);
    eqArr(button.nativeClicks,
        [Clutter.BUTTON_PRIMARY, Clutter.BUTTON_MIDDLE],
        'middle click is not caught by the secondary-click policy');
    eq(drawer.isOpen, true);
    eq(button.handlerCount('button-release-event'), 1,
        'the drawer added no handler to the host icon');

    teardown(env);
});

ok('legacy clicks: secondary clicks are suppressed inside the drawer', () => {
    const legacyId = 'legacy:Bitwarden-app:0';
    const env = setup(['alpha'], [legacyId]);
    const {panel, store, drawer} = env;
    store.setHidden(legacyId, true);
    drawer.refresh(store);
    GLib.flushAll();
    openDrawer(drawer);

    const button = buttonFor(panel, legacyId);
    eq(emitCaptured(drawer, pressOn(button, Clutter.BUTTON_SECONDARY)),
        Clutter.EVENT_STOP, 'the native press is consumed');
    eq(emitCaptured(drawer, releaseOn(button, Clutter.BUTTON_SECONDARY)),
        Clutter.EVENT_STOP, 'the native release is consumed too');

    eqArr(button.nativeClicks, [],
        'the X11 window never sees the click that would open its menu');
    eq(button.menu.isOpen, false, 'no fake shell menu is substituted');
    eq(drawer.isOpen, true, 'the drawer stays open');

    teardown(env);
});

ok('legacy clicks: SNI secondary clicks are not caught by the legacy policy', () => {
    const env = setup(['alpha']);
    const {panel, store, drawer} = env;
    store.setHidden('alpha', true);
    drawer.refresh(store);
    GLib.flushAll();
    openDrawer(drawer);

    const button = buttonFor(panel, 'alpha');
    eq(emitCaptured(drawer, pressOn(button, Clutter.BUTTON_SECONDARY)),
        Clutter.EVENT_PROPAGATE, 'the host still handles SNI right-click');
    eq(emitCaptured(drawer, releaseOn(button, Clutter.BUTTON_SECONDARY)),
        Clutter.EVENT_PROPAGATE);
    eq(drawer.isOpen, true);

    teardown(env);
});

/* ------------------------------------------------------------------ */
/* Child indicator menus                                               */
/* ------------------------------------------------------------------ */

ok('child menus: a click inside an indicator menu keeps the drawer open', () => {
    const env = setup();
    const {panel, store, drawer} = env;
    store.setHidden('alpha', true);
    drawer.refresh(store);
    GLib.flushAll();
    openDrawer(drawer);

    const child = buttonFor(panel, 'alpha').menu;
    child.open();
    eq(emitCaptured(drawer, pressOn(child.box)), Clutter.EVENT_PROPAGATE);
    eq(drawer.isOpen, true, 'the drawer survives interacting with its icon');
    eq(child.isOpen, true);

    teardown(env);
});

ok('child menus: an open indicator menu is raised above the drawer surface', () => {
    const env = setup();
    const {panel, store, drawer} = env;
    store.setHidden('alpha', true);
    drawer.refresh(store);
    GLib.flushAll();
    openDrawer(drawer);

    const child = buttonFor(panel, 'alpha').menu;
    child.open();

    eq(child.actor.get_parent(), Main.uiGroup,
        'indicator menus stay shell popups, not drawer children');
    eq(drawer._menu.actor.get_parent(), Main.uiGroup);

    const children = Main.uiGroup.get_children();
    assert(children.indexOf(child.actor) > children.indexOf(drawer._menu.actor),
        'the open child menu is above the drawer in the shell popup layer');
    eq(drawer.isOpen, true);
    eq(Main.modalCount(), 1, 'the drawer keeps its own grab');

    teardown(env);
});

ok('child menus: closing the drawer closes an open indicator menu', () => {
    const env = setup();
    const {panel, store, drawer} = env;
    store.setHidden('alpha', true);
    drawer.refresh(store);
    GLib.flushAll();
    openDrawer(drawer);

    const child = buttonFor(panel, 'alpha').menu;
    child.open();

    const result = emitCaptured(drawer, keyEvent(Clutter.KEY_Escape));
    eq(result, Clutter.EVENT_STOP);
    eq(drawer.isOpen, false);
    eq(child.isOpen, false, 'no dangling child popup over a closed drawer');
    eq(Main.modalCount(), 0);

    teardown(env);
});

ok('child menus: an outside press closes both the drawer and its child menu', () => {
    const env = setup();
    const {panel, store, drawer} = env;
    store.setHidden('alpha', true);
    drawer.refresh(store);
    GLib.flushAll();
    openDrawer(drawer);

    const child = buttonFor(panel, 'alpha').menu;
    child.open();

    emitCaptured(drawer, pressOn(new Actor('desktop')));
    eq(drawer.isOpen, false);
    eq(child.isOpen, false);
    eq(Main.modalCount(), 0);

    teardown(env);
});

ok('child menus: a menu replaced by the host is followed live', () => {
    const env = setup();
    const {panel, store, drawer} = env;
    store.setHidden('alpha', true);
    drawer.refresh(store);
    GLib.flushAll();
    openDrawer(drawer);

    const button = buttonFor(panel, 'alpha');
    const oldMenu = button.menu;
    const newMenu = new PopupMenuStub.PopupMenu(button);
    button.menu = newMenu;

    newMenu.open();
    eq(emitCaptured(drawer, pressOn(newMenu.box)), Clutter.EVENT_PROPAGATE);
    eq(drawer.isOpen, true, 'the live menu, not the cached one, is recognised');

    drawer.close();
    GLib.flushAll();
    eq(newMenu.isOpen, false, 'closing the drawer closes the live menu');
    eq(oldMenu.isOpen, false);
    eq(Main.modalCount(), 0);

    teardown(env);
});

/* ------------------------------------------------------------------ */
/* Teardown                                                            */
/* ------------------------------------------------------------------ */

ok('teardown: destroying an open drawer closes child popups and releases the grab', () => {
    const env = setup();
    const {panel, store, drawer} = env;
    store.setHidden('alpha', true);
    drawer.refresh(store);
    GLib.flushAll();
    openDrawer(drawer);

    const button = buttonFor(panel, 'alpha');
    button.menu.open();
    eq(Main.modalCount(), 1);

    drawer.destroy();
    eq(Main.modalCount(), 0);
    eq(button.menu.isOpen, false);
    eq(panel.statusArea[UUID], undefined, 'the panel role is released');
    eq(button.destroyed, false, 'the host icon was not destroyed');
    eq(button.container.get_parent(), panel._rightBox,
        'a drawer teardown without restoreAll still returns the icon');

    teardown(env);
});

ok('teardown: the drawer is safe to destroy twice', () => {
    const env = setup();
    const {drawer} = env;
    drawer.destroy();
    drawer.destroy();
    eq(drawer.isOpen, false);
    teardown(env);
});

summary();
