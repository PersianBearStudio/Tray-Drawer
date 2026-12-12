/* GLib scheduling stand-in with real source bookkeeping.
 *
 * Split into idle, millisecond timeouts and second timeouts on purpose. The
 * store uses a millisecond timeout as its panel-signal debounce, a second
 * timeout as its slow reconciliation poll, and the drawer uses idles for
 * deferred UI work. Test helpers can advance one kind without silently running
 * the others, so a test of the fast path cannot be rescued by the poll.
 */
const state = {
    idle: [],
    timeout: [],
    seconds: [],
    next: 1,
    removed: [],
};

export const PRIORITY_DEFAULT = 0;
export const PRIORITY_DEFAULT_IDLE = 200;
export const SOURCE_REMOVE = false;
export const SOURCE_CONTINUE = true;

function add(queue, callback) {
    const entry = {id: state.next++, callback, live: true, removed: false};
    queue.push(entry);
    return entry.id;
}

export function idle_add(_priority, callback) {
    return add(state.idle, callback);
}

export function timeout_add(_priority, _ms, callback) {
    return add(state.timeout, callback);
}

export function timeout_add_seconds(_priority, _seconds, callback) {
    return add(state.seconds, callback);
}

export function source_remove(id) {
    state.removed.push(id);
    for (const queue of [state.idle, state.timeout, state.seconds]) {
        for (const entry of queue) {
            if (entry.id === id) {
                entry.live = false;
                entry.removed = true;
            }
        }
    }
}

function drain(queue) {
    const snapshot = [...queue];
    queue.length = 0;

    for (const entry of snapshot) {
        if (!entry.live)
            continue;

        entry.live = false;
        const again = entry.callback();
        if (again === SOURCE_CONTINUE && !entry.removed) {
            entry.live = true;
            queue.push(entry);
        }
    }
}

/** Run every queued idle, including ones queued while draining. */
export function flushIdle(rounds = 20) {
    for (let i = 0; i < rounds && state.idle.some(entry => entry.live); i++)
        drain(state.idle);
}

/** Run the millisecond timeouts (the store's 50 ms debounce). */
export function flushTimeouts(rounds = 20) {
    for (let i = 0; i < rounds && state.timeout.some(entry => entry.live); i++)
        drain(state.timeout);
}

/** Run the second timeouts (the slow poll and the startup report). */
export function flushSeconds() {
    drain(state.seconds);
}

/** Run all idles and millisecond timeouts; never the seconds timers. */
export function flushAll() {
    for (let i = 0; i < 20; i++) {
        flushIdle();
        flushTimeouts();
        if (!state.idle.some(entry => entry.live) &&
            !state.timeout.some(entry => entry.live))
            break;
    }
}

export function pendingIdle() {
    return state.idle.filter(entry => entry.live).length;
}

export function pendingTimeouts() {
    return state.timeout.filter(entry => entry.live).length;
}

export function pendingSeconds() {
    return state.seconds.filter(entry => entry.live).length;
}

/** Number of live sources of every kind. */
export function pendingSources() {
    return pendingIdle() + pendingTimeouts() + pendingSeconds();
}

export function removedSources() {
    return [...state.removed];
}

export function reset() {
    state.idle.length = 0;
    state.timeout.length = 0;
    state.seconds.length = 0;
    state.next = 1;
    state.removed.length = 0;
}

const GLib = {
    PRIORITY_DEFAULT,
    PRIORITY_DEFAULT_IDLE,
    SOURCE_REMOVE,
    SOURCE_CONTINUE,
    idle_add,
    timeout_add,
    timeout_add_seconds,
    source_remove,
};

export default GLib;
