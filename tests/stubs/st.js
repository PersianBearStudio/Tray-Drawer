/* St widget stand-ins. All of them are real actors in the stub tree. */
import {Actor} from './actor.js';

export class Widget extends Actor {}
export class BoxLayout extends Actor {}
export class Bin extends Actor {}
export class Icon extends Actor {
    constructor(params = {}) {
        super(`icon:${params.icon_name ?? 'unknown'}`);
        Object.assign(this, params);
    }
}
export class Label extends Actor {
    constructor(params = {}) {
        super('label');
        this.text = params.text ?? '';
        Object.assign(this, params);
    }
}

const St = {Widget, BoxLayout, Bin, Icon, Label};
export default St;
