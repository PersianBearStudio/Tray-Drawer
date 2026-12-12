/* Gio stand-in: settings and D-Bus subscription bookkeeping. */
let hidden = [];
let schemaAvailable = true;
let nextSubscriptionId = 1;
const subscriptions = new Set();
const settingsInstances = new Set();

export class Settings {
    constructor(params = {}) {
        this.params = params;
        this._handlers = new Map();
        this._nextHandlerId = 1;
        settingsInstances.add(this);
    }

    get_strv(_key) {
        return [...hidden];
    }

    set_strv(_key, value) {
        const next = [...value];
        hidden = next;
        this.emitChanged('changed::hidden-icons');
    }

    get_int(_key) {
        return 0;
    }

    connect(signal, callback) {
        if (!this._handlers.has(signal))
            this._handlers.set(signal, []);
        const id = this._nextHandlerId++;
        this._handlers.get(signal).push({id, callback});
        return id;
    }

    disconnect(id) {
        for (const [signal, handlers] of this._handlers) {
            const index = handlers.findIndex(entry => entry.id === id);
            if (index >= 0) {
                handlers.splice(index, 1);
                if (handlers.length === 0)
                    this._handlers.delete(signal);
                return;
            }
        }
    }

    emitChanged(signal) {
        for (const entry of [...(this._handlers.get(signal) ?? [])])
            entry.callback(this, signal);
    }

    handlerCount() {
        let total = 0;
        for (const handlers of this._handlers.values())
            total += handlers.length;
        return total;
    }
}

export const DBus = {
    session: {
        signal_subscribe(_sender, _iface, _member, _path, _arg0, _flags, callback) {
            const id = nextSubscriptionId++;
            subscriptions.add({id, callback});
            return id;
        },
        signal_unsubscribe(id) {
            for (const entry of subscriptions) {
                if (entry.id === id) {
                    subscriptions.delete(entry);
                    return;
                }
            }
        },
    },
};

export const SettingsSchemaSource = {
    get_default() {
        return {
            lookup(_id, _recursive) {
                return schemaAvailable ? {id: 'host-schema'} : null;
            },
        };
    },
};

export const DBusSignalFlags = {NONE: 0};

/* ------------------------------------------------------------------ */
/* Test controls                                                       */
/* ------------------------------------------------------------------ */

export function setHidden(value) {
    hidden = [...value];
}

export function getHidden() {
    return [...hidden];
}

export function setSchemaAvailable(value) {
    schemaAvailable = !!value;
}

export function emitChanged(signal = 'changed::hidden-icons') {
    for (const settings of settingsInstances)
        settings.emitChanged(signal);
}

export function subscriptionCount() {
    return subscriptions.size;
}

export function reset() {
    hidden = [];
    schemaAvailable = true;
    subscriptions.clear();
    settingsInstances.clear();
    nextSubscriptionId = 1;
}

const Gio = {
    DBus,
    Settings,
    SettingsSchemaSource,
    DBusSignalFlags,
};

export default Gio;
