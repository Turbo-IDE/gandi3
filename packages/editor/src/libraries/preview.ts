import {engine} from '@/vm/engine';
import {thumbPeaks, type Thumb} from '@/sound2/render/thumb';
import {libraryAssetBytes, type LibraryItem} from './index';

/**
 * 声音的试听：编辑器里「让人听一耳朵」的那一下。
 *
 * 内置素材库的瓦片（`LibraryPicker`）和作品资源库的详情栏（`library/LibraryPanel`）都走
 * 这里 —— 一处发声，两边共用同一个「同时只响一个」。
 *
 * 三件事各有各的坑：
 *
 * - **取**由调用方给：内置库的字节要现下，走 index 的 `libraryAssetBytes`（镜像和官方
 *   主机对冲，见那里的说明）；作品自己的素材字节早就在手上了。
 * - **解**借 VM 的音频引擎，**不用 `<audio>`**。Scratch 的 wav 有很大一部分是 ADPCM
 *   （fmt 格式码 17，从 Flash 时代带过来的私有压缩，内置声音库里 353 条占了 161 条），
 *   浏览器一律认不出来 —— `new Audio(url)` 只会静悄悄地 `error`，看上去就是「点了没
 *   反应」。`decodeSoundPlayer` 先试浏览器原生解码，失败再走 scratch-audio 自己那个
 *   ADPCM 解码器。
 * - **响**用一个裸的 `AudioBufferSourceNode` 接到目的地：试听不该跟着作品的音量、
 *   音效链、暂停走。
 *
 * 解出来的样本留一小批。整个库全解开是几百 MB，所以只留最近听过的这些；来回犹豫地
 * 划过同一排时不会一遍遍重下。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 缓存多少条解码好的声音。一条库里的声音平均几百 KB 样本，这个量级无所谓。 */
const CACHE_MAX = 24;

const cache = new Map<string, AudioBuffer>();

/** 目录里的声音都用 `<md5>.<ext>` 认领自己的字节。 */
export const previewKey = (item: LibraryItem): string =>
    String(item.md5ext ?? `${item.assetId}.${item.dataFormat || 'wav'}`);

const remember = (key: string, buffer: AudioBuffer): void => {
    cache.set(key, buffer);
    while (cache.size > CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) {
            break;
        }
        cache.delete(oldest);
    }
};

const audioEngine = (): Any => (engine.vm.runtime as Any).audioEngine ?? null;

const context = (): AudioContext | null => audioEngine()?.audioContext ?? null;

/**
 * 内置素材库那一路的字节：先走 index 那套对冲下载（取到的留在内置缓存，听完再加进来不用
 * 再下），没取到再交给 storage 认 `(类型, assetId, 扩展名)` 三件套。
 */
export const catalogueBytes = async (item: LibraryItem): Promise<Uint8Array | null> => {
    const storage = (engine.vm.runtime as Any).storage;
    if (!storage) {
        return null;
    }
    const key = previewKey(item);
    const warm = await libraryAssetBytes(key);
    if (warm) {
        return warm;
    }
    const dot = key.lastIndexOf('.');
    const id = dot > 0 ? key.slice(0, dot) : key;
    const ext = dot > 0 ? key.slice(dot + 1) : 'wav';
    const asset = await storage.load(storage.AssetType.Sound, id, ext);
    return (asset?.data as Uint8Array) ?? null;
};

const decode = async (
    key: string,
    load: () => Promise<Uint8Array | null> | Uint8Array | null
): Promise<AudioBuffer | null> => {
    const hit = cache.get(key);
    if (hit) {
        // 命中的挪到末尾：淘汰的是最久没听的那一条。
        cache.delete(key);
        cache.set(key, hit);
        return hit;
    }
    const data = await load();
    if (!data || !data.length) {
        return null;
    }
    const player = await audioEngine()?.decodeSoundPlayer({data});
    const buffer: AudioBuffer | null = player?.buffer ?? null;
    // 解不出来时 scratch-audio 给的是一个一采样的空声音，别把它当成能听的。
    if (!buffer || buffer.length <= 1) {
        return null;
    }
    remember(key, buffer);
    return buffer;
};

/*
 * 同一时刻只响一个。
 *
 * 「取 → 解」是异步的，扫过一整排瓦片会叠出好几次未落地的试听，所以每一次发一个号；
 * 落地时号对不上就直接扔掉 —— 否则手早就移开了，声音才姗姗来迟。
 */
let session = 0;
let node: AudioBufferSourceNode | null = null;

export const stopPreview = (): void => {
    session += 1;
    const playing = node;
    node = null;
    if (playing) {
        playing.onended = null;
        try {
            playing.stop();
        } catch {
            // 还没 start 就被停掉：没什么要收拾的。
        }
        playing.disconnect();
    }
};

/** 一次试听的下场：响了 / 被后来的抢掉了 / 这条声音放不出来。 */
export type PreviewResult = 'ok' | 'stale' | 'fail';

/**
 * 试听一条，先把正在响的停掉。
 *
 * `key` 是这条声音的身份（内置库用 md5ext，作品素材用 assetId），解出来的样本按它缓存；
 * `load` 只在没缓存时才叫，所以听过一遍的再听不会重下。
 *
 * `onEnded` 只在这一次自然放完时回调；被抢掉、被停掉都不回调 —— 那两种情况调用方
 * 自己就知道。
 */
export const playPreview = async (
    key: string,
    load: () => Promise<Uint8Array | null> | Uint8Array | null,
    onEnded: () => void
): Promise<PreviewResult> => {
    stopPreview();
    const mine = session;
    const ctx = context();
    if (!ctx) {
        return 'fail';
    }
    let buffer: AudioBuffer | null = null;
    try {
        buffer = await decode(key, load);
    } catch {
        buffer = null;
    }
    if (mine !== session) {
        return 'stale';
    }
    if (!buffer) {
        return 'fail';
    }
    // 页面还没被点过时音频上下文是挂起的；试听本身是鼠标动作，叫醒它是应该的。
    if (ctx.state === 'suspended') {
        try {
            await ctx.resume();
        } catch {
            // 叫不醒就让它哑着，下面照样 start，浏览器会在第一次真手势时补上。
        }
        if (mine !== session) {
            return 'stale';
        }
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.onended = () => {
        if (mine === session && node === source) {
            node = null;
            onEnded();
        }
    };
    node = source;
    source.start();
    return 'ok';
};

/*
 * 声音瓦片上的波形。
 *
 * 目录里没有现成的波形，只能把声音下下来解码再扫一遍，所以只给「滚到眼前」的瓦片算，
 * 且一次只同时算两条（一条要下载、解码，几百条一起上会把网络和主线程占满）。算好的
 * 缩略形状很小（64 列），整个会话里留着；解码出来的样本不留（试听那份缓存另算）。
 */
const WAVE_COLUMNS = 64;
const WAVE_PARALLEL = 2;
const waves = new Map<string, Thumb | null>();
const waiting: Array<() => void> = [];
let running = 0;

const nextWave = (): void => {
    while (running < WAVE_PARALLEL && waiting.length) {
        running += 1;
        waiting.shift()?.();
    }
};

export const cachedWave = (item: LibraryItem): Thumb | null | undefined => waves.get(previewKey(item));

/** 取一条声音的波形；解不出来是 null。`cancelled` 在排队期间为真就不做了（瓦片已经划走）。 */
export const waveOf = (item: LibraryItem, cancelled: () => boolean): Promise<Thumb | null> => {
    const key = previewKey(item);
    const hit = waves.get(key);
    if (hit !== undefined) {
        return Promise.resolve(hit);
    }
    return new Promise(resolve => {
        waiting.push(() => {
            const finish = (value: Thumb | null | undefined): void => {
                if (value !== undefined) {
                    waves.set(key, value);
                }
                running -= 1;
                resolve(value ?? null);
                nextWave();
            };
            if (cancelled()) {
                finish(undefined);
                return;
            }
            decode(key, () => catalogueBytes(item))
                .then(buffer => finish(buffer ? thumbPeaks(buffer, WAVE_COLUMNS) : null))
                .catch(() => finish(null));
        });
        nextWave();
    });
};
