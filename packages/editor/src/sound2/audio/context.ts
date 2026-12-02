/*
 * 整个 sound2 的实时音频出口。
 *
 * AudioContext 复用 VM 的 `audioEngine.audioContext`，跟
 * `src/sound/lib/shared-audio-context.js` 是一个路子。这不只是少写几行：
 * 工程自己的声音就走那个 context，用同一个，编辑器里的试听才会跟着工程一起
 * 被暂停、被恢复，采样率也天然一致，不会出现"编辑器里 48k、存回去 44.1k"
 * 这种要重采样才发现的事。VM 还没起来（或者单跑一个 demo 页）才自己建一个。
 *
 * `master()` 是所有轨道汇总的那个 GainNode，实时发声一律挂它下面 —— 有一个
 * 统一出口，"总音量""一键静音""总线效果"才有地方落。
 *
 * **离线渲染不走这里。** `render.ts` 在 OfflineAudioContext 上另建一套，所以
 * `graph.ts` / `effects.ts` 里的节点一律从 `destination.context` 建，谁都不要
 * 在那两个文件里 import 这里的 `ctx()` —— 跨 context 的节点连不起来，而且报错
 * 信息完全看不出是这个原因。
 */

import {engine} from '@/vm/engine';
import {createMasterChain} from './master';
import type {MasterChain} from './master';

/** VM 没给我们 context 时自己建的那个。建了就一直用，不重复建。 */
let owned: AudioContext | null = null;

let chain: MasterChain | null = null;
/** 主链是在哪个 context 上建的 —— context 换了就得重建。 */
let chainOf: BaseAudioContext | null = null;

/**
 * VM 的 audioContext，拿不到返回 null。
 *
 * 包一层 try 是因为 `engine.vm` 是 any：工程加载的某些时刻 runtime 还没挂
 * audioEngine，读一串点号出去比返回 null 麻烦得多。
 */
const fromVm = (): AudioContext | null => {
    try {
        return engine.vm?.runtime?.audioEngine?.audioContext ?? null;
    } catch {
        return null;
    }
};

/**
 * 当前的 AudioContext。
 *
 * 每次都重新问一遍 VM，不缓存 —— 换工程时 audioEngine 可能被重建，缓存住的
 * 那个会变成一个还活着但接不到扬声器的 context。
 */
export const ctx = (): AudioContext => {
    const shared = fromVm();
    if (shared) {
        return shared;
    }
    if (!owned) {
        owned = new AudioContext();
    }
    return owned;
};

/**
 * 实时那条主输出链。已经接到 `destination`，调用方只管往 `input` 里接。
 *
 * context 变了会重建一个（旧的那个连着旧 context，留着也没用），并且**先把旧的
 * `dispose()` 掉** —— Web Audio 的节点只要还连着就永远不回收。
 */
export const masterChain = (): MasterChain => {
    const ac = ctx();
    if (!chain || chainOf !== ac) {
        chain?.dispose();
        chain = createMasterChain(ac.destination, {meter: true});
        chainOf = ac;
    }
    return chain;
};

/**
 * 所有轨道汇总的入口。实时发声一律挂它下面。
 *
 * 名字和签名都保持原样，是为了不动 `transport.ts` 里那七八处 `master()` ——
 * 它们要的一直都是"往哪儿接"，现在那个入口后面多了推子、电平表和防爆音而已。
 */
export const master = (): GainNode => masterChain().input;

/**
 * 解开浏览器的自动播放限制。
 *
 * 必须在**用户手势的调用栈里**调（点播放、按琴键），否则 resume 会一直挂着
 * 不 resolve。所以每个会发声的入口都先调一次它，而不是在模块初始化时调一次
 * 就算数 —— 页面刚打开时那次一定是失败的。
 */
export const resume = async (): Promise<void> => {
    const ac = ctx();
    if (ac.state === 'running') {
        return;
    }
    try {
        await ac.resume();
    } catch {
        /* 没有手势就是恢复不了，不是错误，下次点击还会再试。 */
    }
};
