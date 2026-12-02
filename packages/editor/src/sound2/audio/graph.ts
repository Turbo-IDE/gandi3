/*
 * 一轨的音频通路，以及"这个 Instrument 该由谁来发声"。
 *
 * 通路是固定的一条：
 *
 *     乐器发声 → input → 效果链 → 音量 → 声像 → destination
 *
 * `input` 之所以是一个自己的 GainNode 而不是效果链的链头，是因为效果表随时
 * 会被改：乐器已经排在时间轴上的那些音符还连着 input，重建效果链时不能让
 * 它们断掉。多一个节点，换来"改效果不打断正在响的音"。
 *
 * 音量放在效果之后：压缩和失真都是按输入电平工作的，把推子放在它们前面，
 * 拉一下推子音色就变了 —— 那不是推子该干的事。
 *
 * 节点全部从 `destination.context` 建，不 import context.ts 的 ctx()：
 * 离线渲染时 render.ts 拿 OfflineAudioContext 上的节点当 destination 传进来，
 * 同一份代码要能原样跑。
 */

import type {Effect, Instrument, InstrumentPlayer, Unit} from '../model/types';
import {buildEffectChain} from './effects';
import {createMeter} from './master';
import type {Meter} from './master';
import type {EffectChain} from './effects';
import {gmInstrumentPlayer, loadBuiltin, loadDrums} from './instruments';
import {disposeSoundfont} from './soundfont';
import {createSampler} from './sampler';
import {createSynth} from './synth';
import {bufferBySoundId} from '../io/vmBridge';

/* ======================================================================
 * 轨道总线
 * ==================================================================== */

export interface TrackBus {
    /** 乐器往这里发声。整条通路的入口，永远是同一个节点。 */
    input: AudioNode;
    /**
     * 表情曲线（CC11）挂的那个增益，静止值 1。
     *
     * 和 `setVolume` 分开两个节点，不是多余的：推子是**用户设的**、曲线是
     * **乐曲自带的**，两者相乘才是最终音量。合在一个节点上的话，走带每排一个
     * 控制点就会把用户拉的推子覆盖掉。
     *
     * 放在效果链**之前**：一段渐弱应该连着混响尾巴一起弱下去，而不是把干声
     * 拧小、混响还在原地响。
     */
    expression: AudioParam;
    /**
     * 声像那个 AudioParam，−1（全左）~1（全右）。
     *
     * 露出来是给**声像曲线**排的（`AutomationKind` 的 `'pan'`）。曲线在的时候
     * 由它接管，`setPan` 那个静态值就不该再写了 —— 两处往同一个 param 上写，
     * 后写的赢，表现是"曲线走到一半突然跳回推子的位置"。
     */
    pan: AudioParam;
    /**
     * 音量包络那个 AudioParam，0~1。
     *
     * **和 `setVolume` 那个推子是两个节点**，串在一起自然相乘。合在一个节点上
     * 的话，曲线和推子会抢同一个 param（后写的赢），而且静音也是写它 —— 一条
     * 有音量曲线的轨道会静不掉。
     */
    envelope: AudioParam;
    setVolume(v: Unit): void;
    setPan(p: number): void;
    setMuted(m: boolean): void;
    setEffects(fx: Effect[]): void;
    /**
     * 设置往各条总线发多少。键是总线 id，`resolve` 把 id 换成那条总线的入口。
     *
     * **后推子取信号**：接在声像器之后，所以推子拉小、静音，送出去的量跟着小。
     * 这是所有调音台的默认行为 —— 前推子的话，把一条轨拉到听不见，它的混响
     * 还在原地响，那听起来像鬼。
     *
     * `resolve` 返回 null（总线被删了）就当那一项不存在，不报错。
     */
    setSends(sends: Record<string, Unit> | undefined, resolve: (id: string) => AudioNode | null): void;
    /**
     * 改这一轨送到哪儿去（主输出，或者某条编组总线）。
     *
     * 和 `setSends` 是两回事：发送是**复制一份**送过去，输出是**整个搬过去** ——
     * 所以这里先断开旧的目的地，只留一条出路。传同一个节点是空操作。
     */
    setOutput(destination: AudioNode): void;
    /**
     * 当前效果链上能排曲线的参数，键是 `${效果 id}.${参数名}`。
     *
     * **每次 `setEffects` 之后都换一份新的 Map**（链是重建的，AudioParam 也是
     * 新的），所以调用方不要把它存下来 —— 每次要排曲线时现取。
     */
    readonly params: ReadonlyMap<string, AudioParam>;
    /** 每个效果的干湿增益对，键是效果 id。「干湿」那一档排曲线要同时写这两个。 */
    readonly mix: ReadonlyMap<string, {dry: AudioParam; wet: AudioParam}>;
    /**
     * 这一轨的电平表，没要就是 null。
     *
     * 挂在声像器之后 —— 表要说的是"这一轨往主输出送了多大"，也就是推子、效果、
     * 静音全部算完之后的那个值。静音的轨道表上就是平的，这正是用户要看到的。
     *
     * 只有实时那条路会要。离线渲染建它纯属浪费：没人在渲染过程中看表，而每个
     * AnalyserNode 都要在渲染线程上多拷一遍数据。
     */
    meter: Meter | null;
    dispose(): void;
}

/** 改音量、声像的时间常数。直接赋值会"啪"一声，这是数字音频最常见的爆音来源。 */
const GLIDE = 0.015;

/**
 * 建一条轨道总线，接到 destination 上。
 *
 * 音量按**平方**取：滑块拉到一半时线性增益是 0.5（听起来只轻了一点点），
 * 平方之后是 0.25，才接近人耳觉得的"一半"。
 *
 * 用完必须 `dispose()` —— Web Audio 的节点只要还连着就永远不回收。
 */
export const createTrackBus = (
    destination: AudioNode,
    opts?: {
        /** 建电平表吗。实时要，离线渲染不要，理由见 `TrackBus.meter`。 */
        meter?: boolean;
    }
): TrackBus => {
    const ac = destination.context;
    const input = ac.createGain();
    const expression = ac.createGain();
    /*
     * 音量包络单独一个节点，接在效果链之后、推子之前。
     *
     * 在效果之后：包络是"推子的动作"，而推子在效果后面 —— 放在效果之前的话，
     * 一段淡出会连着让混响的尾巴一起消失，而真实调音台上混响尾巴是会留住的。
     */
    const envelope = ac.createGain();
    const volume = ac.createGain();
    const panner = ac.createStereoPanner();

    const meter = opts?.meter ? createMeter(ac) : null;

    /** 此刻接在哪儿。改输出时要先从这里断开。 */
    let out: AudioNode = destination;

    envelope.connect(volume);
    volume.connect(panner);
    panner.connect(destination);
    /* 表是**旁路**接的：它不在通路上，断开它不会把声音弄没。 */
    if (meter) {
        panner.connect(meter.node);
    }

    let chain: EffectChain = buildEffectChain([], envelope);
    input.connect(expression);
    expression.connect(chain.input);

    /** 已经接出去的发送口：总线 id → 那个增益节点。 */
    const sends = new Map<string, GainNode>();

    let level = 1;
    let muted = false;
    const applyLevel = (): void => {
        const target = muted ? 0 : level * level;
        volume.gain.setTargetAtTime(target, ac.currentTime, GLIDE);
    };

    return {
        input,
        expression: expression.gain,
        pan: panner.pan,
        envelope: envelope.gain,
        get params() {
            return chain.params;
        },
        get mix() {
            return chain.mix;
        },
        meter,
        setVolume: v => {
            level = Math.min(1, Math.max(0, v));
            applyLevel();
        },
        setPan: p => {
            panner.pan.setTargetAtTime(Math.min(1, Math.max(-1, p)), ac.currentTime, GLIDE);
        },
        setMuted: m => {
            muted = m;
            applyLevel();
        },
        setOutput: next => {
            if (next === out) {
                return;
            }
            /*
             * 只断开**那一条**，不用 `panner.disconnect()` —— 发送口和电平表也
             * 挂在 panner 上，一把全断会把它们一起干掉（表变成一条平线、送去
             * 混响的量归零，而且不报错）。
             */
            panner.disconnect(out);
            panner.connect(next);
            out = next;
        },
        setSends: (want, resolve) => {
            const next = want ?? {};
            /* 没了的先拆：留着的话它还连在总线上，一直在送。 */
            for (const [id, node] of sends) {
                if (!(id in next)) {
                    node.disconnect();
                    sends.delete(id);
                }
            }
            for (const [id, amount] of Object.entries(next)) {
                const target = resolve(id);
                if (!target) {
                    continue;
                }
                let node = sends.get(id);
                if (!node) {
                    node = ac.createGain();
                    panner.connect(node);
                    sends.set(id, node);
                }
                /*
                 * 每次都重连一遍目标：总线的效果表一改，它的入口节点就是新的了
                 * （`setEffects` 会重建整条链）。重复 connect 同一对节点是空操作，
                 * 所以这里不用记上一次接的是谁。
                 */
                node.disconnect();
                node.connect(target);
                node.gain.setTargetAtTime(
                    Math.min(1, Math.max(0, amount)) ** 2, ac.currentTime, GLIDE);
            }
        },
        setEffects: fx => {
            // 先断开再拆：反过来的话，拆到一半的链上还有信号在过，会响一下。
            expression.disconnect();
            chain.dispose();
            chain = buildEffectChain(fx, envelope);
            expression.connect(chain.input);
        },
        dispose: () => {
            input.disconnect();
            expression.disconnect();
            chain.dispose();
            envelope.disconnect();
            volume.disconnect();
            panner.disconnect();
            for (const node of sends.values()) {
                node.disconnect();
            }
            sends.clear();
            meter?.dispose();
        }
    };
};

/* ======================================================================
 * 乐器分派
 * ==================================================================== */

/**
 * 采样器要从哪个角色的声音列表里找采样。
 *
 * `Zone.soundId` 引用的是工程里的另一个 sound 资源（设计文档 D2 的例外条款），
 * 而 `bufferBySoundId` 要按角色查。编辑器同时只编辑一个角色，所以这里存一个
 * "当前角色"，由外壳在打开编辑器时设一次。
 */
let sampleTargetId: string | null = null;

/** 告诉采样器去谁的声音列表里找采样。打开编辑器时调一次。 */
export const setSampleTarget = (targetId: string | null): void => {
    sampleTargetId = targetId;
};

/**
 * 还没进作品的采样。
 *
 * 乐器工坊里拖进来的那段音频**此刻不属于任何角色** —— 它要等用户点"加进乐器
 * 库"才落地。可试听必须当场就能响，否则那个界面上的每一个旋钮都是在调一个
 * 听不见的东西（上一版就是这样：拖进去，什么参数都能动，就是没有声音）。
 *
 * 所以留一张临时表，`resolveSample` 先查它。工坊关掉时清掉。
 */
const loose = new Map<string, AudioBuffer>();

/** 挂一段还没进作品的采样，让它现在就能试听。传 null 就是撤掉。 */
export const setLooseSample = (soundId: string, buffer: AudioBuffer | null): void => {
    if (buffer) {
        loose.set(soundId, buffer);
    } else {
        loose.delete(soundId);
    }
};

const resolveSample = (soundId: string): AudioBuffer | null =>
    loose.get(soundId)
    ?? (sampleTargetId ? bufferBySoundId(sampleTargetId, soundId) : null);

/**
 * 按 soundId 取工程里那段音频。
 *
 * 音频片段（`Region.audio`）和采样器走同一条路 —— 都是"引用工程里的一个声音"，
 * 没有理由两套。拿不到返回 null：声音可能被用户删了，那时候片段还在、只是不响，
 * 界面上会说明。
 */
export const audioBufferOf = (soundId: string): AudioBuffer | null =>
    resolveSample(soundId);

/* 出厂乐器一套采样几 MB，同一个 index 全工程共用一份。 */
const builtins = new Map<number, InstrumentPlayer>();
let drums: InstrumentPlayer | null = null;

/*
 * GM 乐器也共用，键是 `program|是不是鼓组`。
 *
 * 共用是安全的，因为 `audio/soundfont.ts` 的播放器**按目的地分通道** ——
 * 两条轨用同一个 GM 音色时，它们各自的声音仍然进各自的轨道总线。
 * 不共用反而有问题：编辑器每改一个字都会送一份新的 `Instrument` 对象进来，
 * 每次新建一个播放器就是每次多占一条合成器通道，十六条很快就用完了。
 */
const gms = new Map<string, InstrumentPlayer>();

/**
 * 按 `Instrument.type` 分派到具体的发声实现。
 *
 * 出厂乐器和打击乐要加载采样，是异步的，但这个函数必须同步返回 ——
 * 卷帘上点一个音符不该等一次网络请求。所以返回一个"占位"播放器：还没加载完
 * 时 `ready` 为假、`play` 返回 null（那一下就是不响，不是报错），加载完了
 * 之后自动接管。UI 拿 `ready` 显示"加载中"。
 *
 * 出厂乐器按 index 缓存并**共用**，所以 `dispose()` 它没有意义（会把别的轨道
 * 一起弄哑）。合成器和采样器每次都是新的，谁拿谁负责 dispose。
 */
let patchSeq = 0;
const patchIds = new WeakMap<object, number>();

/** 同一份 patch 对象算同一个乐器。改一个参数就是一个新对象，也就该换一个新音色。 */
export const instrumentKey = (instrument: Instrument): string => {
    switch (instrument.type) {
        case 'gm':
            /*
             * 同一个 program 走鼓组通道和走旋律通道是两个完全不同的音色。
             * **库和变体也要进键**：同一个 program 从两个库取、或者取标准档
             * 和变体档，都是完全不同的音色。不带它们的话试听会一直用上一次
             * 缓存住的那个播放器 —— 换了音色库点下去声音一点不变。
             */
            return `g${instrument.program}${instrument.drums ? 'd' : ''}`
                + `|${instrument.bank ?? ''}|${instrument.variant ?? 0}`;
        case 'builtin':
            return `b${instrument.index}`;
        case 'drums':
            return 'd';
        default: {
            let id = patchIds.get(instrument.patch);
            if (id === undefined) {
                id = ++patchSeq;
                patchIds.set(instrument.patch, id);
            }
            return `${instrument.type}${id}`;
        }
    }
};

export const playerFor = (instrument: Instrument): InstrumentPlayer => {
    switch (instrument.type) {
        case 'gm': {
            // 库也要进键：同一个 program 从两个库取是两个不同的音色，
            // 不区分的话第二条轨会拿到第一条那个库的播放器。
            const key = `${instrument.bank ?? ''}|${instrument.variant ?? 0}`
                + `|${instrument.program}|${instrument.drums ? 1 : 0}`;
            const hit = gms.get(key);
            if (hit) {
                return hit;
            }
            // 不走 deferred()：GM 播放器本来就是同步可用的，音色库还没到时
            // 它自己会用出厂采样顶着，再包一层"加载中"只会把那层兜底藏起来。
            const made = gmInstrumentPlayer(
                instrument.program, instrument.drums === true,
                instrument.bank, instrument.variant ?? 0);
            gms.set(key, made);
            return made;
        }
        case 'builtin': {
            const hit = builtins.get(instrument.index);
            if (hit) {
                return hit;
            }
            const made = deferred(loadBuiltin(instrument.index));
            builtins.set(instrument.index, made);
            return made;
        }
        case 'drums': {
            if (!drums) {
                drums = deferred(loadDrums());
            }
            return drums;
        }
        case 'sampler':
            return createSampler(instrument.patch, resolveSample);
        case 'synth':
            return createSynth(instrument.patch);
    }
};

/**
 * 丢掉缓存住的出厂乐器和 GM 音色库。
 *
 * 关掉编辑器时调 —— 21 套采样加几十兆的 SoundFont 常驻内存，对一个不在编辑
 * 声音的人是纯浪费。IndexedDB 里缓存的音色库文件不动，下次打开还免掉一次下载。
 */
export const disposePlayers = (): void => {
    for (const p of builtins.values()) {
        p.dispose();
    }
    builtins.clear();
    drums?.dispose();
    drums = null;
    for (const p of gms.values()) {
        p.dispose();
    }
    gms.clear();
    disposeSoundfont();
};

/**
 * 把一个"还在加载"的播放器包成一个立刻可用的播放器。
 *
 * 加载失败时它就是一个永远不响的播放器：一个乐器的采样拉不下来，不该让
 * 整首曲子的播放挂掉。
 */
const deferred = (loading: Promise<InstrumentPlayer>): InstrumentPlayer => {
    let inner: InstrumentPlayer | null = null;
    let dropped = false;

    const settled = loading.then(
        player => {
            if (dropped) {
                // 加载期间就被 dispose 了，接管过来只会漏一组节点。
                player.dispose();
                return;
            }
            inner = player;
        },
        err => {
            console.warn('[sound2] 乐器加载失败', err);
        }
    );

    return {
        play: (pitch, velocity, when, duration, destination) =>
            (inner ? inner.play(pitch, velocity, when, duration, destination) : null),
        get ready() {
            return inner?.ready ?? false;
        },
        whenReady: async () => {
            await settled;
            await inner?.whenReady();
        },
        dispose: () => {
            dropped = true;
            inner?.dispose();
            inner = null;
        }
    };
};
