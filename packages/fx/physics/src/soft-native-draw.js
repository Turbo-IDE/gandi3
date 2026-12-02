import {withGLState} from '@gandi-engine/fx-core/src/gl-state.js';

// Upgrade an existing draw bridge without replacing its older FX callbacks.
// Only explicitly registered mesh IDs opt into native query/stamp/snapshot
// passes. Other particle/lighting proxies keep their established behavior.
export function registerNativeMesh(renderer, bridge, id, callback) {
    if (!bridge.physicsNativeDraw) {
        const entries = new Map(),
            original = renderer._drawThese;
        renderer._drawThese = function (ids, mode, projection, options = {}) {
            const regular =
                options.fxPass ||
                (bridge.depth &&
                    mode === 'default' &&
                    ids === this._drawList &&
                    !options.extraUniforms &&
                    !options.filter);
            if (regular || !entries.size || !['default', 'silhouette', 'colorMask', 'straightAlpha'].includes(mode))
                return original.call(this, ids, mode, projection, options);
            const start = Math.max(0, options.startIndex ?? 0),
                end = Math.min(ids.length, options.endIndex ?? ids.length);
            for (let cursor = start; cursor < end;) {
                const native = entries.has(ids[cursor]),
                    first = cursor++;
                while (cursor < end && entries.has(ids[cursor]) === native) cursor++;
                if (!native) {
                    original.call(this, ids, mode, projection, {...options, startIndex: first, endIndex: cursor});
                    continue;
                }
                this._doExitDrawRegion?.();
                withGLState(this._gl, scope => {
                    for (let at = first; at < cursor; at++) {
                        const id = ids[at];
                        if (
                            (options.filter && !options.filter(id)) ||
                            (options.idFilterFunc && !options.idFilterFunc(id)) ||
                            (!options.ignoreVisibility && !this._allDrawables[id]?.getVisible())
                        )
                            continue;
                        try {
                            entries.get(id)(projection, mode, {...options, fxGLState: scope});
                        } finally {
                            scope.restore();
                            this._regionId = null;
                        }
                    }
                });
            }
        };
        bridge.physicsNativeDraw = {entries};
    }
    const entries = bridge.physicsNativeDraw.entries;
    entries.set(id, callback);
    return () => {
        if (entries.get(id) === callback) entries.delete(id);
    };
}
