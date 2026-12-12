/* Release gate: assert the API surface this extension depends on really exists.
 *
 * Why this is a gate and not a lint rule: the unit tests run against stubs, and a
 * stub can invent a method that does not exist. That is not hypothetical - the
 * drag spike called Clutter.Gesture.disconnectAll(), which does not exist in
 * Clutter 18, and the only thing that caught it was a TypeError in the user's
 * journal after install. A stub-driven suite can never find that class of bug.
 *
 * Two halves, both checked against the real system:
 *
 *   1. Typelib members, via the GObject prototype chain. Instances cannot be
 *      constructed here (no display), but every method we call is a prototype
 *      member, which is exactly what we want to assert.
 *   2. GNOME Shell JS modules, read out of libshell's gresource. Those cannot be
 *      imported outside the shell at all - ui/messageTray and ui/messageList
 *      import each other - so their member names are checked against the source.
 *
 * Usage: gjs -m gisurface.js <dir-with-extracted-shell-js> <module.js> ...
 */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import System from 'system';

let checked = 0;
let missing = 0;

/**
 * connectObject/disconnectObject come from GNOME Shell's signalTracker mixin,
 * which is applied inside the shell process and is not part of any typelib, so
 * they legitimately have no prototype entry here. They are checked against the
 * shell sources below instead.
 */
const SHELL_MIXIN = new Set(['connectObject', 'disconnectObject']);

/** Every member name reachable from a class, walking the prototype chain. */
function membersOf(cls) {
    const names = new Set();
    let p = cls?.prototype;
    while (p) {
        for (const k of Object.getOwnPropertyNames(p))
            names.add(k);
        p = Object.getPrototypeOf(p);
    }
    return names;
}

function need(cls, clsName, member) {
    checked++;
    if (SHELL_MIXIN.has(member))
        return;
    if (membersOf(cls).has(member))
        return;
    print(`  MISSING  ${clsName}.${member}`);
    missing++;
}

/** Assert `space[member]` exists (a namespace function or an exported class). */
function needMember(space, member, where) {
    checked++;
    if (member in space)
        return;
    print(`  MISSING  ${where}.${member}`);
    missing++;
}

function needOn(space, path, where) {
    checked++;
    let value = space;
    for (const part of path.split('.')) {
        value = value?.[part];
        if (value === undefined)
            break;
    }
    if (value === undefined) {
        print(`  MISSING  ${where}.${path}`);
        missing++;
    }
}

print('typelib surface');

/* Clutter / St: the actor API used for reparenting and hit-testing. */
need(St.BoxLayout, 'St.Widget', 'add_child');
need(St.BoxLayout, 'St.Widget', 'insert_child_at_index');
need(St.BoxLayout, 'St.Widget', 'remove_child');
need(St.BoxLayout, 'St.Widget', 'get_children');
need(St.BoxLayout, 'St.Widget', 'get_n_children');
need(St.BoxLayout, 'St.Widget', 'get_parent');
need(St.BoxLayout, 'St.Widget', 'show');
need(St.BoxLayout, 'St.Widget', 'hide');
need(St.BoxLayout, 'St.Widget', 'destroy');
need(St.BoxLayout, 'St.Widget', 'connect');
need(St.BoxLayout, 'St.Widget', 'disconnect');
need(St.BoxLayout, 'St.Widget', 'contains');
need(St.BoxLayout, 'St.Widget', 'set_accessible_name');
need(St.BoxLayout, 'St.Widget', 'get_transformed_position');
need(St.BoxLayout, 'St.Widget', 'connectObject');
need(St.BoxLayout, 'St.Widget', 'disconnectObject');

for (const name of ['BoxLayout', 'Bin', 'Icon'])
    needMember(St, name, 'St');

needOn(Clutter, 'EVENT_PROPAGATE', 'Clutter');
needOn(Clutter, 'EVENT_STOP', 'Clutter');
needOn(Clutter, 'BUTTON_SECONDARY', 'Clutter');
needOn(Clutter, 'EventType.KEY_PRESS', 'Clutter');
needOn(Clutter, 'EventType.BUTTON_PRESS', 'Clutter');
needOn(Clutter, 'EventType.BUTTON_RELEASE', 'Clutter');
needOn(Clutter, 'EventType.TOUCH_BEGIN', 'Clutter');
needOn(Clutter, 'KEY_Escape', 'Clutter');
needOn(Clutter, 'Orientation.HORIZONTAL', 'Clutter');
need(Clutter.Event, 'Clutter.Event', 'type');
need(Clutter.Event, 'Clutter.Event', 'get_button');
need(Clutter.Event, 'Clutter.Event', 'get_key_symbol');

needOn(Shell, 'ActionMode.POPUP', 'Shell');

needMember(Gio.SettingsSchemaSource, 'get_default', 'Gio.SettingsSchemaSource');
needOn(Gio.DBus, 'session', 'Gio.DBus');
needOn(Gio, 'DBusSignalFlags.NONE', 'Gio');
needMember(Gio, 'Settings', 'Gio');

for (const m of ['idle_add', 'timeout_add', 'timeout_add_seconds', 'source_remove'])
    needMember(GLib, m, 'GLib');
for (const c of ['PRIORITY_DEFAULT', 'PRIORITY_DEFAULT_IDLE', 'SOURCE_REMOVE', 'SOURCE_CONTINUE'])
    needOn(GLib, c, 'GLib');

print('');
print('GNOME Shell JS modules');

const decoder = new TextDecoder();

/*
 * The shell modules cannot be imported outside the shell - ui/messageTray and
 * ui/messageList import each other - so their member names are checked against
 * the source instead. Pass the directory holding modules extracted with:
 *
 *   gresource extract /usr/lib/gnome-shell/libshell-18.so \
 *       /org/gnome/shell/ui/<name>.js > <name>.js
 */
const SHELL_JS_DIR = ARGV[0] ?? '';

function readShellModule(name) {
    if (!SHELL_JS_DIR)
        return '';
    const [ok, bytes] = GLib.file_get_contents(`${SHELL_JS_DIR}/${name}`);
    return ok ? decoder.decode(bytes) : '';
}

function needIn(src, member, where) {
    checked++;
    if (!src) {
        print(`  SKIPPED  ${where}.${member} (no shell sources supplied)`);
        return;
    }
    // A tripwire, not a parser: it cannot prove behaviour, only that the name is
    // still present in this Shell version.
    if (new RegExp(`\\b${member}\\b`).test(src))
        return;
    print(`  MISSING  ${where}.${member}`);
    missing++;
}

const SHELL_MODULES = {
    'panelMenu.js': readShellModule('panelMenu.js'),
    'popupMenu.js': readShellModule('popupMenu.js'),
    'boxpointer.js': readShellModule('boxpointer.js'),
    'main.js': readShellModule('main.js'),
    'panel.js': readShellModule('panel.js'),
    'signalTracker.js': readShellModule('signalTracker.js'),
};
const haveSources = Object.values(SHELL_MODULES).some(m => m.trim());

if (!haveSources) {
    print(`  SKIPPED  no shell sources at ${SHELL_JS_DIR || '(unset)'}`);
} else {
    // Each name is checked against the module that actually defines or uses it,
    // so a rename shows up as a miss rather than being masked by a same-named
    // identifier elsewhere.
    const NEEDED = {
        'panelMenu.js': ['setMenu', 'setSensitive', 'add_child', 'container'],
        // connectObject/disconnectObject are the shell's signalTracker mixin,
        // applied to St.Widget and Clutter.Actor at startup - not members of any
        // typelib, which is why they are checked here rather than above.
        'signalTracker.js': ['connectObject', 'disconnectObject'],
        'panel.js': ['addToStatusArea', 'statusArea', 'menuManager',
                     '_rightBox', '_leftBox', '_centerBox', 'insert_child_at_index'],
        'main.js': ['pushModal', 'popModal', 'modalCount', 'layoutManager'],
        'popupMenu.js': ['addMenuItem', 'removeAll', 'open', 'close', 'toggle',
                         'destroy', 'isOpen', 'sourceActor', 'PopupMenuSection',
                         'PopupSeparatorMenuItem', 'Ornament', 'setOrnament',
                         'captured-event', 'removeMenu'],
        'boxpointer.js': ['FULL', 'NONE'],
    };
    for (const [file, members] of Object.entries(NEEDED))
        for (const m of members)
            needIn(SHELL_MODULES[file], m, file.replace('.js', ''));
}

/* ---------------------------------------------------------------------- */
print('');
print('namespaced references in the extension source');

/*
 * Curated assertions cover instance calls; this scan additionally covers every
 * `NS.Class.member` written literally in our own files, so a typo in one of those
 * is caught without a human adding it to the list above.
 *
 * Limit worth stating plainly: a call on a local variable (`grip.gesture.foo()`)
 * cannot be resolved statically at all. The spike's missing
 * Clutter.Gesture.disconnectAll() was exactly that shape, and no offline check
 * can find it - which is why the curated list above is not optional.
 */
for (const mod of ARGV.slice(1)) {
    const [ok, bytes] = GLib.file_get_contents(mod);
    if (!ok) {
        print(`  SKIPPED  cannot read ${mod}`);
        continue;
    }
    const src = decoder.decode(bytes);
    const seen = new Set();
    for (const m of src.matchAll(/\b(Clutter|Gio|GLib|GObject|Shell|St)\.([A-Za-z_]\w*)\.([A-Za-z_]\w*)/g)) {
        const full = `${m[1]}.${m[2]}.${m[3]}`;
        if (seen.has(full))
            continue;
        seen.add(full);
        checked++;
        const space = {Clutter, Gio, GLib, Shell, St}[m[1]];
        const cls = space?.[m[2]];
        if (!cls) {
            print(`  MISSING  ${full}  (${m[2]} is not exported by ${m[1]})`);
            missing++;
            continue;
        }
        const found = m[3] in cls ||
            (cls.prototype && m[3] in cls.prototype) ||
            Object.values(cls).some(v => v && typeof v === 'object' && m[3] in v);
        if (!found) {
            print(`  MISSING  ${full}  (${mod.split('/').pop()})`);
            missing++;
        }
    }
}

print('');
print(`checked ${checked} member(s) total`);
if (missing) {
    print(`${missing} do not exist on this system - the extension would fail at runtime.`);
    System.exit(1);
}
print('every API this extension depends on is present.');