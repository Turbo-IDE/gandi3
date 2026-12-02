/*
 * 文档与撤销栈。
 *
 * `model/clip.ts` 提供的是一堆纯函数（旧文档进、新文档出）。这里给它们套上
 * 一个有身份的东西：一个 History 持有"当前是哪一份文档"，接受 Command，
 * 维护前进后退两个栈，并且让 React 能订阅它。
 *
 * 为什么撤销栈能这么便宜（设计文档 D6）：旧编辑器一步压一整个 AudioBuffer，
 * 一分钟的立体声一步 20 MB，几步就吃掉几百兆（`src/sound/SoundEditor.tsx`
 * 的 undoStack 就是这么写的）。非破坏之后，一份 SampleDoc 只是一串描述符，
 * 采样全体由 `Clip.source` 共享引用 —— **撤销栈里一个采样都不复制**。
 *
 * 关于 Command 的可逆性，这里分两种写法，都在同一个 `Command` 接口下：
 *
 *   1. **真正的逆操作** —— 改属性那一类（淡变、包络、增益、效果链、频谱操作
 *      表）。它们不切分 Clip，逆操作就是"把旧值写回去"，闭包里存的是几个数。
 *   2. **回到上一份文档** —— 结构性编辑那一类（剪切、粘贴、裁剪、静音、反转、
 *      展平）。这些操作会切分和重排 Clip，用"结构性逆操作"复原会得到一份
 *      *听起来一样但 Clip 的 id 全变了*的文档，选区和检查器的指向就断了。
 *      所以闭包里存的是**上一份文档对象的引用**。
 *
 *      要强调的是这仍然满足 D6 的要求：那个引用指向的是一份不可变对象，没变
 *      过的 Clip 与新文档里是同一批对象，`source` 全体共享 —— 一步撤销的净
 *      开销是几十字节的描述符，不是几百兆的采样。契约里"存怎么改不存改完
 *      什么样"要防的是后者，不是前者。
 *
 * 一个 Command 只服务一次 `do()`（之后可以反复 undo/redo），不要把同一个
 * Command 对象丢给两个 History。
 */

import type {
    Command, Db, Effect, Envelope, Frame, SampleDoc, SoundDoc, SpectralOp
} from './types';
import {
    addSpectralOp, clipFromBuffer, clipFromChannels, cutDoc, fadeRange, flattenDoc,
    insertDoc, mapRangeSamples, normalizeRange, pasteMix, removeSpectralOp, reverseRange,
    setClipGain, setEffects, setEnvelope, setFade, silenceDoc, sliceDoc, trimDoc
} from './clip';
import {echo, gain, reverb, robot, speed, telephone} from './dsp/effects';
import {t, tm} from '@/i18n';

/* ======================================================================
 * 0. 造文档
 * ==================================================================== */

/**
 * 一份空的波形文档。
 *
 * @param sampleRate 采样率；应当取 AudioContext 的，不然存回 VM 时要重采样。
 * @param channels 声道数，1 或 2。
 */
export const emptySampleDoc = (sampleRate: number, channels: number): SampleDoc => ({
    kind: 'sample',
    clips: [],
    spectral: [],
    effects: [],
    sampleRate,
    channels: Math.max(1, Math.round(channels) || 1)
});

/**
 * 从 VM 拿到的 AudioBuffer 造一份文档 —— 打开一个声音的入口。
 *
 * 不拷贝采样（见 `clipFromBuffer`），所以打开一个十分钟的声音和打开一秒的
 * 一样快。
 */
export const sampleDocFromBuffer = (buffer: AudioBuffer): SampleDoc => ({
    kind: 'sample',
    clips: [clipFromBuffer(buffer)],
    spectral: [],
    effects: [],
    sampleRate: buffer.sampleRate,
    channels: buffer.numberOfChannels
});

/** 类型收窄。三种文档共用一个撤销栈，编辑命令得先确认自己拿到的是波形文档。 */
export const isSampleDoc = (doc: SoundDoc): doc is SampleDoc => doc.kind === 'sample';

/* ======================================================================
 * 1. 造命令
 * ==================================================================== */

/**
 * 把一对只认 SampleDoc 的函数包成 Command。
 *
 * 拿到乐谱或音色文档时原样返回 —— 撤销栈是三种形态共用的，一条波形命令碰上
 * 一份乐谱文档只能是上层弄错了，这里选择不改比抛异常更安全（不会把用户的
 * 编辑会话打断在半路）。
 */
const sample = (
    label: string,
    apply: (doc: SampleDoc) => SampleDoc,
    invert: (doc: SampleDoc) => SampleDoc
): Command => ({
    label,
    apply: doc => (isSampleDoc(doc) ? apply(doc) : doc),
    invert: doc => (isSampleDoc(doc) ? invert(doc) : doc)
});

/**
 * 通用的结构性编辑命令：正着做用 `fn`，撤销回到上一份文档。
 *
 * 也是 UI 的逃生口 —— 要做一个这里没预先包好的编辑，直接
 * `history.do(sampleCommand('我的操作', d => 我的纯函数(d)))`，不要自己拼
 * Command 对象，那样容易漏掉 kind 判断。
 *
 * @param label 撤销菜单上显示的字，中文，短。
 * @param fn 纯函数，旧文档进新文档出，不许原地改。
 */
export const sampleCommand = (label: string, fn: (doc: SampleDoc) => SampleDoc): Command => {
    let before: SampleDoc | null = null;
    return sample(
        label,
        doc => {
            before = doc;
            return fn(doc);
        },
        doc => before ?? doc
    );
};

/** 删掉选区，后面的往前挪。剪切和删除是同一件事，差一个标签。 */
export const cutCommand = (from: Frame, to: Frame, label = t('剪切')): Command =>
    sampleCommand(label, doc => cutDoc(doc, from, to));

/** 普通粘贴：在 `at` 处插入，后面的往后挪。 */
export const pasteCommand = (piece: SampleDoc, at: Frame): Command =>
    sampleCommand(t('粘贴'), doc => insertDoc(doc, piece, at));

/** 混音粘贴（`Shift+粘贴`）：叠在原有内容上，不挪动任何东西。 */
export const pasteMixCommand = (piece: SampleDoc, at: Frame): Command =>
    sampleCommand(t('混音粘贴'), doc => pasteMix(doc, piece, at));

/** 裁剪到选区。 */
export const trimCommand = (from: Frame, to: Frame): Command =>
    sampleCommand(t('裁剪到选区'), doc => trimDoc(doc, from, to));

/** 选区静音，长度不变。 */
export const silenceCommand = (from: Frame, to: Frame): Command =>
    sampleCommand(t('选区静音'), doc => silenceDoc(doc, from, to));

/** 反转选区。这是唯一会生成新采样的编辑，见 `reverseRange`。 */
export const reverseCommand = (from: Frame, to: Frame): Command =>
    sampleCommand(t('反转'), doc => reverseRange(doc, from, to));

/**
 * 选区淡入 / 淡出。
 *
 * 走的是增益包络不是采样（设计文档 §5.2：这个按钮和包络工具是同一个东西的
 * 两个入口），所以按完之后包络线在波形上是看得见、还能接着拖的。
 */
export const fadeRangeCommand = (from: Frame, to: Frame, dir: 'in' | 'out'): Command =>
    sampleCommand(dir === 'in' ? t('淡入') : t('淡出'), doc => fadeRange(doc, from, to, dir));

/** 标准化选区峰值。`targetDb` 不给就是 -1 dBFS。 */
export const normalizeCommand = (from: Frame, to: Frame, targetDb?: Db): Command =>
    sampleCommand(t('标准化'), doc => normalizeRange(doc, from, to, targetDb));

/* ======================================================================
 * 一键效果
 *
 * 每一个都是"把选区烤成采样 → 算一遍 → 放回去"，算法在 `model/dsp/effects.ts`。
 * 长度会变的（回声要留尾巴、变速整段伸缩）由 `replaceRange` 把后面的内容整体
 * 挪开 —— 那一步在 clip.ts 里，这里只管命名和撤销。
 *
 * 名字就是撤销菜单上的字，所以是"回声"不是"echo"。
 * ==================================================================== */

/** 一键效果的编号。UI 那一排按钮和这张表一一对应。 */
export type SoundEffect =
    | 'echo' | 'reverb' | 'faster' | 'slower' | 'robot'
    | 'louder' | 'softer' | 'telephone';

const EFFECT_LABEL: Record<SoundEffect, string> = {
    echo: tm('回声'),
    reverb: tm('混响'),
    faster: tm('更快'),
    slower: tm('更慢'),
    robot: tm('机器人'),
    louder: tm('更响'),
    softer: tm('更轻'),
    telephone: tm('电话音')
};

/** 一键效果 → 真正干活的那个纯函数。 */
const EFFECT_FN: Record<SoundEffect, (c: Float32Array[], rate: number) => Float32Array[]> = {
    echo: (c, rate) => echo(c, rate),
    reverb: (c, rate) => reverb(c, rate),
    faster: (c, rate) => speed(c, rate, 1.35),
    slower: (c, rate) => speed(c, rate, 0.75),
    robot: (c, rate) => robot(c, rate),
    louder: (c, rate) => gain(c, rate, 1.4),
    softer: (c, rate) => gain(c, rate, 0.7),
    telephone: (c, rate) => telephone(c, rate)
};

export const effectName = (effect: SoundEffect): string => t(EFFECT_LABEL[effect]);

/**
 * 对 [from, to) 应用一个一键效果。
 *
 * 没选区时调用方传整段的范围 —— 这里不猜，"整段"和"选区"的区别在 UI 那一层
 * 就已经定了。
 */
export const effectCommand = (effect: SoundEffect, from: Frame, to: Frame): Command =>
    sampleCommand(
        t(EFFECT_LABEL[effect]),
        doc => mapRangeSamples(doc, from, to, (channels, rate) => EFFECT_FN[effect](channels, rate))
    );

/**
 * 复制：不改文档，所以**不是命令**，直接调。
 *
 * 放在这里只是为了让 UI 的剪贴板逻辑和撤销逻辑挨在一处 —— 剪切 = 这个
 * 加一条 `cutCommand`。
 */
export const copyPiece = (doc: SampleDoc, from: Frame, to: Frame): SampleDoc =>
    sliceDoc(doc, from, to);

/* ---------- 下面这些有真正的逆操作，闭包里只存旧值 ---------- */

/** 找一个 Clip；改属性那一类命令要靠它取旧值。 */
const findClip = (doc: SampleDoc, clipId: string) => doc.clips.find(clip => clip.id === clipId);

/** 设淡入淡出，单位秒。撤销 = 写回原来那两个数。 */
export const setFadeCommand = (clipId: string, fadeIn: number, fadeOut: number): Command => {
    let old: {fadeIn: number; fadeOut: number} | null = null;
    return sample(
        t('淡入淡出'),
        doc => {
            const clip = findClip(doc, clipId);
            old = clip ? {fadeIn: clip.fadeIn, fadeOut: clip.fadeOut} : null;
            return setFade(doc, clipId, fadeIn, fadeOut);
        },
        doc => (old ? setFade(doc, clipId, old.fadeIn, old.fadeOut) : doc)
    );
};

/** 改增益包络。撤销 = 写回原来那条折线（或原来那个常数）。 */
export const setEnvelopeCommand = (clipId: string, env: Envelope): Command => {
    let old: number | Envelope | null = null;
    return sample(
        t('增益包络'),
        doc => {
            const clip = findClip(doc, clipId);
            old = clip ? clip.gain : null;
            return setEnvelope(doc, clipId, env);
        },
        doc => {
            if (old === null) {
                return doc;
            }
            return typeof old === 'number'
                ? setClipGain(doc, clipId, old)
                : setEnvelope(doc, clipId, old);
        }
    );
};

/** 改某个 Clip 的恒定增益。 */
export const setClipGainCommand = (clipId: string, gain: number): Command => {
    let old: number | Envelope | null = null;
    return sample(
        t('音量'),
        doc => {
            const clip = findClip(doc, clipId);
            old = clip ? clip.gain : null;
            return setClipGain(doc, clipId, gain);
        },
        doc => {
            if (old === null) {
                return doc;
            }
            return typeof old === 'number'
                ? setClipGain(doc, clipId, old)
                : setEnvelope(doc, clipId, old);
        }
    );
};

/** 加一条频谱操作。逆操作干干净净：按 id 删掉它。 */
export const addSpectralCommand = (op: SpectralOp, label = t('频谱编辑')): Command =>
    sample(label, doc => addSpectralOp(doc, op), doc => removeSpectralOp(doc, op.id));

/** 删一条频谱操作。撤销时插回原来的位置 —— 操作表的顺序是有意义的。 */
export const removeSpectralCommand = (id: string): Command => {
    let removed: SpectralOp | null = null;
    let index = -1;
    return sample(
        t('撤掉频谱编辑'),
        doc => {
            index = doc.spectral.findIndex(op => op.id === id);
            removed = index >= 0 ? doc.spectral[index] : null;
            return removeSpectralOp(doc, id);
        },
        doc => {
            if (!removed || index < 0) {
                return doc;
            }
            const spectral = [...doc.spectral];
            spectral.splice(index, 0, removed);
            return {...doc, spectral};
        }
    );
};

/** 整条效果链换新。增删改排序都走这个，效果面板本来就是整条重排。 */
export const setEffectsCommand = (effects: Effect[], label = t('效果链')): Command => {
    let old: Effect[] | null = null;
    return sample(
        label,
        doc => {
            old = doc.effects;
            return setEffects(doc, effects);
        },
        doc => (old ? setEffects(doc, old) : doc)
    );
};

/* ---------- 展平 ---------- */

/**
 * 展平剪辑链：把当前所有 Clip 烤成一个（设计文档 D6 的[应用]按钮）。
 *
 * 频谱操作表和效果链留着不动 —— 它们作用在"摆平之后"的波形上，而展平前后
 * 摆平出来的波形逐样本一致，留着才是语义不变的做法。要连它们一起烤进去必须
 * 先离线渲染（OfflineAudioContext + 频谱 Worker），那条路走 `bakeCommand`。
 */
export const flattenCommand = (label = t('展平剪辑')): Command => sampleCommand(label, flattenDoc);

/**
 * 用一份已经渲染好的采样整个替换文档，并清空频谱操作表和效果链。
 *
 * 这是"应用全部修改"的落点：`audio/render.ts` 的 `renderClips()` 把剪辑链、
 * 频谱操作、效果链一起离线渲染完，把结果交给这个命令。因为渲染是异步的，
 * 这一步必须由拿到结果的那一方发起，History 自己做不了。
 *
 * 撤销照常 —— 旧文档还在闭包里，旧采样还在旧 Clip 的 `source` 里。
 *
 * @param baked 每声道一条，长度一致。
 * @param sampleRate 渲染用的采样率。
 */
export const bakeCommand = (
    baked: Float32Array[], sampleRate: number, label = t('应用全部修改')
): Command =>
    sampleCommand(label, doc => ({
        ...doc,
        clips: [clipFromChannels(baked, sampleRate)],
        spectral: [],
        effects: [],
        sampleRate,
        channels: Math.max(1, baked.length)
    }));

/* ======================================================================
 * 2. 撤销栈
 * ==================================================================== */

/**
 * 栈深上限。
 *
 * 一百步在非破坏模型下几乎不占内存（见文件头），定这个数是因为再深也没人
 * 会往回翻，而不是因为内存。
 */
export const MAX_UNDO = 100;

export interface History {
    /** 当前文档。不可变：每次编辑换一个新对象，引用相等就代表没变过。 */
    doc: SoundDoc;
    canUndo: boolean;
    canRedo: boolean;
    do(cmd: Command): void;
    undo(): void;
    redo(): void;
    /** 订阅变化，返回退订函数。给 `useSyncExternalStore` 用。 */
    subscribe(fn: () => void): () => void;
    /** 显式"展平"：把当前状态烤成一个 Clip。走撤销栈，可以撤销。 */
    flatten(): void;
    /**
     * 别人（协作）改了文档：换上新的，不进撤销栈。
     *
     * 撤销栈里的命令是"怎么改"（按 id 找音符、片段），落在别人改过的文档上照样能用；
     * 找不到的 id 就是空操作。
     */
    replace(next: SoundDoc): void;
}

/**
 * 造一个撤销栈。
 *
 * React 这么用（照 `src/files/currentAsset.ts` 那一套）：
 *
 * ```ts
 * const doc = useSyncExternalStore(history.subscribe, () => history.doc);
 * ```
 *
 * `subscribe` 和 `doc` 都不依赖 `this`，可以随便解构出来传；`doc` 在两次编辑
 * 之间引用稳定，所以 `useSyncExternalStore` 不会误判成每帧都变。
 *
 * @param initial 初始文档，直接持有，不拷贝。
 */
export const createHistory = (initial: SoundDoc): History => {
    let doc = initial;
    const undoStack: Command[] = [];
    const redoStack: Command[] = [];
    const listeners = new Set<() => void>();

    // 遍历副本：监听者在回调里退订是常事（React 卸载），直接遍历 Set 会漏人。
    const notify = (): void => {
        for (const fn of [...listeners]) {
            fn();
        }
    };

    const history: History = {
        get doc(): SoundDoc {
            return doc;
        },
        get canUndo(): boolean {
            return undoStack.length > 0;
        },
        get canRedo(): boolean {
            return redoStack.length > 0;
        },
        do(cmd: Command): void {
            const next = cmd.apply(doc);
            // 空操作（选区为零、id 没找着）不该占一格撤销 —— 那会让用户按了
            // 一次撤销之后"什么都没发生"。
            if (next === doc) {
                return;
            }
            doc = next;
            undoStack.push(cmd);
            if (undoStack.length > MAX_UNDO) {
                undoStack.shift();
            }
            // 分叉了：从这里往后的重做没有意义了。
            redoStack.length = 0;
            notify();
        },
        undo(): void {
            const cmd = undoStack.pop();
            if (!cmd) {
                return;
            }
            doc = cmd.invert(doc);
            redoStack.push(cmd);
            notify();
        },
        redo(): void {
            const cmd = redoStack.pop();
            if (!cmd) {
                return;
            }
            doc = cmd.apply(doc);
            undoStack.push(cmd);
            notify();
        },
        subscribe(fn: () => void): () => void {
            listeners.add(fn);
            return () => {
                listeners.delete(fn);
            };
        },
        flatten(): void {
            history.do(flattenCommand());
        },
        replace(next: SoundDoc): void {
            if (next === doc) {
                return;
            }
            doc = next;
            notify();
        }
    };
    return history;
};
