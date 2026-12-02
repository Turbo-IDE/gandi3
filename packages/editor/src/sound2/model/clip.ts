/*
 * 波形文档的剪辑层。
 *
 * 这一层回答一个问题：**一个"声音"到底是什么**。旧编辑器的答案是"一段采样"，
 * 每按一次删除就整段重排一遍 AudioBuffer，撤销栈里一步一份完整拷贝（见
 * `src/sound/SoundEditor.tsx` 的 undoStack）。这里的答案是设计文档 D6 的答案：
 * 一个声音是**一串 Clip** —— 用哪一段采样、放在时间轴哪、什么增益淡入淡出。
 * 采样本身（`Clip.source`）从头到尾只有一份，谁都不改它。
 *
 * 于是"删掉中间两秒"不再是一次几兆的 memcpy，而是把一个 Clip 拆成两个、
 * 共用同一份 `source`、后面那个的 `at` 往前挪 —— 工作量与音频长度无关，撤销
 * 也一样。真正会生成新采样的只有一个操作（反转选区），因为"倒着放一段混音后
 * 的结果"没法用摆放表达。
 *
 * 本文件全是纯函数：拿旧的 SampleDoc 返回新的，绝不原地改。上层的撤销栈
 * （`model/doc.ts`）整个建立在这一点上。
 *
 * **不在这里的**：效果链和频谱操作的实际渲染 —— 那两样要 OfflineAudioContext
 * 和 Worker，是 `audio/render.ts` 与 `workers/` 的活。这里只管剪辑的算术；
 * `renderClipsSync` 摆平出来的是"进效果链之前"的波形，画波形正好要这个。
 *
 * 跟着"采样只有一份"这条一起的还有一件事：`renderClipsSync` 在文档还没被编辑
 * 过的时候**直接把那一份端出来，不复制**。所以它的返回值默认是只读的，理由和
 * 边界都写在那个函数的 JSDoc 里 —— 拿它来写之前先读那一段。
 */

import type {Clip, Db, Effect, Envelope, Frame, SampleDoc, SpectralOp, Unit} from './types';

/* ======================================================================
 * 0. 内部小工具
 * ==================================================================== */

/**
 * Clip 的 id。
 *
 * 加一段每次加载随机一次的前缀，是因为 id 会跟着复制粘贴跨文档跑（甚至跨
 * 会话存进 WAV 的私有 chunk 里），纯自增计数器会在两份文档相遇时撞车。
 */
const SESSION = Math.random().toString(36).slice(2, 8);
let seq = 0;
const nextClipId = (): string => `clip-${SESSION}-${(seq++).toString(36)}`;

/** 时间轴上按 at 排序。渲染不在乎顺序（叠加是可交换的），但检查器和调试在乎。 */
const sortClips = (clips: Clip[]): Clip[] =>
    [...clips].sort((a, b) => (a.at - b.at) || (a.length - b.length));

/** 一个 Clip 是否整个落在 [from, to) 里。只在已经按 from/to 切分过之后调用。 */
const inside = (clip: Clip, from: Frame, to: Frame): boolean =>
    clip.at >= from && clip.at + clipLength(clip) <= to;

/**
 * 折线的一段重新归一化成 0~1。
 *
 * 切分 Clip 时非做不可：包络的 t 是"这个 Clip 的百分之几"，Clip 一分为二，
 * 两半各自的 t 就都变了。两端补上插值出来的端点，保证切之前切之后逐样本
 * 听起来一样。
 */
const sliceEnvelope = (gain: number | Envelope, t0: Unit, t1: Unit): number | Envelope => {
    if (typeof gain === 'number') {
        return gain;
    }
    const points = gain.points;
    // 空折线的约定就是"没有包络"，切完还是没有包络。
    if (!points.length) {
        return gain;
    }
    const span = t1 - t0;
    if (span <= 0) {
        return envelopeAt(gain, t0);
    }
    const out: {t: Unit; v: number}[] = [{t: 0, v: envelopeAt(gain, t0)}];
    for (const p of points) {
        if (p.t > t0 && p.t < t1) {
            out.push({t: (p.t - t0) / span, v: p.v});
        }
    }
    out.push({t: 1, v: envelopeAt(gain, t1)});
    return {points: out};
};

/**
 * 把一个 Clip 从它开头往后第 k 个采样处切成两半。
 *
 * **两半共用同一份 `source`** —— 这是整个非破坏设计的重点，切分不复制采样。
 * 左半留原来的 id（选区、检查器指向的还是它），右半发新 id。
 *
 * 注意 `reverse` 为真时时间轴是倒着映射到 source 的，所以时间轴上靠前的那半
 * 对应 source 里靠后的那段，offset 要反过来算。
 *
 * 一个已知的近似：淡入淡出只能表达"从 Clip 头开始"和"到 Clip 尾结束"，切点
 * 落在淡入淡出区间**内部**时表达不出"半条淡入"，这里把它裁短到那一半的长度。
 * 实践中切点都落在静音处或零交叉点上，不在淡变中间。要精确就先把淡变画成包络。
 */
const splitClip = (clip: Clip, k: Frame): [Clip, Clip] => {
    const len = clipLength(clip);
    const rate = clip.sampleRate > 0 ? clip.sampleRate : 1;
    // 分母必须和 mixClip 里那个 t 的分母一模一样（len-1，末样本正好落在 t=1），
    // 差一个的话切完之后包络整体挪半个采样，切一百刀就听得出来了。
    const denom = len > 1 ? len - 1 : 1;
    const left: Clip = {
        ...clip,
        offset: clip.reverse ? clip.offset + (len - k) : clip.offset,
        length: k,
        // 左半覆盖第 0..k-1 个采样，右半从第 k 个起。
        gain: sliceEnvelope(clip.gain, 0, (k - 1) / denom),
        fadeIn: Math.min(clip.fadeIn, k / rate),
        fadeOut: 0
    };
    const right: Clip = {
        ...clip,
        id: nextClipId(),
        offset: clip.reverse ? clip.offset : clip.offset + k,
        length: len - k,
        at: clip.at + k,
        gain: sliceEnvelope(clip.gain, k / denom, 1),
        fadeIn: 0,
        fadeOut: Math.min(clip.fadeOut, (len - k) / rate)
    };
    return [left, right];
};

/**
 * 在时间轴某一点把跨过它的 Clip 都切开。
 *
 * 所有区间操作的地基：先在 from 和 to 各切一刀，之后每个 Clip 要么整个在选区
 * 里、要么整个在外面，操作就退化成一次 filter 加一次 map。
 */
const splitAll = (clips: Clip[], frame: Frame): Clip[] => {
    const out: Clip[] = [];
    for (const clip of clips) {
        const k = frame - clip.at;
        if (k > 0 && k < clipLength(clip)) {
            const [a, b] = splitClip(clip, k);
            out.push(a, b);
        } else {
            out.push(clip);
        }
    }
    return out;
};

/** 在 from 和 to 两处都切开。 */
const splitRange = (clips: Clip[], from: Frame, to: Frame): Clip[] =>
    splitAll(splitAll(clips, from), to);

/* ======================================================================
 * 1. 造 Clip 与量长度
 * ==================================================================== */

/**
 * 从一组声道数据造一个 Clip，摆在时间轴 0 处。
 *
 * **不拷贝**：`source` 直接引用传进来的数组。约定是拿到之后谁都不许再改它们，
 * 整个模块的共享语义靠这条约定成立。
 *
 * @param channels 每声道一条，长度必须一致（只看第 0 条定长度）。
 * @param sampleRate 采样率，只是记账，不做重采样。
 */
export const clipFromChannels = (channels: Float32Array[], sampleRate: number): Clip => ({
    id: nextClipId(),
    source: channels,
    sampleRate,
    offset: 0,
    length: channels[0]?.length ?? 0,
    at: 0,
    gain: 1,
    fadeIn: 0,
    fadeOut: 0,
    reverse: false,
    pitch: 0
});

/**
 * 从 AudioBuffer 造一个 Clip。
 *
 * 用的是 `getChannelData` 返回的那份内存本身，不是拷贝 —— 一秒的立体声就省
 * 下 350 KB，一次导入省的是整份。代价是**这个 AudioBuffer 从此不能再被写**，
 * VM 那边的行为正好符合（换声音是换一个新的 AudioBuffer，不是改旧的）。
 */
export const clipFromBuffer = (buffer: AudioBuffer): Clip => {
    const channels: Float32Array[] = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) {
        channels.push(buffer.getChannelData(c));
    }
    return clipFromChannels(channels, buffer.sampleRate);
};

/** 一个 Clip 在时间轴上占多少采样。负长度当 0，省得到处防。 */
export const clipLength = (clip: Clip): Frame => Math.max(0, Math.round(clip.length));

/**
 * 整个文档有多长。
 *
 * 是所有 Clip 末端的最大值，不是它们长度之和 —— Clip 可以重叠，也可以中间留空。
 */
export const docLength = (doc: SampleDoc): Frame => {
    let end = 0;
    for (const clip of doc.clips) {
        end = Math.max(end, clip.at + clipLength(clip));
    }
    return Math.max(0, Math.round(end));
};

/**
 * 把一对端点收拾成 [起, 止] 的整数采样区间，并夹进文档范围内。
 *
 * 导出是因为 UI 的选区和这里的编辑函数必须用同一套夹取规则，两处各写一遍
 * 迟早会在边界上差一个采样。
 *
 * （这个东西一度叫 `normalizeRange`，改叫 `clampRange` 是为了把
 * "normalize" 让给音频意义上的标准化 —— 见本文件的 `normalizeRange`。）
 */
export const clampRange = (doc: SampleDoc, from: Frame, to: Frame): [Frame, Frame] => {
    const len = docLength(doc);
    const a = Math.min(Math.round(from), Math.round(to));
    const b = Math.max(Math.round(from), Math.round(to));
    return [
        Math.max(0, Math.min(a, len)),
        Math.max(0, Math.min(b, len))
    ];
};

/* ======================================================================
 * 2. 包络
 * ==================================================================== */

/**
 * 折线求值。
 *
 * @param gain 恒定增益，或一条折线。
 * @param t 0~1，"这个 Clip 的百分之几"。
 * @returns 增益倍数（不是 dB）。points 为空时是 1；t 落在首尾之外时取端点值
 *          （端点外推，不是外插 —— 折线两头是水平的）。
 */
export const envelopeAt = (gain: number | Envelope, t: Unit): number => {
    if (typeof gain === 'number') {
        return gain;
    }
    const points = gain.points;
    if (!points.length) {
        return 1;
    }
    const first = points[0];
    if (t <= first.t) {
        return first.v;
    }
    const last = points[points.length - 1];
    if (t >= last.t) {
        return last.v;
    }
    for (let i = 1; i < points.length; i++) {
        const b = points[i];
        if (t <= b.t) {
            const a = points[i - 1];
            const span = b.t - a.t;
            return span <= 0 ? b.v : a.v + (((b.v - a.v) * (t - a.t)) / span);
        }
    }
    return last.v;
};

/* ======================================================================
 * 3. 摆平（渲染）
 * ==================================================================== */

/**
 * 把一个 Clip 叠加进输出缓冲。
 *
 * 逐样本走一遍，顺手算增益：包络用一个随 t 单调前进的游标扫，不是每个采样都
 * 二分一次折线 —— 折线才十来个点，扫描是 O(n)，二分反而是 O(n log m) 还带
 * 分支预测失败。
 */
const mixClip = (clip: Clip, out: Float32Array[], from: Frame, to: Frame): void => {
    const len = clipLength(clip);
    if (len <= 0 || !clip.source.length) {
        return;
    }
    const start = Math.max(from, clip.at);
    const end = Math.min(to, clip.at + len);
    if (end <= start) {
        return;
    }
    const rate = clip.sampleRate > 0 ? clip.sampleRate : 44100;
    const fadeIn = Math.min(len, Math.max(0, Math.round(clip.fadeIn * rate)));
    const fadeOut = Math.min(len, Math.max(0, Math.round(clip.fadeOut * rate)));
    // 恒定增益走一条不查表的路；只有真的挂了折线才付游标的账。
    const points = typeof clip.gain === 'number' || !clip.gain.points.length
        ? null
        : clip.gain.points;
    const constant = typeof clip.gain === 'number' ? clip.gain : 1;
    const denom = len > 1 ? len - 1 : 1;

    for (let ch = 0; ch < out.length; ch++) {
        // 单声道剪贴板贴进立体声：两个声道都放同一条。
        const src = clip.source[Math.min(ch, clip.source.length - 1)];
        if (!src) {
            continue;
        }
        const dst = out[ch];
        let seg = 0;
        for (let i = start - clip.at; i < end - clip.at; i++) {
            const at = clip.reverse ? clip.offset + len - 1 - i : clip.offset + i;
            if (at < 0 || at >= src.length) {
                continue;
            }
            let g = constant;
            if (points) {
                const t = i / denom;
                while (seg + 1 < points.length && points[seg + 1].t < t) {
                    seg++;
                }
                const a = points[seg];
                const b = points[seg + 1];
                if (!b || t <= a.t) {
                    g = a.v;
                } else {
                    const span = b.t - a.t;
                    g = span <= 0 ? b.v : a.v + (((b.v - a.v) * (t - a.t)) / span);
                }
            }
            if (fadeIn > 0 && i < fadeIn) {
                g *= i / fadeIn;
            }
            if (fadeOut > 0 && i >= len - fadeOut) {
                g *= (len - i) / fadeOut;
            }
            dst[clip.at + i - from] += src[at] * g;
        }
    }
};

/**
 * 摆平文档的一段。
 *
 * 内部用；反转选区要它，`renderClipsSync` 是它的全长特例。
 */
const renderRange = (doc: SampleDoc, from: Frame, to: Frame): Float32Array[] => {
    const length = Math.max(0, to - from);
    const count = Math.max(1, Math.round(doc.channels) || 1);
    const out: Float32Array[] = [];
    for (let c = 0; c < count; c++) {
        out.push(new Float32Array(length));
    }
    for (const clip of doc.clips) {
        mixClip(clip, out, from, to);
    }
    return out;
};

/** `renderClipsSync` 的选项。 */
export interface RenderSyncOptions {
    /**
     * 放弃直通、强制要一份新分配的可写缓冲。
     *
     * **只有真的要原地改返回值的调用方才给这个。** 画波形、建峰值缓存、送进
     * 频谱 Worker 这些纯读用途一律不要给 —— 给了就是白白付一次几十兆的分配。
     */
    copy?: boolean;
}

/**
 * 直通时端出去的那条外层数组，按 `Clip.source` 记住。
 *
 * 为的是**引用稳定**：下游全都是 `useMemo(..., [channels])`，其中
 * `render/peaks.ts` 的 `buildPeaks` 一次要扫一遍全部采样（1000 万采样约 30 ms）。
 * 每次都新建外层数组的话，"加一个效果"这种根本没碰采样的编辑也会换一个新 doc
 * 对象、连带换一条新数组，峰值缓存就白重建一次。用 WeakMap 而不是挂在 Clip 上，
 * 是因为 Clip 是别人的冻结类型，而且 Clip 被丢弃时这条缓存要跟着一起走。
 */
const sharedOuter = new WeakMap<Float32Array[], Float32Array[]>();

/**
 * 判断这份文档是不是"原封不动的那份采样"，是就把 `source` 端出来。
 *
 * 刚从 VM 打开一个声音、还一刀没剪的时候，文档就是 `sampleDocFromBuffer` 造的
 * 那一个 Clip：摆在 0、offset 0、增益恒 1、无淡变、无反转。这种文档摆平出来
 * 逐样本就等于 `clip.source`，`renderRange` 那趟"分配 + 逐样本加"纯粹是把一份
 * 数据从左手倒到右手 —— 204 秒的立体声是两条 900 万长的 Float32Array，72 MB
 * 的分配加 1800 万次乘加，而且每次文档对象一换就重来一遍。
 *
 * 判据必须和 `mixClip` 逐条对上，差一条就是静默的音频错误：
 *
 * - **声道数**要正好等于 `doc.channels`。少一条时 `mixClip` 会把单声道复制到
 *   两条输出上（单声道剪贴板贴进立体声那条路），那不是直通。
 * - **每条声道**都要和 `clip.length` 等长。短一条的话 `renderRange` 会在尾部
 *   补零，直通就不等价了；顺带这也保证了 `length` 是整数，
 *   `docLength` 的那次 round 不会改变长度。
 * - `gain` 只认**数字 1**。空折线其实也等价（`mixClip` 对空 points 用常数 1），
 *   但这个判据在正确性上是要命的，宁可少认一种也不要多一条要跟着 `mixClip`
 *   一起维护的分支。
 *
 * `Clip.pitch` 不用管：`renderClipsSync` 本来就不做变调（相位声码器是离线的活）。
 *
 * @returns 直通得了就返回一条**外层数组**（不是 `clip.source` 本身），里面是
 *          共享的声道；直通不了返回 null。
 */
const passthroughChannels = (doc: SampleDoc): Float32Array[] | null => {
    if (doc.clips.length !== 1) {
        return null;
    }
    const clip = doc.clips[0];
    if (
        clip.at !== 0 || clip.offset !== 0 || clip.reverse ||
        clip.fadeIn !== 0 || clip.fadeOut !== 0 ||
        typeof clip.gain !== 'number' || clip.gain !== 1
    ) {
        return null;
    }
    if (clip.source.length !== Math.max(1, Math.round(doc.channels) || 1)) {
        return null;
    }
    for (const channel of clip.source) {
        if (!channel || channel.length !== clip.length) {
            return null;
        }
    }
    // 端出去的是 `clip.source` 的一份**浅拷贝**，不是它本身 —— 共享它的话调用方
    // 一句 `channels[0] = x` 或者 `channels.reverse()` 就把 Clip 自己的声道表
    // 改了。要省的是里面那两块 36 MB，不是这两个指针。
    // 但这份浅拷贝按 source 记着复用（见 sharedOuter），不然引用就不稳了。
    const cached = sharedOuter.get(clip.source);
    // 逐条比一遍再用（O(声道数)）：这样这条缓存在语义上和 `[...clip.source]`
    // 完全等价，万一哪天真有人原地改了 source 也不会读到过期的表。
    if (cached && cached.length === clip.source.length &&
        cached.every((channel, c) => channel === clip.source[c])) {
        return cached;
    }
    const fresh = [...clip.source];
    sharedOuter.set(clip.source, fresh);
    return fresh;
};

/**
 * 把剪辑链摆平成每声道一条采样。
 *
 * 应用增益（含包络）、淡入淡出、反转，**重叠处相加**（Clip 可以重叠，混音
 * 粘贴就是这么来的）。不做削波，因为叠加出来超过 ±1 是真实情况，要不要限幅
 * 是输出端的决定。
 *
 * **不含效果链，也不含频谱操作** —— 那两样要 OfflineAudioContext 和 Worker。
 * 画波形要的正是"效果之前"的样子，所以这个同步版本就够用。
 *
 * `Clip.pitch`（变调不变速）也不在这里：相位声码器是离线的活，见 audio/render.ts。
 *
 * ## ⚠️ 返回的采样默认是**共享的，绝对不许写**
 *
 * 文档只有一个 Clip、又摆在 0 上、增益恒 1、没有淡变没有反转的时候（也就是刚
 * 打开一个声音还没动过的样子，而这是编辑器里绝大多数时间的样子），这里**直接
 * 把 `clip.source` 那几条端出来**，一个采样都不复制。
 *
 * **往返回的数组里写一个数，就是在改 `Clip.source`。** 而 `Clip.source` 是
 * `clipFromBuffer` 从 `AudioBuffer.getChannelData` 拿的那块内存本身，也就是
 * VM 里那个声音的原始采样，还被撤销栈里每一份历史文档、以及所有由它切分出来
 * 的 Clip 共享着。改一下的后果是**用户的原始音频当场损坏，撤销也救不回来**，
 * 而且没有任何报错 —— 只是波形突然变了样。
 *
 * 值得冒这个险，是因为另一头的代价是实打实的：204 秒的立体声（每声道约 900 万
 * 采样）每摆平一次要新分配两条 Float32Array 共 72 MB、再逐样本混音 1800 万次，
 * 而 React 侧是 `useMemo(..., [doc])`，文档对象一换就重来 —— 编辑器因此卡到
 * 没法用。这条路上跑的是"没做任何编辑"的情形，那 72 MB 从头到尾只是一次
 * memcpy 的花哨写法。
 *
 * 这条约定并不是这里新发明的：`clipFromBuffer`、`clipFromChannels`、
 * `render/peaks.ts` 的 `buildPeaks` 全都是"引用不拷贝、谁都不许改"，本文件
 * 开头那句"采样本身从头到尾只有一份，谁都不改它"说的就是这件事。
 *
 * 真要改，`renderClipsSync(doc, {copy: true})`，那就一定是新分配的。
 *
 * @param doc 要摆平的波形文档。
 * @param options 见 `RenderSyncOptions`；不给就是可能共享的那条路。
 * @returns 长度都是 `docLength(doc)` 的 `doc.channels` 条数组。**默认只读**，
 *          要写就传 `{copy: true}`。
 */
export const renderClipsSync = (
    doc: SampleDoc, options?: RenderSyncOptions
): Float32Array[] => {
    if (!options?.copy) {
        const shared = passthroughChannels(doc);
        if (shared) {
            return shared;
        }
    }
    return renderRange(doc, 0, docLength(doc));
};

/**
 * 显式"展平"剪辑链：把当前所有 Clip 烤成一个 Clip（设计文档 D6）。
 *
 * 这是**唯一**会成倍分配采样内存的剪辑操作，所以只在用户明确按下[应用]、或者
 * 剪辑链长到该收一收的时候调。
 *
 * `spectral` 和 `effects` 原样留着 —— 它们作用在"摆平之后的结果"上，而展平前
 * 后摆平出来的波形逐样本一致，所以留着才是语义不变的做法。要把它们也烤进去
 * 得先离线渲染，那条路走 `doc.ts` 的 `bakeCommand`。
 */
export const flattenDoc = (doc: SampleDoc): SampleDoc => {
    const length = docLength(doc);
    const baked = renderRange(doc, 0, length);
    return {...doc, clips: [clipFromChannels(baked, doc.sampleRate)]};
};

/* ======================================================================
 * 4. 编辑操作
 *
 * 全部是纯函数：拿旧 doc 返回新 doc。除了 reverseRange，没有一个会分配
 * 采样内存 —— 它们只是在切分和重排 Clip 描述符。
 * ==================================================================== */

/**
 * 取出一段成为新文档 —— 复制/剪切时的"剪贴板内容"。
 *
 * 取出来的 Clip 与原文档**共用同一份 `source`**，所以复制一段十分钟的音频
 * 和复制一秒的一样快、一样不占内存。
 *
 * `spectral` 和 `effects` 故意清空：频谱操作的坐标是"整篇文档的第几个 STFT
 * 帧"，切出来一段之后那些帧号指向的就是别的地方了；效果链是整篇的属性，
 * 跟着一段采样跑到别的文档里去没有意义。
 */
export const sliceDoc = (doc: SampleDoc, from: Frame, to: Frame): SampleDoc => {
    const [a, b] = clampRange(doc, from, to);
    const clips = splitRange(doc.clips, a, b)
        .filter(clip => clipLength(clip) > 0 && inside(clip, a, b))
        .map(clip => ({...clip, id: nextClipId(), at: clip.at - a}));
    return {
        kind: 'sample',
        clips: sortClips(clips),
        spectral: [],
        effects: [],
        sampleRate: doc.sampleRate,
        channels: doc.channels
    };
};

/**
 * 删掉一段，后面的往前挪。
 *
 * 跨过选区边界的 Clip 被切成两半，两半共用原来那份 `source`，各自记不同的
 * offset/length —— 一次编辑的开销与音频长度无关，这是整套设计的性能理由。
 */
export const cutDoc = (doc: SampleDoc, from: Frame, to: Frame): SampleDoc => {
    const [a, b] = clampRange(doc, from, to);
    const span = b - a;
    if (span <= 0) {
        return doc;
    }
    const clips = splitRange(doc.clips, a, b)
        .filter(clip => clipLength(clip) > 0 && !inside(clip, a, b))
        .map(clip => (clip.at >= b ? {...clip, at: clip.at - span} : clip));
    return {...doc, clips: sortClips(clips)};
};

/**
 * 在某处插入一段，后面的往后挪（普通粘贴）。
 *
 * `piece` 的 Clip 会拿到新 id 但继续共用它原来的 `source`，所以同一份剪贴板
 * 连贴十次也只有一份采样。
 *
 * @param at 落点，夹在 [0, 文档长度] 内。
 */
export const insertDoc = (doc: SampleDoc, piece: SampleDoc, at: Frame): SampleDoc => {
    const where = Math.max(0, Math.min(Math.round(at), docLength(doc)));
    const span = docLength(piece);
    if (span <= 0) {
        return doc;
    }
    const kept = splitAll(doc.clips, where)
        .map(clip => (clip.at >= where ? {...clip, at: clip.at + span} : clip));
    const added = piece.clips.map(clip => ({...clip, id: nextClipId(), at: clip.at + where}));
    return {...doc, clips: sortClips([...kept, ...added])};
};

/**
 * 叠加粘贴：贴上去和原来的混在一起，不挪动任何已有内容（`Shift+粘贴`）。
 *
 * 靠的就是 Clip 可以重叠、`renderClipsSync` 在重叠处相加，所以这个操作连切分
 * 都不用做，只是往数组里多塞几个描述符。
 *
 * @param at 落点，可以超过文档末尾（中间留一段空白）。
 */
export const pasteMix = (doc: SampleDoc, piece: SampleDoc, at: Frame): SampleDoc => {
    const where = Math.max(0, Math.round(at));
    if (!piece.clips.length) {
        return doc;
    }
    const added = piece.clips.map(clip => ({...clip, id: nextClipId(), at: clip.at + where}));
    return {...doc, clips: sortClips([...doc.clips, ...added])};
};

/** 只保留一段，其余全丢（裁剪到选区）。频谱操作和效果链保留，见文件末尾的坑。 */
export const trimDoc = (doc: SampleDoc, from: Frame, to: Frame): SampleDoc => {
    const [a, b] = clampRange(doc, from, to);
    if (b <= a) {
        return doc;
    }
    const clips = splitRange(doc.clips, a, b)
        .filter(clip => clipLength(clip) > 0 && inside(clip, a, b))
        .map(clip => ({...clip, at: clip.at - a}));
    return {...doc, clips: sortClips(clips)};
};

/**
 * 对落在区间里的每一段做同一件事，区间外的原样留着。
 *
 * 先在两端切一刀，于是"盖住某个 Clip 中间一段"这种情况自动消失 —— 传进来的
 * `fn` 永远只会拿到整个落在区间里的 Clip。区间级的增益类操作都走这条。
 */
const mapRange = (
    doc: SampleDoc, from: Frame, to: Frame,
    fn: (clip: Clip, a: Frame, b: Frame) => Clip
): SampleDoc => {
    const [a, b] = clampRange(doc, from, to);
    if (b <= a) {
        return doc;
    }
    const clips = splitRange(doc.clips, a, b)
        .map(clip => (inside(clip, a, b) ? fn(clip, a, b) : clip));
    return {...doc, clips: sortClips(clips)};
};

/**
 * 选区静音，不改长度。
 *
 * 做法是把落在选区里的那几段的 `gain` 设成 0，而不是把它们删掉：删掉的话
 * 选区正好压着文档末尾时长度就缩了，那就不是静音是删除了。设成 0 还有两个
 * 好处 —— 不分配任何内存，而且"这一段被静音了"在数据里看得见。
 */
export const silenceDoc = (doc: SampleDoc, from: Frame, to: Frame): SampleDoc =>
    mapRange(doc, from, to, clip => ({...clip, gain: 0, fadeIn: 0, fadeOut: 0}));

/**
 * 按**文档区间**做淡入或淡出。
 *
 * 设计文档 §5.2：淡入淡出按钮就是"在选区两端加两个包络点"的快捷方式，和包络
 * 工具是同一个东西的两个入口。所以这里**不动采样**，只改增益折线。
 *
 * 难点在坐标系不同：选区是文档坐标，而包络的 t 是"这个 Clip 的百分之几"，选区
 * 又可能跨好几个 Clip、中间还可能有空档。`mapRange` 先把边界切开，剩下的就是
 * 把斜坡在文档坐标上求值、再按每个 Clip 自己的 t 记下来 —— 于是跨 Clip 的一条
 * 淡入是连续的，不是每段各淡一次。
 *
 * 斜坡是**乘**在原有增益上的，不是覆盖：淡入的终点回到这个 Clip 原本的音量，
 * 而不是一律拉到 1。
 *
 * @param dir `'in'` = 区间起点 0、终点原音量；`'out'` 反过来。
 *
 * 一个已知的近似：Clip 上**本来就挂着折线**时，折线乘斜坡是二次曲线，这里在
 * 两者的断点上采样、段间仍按直线连 —— 常见情形（恒定增益）是精确的。
 */
export const fadeRange = (
    doc: SampleDoc, from: Frame, to: Frame, dir: 'in' | 'out'
): SampleDoc =>
    mapRange(doc, from, to, (clip, a, b) => {
        const len = clipLength(clip);
        const denom = len > 1 ? len - 1 : 1;
        const span = b - a;
        const rampAt = (t: Unit): number => {
            const k = Math.max(0, Math.min(1, (clip.at + (t * denom) - a) / span));
            return dir === 'in' ? k : 1 - k;
        };
        // 断点取"两端 + 原折线自己的点"，原折线的形状才不会被抹平。
        const ts = new Set<number>([0, 1]);
        if (typeof clip.gain !== 'number') {
            for (const p of clip.gain.points) {
                if (p.t > 0 && p.t < 1) {
                    ts.add(p.t);
                }
            }
        }
        const points = [...ts]
            .sort((x, y) => x - y)
            .map(t => ({t, v: envelopeAt(clip.gain, t) * rampAt(t)}));
        return {...clip, gain: {points}};
    });

/**
 * 标准化：把区间里的峰值推到 `targetDb`。
 *
 * 默认 -1 dBFS 而不是 0 —— 留一点余量，不然编码成 16 位 WAV 或者过一遍效果链
 * 之后削顶就在耳朵里了。
 *
 * 只改增益、**不重写采样**：把区间内每一段的增益（常数或折线）整体乘一个系数。
 * 这一步是精确的 —— 缩放一条分段直线还是分段直线，而且 `mixClip` 里增益是线性
 * 地乘在样本上的，所以峰值正好按系数走，包括几段重叠相加的地方。
 *
 * 唯一的代价是必须**先摆平一遍区间**才知道峰值多少（重叠、包络、淡变都会影响
 * 峰值，光看 source 是不够的），所以这个操作的耗时与选区长度成正比。
 *
 * 区间里全是静音（峰值 0）时原样返回，不产生 Infinity。
 */
export const normalizeRange = (
    doc: SampleDoc, from: Frame, to: Frame, targetDb: Db = -1
): SampleDoc => {
    const [a, b] = clampRange(doc, from, to);
    if (b <= a) {
        return doc;
    }
    let peak = 0;
    for (const channel of renderRange(doc, a, b)) {
        for (let i = 0; i < channel.length; i++) {
            const v = Math.abs(channel[i]);
            if (v > peak) {
                peak = v;
            }
        }
    }
    if (!(peak > 0) || !Number.isFinite(peak)) {
        return doc;
    }
    const factor = (10 ** (targetDb / 20)) / peak;
    // 已经在目标上：返回同一个对象，撤销栈就不会多出一格什么都没干的操作。
    // 不能写 `=== 1` —— 峰值是从 Float32 的渲染结果里量出来的，连按两次标准化
    // 第二次算出来的是 1.00000003 那种数。1e-4 换算过来不到 0.001 dB，既听不见
    // 也远在 Float32 的精度噪声之上。
    if (!Number.isFinite(factor) || Math.abs(factor - 1) < 1e-4) {
        return doc;
    }
    return mapRange(doc, a, b, clip => ({
        ...clip,
        gain: typeof clip.gain === 'number'
            ? clip.gain * factor
            : {points: clip.gain.points.map(p => ({t: p.t, v: p.v * factor}))}
    }));
};

/**
 * 反转一段。
 *
 * **这是唯一会生成新采样的编辑**：一段可能重叠、可能带包络的混音倒过来放，
 * 没法用"哪一段采样摆在哪"表达出来，只能先摆平再倒。
 *
 * 但有一条很常见的快路径：选区正好等于某一个 Clip、而且那个 Clip 是恒定增益
 * 又没有淡变时，反转它等价于翻一下 `reverse` 标志 —— 零分配。整段反转（选全部
 * 然后反转，也就是老编辑器的"反转"效果）走的就是这条。
 */
export const reverseRange = (doc: SampleDoc, from: Frame, to: Frame): SampleDoc => {
    const [a, b] = clampRange(doc, from, to);
    if (b - a <= 1) {
        return doc;
    }
    const touching = doc.clips.filter(
        clip => clipLength(clip) > 0 && clip.at < b && clip.at + clipLength(clip) > a
    );
    if (touching.length === 1) {
        const only = touching[0];
        const exact = only.at === a && only.at + clipLength(only) === b;
        // 有包络或淡变时翻标志不等价：那些是按时间轴定位的，不该跟着音频一起倒。
        const plain = typeof only.gain === 'number' && only.fadeIn === 0 && only.fadeOut === 0;
        if (exact && plain) {
            const clips = doc.clips.map(
                clip => (clip.id === only.id ? {...clip, reverse: !clip.reverse} : clip)
            );
            return {...doc, clips};
        }
    }
    const baked = renderRange(doc, a, b);
    for (const channel of baked) {
        channel.reverse();
    }
    const rest = splitRange(doc.clips, a, b)
        .filter(clip => clipLength(clip) > 0 && !inside(clip, a, b));
    const made: Clip = {...clipFromChannels(baked, doc.sampleRate), at: a, length: b - a};
    return {...doc, clips: sortClips([...rest, made])};
};

/** 改某个 Clip 的属性；找不到那个 id 就原样返回（连对象都不新建）。 */
const mapClip = (doc: SampleDoc, clipId: string, fn: (clip: Clip) => Clip): SampleDoc => {
    let hit = false;
    const clips = doc.clips.map(clip => {
        if (clip.id !== clipId) {
            return clip;
        }
        hit = true;
        return fn(clip);
    });
    return hit ? {...doc, clips} : doc;
};

/**
 * 设淡入淡出，单位是**秒**（跟 `Clip` 的字段一致，不是采样）。
 *
 * 设计文档 §5.2：淡入淡出按钮和增益包络是同一件事的两个入口，这个是简单入口。
 */
export const setFade = (
    doc: SampleDoc, clipId: string, fadeIn: number, fadeOut: number
): SampleDoc =>
    mapClip(doc, clipId, clip => ({
        ...clip,
        fadeIn: Math.max(0, fadeIn),
        fadeOut: Math.max(0, fadeOut)
    }));

/** 给某个 Clip 挂一条增益折线，覆盖它原来的恒定增益。 */
export const setEnvelope = (doc: SampleDoc, clipId: string, env: Envelope): SampleDoc =>
    mapClip(doc, clipId, clip => ({
        ...clip,
        // 点必须按 t 升序，渲染时的游标是单调前进的，乱序会读到错的段。
        gain: {points: [...env.points].sort((x, y) => x.t - y.t)}
    }));

/** 把某个 Clip 的增益设成一个常数（丢掉它原来的折线，如果有）。 */
export const setClipGain = (doc: SampleDoc, clipId: string, gain: number): SampleDoc =>
    mapClip(doc, clipId, clip => ({...clip, gain}));

/* ======================================================================
 * 5. 频谱操作表与效果链
 *
 * 这两样这里只管增删，不管执行 —— 执行分别在 workers/ 和 audio/effects.ts。
 * ==================================================================== */

/** 往操作表末尾加一条频谱操作。顺序有意义：后加的作用在前面的结果上。 */
export const addSpectralOp = (doc: SampleDoc, op: SpectralOp): SampleDoc =>
    ({...doc, spectral: [...doc.spectral, op]});

/** 按 id 拿掉一条频谱操作。这就是频谱编辑"非破坏"的全部含义：删一条就没了。 */
export const removeSpectralOp = (doc: SampleDoc, id: string): SampleDoc => {
    const spectral = doc.spectral.filter(op => op.id !== id);
    return spectral.length === doc.spectral.length ? doc : {...doc, spectral};
};

/** 整条效果链换成新的一条（增删改排序都走这个，效果面板本来就是整条重排）。 */
export const setEffects = (doc: SampleDoc, effects: Effect[]): SampleDoc =>
    ({...doc, effects: [...effects]});

/*
 * 一个已知的坑，留给整合的人：
 *
 * `SpectralOp.region` 的坐标是 STFT 的**帧号**，也就是"从文档开头数第几帧"。
 * 改变长度的编辑（cut / insert / trim）之后，那些帧号指向的位置就变了。这里
 * 的选择是**原样保留**而不是悄悄删掉用户的频谱操作 —— 但 UI 应该在文档已有
 * 频谱操作、用户又要做长度编辑时提示一句"先应用频谱修改？"。
 * 要根治得让 region 也支持按采样定位，那要动 types.ts，不是我能改的。
 */

/* ======================================================================
 * 把一段换成别的采样
 * ==================================================================== */

/**
 * 用 `channels` 换掉 [from, to) 这一段，**允许长度不一样**。
 *
 * 这是所有"把选区烤出来、算一遍、放回去"的编辑的公共底座：回声、混响、变速、
 * 机器人…… 它们的差别只在中间那一步算什么。
 *
 * 长度变了时后面的剪辑整体挪 `Δ` —— 不挪的话，一段被拉长的选区会盖住它后面
 * 的内容，而"变慢之后后半段消失了"是没人能自己想明白的一种坏法。
 *
 * @param doc 原文档，不改
 * @param from 选区起点（采样）
 * @param to 选区终点（采样）
 * @param channels 换上去的采样，每声道一条；长度可以和 `to - from` 不同
 */
export const replaceRange = (
    doc: SampleDoc, from: Frame, to: Frame, channels: Float32Array[]
): SampleDoc => {
    const [a, b] = clampRange(doc, from, to);
    const made = Math.max(0, channels[0]?.length ?? 0);
    if (b - a <= 0 && made <= 0) {
        return doc;
    }
    const delta = made - (b - a);
    const rest = splitRange(doc.clips, a, b)
        .filter(clip => clipLength(clip) > 0 && !inside(clip, a, b))
        // 后面的整体让位。`at` 是绝对位置，所以只挪它，长度不动。
        .map(clip => (clip.at >= b ? {...clip, at: clip.at + delta} : clip));
    if (made <= 0) {
        return {...doc, clips: sortClips(rest)};
    }
    const piece: Clip = {...clipFromChannels(channels, doc.sampleRate), at: a, length: made};
    return {...doc, clips: sortClips([...rest, piece])};
};

/**
 * 把 [from, to) 这一段烤成采样交给 `fn`，再把结果放回去。
 *
 * 名字里带 Samples 是为了和上面那个按 Clip 走的 `mapRange` 区分：那个改的是
 * 剪辑的属性（增益、淡变），这个是真的把采样算一遍。
 *
 * `fn` 拿到的是**可以随便改的新数组**（`renderRange` 每次都新分配），返回的可以
 * 是同一批，也可以是新的、更长或更短的一批。
 */
export const mapRangeSamples = (
    doc: SampleDoc, from: Frame, to: Frame,
    fn: (channels: Float32Array[], sampleRate: number) => Float32Array[]
): SampleDoc => {
    const [a, b] = clampRange(doc, from, to);
    if (b - a <= 1) {
        return doc;
    }
    return replaceRange(doc, a, b, fn(renderRange(doc, a, b), doc.sampleRate));
};
