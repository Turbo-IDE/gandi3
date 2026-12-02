/*
 * 乐器库：自己做的乐器存在哪。
 *
 * ## 为什么不放在角色的声音列表里
 *
 * 上一版把自制乐器当成一条"声音"存进角色的资源里。那是个建模错误，而且是
 * 用户一眼就看出来的那种：**乐器不属于某一个角色**。你做的那把吉他，在这个
 * 作品的每个角色里都该能用，换个作品也该还在 —— 它和素材库里那些音效是同一
 * 个性质的东西，是"可以拿来用的东西"，不是"这个角色身上的东西"。
 *
 * 所以它走 IndexedDB，跟着**人**走不跟着作品走。这条路这个仓库里已经有一份
 * 验证过的先例：用户自己传的音色库（`soundfont.ts` 的 `listUserBanks`，
 * `user:` 前缀）就是这么存的。
 *
 * ## 为什么要自带采样
 *
 * `Zone.soundId` 指的是**当前作品里的**一条声音。库里的乐器如果只存这个 id，
 * 换个作品打开就是一个指向空处的引用 —— 那就不叫通用了。所以库记录里连音频
 * 字节一起存：一把用一段两秒录音做的吉他大概几百 KB，IndexedDB 装得下。
 *
 * 用的时候（`materialize`）把采样补进当前作品，并把 zone 上的 id 换成新的。
 * 这样**作品仍然是自足的** —— 别人打开你的工程，听到的还是那把吉他，不需要
 * 他的机器上也有这个库。库只是你自己的收藏夹，不是播放的必要条件。
 */

import type {SamplerPatch} from '../model/types';
import {t} from '@/i18n';

/* ======================================================================
 * 形状
 * ==================================================================== */

/** 一件乐器怎么弹。三档来自各家采样器的通用分法（Ableton Simpler、Logic Quick Sampler）。 */
export type PlayMode =
    /** 一份采样铺满键盘，按根音变调。有音高的东西（人声、吉他、笛子）走这档。 */
    | 'melodic'
    /** 一次性，不变调。鼓、效果音、说话走这档。 */
    | 'oneshot'
    /** 按瞬态切碎，一片一个键。整段鼓点丢进来自动变成一套鼓。 */
    | 'sliced';

/** 库里的一件乐器，不含音频。列表只读这些，不用把几兆字节也拉出来。 */
export interface LibraryInstrument {
    /** `lib:` 开头，全局唯一。 */
    id: string;
    name: string;
    mode: PlayMode;
    patch: SamplerPatch;
    /** 建立时间，列表按它倒序。 */
    addedAt: number;
    /** 音频总字节，界面上告诉用户这件乐器有多大。 */
    bytes: number;
}

/** 存进库里的完整记录：乐器 + 它用到的每一段音频。 */
interface Record extends LibraryInstrument {
    /**
     * `patch.zones[].soundId` → WAV 字节。
     *
     * 用 zone 上那个 id 当键，是为了让 `materialize` 能一一对上，不用再存一张
     * 额外的对照表。
     */
    samples: {id: string; wav: ArrayBuffer}[];
}

/* ======================================================================
 * IndexedDB
 * ==================================================================== */

const DB_NAME = 'sound2-instruments';
const STORE = 'library';
const DB_VERSION = 1;

/**
 * 单独一个数据库，不跟音色库缓存挤在一起。
 *
 * 理由和 `soundfont.ts` 里把 `userbanks` 和缓存分开是同一条：那边的缓存会在
 * "文件读不懂"时被整个 clear 掉。用户自己做的乐器**没有别的地方能再拿到**，
 * 绝不能被任何一次清缓存牵连。
 */
const openDb = (): Promise<IDBDatabase | null> => new Promise(done => {
    if (typeof indexedDB === 'undefined') {
        done(null);
        return;
    }
    let request: IDBOpenDBRequest;
    try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
        /* 隐私模式下 open 直接抛。没有库不是错误，只是这台机器上存不了东西。 */
        done(null);
        return;
    }
    request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) {
            request.result.createObjectStore(STORE);
        }
    };
    request.onsuccess = () => done(request.result);
    request.onerror = () => done(null);
    request.onblocked = () => done(null);
});

/**
 * 一次事务。
 *
 * **出错要抛出来，不吞。** 用户做了一件乐器点保存，配额满了的话他必须知道 ——
 * 否则他看到的是"存完了但库里没有"，比报错难受得多。这一条和 `soundfont.ts`
 * 里 `userTx` 的取舍相同。
 */
const tx = <T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> => openDb().then(db => {
    if (!db) {
        throw new Error(t('当前浏览器无法存储数据（可能处于无痕模式），乐器库不可用。'));
    }
    return new Promise<T>((resolve, reject) => {
        let request: IDBRequest<T>;
        try {
            request = run(db.transaction(STORE, mode).objectStore(STORE));
        } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
            return;
        }
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error(t('乐器库读写失败')));
    });
});

/* ======================================================================
 * 订阅
 * ==================================================================== */

const listeners = new Set<() => void>();

/** 库变了就叫一声。乐器选择器靠它刷新，不用自己轮询。 */
export const onLibraryChange = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

const announce = (): void => {
    for (const fn of listeners) {
        fn();
    }
};

/* ======================================================================
 * 读写
 * ==================================================================== */

/**
 * 列出库里所有乐器，新的在前。
 *
 * **不带音频**：列表只要名字和大小，把几十兆字节拉进内存只为了画一行字是
 * 不划算的。要音频的只有 `materialize` 一处，它按 id 单独取。
 */
export const listInstruments = async (): Promise<LibraryInstrument[]> => {
    let all: Record[];
    try {
        all = await tx<Record[]>('readonly', s => s.getAll() as IDBRequest<Record[]>);
    } catch {
        /* 库打不开时列表是空的，不是错误 —— 用户只是还不能用这个功能。 */
        return [];
    }
    return all
        .map(({samples: _s, ...meta}) => meta)
        .sort((a, b) => b.addedAt - a.addedAt);
};

/** 加一件乐器进库。`samples` 是它每个音区用到的音频。 */
export const addInstrument = async (
    name: string,
    mode: PlayMode,
    patch: SamplerPatch,
    samples: {id: string; wav: ArrayBuffer}[]
): Promise<LibraryInstrument> => {
    const meta: LibraryInstrument = {
        id: `lib:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        name: name.trim() || t('我的乐器'),
        mode,
        patch,
        addedAt: Date.now(),
        bytes: samples.reduce((n, s) => n + s.wav.byteLength, 0)
    };
    await tx('readwrite', s => s.put({...meta, samples} as Record, meta.id));
    announce();
    return meta;
};

/** 改名字，或者换掉音色本身（在工坊里改完再存一次）。 */
export const updateInstrument = async (
    id: string, part: Partial<Pick<LibraryInstrument, 'name' | 'mode' | 'patch'>>
): Promise<void> => {
    const old = await tx<Record | undefined>('readonly', s =>
        s.get(id) as IDBRequest<Record | undefined>);
    if (!old) {
        return;
    }
    await tx('readwrite', s => s.put({...old, ...part}, id));
    announce();
};

export const removeInstrument = async (id: string): Promise<void> => {
    await tx('readwrite', s => s.delete(id));
    announce();
};

/**
 * 取一件乐器连同它的音频。
 *
 * 只有真的要用它（`materialize`）或者要在工坊里继续改的时候才调。
 */
export const readInstrument = async (id: string): Promise<Record | null> =>
    tx<Record | undefined>('readonly', s => s.get(id) as IDBRequest<Record | undefined>)
        .then(r => r ?? null)
        .catch(() => null);

/* ======================================================================
 * 拿来用
 * ==================================================================== */

/**
 * 把库里的一件乐器落进当前作品，返回可以直接塞进 `Track.instrument` 的那份。
 *
 * ## 为什么要"落"这一下
 *
 * 库在 IndexedDB 里，只存在于**你这台机器上**。如果轨道只记一个库 id，别人
 * 打开你的工程时那件乐器就是哑的 —— 一首歌的声音不该取决于听的人电脑里有
 * 什么。所以用的时候把采样补进作品的声音列表，音色本身（音区、包络、滤波）
 * 直接内嵌进 `Track.instrument`。
 *
 * 落完之后**作品是自足的**：库可以删，可以换台电脑，歌照样响。库退回它本来
 * 该是的角色 —— 一个收藏夹，不是播放的依赖。
 *
 * 采样按名字前缀藏在声音列表里（`乐器素材/`），因为它确实是这个作品的一部分，
 * 藏起来反而会让人以为工程里凭空多了个东西。
 *
 * @param id       库里的乐器 id
 * @param targetId 落到哪个角色的声音列表里
 * @param addSound 加一条声音，返回它的 soundId。由调用方注入 —— 这个模块不该
 *                 认识 VM，那是 `io/vmBridge` 的事
 */
export const materialize = async (
    id: string,
    add: (name: string, wav: ArrayBuffer) => Promise<string | null>
): Promise<{type: 'sampler'; patch: SamplerPatch} | null> => {
    const record = await readInstrument(id);
    if (!record) {
        return null;
    }
    /* 老 soundId → 这个作品里的新 soundId。 */
    const remap = new Map<string, string>();
    for (const sample of record.samples) {
        const made = await add(`乐器素材/${record.name}`, sample.wav);
        if (made) {
            remap.set(sample.id, made);
        }
    }
    const zones = record.patch.zones.map(z => {
        const next = remap.get(z.soundId);
        return next ? {...z, soundId: next} : z;
    });
    return {type: 'sampler', patch: {...record.patch, zones}};
};
