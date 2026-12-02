/**
 * 一帧有多少毫秒可用。
 *
 * 跑多少帧是运行时说了算：Scratch 的默认是 **30 帧**，一帧 33.3 ms；作品可以自己设成
 * 60 帧（16.7 ms），TurboWarp 来的作品还可能写着别的数。
 *
 * 这一条原先在诊断面板、舞台小仪表和诊断规则里各写死了一遍 `1000 / 60`，于是每个 30 帧
 * 的作品 —— 也就是绝大多数作品 —— 一打开就被判成「超预算」，那条红线画的是一个它根本
 * 不需要达到的标准。
 */

import {engine} from '@/vm/engine';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 运行时还没起来、问不出帧率时按 Scratch 的默认算。 */
const FALLBACK_FPS = 30;

/**
 * 当前一帧的预算。
 * @return 毫秒，等于 1000 / 帧率。
 */
export const frameBudgetMs = (): number => {
    const rt = (engine.vm as Any)?.runtime;
    const fps = rt?.frameLoop?.framerate;
    if (typeof fps === 'number' && fps > 0) {
        return 1000 / fps;
    }
    // 退一步：帧率变了它也跟着变，只是老一点的运行时上没有 frameLoop。
    const step = rt?.currentStepTime;
    return typeof step === 'number' && step > 0 ? step : 1000 / FALLBACK_FPS;
};

/**
 * 当前帧率，给要把「30 帧」写出来的地方用。
 * @return 每秒多少帧。
 */
export const frameRate = (): number => Math.round(1000 / frameBudgetMs());
