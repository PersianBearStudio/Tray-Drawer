/* PopupMenu stand-in with enough structure for the drawer's hit-testing.
 *
 * menu.actor
 *   `- box
 *        |- section.box   (the drawer's icon row)
 *        `- item.actor    (toggle entries)
 */
import {Actor} from './actor.js';
import {EventEmitter} from './signals.js';

/** Mirrors js/ui/popupMenu.js. */
export const Ornament = {
    NONE: 0,
    DOT: 1,
    CHECK: 2,
    HIDDEN: 3,
    NO_DOT: 4,
};

export class PopupMenuItem extends EventEmitter {
    constructor(text = '', _params = {}) {
        super();
        this.actor = new Actor(`item:${text}`);
        this.label = {text};
        this.text = text;
        this._ornament = Ornament.HIDDEN;
        this._ornamentIcon = new Actor(`ornament:${text}`);
        this._ornamentIcon.visible = false;
        this.actor.add_child(this._ornamentIcon);
    }

    setOrnament(ornament) {
        if (ornament === this._ornament)
            return;
        this._ornament = ornament;
        if (ornament === Ornament.DOT)
            this._ornamentIcon.icon_name = 'ornament-dot-checked-symbolic';
        else if (ornament === Ornament.NO_DOT)
            this._ornamentIcon.icon_name = 'ornament-dot-unchecked-symbolic';
        else if (ornament === Ornament.CHECK)
            this._ornamentIcon.icon_name = 'ornament-check-symbolic';
        else
            this._ornamentIcon.icon_name = '';
        this._ornamentIcon.visible = ornament !== Ornament.HIDDEN;
    }

    activate() {
        this.emit('activate');
    }

    destroy() {
        this.actor.destroy();
    }
}

export class PopupSeparatorMenuItem extends EventEmitter {
    constructor(text = '') {
        super();
        this.actor = new Actor(`separator:${text}`);
        this.label = {text};
    }

    destroy() {
        this.actor.destroy();
    }
}

export class PopupMenuSection extends EventEmitter {
    constructor() {
        super();
        this.box = new Actor('menu-section');
        this._items = [];
    }

    addMenuItem(item) {
        this._items.push(item);
        const actor = item.actor ?? item.box;
        if (actor)
            this.box.add_child(actor);
    }

    removeAll() {
        for (const item of this._items)
            item.destroy?.();
        this._items = [];
        this.box.remove_all_children();
    }

    destroy() {
        this.removeAll();
        this.box.destroy();
    }
}

export class PopupMenu extends EventEmitter {
    constructor(sourceActor = null, _arrowAlignment = 0, _side = 0) {
        super();
        this.sourceActor = sourceActor;
        this.actor = new Actor('popup-menu');
        this.box = new Actor('popup-menu-box');
        this.actor.add_child(this.box);
        this.isOpen = false;
        this._items = [];
    }

    addMenuItem(item) {
        this._items.push(item);
        const actor = item.actor ?? item.box;
        if (actor)
            this.box.add_child(actor);
    }

    removeAll() {
        for (const item of this._items)
            item.destroy?.();
        this._items = [];
        this.box.remove_all_children();
    }

    open(_animate = true, onComplete = null) {
        if (this.isOpen)
            return;
        this.isOpen = true;

        // PopupMenu.open() raises the actor within Main.uiGroup. Keep that
        // behaviour in the stub so stacking tests exercise the real contract.
        this.actor.get_parent()?.set_child_above_sibling(this.actor, null);

        this.emit('open-state-changed', true);
        onComplete?.();
    }

    close(_animate = true) {
        if (!this.isOpen)
            return;
        this.isOpen = false;
        this.emit('open-state-changed', false);
    }

    toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    destroy() {
        this.close();
        this.removeAll();
        this.actor.destroy();
        this.emit('destroy');
    }
}

/** The menu-less pseudo-menu the host gives passive tray icons. */
export class PopupDummyMenu extends EventEmitter {
    constructor(button) {
        super();
        this.sourceActor = button;
        this.actor = button;
        this.isOpen = false;
    }

    open() {
        this.isOpen = true;
        this.emit('open-state-changed', true);
    }

    close() {
        if (!this.isOpen)
            return;
        this.isOpen = false;
        this.emit('open-state-changed', false);
    }

    toggle() {
        this.isOpen ? this.close() : this.open();
    }

    destroy() {
        this.emit('destroy');
    }
}
