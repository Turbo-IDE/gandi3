/*
 * 试听一段音频。
 *
 * 声音列表要能"点一下就听"，而走带（audio/transport.ts）是给**正在编辑的那一
 * 条**用的：它持有轨道总线、乐器实例、调度器，一个编辑器只有一个。列表页要
 * 同时面对十几条声音，而且只是放一段现成的 `AudioBuffer` —— 一个
 * `AudioBufferSourceNode` 就够了，用走带是杀鸡用牛刀，还会和编辑器里正在放的
 * 东西抢同一份状态。
 *
 * 所以这里是一个**模块级的单例**：同一时刻只有一段试听在响。再点别的一条，
 * 前一条自动停 —— 两段音乐同时响没有任何场景是想要的。
 *
 * 位置一律从 `ctx().currentTime` 反推，不用定时器自己数：主线程卡一帧，数出来
 * 的位置就和听到的对不上了，而进度条正好是最容易看出这种漂移的地方。
 */

import type {Seconds} from '../model/types';
import {ctx, master, resume} from './context';

/** 停下来时的淡出。直接 `stop()` 会在波形被切断的地方留一声"啪"。 */
const FADE: Seconds = 0.012;

/** 起播提前量：排在"现在"会赶不上，音频线程已经在渲染这一帧了。 */
const LEAD: Seconds = 0.02;

export interface PreviewState {
    /** 正在放哪一条。没在放是 null。调用方自己定这个键长什么样。 */
    key: string | null;
    /** 这一条有多长，秒。 */
    duration: Seconds;
    playing: boolean;
}

let source: AudioBufferSourceNode | null = null;
let gain: GainNode | null = null;
/** 本次播放的时间原点：ctx 的这一刻，播放头在音频的第 0 秒。 */
let startedAt = 0;
let state: PreviewState = {key: null, duration: 0, playing: false};

const listeners = new Set<(s: PreviewState) => void>();

const publish = (next: PreviewState): void => {
    state = next;
    for (const fn of listeners) {
        fn(next);
    }
};

/** 拆掉当前这一路节点。`at` 之前的淡出已经排好了才调。 */
const teardown = (): void => {
    if (source) {
        source.onended = null;
        try {
            source.stop();
        } catch {
            /* 还没 start 或已经停了，都无所谓。 */
        }
        source.disconnect();
        source = null;
    }
    gain?.disconnect();
    gain = null;
};

/** 现在放到第几秒。没在放时是 0。 */
export const previewPosition = (): Seconds => {
    if (!state.playing) {
        return 0;
    }
    return Math.max(0, Math.min(state.duration, ctx().currentTime - startedAt));
};

export const previewState = (): PreviewState => state;

export const subscribePreview = (fn: (s: PreviewState) => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/**
 * 停掉试听。
 *
 * 带一点淡出再拆，所以调用之后那一路还会响十几毫秒 —— 状态**立刻**变成"没在
 * 放"，因为界面该马上跟着变，那十几毫秒是听觉上的收尾，不是逻辑上的。
 */
export const stopPreview = (): void => {
    if (!source || !gain) {
        teardown();
        if (state.key !== null || state.playing) {
            publish({key: null, duration: 0, playing: false});
        }
        return;
    }
    const at = ctx().currentTime;
    const g = gain;
    const s = source;
    g.gain.cancelScheduledValues(at);
    g.gain.setValueAtTime(g.gain.value, at);
    g.gain.linearRampToValueAtTime(0, at + FADE);
    s.onended = null;
    try {
        s.stop(at + FADE);
    } catch {
        /* 已经停过了。 */
    }
    // 交给 onended 之外的一条路收尾：stop 排在未来，节点还得留到那时候。
    window.setTimeout(() => {
        s.disconnect();
        g.disconnect();
    }, (FADE * 1000) + 60);
    source = null;
    gain = null;
    publish({key: null, duration: 0, playing: false});
};

/**
 * 放一段。
 *
 * @param key 这一条的标识，界面拿它决定哪张卡片在"正在放"的样子
 * @param buffer 要放的采样
 * @param from 从第几秒起，默认 0
 * @returns 真的放起来了才是 true。空 buffer（还没渲染的乐曲就是一帧静音）
 *          返回 false，调用方据此提示"这首还没渲染"而不是干等
 */
export const playPreview = (key: string, buffer: AudioBuffer, from: Seconds = 0): boolean => {
    stopPreview();
    // 一帧的占位音频是"还没渲染"的标记（见 io/vmBridge.ts 的 isPlaceholder）。
    if (!buffer || buffer.length <= 1) {
        return false;
    }
    void resume();
    const ac = ctx();
    const node = ac.createBufferSource();
    node.buffer = buffer;
    const g = ac.createGain();
    g.gain.value = 1;
    node.connect(g);
    g.connect(master());

    const at = ac.currentTime + LEAD;
    const offset = Math.max(0, Math.min(buffer.duration - 0.01, from));
    node.start(at, offset);
    // 时间原点往回推 offset，这样 `previewPosition()` 直接就是"音频的第几秒"。
    startedAt = at - offset;
    node.onended = () => {
        // 已经被换成别的一条了：这条 onended 是旧的，别把新的状态清掉。
        if (source !== node) {
            return;
        }
        teardown();
        publish({key: null, duration: 0, playing: false});
    };
    source = node;
    gain = g;
    publish({key, duration: buffer.duration, playing: true});
    return true;
};

/** 正在放这一条就停，否则从头放。列表页上那个播放键就是这个语义。 */
export const togglePreview = (key: string, buffer: AudioBuffer): boolean => {
    if (state.playing && state.key === key) {
        stopPreview();
        return false;
    }
    return playPreview(key, buffer);
};
