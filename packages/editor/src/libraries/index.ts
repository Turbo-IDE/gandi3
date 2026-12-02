import spritesJson from './sprites.json';
import costumesJson from './costumes.json';
import backdropsJson from './backdrops.json';
import soundsJson from './sounds.json';
import {engine} from '@/vm/engine';
import {GANDI_ASSET_HOST, gandiAssetUrl, scratchAssetUrl} from '@/vm/assetHosts';
import {addSoundInto} from '@/files/assets';

/**
 * The stock sprites, costumes, backdrops and sounds.
 *
 * These are catalogues, not assets: each entry names an md5, and the bytes
 * come from the asset CDN the storage layer already knows about -- which is
 * how a megabyte of JSON stands in for a few hundred megabytes of pictures
 * and sound.
 *
 * Adding one is the same as adding an uploaded file, except that the asset is
 * fetched rather than read: the VM is handed an object naming the md5, and it
 * loads what it needs.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface LibraryItem {
    name: string;
    tags: string[];
    md5ext?: string;
    assetId?: string;
    /** Sprites carry their whole definition; the rest carry one asset. */
    costumes?: Any[];
    sounds?: Any[];
    [key: string]: Any;
}

export const SPRITES = spritesJson as unknown as LibraryItem[];
export const COSTUMES = costumesJson as unknown as LibraryItem[];
export const BACKDROPS = backdropsJson as unknown as LibraryItem[];
export const SOUNDS = soundsJson as unknown as LibraryItem[];

/** The asset a library item is pictured by: its own, or its first costume's. */
const pictureOf = (item: LibraryItem): string => String(
    item.md5ext ??
    item.costumes?.[0]?.md5ext ??
    `${item.assetId}.${item.dataFormat ?? 'svg'}`
);

/**
 * Where a library item's picture comes from, for the chooser's thumbnails.
 *
 * Gandi's mirror, which has every asset these catalogues name.  A thumbnail is
 * an `img` rather than a storage load, so it gets no fallback for free: the
 * chooser arranges one by hand, and `thumbnailFallbackUrl` is what it swaps in.
 */
export const thumbnailUrl = (item: LibraryItem): string =>
    gandiAssetUrl(pictureOf(item));

/** Scratch's copy, for a picture the mirror turns out not to have. */
export const thumbnailFallbackUrl = (item: LibraryItem): string =>
    scratchAssetUrl(pictureOf(item));

/* ---- 下载素材 ------------------------------------------------------------------
 *
 * 加一条库素材，时间几乎全在等字节。量过（本机，经代理）：Gandi 镜像一半的请求 170 ms
 * 左右回来，但没人取过的对象第一次常常卡住 —— 80 个随机条目里 22 个超过 2 秒、4 个 30 秒
 * 都没有回音，再取一次又是 200 ms；Scratch 自己的主机同一批全在 420 ms 内。storage 的两级
 * 回退是「镜像回了 404 才去问下一家」，卡住不算失败，于是整个角色陪着最慢的那个文件一起等
 * （随机角色量到过 27 秒，随机造型 44 秒）。
 *
 * 所以库素材不交给 storage 自己去取，这里先取好：
 *
 * - **对冲**：先问镜像；1.2 秒没回音，Scratch 那边同时发一个；3.6 秒还没有，镜像再问一次。
 *   谁先回来用谁，其余的撤掉。前一个失败（404、断网）不等计时，直接发下一个。
 * - 取到的字节放进 storage 的内置缓存（`builtinHelper`，vm/builtin 放默认造型的地方），VM
 *   随后照常按 md5 装载，第一站就命中，不再碰网络。
 * - **随机的那一条提前抽好**：编辑器闲下来之后，四个库各抽一条先下好；点「随机」用的就是它，
 *   用掉再抽下一条。多数时候点下去字节已经在手上。
 *
 * 作品自己的素材（打开作品、协作同步）不走这里，还是 storage 原来那条路：那是成百上千个
 * 文件一起下，对冲会让慢网络上的流量翻倍。
 */

/** 镜像多久没回音就同时问 Scratch 那边。镜像正常时 p90 在 400 ms 以内。 */
const HEDGE_MS = 1200;
/** 两家都没回音时，多久再问一次镜像。卡住的是那一个请求，重问常常马上就回来。 */
const RETRY_MS = 3600;
/** 彻底放弃，交还给 storage 自己去取（最坏也就是原来的样子）。 */
const GIVE_UP_MS = 30000;

/** 按 `delays` 依次发出、谁先回来用谁；都没取到是 null。 */
const fetchFirst = (urls: string[], delays: number[]): Promise<Uint8Array | null> =>
    new Promise(resolve => {
        const controllers: AbortController[] = [];
        const timers: number[] = [];
        let settled = false;
        let pending = 0;
        let next = 0;
        const finish = (bytes: Uint8Array | null): void => {
            if (settled) {
                return;
            }
            settled = true;
            timers.forEach(id => window.clearTimeout(id));
            controllers.forEach(c => c.abort());
            resolve(bytes);
        };
        const launch = (): void => {
            if (settled || next >= urls.length) {
                return;
            }
            const url = urls[next++];
            const controller = new AbortController();
            controllers.push(controller);
            pending++;
            const failed = (): void => {
                pending--;
                if (settled) {
                    return;
                }
                if (next < urls.length) {
                    launch();
                } else if (pending === 0) {
                    finish(null);
                }
            };
            fetch(url, {signal: controller.signal})
                .then(r => (r.ok ? r.arrayBuffer() : null))
                .then(buf => {
                    if (buf && buf.byteLength > 0) {
                        pending--;
                        finish(new Uint8Array(buf));
                    } else {
                        failed();
                    }
                }, failed);
        };
        launch();
        for (let i = 1; i < urls.length; i++) {
            timers.push(window.setTimeout(launch, delays[i] ?? 0));
        }
        timers.push(window.setTimeout(() => finish(null), GIVE_UP_MS));
    });

/** 取过（或正在取）的，按 `<md5>.<ext>` 记着；同一个文件只下一次。 */
const warming = new Map<string, Promise<boolean>>();

const splitMd5ext = (md5ext: string): [string, string] => {
    const dot = md5ext.lastIndexOf('.');
    return dot > 0 ? [md5ext.slice(0, dot), md5ext.slice(dot + 1).toLowerCase()] : [md5ext, ''];
};

const assetTypeOf = (ext: string): Any => {
    const types = engine.storage.AssetType;
    if (ext === 'svg') {
        return types.ImageVector;
    }
    return ext === 'wav' || ext === 'mp3' ? types.Sound : types.ImageBitmap;
};

/**
 * 把一个库文件取进 storage 的内置缓存；已经在里面的直接算好。
 *
 * 返回是否到手。没到手不报错 —— VM 装载时会自己再去取一遍，最坏就是原来的样子。
 */
const warmAsset = (md5ext: string): Promise<boolean> => {
    const known = warming.get(md5ext);
    if (known) {
        return known;
    }
    const [assetId, ext] = splitMd5ext(md5ext);
    const builtin = engine.storage.builtinHelper;
    if (!ext || !builtin || builtin.assets?.[assetId]) {
        return Promise.resolve(Boolean(ext && builtin));
    }
    const job = (GANDI_ASSET_HOST
        ? fetchFirst([gandiAssetUrl(md5ext), scratchAssetUrl(md5ext), gandiAssetUrl(md5ext)], [0, HEDGE_MS, RETRY_MS])
        : fetchFirst([scratchAssetUrl(md5ext), scratchAssetUrl(md5ext)], [0, RETRY_MS])
    ).then(bytes => {
        if (!bytes) {
            warming.delete(md5ext);
            return false;
        }
        builtin._store(assetTypeOf(ext), ext, bytes, assetId);
        return true;
    }, () => {
        warming.delete(md5ext);
        return false;
    });
    warming.set(md5ext, job);
    return job;
};

/** 一条库条目要用到的全部文件：角色是它所有的造型和声音，其余就是自己那一个。 */
const filesOf = (item: LibraryItem): string[] => {
    if (item.costumes || item.sounds) {
        return [...(item.costumes ?? []), ...(item.sounds ?? [])]
            .map((a: Any) => String(a.md5ext ?? `${a.assetId}.${a.dataFormat}`));
    }
    return [pictureOf(item)];
};

/**
 * 先把一条库条目的文件取好：并行取，全部落定才返回（取不到的交给 VM 自己再试）。
 *
 * 选择器里指针停在一格上就调它，点下去之前字节多半已经到了。
 */
export const prefetchLibraryItem = (item: LibraryItem): Promise<void> =>
    Promise.all(filesOf(item).map(warmAsset)).then(() => undefined);

/** 库文件的字节，先按上面的办法取进内置缓存。声音试听用；取不到是 null。 */
export const libraryAssetBytes = async (md5ext: string): Promise<Uint8Array | null> => {
    await warmAsset(md5ext);
    const asset = engine.storage.builtinHelper?.get?.(splitMd5ext(md5ext)[0]);
    return (asset?.data as Uint8Array) ?? null;
};

/* ---- 随机一个 ------------------------------------------------------------------ */

type RandomKind = 'sprite' | 'costume' | 'backdrop' | 'sound';

const CATALOGUES: Record<RandomKind, LibraryItem[]> = {
    sprite: SPRITES,
    costume: COSTUMES,
    backdrop: BACKDROPS,
    sound: SOUNDS
};

const randomOf = <T,>(items: T[]): T => items[Math.floor(Math.random() * items.length)];

/** 每个库提前抽好的下一条，和它的下载。 */
const primed = new Map<RandomKind, {item: LibraryItem; ready: Promise<void>}>();

const primeRandom = (kind: RandomKind): void => {
    if (!primed.has(kind)) {
        const item = randomOf(CATALOGUES[kind]);
        primed.set(kind, {item, ready: prefetchLibraryItem(item)});
    }
};

/** 拿走抽好的那条（没有就现抽），它下完再抽下一条 —— 同时下两条只会互相抢。 */
const takeRandom = (kind: RandomKind): LibraryItem => {
    primeRandom(kind);
    const {item, ready} = primed.get(kind)!;
    primed.delete(kind);
    ready.then(() => primeRandom(kind), () => primeRandom(kind));
    return item;
};

/*
 * 编辑器闲下来再抽第一批，延后几秒，不和作品自己的素材抢网络。一共五六个小文件
 * （角色平均四个），比一张背景图还小。
 */
if (typeof window !== 'undefined') {
    const start = (): void => {
        (['sprite', 'costume', 'backdrop', 'sound'] as RandomKind[]).forEach(primeRandom);
    };
    const idle = (window as unknown as {
        requestIdleCallback?: (cb: () => void, o?: {timeout: number}) => number;
    }).requestIdleCallback;
    window.setTimeout(() => (idle ? idle(start, {timeout: 5000}) : start()), 4000);
}

export const addSpriteFromLibrary = async (item: LibraryItem): Promise<void> => {
    await prefetchLibraryItem(item);
    await engine.vm.addSprite(JSON.stringify(item), false, {defaultFolders: true});
};

export const addRandomSprite = (): Promise<void> =>
    addSpriteFromLibrary(takeRandom('sprite'));

export const addCostumeFromLibrary = async (
    item: LibraryItem,
    targetId: string
): Promise<void> => {
    await prefetchLibraryItem(item);
    await engine.vm.addCostume(
        item.md5ext, {...item, md5: item.md5ext, name: item.name}, targetId
    );
};

export const addRandomCostume = (targetId: string): Promise<void> =>
    addCostumeFromLibrary(takeRandom('costume'), targetId);

export const addBackdropFromLibrary = async (
    item: LibraryItem,
    targetId: string
): Promise<void> => {
    await prefetchLibraryItem(item);
    await engine.vm.addCostume(
        item.md5ext, {...item, md5: item.md5ext, name: item.name}, targetId
    );
};

export const addRandomBackdrop = (targetId: string): Promise<void> =>
    addBackdropFromLibrary(takeRandom('backdrop'), targetId);

export const addSoundFromLibrary = async (
    item: LibraryItem,
    targetId: string,
    folder = ''
): Promise<void> => {
    // The catalogue leaves dataFormat empty and puts the extension in md5ext
    // only; loadSound splits md5 to find the format, so it has to be told.
    const md5ext = String(item.md5ext ?? '');
    const format = md5ext.split('.')[1] ?? 'wav';
    await prefetchLibraryItem(item);
    await addSoundInto(
        {...item, dataFormat: format, md5: md5ext, name: item.name},
        targetId,
        folder
    );
};

export const addRandomSound = (targetId: string): Promise<void> =>
    addSoundFromLibrary(takeRandom('sound'), targetId);
