/* Shared fixtures and a tiny test runner. */
import {Actor} from './stubs/actor.js';
import * as Main from './stubs/main.js';
import * as Gio from './stubs/gio.js';
import * as GLib from './stubs/glib.js';
import * as PopupMenu from './stubs/popupMenu.js';
import {Button} from './stubs/panelMenu.js';
import Clutter from './stubs/clutter.js';
import System from 'system';

/* ------------------------------------------------------------------ */
/* Assertions and runner                                               */
/* ------------------------------------------------------------------ */

export function assert(condition, message = 'assertion failed') {
    if (!condition)
        throw new Error(message);
}

export function eq(actual, expected, message = 'values differ') {
    if (actual !== expected)
        throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

export function eqArr(actual, expected, message = 'arrays differ') {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b)
        throw new Error(`${message}: expected ${b}, got ${a}`);
}

let passed = 0;
let failed = 0;

export function ok(name, fn) {
    try {
        fn();
        passed++;
        print(`ok ${passed} - ${name}`);
    } catch (e) {
        failed++;
        print(`FAIL ${name}\n  ${e.message}`);
        if (e.stack)
            print(`  ${e.stack.split('\n').slice(1, 4).join('\n  ')}`);
    }
}

export function summary() {
    print(failed === 0
        ? `\nAll ${passed} tests passed.`
        : `\n${failed} FAILED (of ${passed + failed}).`);
    if (failed > 0)
        System.exit(1);
}

/* ------------------------------------------------------------------ */
/* Environment                                                         */
/* ------------------------------------------------------------------ */

export function resetEnvironment() {
    GLib.reset();
    Gio.reset();
    Main.resetMain();
    Main.setPanel(null);

    // GNOME Shell code uses the `global` alias; GJS provides it inside the
    // shell. Give the same object an ES-module-visible `stage`.
    globalThis.global = globalThis;
    globalThis.stage = {get_event_actor: event => event?.targetActor ?? null};
}

export function makeLogger() {
    const messages = [];
    const logger = {
        messages,
        debug: (...args) => messages.push({level: 'debug', text: args.join(' ')}),
        info: (...args) => messages.push({level: 'info', text: args.join(' ')}),
        warn: (...args) => messages.push({level: 'warn', text: args.join(' ')}),
        error: (...args) => messages.push({level: 'error', text: args.join(' ')}),
        log: (...args) => messages.push({level: 'log', text: args.join(' ')}),
    };
    return logger;
}

export function makeSettings() {
    return new Gio.Settings();
}

/* ------------------------------------------------------------------ */
/* A real-enough panel and host                                        */
/* ------------------------------------------------------------------ */

export function makePanel() {
    const panel = {
        _leftBox: new Actor('left-box'),
        _centerBox: new Actor('center-box'),
        _rightBox: new Actor('right-box'),
        statusArea: {},
        menuManager: {
            menus: new Set(),
            addMenu(menu) {
                this.menus.add(menu);
            },
            removeMenu(menu) {
                this.menus.delete(menu);
            },
        },

        addToStatusArea(role, button, position = 0, boxName = 'right') {
            if (this.statusArea[role])
                throw new Error(`role conflict: ${role}`);

            this.statusArea[role] = button;
            const box = this[`_${boxName}Box`] ?? this._rightBox;

            // Panel._addToPanelBox() does exactly this: show the wrapper, pull
            // it out of any old parent, and insert it at the requested index.
            const container = button.container;
            container.show();
            const parent = container.get_parent();
            if (parent)
                parent.remove_child(container);
            box.insert_child_at_index(container, position);

            button.connect('destroy', () => {
                delete this.statusArea[role];
            });

            if (button.menu) {
                this.menuManager.addMenu(button.menu);
                button.menu.connect('destroy', () => {
                    this.menuManager.removeMenu(button.menu);
                });
            }

            return button;
        },
    };

    Main.setPanel(panel);
    return panel;
}

/** Add an icon the way an AppIndicator host does. */
export function addIcon(panel, id, {label = null, menu = true} = {}) {
    const button = new Button(0.5, label ?? id, !menu);
    button.set_accessible_name(label ?? id);
    panel.addToStatusArea(`appindicator-${id}`, button, 1, 'right');
    return button;
}

/**
 * Add an XEmbed/X11 legacy icon the way the host does.
 *
 * `dontCreateMenu` gives the button a PopupDummyMenu whose actor is the button
 * itself, and the host forwards button releases to the X11 window. The stub
 * records those forwarded clicks so a test can prove the drawer did or did not
 * consume them before the host saw them.
 */
export function addLegacyIcon(panel, id, {label = null} = {}) {
    const button = new Button(0.5, label ?? id, true);
    button.menu = new PopupMenu.PopupDummyMenu(button);
    button.nativeClicks = [];
    button.connect('button-release-event', (_actor, event) => {
        button.nativeClicks.push(event.get_button());
    });
    panel.addToStatusArea(`appindicator-${id}`, button, 1, 'right');
    return button;
}

/** The host's own tray-pos re-registration path: yank and re-insert. */
export function reAddAll(panel, boxName = 'right') {
    const box = panel[`_${boxName}Box`] ?? panel._rightBox;

    for (const role of Object.keys(panel.statusArea)) {
        if (!role.startsWith('appindicator-'))
            continue;
        const container = panel.statusArea[role].container;
        const parent = container.get_parent();
        if (parent)
            parent.remove_child(container);
        container.show();
        box.insert_child_at_index(container, 1);
    }
}

/** Move one icon the way the host does on an external layout change. */
export function reAddIcon(panel, id, boxName = 'right') {
    const button = panel.statusArea[`appindicator-${id}`];
    if (!button)
        return;
    const box = panel[`_${boxName}Box`] ?? panel._rightBox;
    const container = button.container;
    const parent = container.get_parent();
    if (parent)
        parent.remove_child(container);
    container.show();
    box.insert_child_at_index(container, 1);
}

/** What happens when the app quits or the host is disabled. */
export function removeIcon(panel, id) {
    panel.statusArea[`appindicator-${id}`]?.destroy();
}

/** Names of an actor's children, for order assertions. */
export function childNames(actor) {
    return actor.get_children().map(child => child.name);
}

/* ------------------------------------------------------------------ */
/* Events for the drawer's captured-event handler                      */
/* ------------------------------------------------------------------ */

export function eventFor(type, target, key = 0, button = 0) {
    return {
        targetActor: target,
        type: () => type,
        get_key_symbol: () => key,
        get_button: () => button,
    };
}

export function pressOn(target, button = Clutter.BUTTON_PRIMARY) {
    return eventFor(Clutter.EventType.BUTTON_PRESS, target, 0, button);
}

export function releaseOn(target, button = Clutter.BUTTON_PRIMARY) {
    return eventFor(Clutter.EventType.BUTTON_RELEASE, target, 0, button);
}

export function touchOn(target) {
    return eventFor(Clutter.EventType.TOUCH_BEGIN, target);
}

export function keyEvent(key) {
    return eventFor(Clutter.EventType.KEY_PRESS, null, key);
}
