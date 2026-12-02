/*
 * 频谱 Worker 的主线程门面 —— UI 只认这个文件。
 *
 * 界面那边不该知道有 Worker 这回事，更不该知道消息协议长什么样：它只想要
 * "给我这段音频的频谱图"、"把这些操作应用上去"。所以这里把 postMessage 那一套包成
 * 五个 async 函数，返回 Promise。
 *
 * 三件事这里负责，别处不要再做一遍：
 *   1. **懒启动**。第一次真的要算东西才建 Worker —— 编辑器打开时大部分人根本不会
 *      切到频谱形态，凭空起一个线程、下载一份 bundle 是白费的。
 *   2. **id → Promise 的表**。同时可能有好几件活在飞（拖着降噪滑块的同时缩放触发了
 *      重新分析），回信按 id 认领，不能假设先进先出。
 *   3. **transfer list**。回信方向的大数组一律是 Worker 白送过来的，零拷贝。
 */

import type {
    DenoiseSettings, Frame, NoiseProfile, SpectralJob, SpectralOp, SpectralResult,
    Spectrogram, StftParams
} from '../model/types';
import type {SpectralRequest, SpectralResponse} from './spectral.worker';
import {t} from '@/i18n';

/** 分析用的默认动态范围（设计文档 §6.3）：底噪门限 -90 dB，顶 0 dB。 */
const DEFAULT_MIN_DB = -90;
const DEFAULT_MAX_DB = 0;

let worker: Worker | null = null;
let nextId = 1;

interface Waiter {
    resolve: (result: SpectralResult) => void;
    reject: (error: Error) => void;
}

const pending = new Map<number, Waiter>();

/**
 * 拿到 Worker，没有就建一个。
 *
 * `new URL(..., import.meta.url)` 这个写法是 Vite 的约定：它认出来之后会把 worker
 * 单独打一个包、把路径换成产物路径。写成字符串常量在 dev 下能跑，build 完就 404。
 */
const ensureWorker = (): Worker => {
    if (!worker) {
        const created = new Worker(
            new URL('./spectral.worker.ts', import.meta.url), {type: 'module'}
        );
        created.onmessage = (ev: MessageEvent<SpectralResponse>): void => {
            const msg = ev.data;
            const waiter = pending.get(msg.id);
            if (!waiter) {
                return;
            }
            pending.delete(msg.id);
            if (msg.ok) {
                waiter.resolve(msg.result);
            } else {
                waiter.reject(new Error(msg.error));
            }
        };
        // Worker 自己崩了（比如 import 失败）不会有回信，挂着的活必须全部失败掉，
        // 否则 UI 上就是一个永远转不完的圈。
        created.onerror = (ev: ErrorEvent): void => {
            failAll(new Error(ev.message || t('频谱 Worker 出错')));
        };
        worker = created;
    }
    return worker;
};

const failAll = (error: Error): void => {
    for (const waiter of pending.values()) {
        waiter.reject(error);
    }
    pending.clear();
};

/**
 * 发一件活，等回信。
 *
 * 返回值按 job 的种类窄化 —— 调用方拿到的直接是那一种结果，不用自己再 switch 一遍。
 */
const send = <K extends SpectralResult['job']>(
    job: SpectralJob & {job: K}, transfer: Transferable[]
): Promise<Extract<SpectralResult, {job: K}>> =>
    new Promise<Extract<SpectralResult, {job: K}>>((resolve, reject) => {
        const id = nextId++;
        pending.set(id, {
            resolve: result => resolve(result as Extract<SpectralResult, {job: K}>),
            reject
        });
        try {
            const request: SpectralRequest = {id, job};
            ensureWorker().postMessage(request, transfer);
        } catch (err) {
            pending.delete(id);
            reject(err instanceof Error ? err : new Error(String(err)));
        }
    });

/**
 * 声道数据怎么送过去。
 *
 * 默认**拷一份再 transfer**，不是直接搬走调用方的数组：传进来的通常是 `Clip.source`
 * 里那份不可变采样，好几个 Clip 共用它，被搬走的话波形图和播放会同时变成空的 ——
 * 这种 bug 查起来要命。拷一次的代价和不给 transfer list 时结构化克隆的代价一样，
 * 所以没有变慢，只是没能省下那一次 memcpy。
 *
 * 调用方手上那份本来就是临时的（比如刚 slice 出来的一段），传 `handOver = true`
 * 走真正的零拷贝 —— 但那之后那个数组就是空的了，自己清楚就行。
 */
const shipChannel = (channel: Float32Array, handOver: boolean): Float32Array =>
    handOver ? channel : channel.slice();

/**
 * 算一张画图用的频谱。
 *
 * @param channel  一条声道。默认不会被改动（见 handOver）。
 * @param params   STFT 参数。size 决定"时间准还是频率准"，默认 2048。
 * @param minDb    显示动态范围的底，默认 -90。
 * @param maxDb    顶，默认 0。
 * @param handOver 传 true 表示把 channel 的所有权交出去（零拷贝，之后不能再用它）。
 */
export const analyse = async (
    channel: Float32Array, params: StftParams,
    minDb = DEFAULT_MIN_DB, maxDb = DEFAULT_MAX_DB, handOver = false
): Promise<Spectrogram> => {
    const payload = shipChannel(channel, handOver);
    const result = await send(
        {job: 'analyse', channel: payload, params, minDb, maxDb},
        [payload.buffer as ArrayBuffer]
    );
    return result.spectrogram;
};

/**
 * 把一张操作表应用到声道上，返回新的声道。
 *
 * 操作表是非破坏的（设计文档 D3）：每次都从原始音频重新走一遍，所以这里传进来的
 * 永远是原始采样，不是上一次的结果。
 *
 * @param handOver 同 analyse。
 */
export const applySpectral = async (
    channel: Float32Array, params: StftParams, ops: SpectralOp[], handOver = false
): Promise<Float32Array> => {
    const payload = shipChannel(channel, handOver);
    const result = await send(
        {job: 'apply', channel: payload, params, ops},
        [payload.buffer as ArrayBuffer]
    );
    return result.channel;
};

/**
 * 从一段"只有噪声"的区间学出噪声轮廓。
 *
 * @param from 采样区间起点（含），@param to 终点（不含）。
 * @param handOver 同 analyse。
 */
export const learnNoise = async (
    channel: Float32Array, params: StftParams, from: Frame, to: Frame, handOver = false
): Promise<NoiseProfile> => {
    const payload = shipChannel(channel, handOver);
    const result = await send(
        {job: 'profile', channel: payload, params, from, to},
        [payload.buffer as ArrayBuffer]
    );
    return result.profile;
};

/**
 * 谱减法降噪。
 *
 * `settings.floor` **别给 0** —— 会出"水下咕噜声"，默认 0.05。
 *
 * @param handOver 同 analyse。
 */
export const denoise = async (
    channel: Float32Array, params: StftParams, settings: DenoiseSettings, handOver = false
): Promise<Float32Array> => {
    const payload = shipChannel(channel, handOver);
    const result = await send(
        {job: 'denoise', channel: payload, params, settings},
        [payload.buffer as ArrayBuffer]
    );
    return result.channel;
};

/**
 * 去嗡嗡：在 base Hz 及其谐波上打一串窄陷波。
 *
 * @param base      50（中国）或 60（北美）。
 * @param harmonics 一共几个陷波，含基频那一个。
 * @param handOver  同 analyse。
 */
export const removeHum = async (
    channel: Float32Array, sampleRate: number, base: 50 | 60, harmonics: number,
    handOver = false
): Promise<Float32Array> => {
    const payload = shipChannel(channel, handOver);
    const result = await send(
        {job: 'hum', channel: payload, sampleRate, base, harmonics},
        [payload.buffer as ArrayBuffer]
    );
    return result.channel;
};

/**
 * 关掉 Worker。
 *
 * 离开频谱形态、或者编辑器整个关掉时调。挂着的活会以"已关闭"失败掉 —— 悄悄吞掉的话
 * 调用方的 await 会永远停在那里。再调任何一个函数会重新起一个 Worker。
 */
export const dispose = (): void => {
    failAll(new Error(t('频谱 Worker 已关闭')));
    if (worker) {
        worker.terminate();
        worker = null;
    }
};
