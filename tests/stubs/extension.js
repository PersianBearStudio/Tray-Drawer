/* GNOME Shell Extension base stand-in for lifecycle tests. */
import {Settings} from './gio.js';

export const logs = [];

function makeLogger() {
    const record = level => (...args) => logs.push({level, message: args.join(' ')});
    return {
        debug: record('debug'),
        info: record('info'),
        warn: record('warn'),
        error: record('error'),
        log: record('log'),
    };
}

export class Extension {
    constructor(metadata = {}) {
        this.metadata = metadata;
        this.uuid = metadata.uuid ?? 'tray-drawer@local';
        this._testSettings = null;
        this._testLogger = null;
    }

    getSettings() {
        if (!this._testSettings)
            this._testSettings = new Settings();
        return this._testSettings;
    }

    getLogger() {
        if (!this._testLogger)
            this._testLogger = makeLogger();
        return this._testLogger;
    }
}

export function resetLogs() {
    logs.length = 0;
}
