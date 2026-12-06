/**
 * 「Kamera 相机」（GandiKamera）的编译配置。
 *
 * 同步积木与已知安装器的轻量包装保持原有编译/调用语义。只对源码哈希匹配的
 * tryHackedFunction 应用替身：按实例记录它实际安装的属性，而非快照整个原型。
 * dispose 只撤回仍属于此实例的包装和记号；后来安装的其它包装不会被覆盖。
 * Kamera 的延迟安装回调可能仍存在，dispose 后此安装器不再接受新钩子。
 * 这不声称清理未知版本或扩展的其它定时器/状态。
 */

type Hook = (this: unknown, original: unknown, ...args: unknown[]) => unknown;
type Target = Record<string, unknown>;
import {constructKnownCamera, disposeKnownCameraConstruction} from './cameraLifecycle';

type CameraInstance = {tryHackedFunction?: unknown; dispose?: unknown};

/** 写替身时 Kamera 的 tryHackedFunction 源码的 FNV-1a 哈希。 */
const KNOWN = '7a17d4a7';
/** Kamera 用来标记已经安装的函数。 */
const MARK = 'GandiKamera_origFun';

const fnv = (s: string): string => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    return h.toString(16);
};

const sameDescriptor = (left: PropertyDescriptor | undefined, right: PropertyDescriptor | undefined): boolean =>
    !!left && !!right && left.value === right.value && left.get === right.get && left.set === right.set &&
    left.writable === right.writable && left.enumerable === right.enumerable && left.configurable === right.configurable;

const restore = (target: object, name: string, descriptor: PropertyDescriptor | undefined): void => {
    if (descriptor) Object.defineProperty(target, name, descriptor);
    else Reflect.deleteProperty(target, name);
};

/**
 * 相机只管舞台上正在演的那个场景。后台场景（包括被别的角色当画面看着的）里的角色走原来的方法：
 * Kamera 改写的「碰到鼠标指针」拿真实鼠标和主舞台的镜头算，画面里的按钮永远点不中；改写的克隆会去摸
 * 后台角色不在主绘制表里的 drawable。
 */
const inBackgroundScene = (receiver: unknown): boolean => {
    const target = receiver as {runtime?: {scenes?: {liveCount?: number; isForeground?: (t: unknown) => boolean}}} | null;
    const scenes = target && typeof target === 'object' ? target.runtime?.scenes : null;
    if (!scenes || typeof scenes.isForeground !== 'function' || !(Number(scenes.liveCount) > 1)) return false;
    return !scenes.isForeground(target);
};

/** Internal lifecycle helper; callers must first verify the known installer hash. */
export const installOwnedCameraHooks = (ext: CameraInstance, ownerRuntime?: unknown): void => {
    type Marker = {target: Target; map: Target; original: PropertyDescriptor | undefined;
        installed: PropertyDescriptor | undefined};
    type Entry = {target: Target; name: string; wrapper: Hook; original: PropertyDescriptor | undefined;
        installed: PropertyDescriptor | undefined; map: Target; markerOriginal: PropertyDescriptor | undefined;
        markerInstalled: PropertyDescriptor | undefined};
    const entries: Entry[] = [];
    const markers: Marker[] = [];
    let disposed = false;
    const originalDispose = ext.dispose;

    ext.tryHackedFunction = (target: Target, name: string, hook: Hook): void => {
        if (disposed) return;
        if (!target[MARK]) {
            const original = Object.getOwnPropertyDescriptor(target, MARK);
            const map = {};
            target[MARK] = map;
            markers.push({target, map, original, installed: Object.getOwnPropertyDescriptor(target, MARK)});
        }
        const map = target[MARK] as Target;
        if (map[name]) return;
        const markerOriginal = Object.getOwnPropertyDescriptor(map, name);
        const original = Object.getOwnPropertyDescriptor(target, name);
        const originalFunction = target[name];
        map[name] = true;
        const markerInstalled = Object.getOwnPropertyDescriptor(map, name);
        const wrapper = function (this: unknown, ...args: unknown[]): unknown {
            // A later owner's wrapper may retain this function. Keep its chain intact
            // while making the disposed camera layer inert.
            const receiverRuntime = (this as {runtime?: unknown} | null)?.runtime;
            if (disposed || (ownerRuntime && receiverRuntime && receiverRuntime !== ownerRuntime) ||
                inBackgroundScene(this)) {
                return typeof originalFunction === 'function' ? originalFunction.apply(this, args) : undefined;
            }
            return hook.call(this, originalFunction, ...args);
        };
        try {
            target[name] = wrapper;
        } catch (error) {
            if (sameDescriptor(Object.getOwnPropertyDescriptor(map, name), markerInstalled)) {
                restore(map, name, markerOriginal);
            }
            throw error;
        }
        entries.push({target, name, wrapper, original, installed: Object.getOwnPropertyDescriptor(target, name),
            map, markerOriginal, markerInstalled});
    };

    ext.dispose = function (this: unknown, ...args: unknown[]): unknown {
        disposed = true;
        try {
            return typeof originalDispose === 'function' ? originalDispose.apply(this, args) : undefined;
        } finally {
            disposed = true;
            // Reverse installation order. Leave later owners' wrappers and their required markers intact.
            for (const entry of entries.splice(0).reverse()) {
                if (!sameDescriptor(Object.getOwnPropertyDescriptor(entry.target, entry.name), entry.installed) ||
                    entry.target[entry.name] !== entry.wrapper) continue;
                restore(entry.target, entry.name, entry.original);
                if (entry.target[MARK] === entry.map &&
                    sameDescriptor(Object.getOwnPropertyDescriptor(entry.map, entry.name), entry.markerInstalled)) {
                    restore(entry.map, entry.name, entry.markerOriginal);
                }
            }
            for (const marker of markers.splice(0).reverse()) {
                if (sameDescriptor(Object.getOwnPropertyDescriptor(marker.target, MARK), marker.installed) &&
                    Reflect.ownKeys(marker.map).length === 0) restore(marker.target, MARK, marker.original);
            }
        }
    };
};

const onInstance = (ext: CameraInstance, runtime?: {on?(event: string, listener: () => void): void;
    removeListener?(event: string, listener: () => void): void}): (() => void) | undefined => {
    const own = ext.tryHackedFunction;
    if (typeof own !== 'function' || fnv(Function.prototype.toString.call(own)) !== KNOWN) {
        return () => disposeKnownCameraConstruction(ext);
    }
    try { installOwnedCameraHooks(ext, runtime); } catch (error) {
        disposeKnownCameraConstruction(ext);
        throw error;
    }
    let cleaned = false;
    const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        runtime?.removeListener?.('RUNTIME_DISPOSED', cleanup);
        if (typeof ext.dispose === 'function') ext.dispose.call(ext);
    };
    runtime?.on?.('RUNTIME_DISPOSED', cleanup);
    return cleanup;
};

const sync = {sync: true};

export default {
    id: 'GandiKamera',
    construct: constructKnownCamera,
    onInstance,
    blocks: {
        cameraAutoFollow: sync,
        changeFolderEffect: sync,
        changeFolderXY: sync,
        changeZoom: sync,
        changeX: sync,
        changeY: sync,
        clearFolderEffects: sync,
        getBoundary: sync,
        getCol: sync,
        getDirection: sync,
        getMouseXInMap: sync,
        getMouseYInMap: sync,
        getX: sync,
        getY: sync,
        getZoom: sync,
        isCoordOutOfBounds: sync,
        isOutOfBounds: sync,
        isTouchingBounds: sync,
        moveSteps: sync,
        removeBoundary: sync,
        rotateCCW: sync,
        rotateCW: sync,
        setBoundary: sync,
        setBoth: sync,
        setBubbleFixMode: sync,
        setCanvasFollowing: sync,
        setCol: sync,
        setDirection: sync,
        setFixedOneSprite: sync,
        setFixedSprite: sync,
        setLimitedByBoundary: sync,
        setOnEdgeBounceFixMode: sync,
        setPenFollowing: sync,
        setTouchingEdgeFixMode: sync,
        setFolderEffect: sync,
        setFolderVisibility: sync,
        setBoundaries: sync,
        setZoom: sync,
        setX: sync,
        setY: sync,
        stopTween: sync
    }
};
