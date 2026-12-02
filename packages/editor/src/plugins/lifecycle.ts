/** Resources belong to one installation, including failed setup and late async completions. */
export class PluginDisposedError extends Error {
    readonly code = 'PLUGIN_DISPOSED';
    constructor() { super('This plugin installation has been disposed'); }
}

export class PluginScope {
    private cleanups = new Set<() => void>();
    private controller = new AbortController();
    get signal(): AbortSignal { return this.controller.signal; }
    assertActive(): void { if (this.signal.aborted) throw new PluginDisposedError(); }
    own(cleanup: () => void): () => void {
        let active = true;
        const off = (): void => {
            if (!active) return;
            active = false;
            this.cleanups.delete(off);
            cleanup();
        };
        if (this.signal.aborted) off();
        else this.cleanups.add(off);
        return off;
    }
    guard<T extends unknown[]>(fn: (...args: T) => void): (...args: T) => void {
        return (...args) => {
            if (this.signal.aborted) return;
            try { fn(...args); } catch (error) { console.error('[plugins] Callback failed', error); }
        };
    }
    dispose(): void {
        if (this.signal.aborted) return;
        this.controller.abort();
        for (const off of [...this.cleanups].reverse()) {
            try { off(); } catch (error) { console.error('[plugins] Cleanup failed', error); }
        }
    }
}

/** JSON-safe detached data for public snapshots; never hand out store-owned mutable records. */
export const snapshot = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export class PluginApiError extends Error {
    constructor(readonly code: string, message: string) { super(message); }
}
export const requireFinite = (value: number, label: string, min = -Infinity): void => {
    if (!Number.isFinite(value) || value < min) throw new PluginApiError('INVALID_ARGUMENT', `Invalid ${label}`);
};
