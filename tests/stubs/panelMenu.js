/* PanelMenu.Button stand-in.
 *
 * The load-bearing detail is the panel actor structure: the panel box contains
 * `button.container`, a Bin whose child is the button. That is why Tray Drawer
 * reparents the container rather than the button, and why destroying a host
 * button must be observed through the button's own destroy signal.
 */
import {Actor} from './actor.js';
import * as Main from './main.js';
import * as PopupMenu from './popupMenu.js';

export class Button extends Actor {
    constructor(_dragActor, name = 'button', dontCreateMenu = false) {
        super(`button:${name}`);
        this.accessibleName = name;
        this.sensitive = true;

        this.container = new Actor(`container:${name}`);
        this.container.add_child(this);

        this.menu = dontCreateMenu
            ? null : new PopupMenu.PopupMenu(this, 0.5, 0);

        // PanelMenu.Button.setMenu() adds the popup to Main.uiGroup. Child
        // indicator menus therefore live as siblings of the drawer popup and
        // are raised above it by PopupMenu.open(), not parented inside it.
        if (this.menu) {
            Main.uiGroup.add_child(this.menu.actor);
            this.menu.actor.hide();
        }

        this.connect('destroy', () => {
            this.menu?.destroy();
            if (this.container && !this.container.destroyed) {
                this.container.child = null;
                this.container.destroy();
            }
        });
    }

    get_accessible_name() {
        return this.accessibleName;
    }

    set_accessible_name(name) {
        this.accessibleName = name;
    }

    setSensitive(sensitive) {
        this.sensitive = !!sensitive;
    }
}
