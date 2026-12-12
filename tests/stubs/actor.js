/* Minimal Clutter/St actor tree for the tests.
 *
 * It deliberately models the parts that matter to Tray Drawer: parent/child
 * relationships, containment, visibility, destroy propagation, and the
 * child-added/child-removed signals the store uses as its fast repair path.
 */
import {EventEmitter} from './signals.js';

let nextActorId = 1;

export class Actor extends EventEmitter {
    constructor(name = 'actor') {
        super();
        this.actorId = nextActorId++;
        this.name = name;
        this.parent = null;
        this.children = [];
        this.destroyed = false;
        this.visible = true;
        this.opacity = 255;
        this.reactive = true;
        this.style_class = null;
        this.style_classes = [];
        this.orientation = 0;
        this.x_expand = false;
        this.y_expand = false;
        this._desiredWidth = -1;
    }

    /* --- panel-box child signals are emitted from here --- */
    add_child(child) {
        this.insert_child_at_index(child, this.children.length);
    }

    insert_child_at_index(child, index) {
        if (!child)
            return;

        if (child.parent)
            child.parent.remove_child(child);

        const at = Math.max(0, Math.min(index, this.children.length));
        child.parent = this;
        this.children.splice(at, 0, child);
        this.emit('child-added', child);
    }

    remove_child(child) {
        const index = this.children.indexOf(child);
        if (index < 0)
            return;
        this.children.splice(index, 1);
        if (child.parent === this)
            child.parent = null;
        this.emit('child-removed', child);
    }

    remove_all_children() {
        for (const child of [...this.children])
            this.remove_child(child);
    }

    destroy_all_children() {
        for (const child of [...this.children])
            child.destroy();
    }

    get_children() {
        return [...this.children];
    }

    get_n_children() {
        return this.children.length;
    }

    get_parent() {
        return this.parent;
    }

    /* St.Bin's `child` property, which PanelMenu.Button uses. */
    get child() {
        return this.children[0] ?? null;
    }

    set child(value) {
        this.remove_all_children();
        if (value)
            this.add_child(value);
    }

    contains(target) {
        for (let actor = target; actor; actor = actor.parent) {
            if (actor === this)
                return true;
        }
        return false;
    }

    show() {
        if (this.visible)
            return;
        this.visible = true;
        this.emit('notify::visible');
    }

    hide() {
        if (!this.visible)
            return;
        this.visible = false;
        this.emit('notify::visible');
    }

    /** St/Clutter sibling stacking used by PopupMenu.open(). */
    set_child_above_sibling(child, sibling) {
        const index = this.children.indexOf(child);
        if (index < 0 || sibling === child)
            return;

        this.children.splice(index, 1);

        const siblingIndex = sibling ? this.children.indexOf(sibling) : -1;
        const at = siblingIndex < 0 ? this.children.length : siblingIndex + 1;
        this.children.splice(at, 0, child);
    }

    add_style_class_name(name) {
        if (!this.style_classes.includes(name))
            this.style_classes.push(name);
    }

    remove_style_class_name(name) {
        this.style_classes = this.style_classes.filter(c => c !== name);
    }

    set_width(width) {
        this._desiredWidth = width;
    }

    get_width() {
        return this._desiredWidth >= 0 ? this._desiredWidth : this.children.length * 24;
    }

    get_transformed_position() {
        return [0, 0];
    }

    /**
     * The shell emits 'destroy' before the actor's own children are disposed,
     * which is why PanelMenu.Button can still touch its container from its
     * destroy handler. The same order is kept here.
     */
    destroy() {
        if (this.destroyed)
            return;
        this.destroyed = true;

        this.emit('destroy');
        this.destroy_all_children();

        if (this.parent)
            this.parent.remove_child(this);
    }
}
