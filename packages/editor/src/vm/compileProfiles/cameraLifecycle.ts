/**
 * Constructor ownership for the one audited GandiKamera build. This is not an
 * extension permission bypass or a generic third-party prototype snapshot.
 *
 * Source: gandi_kamera.a7de2d08.js, bundle SHA-256
 * 4468941ce404cb1a4bde6d864bdad2b9d8f53fba3128e21dea8634d78665aa96.
 * Constructor SHA-256 17ae488ca9e936e50bafba6e6d98d223634df97f7357f9e6bd6379aeab7eae8c
 * (1030 UTF-16 units; FNV-1a fd50f9b1). Exact source equality, rather than a
 * non-cryptographic hash alone, is the synchronous version gate below.
 * Unknown constructors return undefined and must use ordinary construction.
 */

const KNOWN_CONSTRUCTOR = 'function g(t){var e;!function(t,e){if(!(t instanceof e))throw new TypeError("Cannot call a class as a function")}(this,g),e=p.call(this,t,{NS:w,cn:d,en:f}),F=I(e),e.cameraX=0,e.cameraY=0,e.cameraZoom=100,e.cameraDirection=90,e.cameraBG="#ffffff",e.renderer=t.renderer,e.mapBoundaries={top:1/0,bottom:-1/0,left:-1/0,right:1/0},e.cameraBoundaries={top:1/0,bottom:-1/0,left:-1/0,right:1/0,minZoom:.1},e.config={bubbleFixMode:0,touchingEdgeFixMode:"view",onEdgeBounceFixMode:"view"},t.runtimeOptions.fencing=!1,t.renderer.offscreenTouching=!0,t.on("STAGE_SIZE_CHANGED",(function(){e.updateFixedProjection(),e.updateCamera()})),t.on("PROJECT_STOP_ALL",(function(){e.cameraX=0,e.cameraY=0,e.cameraZoom=100,e.cameraDirection=90,e.cameraBG="#ffffff",e.__updateCameraBoundariesAndCamera(),e.AFC.enabled=!1})),e.AFC={enabled:!1,target:void 0,safeArea:{w:0,h:0},offset:{x:0,y:0},tween:void 0,algorithm:"linear"},F=I(e);var a=setInterval((function(){e.runtime.targets.length>0&&(clearInterval(a),e.hackSomeScratchFunctions())}),1e3);return e}';

type Listener = (...args: unknown[]) => unknown;
type Target = Record<string, unknown>;
interface CameraRuntime {
    runtimeOptions: Target;
    renderer: Target;
    on: (event: string, listener: Listener) => unknown;
    removeListener?: (event: string, listener: Listener) => unknown;
    off?: (event: string, listener: Listener) => unknown;
}
type Instance = {dispose?: unknown};
const cleanups = new WeakMap<object, () => void>();
const EVENTS = new Set(['STAGE_SIZE_CHANGED', 'PROJECT_STOP_ALL']);

const sameDescriptor = (a: PropertyDescriptor | undefined, b: PropertyDescriptor | undefined): boolean =>
    !!a && !!b && a.value === b.value && a.get === b.get && a.set === b.set &&
    a.writable === b.writable && a.enumerable === b.enumerable && a.configurable === b.configurable;
const restore = (target: object, name: string, before: PropertyDescriptor | undefined): void => {
    if (before) Object.defineProperty(target, name, before);
    else Reflect.deleteProperty(target, name);
};

/** May also be registered directly with a manager's owned cleanup list. */
export const disposeKnownCameraConstruction = (instance: object): void => {
    const cleanup = cleanups.get(instance);
    cleanups.delete(instance);
    cleanup?.();
};

/**
 * profile.construct(Extension, runtime) -> instance | undefined.
 * The manager must invoke the existing profile.onInstance afterwards and its
 * cleanup on unload; that cleanup must chain instance.dispose (or call the
 * exported disposeKnownCameraConstruction). No consent/loading is done here.
 */
export const constructKnownCamera = (Extension: unknown, runtime: CameraRuntime): Instance | undefined => {
    if (typeof Extension !== 'function' || Function.prototype.toString.call(Extension) !== KNOWN_CONSTRUCTOR) {
        return undefined;
    }
    // Capture is possible only with detachable listeners and normal explicit
    // properties. Do not guess cleanup for a different host/runtime contract.
    const remove = runtime.removeListener ?? runtime.off;
    if (typeof runtime.on !== 'function' || typeof remove !== 'function' ||
        !runtime.runtimeOptions || !runtime.renderer) return undefined;

    const options = runtime.runtimeOptions;
    const renderer = runtime.renderer;
    const properties = [
        {target: options, name: 'fencing', settings: true},
        {target: renderer, name: 'offscreenTouching', settings: true},
        {target: renderer, name: 'draw', settings: false}
    ].map(item => ({...item, before: Object.getOwnPropertyDescriptor(item.target, item.name),
        originalValue: item.target[item.name], installed: undefined as PropertyDescriptor | undefined}));
    const intervalBefore = Object.getOwnPropertyDescriptor(globalThis, 'setInterval');
    const onBefore = Object.getOwnPropertyDescriptor(runtime, 'on');
    const originalInterval = globalThis.setInterval;
    const originalClear = globalThis.clearInterval;
    const originalOn = runtime.on;
    const timers: Array<ReturnType<typeof globalThis.setInterval>> = [];
    const listeners: Array<{event: string; listener: Listener}> = [];
    let alive = true;
    let constructing = true;
    let settingsChanged = false;
    let watchingSettings = false;
    const settingsListener = (): void => { settingsChanged = true; };
    const removeOwned = (event: string, listener: Listener): void => {
        try { remove.call(runtime, event, listener); } catch { /* Continue cleanup of independent owned resources. */ }
    };
    const cleanup = (): void => {
        if (!alive) return;
        alive = false;
        for (const timer of timers.splice(0)) {
            try { originalClear.call(globalThis, timer); } catch { /* Remaining owned resources still need cleanup. */ }
        }
        for (const item of listeners.splice(0)) removeOwned(item.event, item.listener);
        if (watchingSettings) removeOwned('RUNTIME_OPTIONS_CHANGED', settingsListener);
        watchingSettings = false;
        for (const item of properties.slice().reverse()) {
            if (item.settings && (settingsChanged || runtime.runtimeOptions !== options ||
                runtime.renderer !== renderer)) continue;
            if (sameDescriptor(Object.getOwnPropertyDescriptor(item.target, item.name), item.installed) &&
                !sameDescriptor(item.before, item.installed)) {
                try { restore(item.target, item.name, item.before); } catch { /* Do not overwrite a later owner. */ }
            }
        }
    };

    // Browser and Node declarations overload the same timer API differently.
    // Reflect.apply preserves whichever real host implementation is installed.
    const captureInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
        if (!constructing) return Reflect.apply(originalInterval, globalThis, [handler, timeout, ...args]);
        const gated = typeof handler === 'function' ? (...callArgs: unknown[]) => {
            if (!alive) return;
            // The real callback clears its own interval before installing hooks.
            // Forget that handle so disposal cannot cancel a later reused ID.
            const clearBefore = Object.getOwnPropertyDescriptor(globalThis, 'clearInterval');
            const previousClear = globalThis.clearInterval;
            const trackClear = ((handle: ReturnType<typeof globalThis.setInterval>) => {
                const index = timers.indexOf(handle);
                if (index >= 0) timers.splice(index, 1);
                return Reflect.apply(previousClear, globalThis, [handle]);
            }) as typeof globalThis.clearInterval;
            let clearInstalled: PropertyDescriptor | undefined;
            try {
                globalThis.clearInterval = trackClear;
                clearInstalled = Object.getOwnPropertyDescriptor(globalThis, 'clearInterval');
                return Reflect.apply(handler, globalThis, callArgs);
            } finally {
                if (sameDescriptor(Object.getOwnPropertyDescriptor(globalThis, 'clearInterval'), clearInstalled)) {
                    restore(globalThis, 'clearInterval', clearBefore);
                }
            }
        } : handler;
        const timer = Reflect.apply(originalInterval, globalThis, [gated, timeout, ...args]) as
            ReturnType<typeof globalThis.setInterval>;
        timers.push(timer);
        return timer;
    }) as typeof globalThis.setInterval;
    const captureOn = function (this: CameraRuntime, event: string, listener: Listener): unknown {
        if (!constructing || this !== runtime || !EVENTS.has(event) || typeof listener !== 'function') {
            return originalOn.call(this, event, listener);
        }
        const gated = function (this: unknown, ...args: unknown[]): unknown {
            if (alive) return listener.apply(this, args);
        };
        const value = originalOn.call(this, event, gated);
        listeners.push({event, listener: gated});
        return value;
    };
    let intervalInstalled: PropertyDescriptor | undefined;
    let onInstalled: PropertyDescriptor | undefined;
    let instance: Instance;
    try {
        globalThis.setInterval = captureInterval;
        intervalInstalled = Object.getOwnPropertyDescriptor(globalThis, 'setInterval');
        runtime.on = captureOn;
        onInstalled = Object.getOwnPropertyDescriptor(runtime, 'on');
        instance = Reflect.construct(Extension, [runtime]) as Instance;
    } catch (error) {
        for (const item of properties) item.installed = Object.getOwnPropertyDescriptor(item.target, item.name);
        cleanup();
        throw error;
    } finally {
        constructing = false;
        if (sameDescriptor(Object.getOwnPropertyDescriptor(globalThis, 'setInterval'), intervalInstalled)) {
            restore(globalThis, 'setInterval', intervalBefore);
        }
        if (sameDescriptor(Object.getOwnPropertyDescriptor(runtime, 'on'), onInstalled)) restore(runtime, 'on', onBefore);
    }
    for (const item of properties) item.installed = Object.getOwnPropertyDescriptor(item.target, item.name);
    const draw = properties.find(item => item.name === 'draw')!;
    if (draw.installed && typeof draw.installed.value === 'function' && !sameDescriptor(draw.before, draw.installed)) {
        const ownedDraw = draw.installed.value as (...args: unknown[]) => unknown;
        const originalDraw = draw.originalValue;
        const gatedDraw = function (this: unknown, ...args: unknown[]): unknown {
            if (alive) return ownedDraw.apply(this, args);
            return typeof originalDraw === 'function' ? originalDraw.apply(this, args) : undefined;
        };
        try {
            Object.defineProperty(renderer, 'draw', {...draw.installed, value: gatedDraw});
            draw.installed = Object.getOwnPropertyDescriptor(renderer, 'draw');
        } catch (error) {
            cleanup();
            throw error;
        }
    }
    // Runtime's real setter emits even for same-valued user settings. It also
    // replaces runtimeOptions, so both revision signals are checked. Direct
    // non-emitting same-value writes cannot be distinguished (explicit limit).
    try {
        originalOn.call(runtime, 'RUNTIME_OPTIONS_CHANGED', settingsListener);
        watchingSettings = true;
    } catch (error) {
        cleanup();
        throw error;
    }
    cleanups.set(instance, cleanup);
    const previousDispose = instance.dispose;
    try {
        instance.dispose = function (this: unknown, ...args: unknown[]): unknown {
            try {
                return typeof previousDispose === 'function' ? previousDispose.apply(this, args) : undefined;
            } finally {
                disposeKnownCameraConstruction(instance);
            }
        };
    } catch (error) {
        disposeKnownCameraConstruction(instance);
        throw error;
    }
    return instance;
};
