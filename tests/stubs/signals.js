/* World-facing test stand-in for GNOME Shell's misc/signals.js.
 *
 * GNOME's EventEmitter follows the legacy GJS signals convention: a callback is
 * invoked with the emitter as its first argument. Keeping that quirk here means
 * the production code is exercised with the same argument order it sees in the
 * shell.
 */
export class EventEmitter {
    constructor() {
        this._handlers = new Map();
        this._nextHandlerId = 1;
    }

    connect(name, callback, object = null) {
        if (!this._handlers.has(name))
            this._handlers.set(name, []);

        const entry = {id: this._nextHandlerId++, callback, object};
        this._handlers.get(name).push(entry);
        return entry.id;
    }

    connectObject(name, callback, object) {
        return this.connect(name, callback, object);
    }

    disconnect(id) {
        for (const [name, handlers] of this._handlers) {
            const index = handlers.findIndex(entry => entry.id === id);
            if (index < 0)
                continue;
            handlers.splice(index, 1);
            if (handlers.length === 0)
                this._handlers.delete(name);
            return true;
        }
        return false;
    }

    disconnectObject(object) {
        for (const [name, handlers] of [...this._handlers]) {
            const kept = handlers.filter(entry => entry.object !== object);
            if (kept.length === 0)
                this._handlers.delete(name);
            else
                this._handlers.set(name, kept);
        }
    }

    /** How many handlers are currently connected, optionally for one signal. */
    handlerCount(name = null) {
        if (name !== null)
            return this._handlers.get(name)?.length ?? 0;

        let total = 0;
        for (const handlers of this._handlers.values())
            total += handlers.length;
        return total;
    }

    emit(name, ...args) {
        // Match GNOME's misc/signals.js: the emitter is passed first, the
        // last handler's return value is returned, and a literal `true`
        // (Clutter.EVENT_STOP) ends the emission.
        let result;
        for (const entry of [...(this._handlers.get(name) ?? [])]) {
            result = entry.callback(this, ...args);
            if (result === true)
                break;
        }
        return result;
    }
}
