/*
 * 频谱 Worker：所有 FFT 都在这里跑。
 *
 * 一分钟单声道在 N=2048 下是五千多次 2048 点 FFT，JS 里几百毫秒（设计文档 §6.2）。
 * 那要是发生在主线程上，界面就是几百毫秒的白板 —— 而频谱编辑恰恰是个"拖着滑块实时
 * 试听"的功能，卡一下整个体验就没了。
 *
 * 协议很简单：主线程发 {id, job}，这边回 {id, ok, result}。id 是主线程分配的，因为
 * 同时可能有好几个活在排队（比如刚点了降噪又拖了缩放触发重新分析）。
 *
 * 大数组一律走 transfer list：几十兆的 Float32Array 结构化克隆一遍是白白的一次
 * memcpy，而这边算完就扔了，正好白送给主线程。
 */

import type {SpectralJob, SpectralResult, Spectrogram, StftParams} from '../model/types';
import {stft, istft} from '../model/dsp/stft';
import {applyOps} from '../model/spectral';
import {denoise, learnNoise, removeHum} from '../model/dsp/denoise';

/** 主线程发过来的一件活。`id` 由主线程分配，回信原样带回去。 */
export interface SpectralRequest {
    id: number;
    job: SpectralJob;
}

/** 回信。失败也要回，不然主线程那个 Promise 会永远挂着。 */
export type SpectralResponse =
    | {id: number; ok: true; result: SpectralResult}
    | {id: number; ok: false; error: string};

/**
 * Worker 全局作用域的最小切面。
 *
 * tsconfig 的 lib 里只有 DOM 没有 WebWorker，所以 `self` 被当成 Window，
 * `postMessage` 的签名要求第二个参数是 targetOrigin 字符串。与其为了一个文件去改
 * 全局 tsconfig（那是别人的文件），不如在这里断言成我们要的形状。
 */
interface WorkerScope {
    onmessage: ((ev: MessageEvent<SpectralRequest>) => void) | null;
    postMessage(message: SpectralResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (ev: MessageEvent<SpectralRequest>): void => {
    const {id, job} = ev.data;
    try {
        const result = run(job);
        scope.postMessage({id, ok: true, result}, transfersOf(result));
    } catch (err) {
        scope.postMessage({id, ok: false, error: err instanceof Error ? err.message : String(err)});
    }
};

/** 按 job 的种类分派。类型是可辨识联合，加一种活忘了写这里，tsc 会在返回值上报错。 */
const run = (job: SpectralJob): SpectralResult => {
    switch (job.job) {
        case 'analyse':
            return {
                job: 'analyse',
                spectrogram: analyse(job.channel, job.params, job.minDb, job.maxDb)
            };
        case 'apply': {
            const data = stft(job.channel, job.params);
            applyOps(data, job.ops, job.params);
            return {job: 'apply', channel: istft(data, job.channel.length)};
        }
        case 'denoise':
            return {job: 'denoise', channel: denoise(job.channel, job.params, job.settings)};
        case 'profile':
            return {
                job: 'profile',
                profile: learnNoise(job.channel, job.params, job.from, job.to)
            };
        case 'hum':
            return {
                job: 'hum',
                channel: removeHum(job.channel, job.sampleRate, job.base, job.harmonics)
            };
    }
};

/**
 * 幅度谱打包成显示用的 Uint8 dB 图。
 *
 * 为什么是 Uint8：一分钟单声道 5 MB，Float32 的话就是 20 MB，而画图只需要 256 级
 * 灰度（设计文档 D3）。全精度的幅度+相位只在当前操作的范围内临时算，用完就扔。
 */
const analyse = (
    channel: Float32Array, params: StftParams, minDb: number, maxDb: number
): Spectrogram => {
    const data = stft(channel, params);
    const db = new Uint8Array(data.frames * data.bins);
    const span = maxDb - minDb;
    // 除以 0 的兜底：两个滑块被拖到一起时全图按顶值画，总比出一片 NaN 强。
    const scale = span > 0 ? 255 / span : 0;

    for (let i = 0; i < db.length; i++) {
        const mag = data.magnitude[i];
        // 1e-9 = -180 dB，比任何显示门限都低。不夹住的话静音段会算出 -Infinity。
        const value = (20 * Math.log10(mag > 1e-9 ? mag : 1e-9) - minDb) * scale;
        db[i] = value <= 0 ? 0 : (value >= 255 ? 255 : value);
    }
    return {
        size: params.size, sampleRate: params.sampleRate,
        frames: data.frames, bins: data.bins,
        db, minDb, maxDb
    };
};

/** 回信里那个大数组的底层 buffer，白送给主线程。 */
const transfersOf = (result: SpectralResult): Transferable[] => {
    switch (result.job) {
        case 'analyse':
            return [result.spectrogram.db.buffer as ArrayBuffer];
        case 'profile':
            return [result.profile.magnitude.buffer as ArrayBuffer];
        default:
            return [result.channel.buffer as ArrayBuffer];
    }
};
