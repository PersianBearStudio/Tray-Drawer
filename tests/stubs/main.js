/* Main stand-in: the shared panel, modal stack and layout manager. */
import {Actor} from './actor.js';

export let panel = null;
export const uiGroup = new Actor('ui-group');

const modalStack = [];
const layoutHandlers = [];
let nextLayoutHandlerId = 1;

export function setPanel(value) {
    panel = value;
}

export function pushModal(actor, _params = {}) {
    const grab = {actor};
    modalStack.push(grab);

    actor.connect('destroy', () => {
        const index = modalStack.indexOf(grab);
        if (index >= 0)
            modalStack.splice(index, 1);
    });

    return grab;
}

export function popModal(grab) {
    const index = modalStack.indexOf(grab);
    if (index < 0)
        throw new Error('incorrect pop');
    modalStack.splice(index, 1);
}

export function modalCount() {
    return modalStack.length;
}

export function modalGrabFor(actor) {
    return modalStack.find(grab => grab.actor === actor) ?? null;
}

export const layoutManager = {
    _startingUp: false,
    connect(name, callback) {
        if (name !== 'startup-complete')
            return 0;
        const id = nextLayoutHandlerId++;
        layoutHandlers.push({id, callback});
        return id;
    },
    disconnect(id) {
        const index = layoutHandlers.findIndex(entry => entry.id === id);
        if (index >= 0)
            layoutHandlers.splice(index, 1);
    },
};

export function emitStartupComplete() {
    for (const entry of [...layoutHandlers])
        entry.callback();
}

export function resetMain() {
    modalStack.length = 0;
    layoutHandlers.length = 0;
    nextLayoutHandlerId = 1;
    layoutManager._startingUp = false;
    uiGroup.remove_all_children();
}
