import type {AssetKind} from './assets';

/**
 * Which costume and which sound each sprite is open at.
 *
 * The costume editor and the sound editor each used to remember their own
 * selection, which was fine while they were the only way to pick one.  Now the
 * explorer picks them too -- clicking a costume there is how you open it --
 * and both have to be looking at the same one.
 */

const chosen = new Map<string, number>();
const listeners = new Set<() => void>();

const key = (targetId: string, kind: AssetKind): string => `${kind}:${targetId}`;

export const onCurrentAssetChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const currentAsset = (targetId: string, kind: AssetKind): number =>
    chosen.get(key(targetId, kind)) ?? 0;

/**
 * The one that was actually opened, or null if nobody has opened any.
 *
 * The editors need a number and start at the first one; the explorer must not
 * mark that first one as open, or a sprite's first costume and first sound
 * would look chosen the moment the sprite is expanded.
 */
export const chosenAsset = (targetId: string, kind: AssetKind): number | null =>
    chosen.get(key(targetId, kind)) ?? null;

export const setCurrentAsset = (targetId: string, kind: AssetKind, index: number): void => {
    if (chosen.get(key(targetId, kind)) === index) {
        return;
    }
    chosen.set(key(targetId, kind), index);
    for (const fn of listeners) {
        fn();
    }
};

/*
 * 「在声音编辑器里打开这一条」的请求。
 *
 * `setCurrentAsset` 只是选中：声音面板停在列表页时，选中不等于进编辑器。资源面板的
 * 「在声音编辑器中打开」要真的翻进去，而面板可能还没挂出来（`dock.openBeside` 刚把
 * 它打开），所以和 `files/gandiFiles.ts` 的 `requestOpenFile` 一个办法：先记下来，
 * 面板挂载时读走；已经挂着的面板通过订阅即时翻页。
 */
export interface OpenSoundRequest {
    targetId: string;
    index: number;
}

let pendingOpenSound: OpenSoundRequest | null = null;
const openSoundListeners = new Set<(req: OpenSoundRequest) => void>();

/** 请声音面板进编辑器打开某一条；顺手也把它选中。 */
export const requestOpenSound = (targetId: string, index: number): void => {
    setCurrentAsset(targetId, 'sound', index);
    const req = {targetId, index};
    pendingOpenSound = req;
    for (const fn of openSoundListeners) {
        fn(req);
    }
};

/** 面板挂载时读走还没被消费的请求，读即清。 */
export const takeOpenSoundRequest = (): OpenSoundRequest | null => {
    const req = pendingOpenSound;
    pendingOpenSound = null;
    return req;
};

export const onOpenSoundRequest = (fn: (req: OpenSoundRequest) => void): (() => void) => {
    openSoundListeners.add(fn);
    return () => {
        openSoundListeners.delete(fn);
    };
};
