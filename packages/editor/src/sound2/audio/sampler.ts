/*
 * 采样器 —— 把一组采样铺到键盘上，按音高变速播放。
 *
 * 出厂的 21 个乐器（audio/instruments.ts）和用户自己录的音色走的是**同一条链路**：
 * 前者的音区表来自 scratch-vm 的 INSTRUMENT_INFO，后者来自设计文档 §9.3 的细调
 * 面板，除此之外一个字都不差。这样"自己做乐器"不是一份平行实现 —— 出厂乐器有的
 * 力度层、循环延音、包络，自制音色天生就有。
 *
 * 一个音的节点链：
 *
 *     AudioBufferSourceNode → [BiquadFilter] → GainNode(包络) → [StereoPanner] → 目的地
 *
 * 方括号里的两个节点**只在真的要用时才建**。滤波全开等于没有滤波，声像居中等于
 * 没有声像，而出厂乐器要和 music 积木逐字节一致 —— 多挂一个 biquad，哪怕截止频率
 * 在 20 kHz，相位也已经不是原来那个了。
 *
 * 两件必须做对的事：
 *
 *   1. **release 走完要 disconnect 整组节点。** Web Audio 的节点不会因为不出声了
 *      就消失，只要还连着目的地就一直在音频图里。回收只挂在 `source.onended` 上，
 *      不再另开定时器 —— 两套回收机制会互相踩，而且 stop() 之后 onended 一定会来。
 *   2. **复音上限 32，超了偷最老的音**，偷之前 10 ms 淡出。直接 disconnect 会爆音。
 */

import type {
    Adsr,
    Cents,
    Frame,
    FilterSettings,
    InstrumentPlayer,
    Midi,
    SamplerPatch,
    Seconds,
    Voice,
    VoiceFactory,
    Zone
} from '../model/types';

/** 复音上限。到顶了偷最老的音，见文件头。 */
const MAX_VOICES = 32;

/** 抢占时的淡出时长，秒。10 ms 足够消掉爆音，又短到听不出来。 */
const STEAL_FADE = 0.01;

/**
 * 包络的地板值。
 *
 * `linearRampToValueAtTime` 的目标不能是 0：真到 0 之后这条自动化就没了斜率，
 * 后面再想接别的段会从 0 跳起来。scratch-vm 的 `_playNote` 也是降到 0.0001。
 */
const SILENT = 0.0001;

/** 一个音的包络时间表，全部是 AudioContext 时间轴上的绝对时刻。 */
interface Env {
    when: Seconds;
    peak: number;
    attackEnd: Seconds;
    decayEnd: Seconds;
    sustainLevel: number;
    releaseStart: Seconds;
    releaseEnd: Seconds;
    release: Seconds;
}

/**
 * 算出整条包络的时间表。
 *
 * 音符时长在起音的那一刻就知道（`VoiceFactory` 带着 `duration`），所以整条 ADSR
 * 一次排完，中途不需要 `cancelAndHoldAtTime` —— 那个方法 Firefox 长期没有，
 * 排得动就别用它。
 */
const planEnv = (env: Adsr, peak: number, when: Seconds, duration: Seconds): Env => {
    const attack = Math.max(env.attack, 0);
    const sustainLevel = peak * Math.max(Math.min(env.sustain, 1), 0);
    // sustain 低于 peak 却没有 decay 时给 1 ms：不给的话"排出来的自动化"和
    // levelAt() 算出来的值会对不上，抢占淡出就会从一个错的电平开始。
    const decay = sustainLevel === peak ? Math.max(env.decay, 0) : Math.max(env.decay, 0.001);
    const attackEnd = when + attack;
    const release = Math.max(env.release, 0.001);
    const releaseStart = when + Math.max(duration, 0);
    return {
        when,
        peak,
        attackEnd,
        decayEnd: attackEnd + decay,
        sustainLevel,
        releaseStart,
        releaseEnd: releaseStart + release,
        release
    };
};

/** release 之前的包络电平。 */
const levelBeforeRelease = (e: Env, t: Seconds): number => {
    if (t < e.attackEnd) {
        return e.peak * ((t - e.when) / (e.attackEnd - e.when));
    }
    if (t < e.decayEnd) {
        const k = (t - e.attackEnd) / (e.decayEnd - e.attackEnd);
        return e.peak + ((e.sustainLevel - e.peak) * k);
    }
    return e.sustainLevel;
};

/**
 * 任意时刻的包络电平。
 *
 * 抢占和提前松键都要从"现在这个电平"接着往下走，不然会听见一跳。
 */
const levelAt = (e: Env, t: Seconds): number => {
    if (t <= e.when) {
        return 0;
    }
    if (t >= e.releaseEnd) {
        return SILENT;
    }
    if (t >= e.releaseStart) {
        const from = levelBeforeRelease(e, e.releaseStart);
        const k = (t - e.releaseStart) / Math.max(e.releaseEnd - e.releaseStart, 1e-6);
        return from + ((SILENT - from) * k);
    }
    return levelBeforeRelease(e, t);
};

/** 把整条包络排进增益参数。 */
const scheduleEnv = (gain: AudioParam, e: Env): void => {
    gain.setValueAtTime(0, e.when);
    if (e.releaseStart <= e.attackEnd) {
        // 音符比起音还短，起音爬到一半就转 release。
        gain.linearRampToValueAtTime(levelBeforeRelease(e, e.releaseStart), e.releaseStart);
    } else {
        gain.linearRampToValueAtTime(e.peak, e.attackEnd);
        if (e.decayEnd > e.attackEnd) {
            const to = Math.min(e.releaseStart, e.decayEnd);
            gain.linearRampToValueAtTime(levelBeforeRelease(e, to), to);
        }
    }
    gain.setValueAtTime(levelBeforeRelease(e, e.releaseStart), e.releaseStart);
    gain.linearRampToValueAtTime(SILENT, e.releaseEnd);
};

/** 半音差换成播放倍率。和 scratch-vm 的 `_ratioForPitchInterval` 同一个式子。 */
const rateFor = (interval: number): number => Math.pow(2, interval / 12);

/**
 * 滤波是不是"全开"。
 *
 * 全开的低通等于没有滤波，那就一个节点都不建 —— 出厂乐器要和 music 积木逐字节
 * 一致，链路上多一个 biquad 就已经不是原来的声音了。
 */
const filterIsOpen = (f: FilterSettings): boolean =>
    f.kind === 'lowpass' && f.cutoff >= 20000 && f.envAmount === 0;

/**
 * 交叉淡化过的循环采样，按 (buffer, 循环区间) 缓存。
 *
 * `AudioBufferSourceNode` 的 loop 是硬接的：放到 loopEnd 直接跳回 loopStart，
 * 两处波形对不上就每圈"啪"一下。所以把淡化**烤进采样**：把循环末尾那一小段和
 * 紧挨着 loopStart 之前的那一段混起来，跳回去的时候波形就是连的。
 * 一份采样只烤一次，不然每个音符都要复制一遍几秒钟的音频。
 */
const xfadeCache = new WeakMap<AudioBuffer, Map<string, AudioBuffer>>();

/**
 * 烤一份把循环接缝交叉淡化过的采样。
 *
 * @param source 原始采样，不会被改动。
 * @param loop 循环区间，单位是采样序号。
 * @returns 同长度同声道数的新采样；条件不满足（xfade 为 0、或 loopStart 前面
 *          没有 xfade 那么多余量）时原样返回 source。
 */
const crossfadedLoop = (
    source: AudioBuffer,
    loop: {start: Frame; end: Frame; xfade: Frame}
): AudioBuffer => {
    const span = loop.end - loop.start;
    const xfade = Math.min(loop.xfade, loop.start, span);
    if (xfade <= 1 || span <= 1) {
        return source;
    }
    const key = `${loop.start}:${loop.end}:${xfade}`;
    let byLoop = xfadeCache.get(source);
    if (!byLoop) {
        byLoop = new Map();
        xfadeCache.set(source, byLoop);
    }
    const hit = byLoop.get(key);
    if (hit) {
        return hit;
    }
    const out = new AudioBuffer({
        length: source.length,
        numberOfChannels: source.numberOfChannels,
        sampleRate: source.sampleRate
    });
    for (let c = 0; c < source.numberOfChannels; c++) {
        const from = source.getChannelData(c);
        const to = out.getChannelData(c);
        to.set(from);
        for (let i = 0; i < xfade; i++) {
            const at = loop.end - xfade + i;
            const k = i / xfade;
            // 等功率淡化：线性淡化会在中间掉一块能量，听起来像每圈都陷一下。
            const fadeOut = Math.cos(k * Math.PI * 0.5);
            const fadeIn = Math.sin(k * Math.PI * 0.5);
            to[at] = (from[at] * fadeOut) + (from[at - span] * fadeIn);
        }
    }
    byLoop.set(key, out);
    return out;
};

/** 起一个音要的全部东西。内部用，故意摊平成一个对象而不是十几个参数。 */
interface VoiceSpec {
    buffer: AudioBuffer;
    /** 播放倍率，1 = 原速。 */
    rate: number;
    /** 微调，音分。`AudioBufferSourceNode.detune` 直接吃音分。 */
    detune: Cents;
    /** 包络顶点的增益，已经把力度、zone 音量、patch 总音量乘进去了。 */
    peak: number;
    pan: number;
    offset: Frame;
    /** 要放的采样长度；<= 0 表示放到采样结束。 */
    length: Frame;
    loop: {start: Frame; end: Frame; xfade: Frame} | null;
    env: Adsr;
    /**
     * 松键要不要停。鼓是 false：music 积木的「击打 X 0.25 拍」也是整段放完再等
     * 拍子的，走带按音符长度松键时不该把鼓声掐掉。
     */
    gated: boolean;
    filter: FilterSettings | null;
    pitch: Midi;
    /** 滑音的起点倍率；null = 不滑。 */
    glideFrom: number | null;
    glide: Seconds;
    when: Seconds;
    duration: Seconds;
    destination: AudioNode;
}

/**
 * 起一个音，返回它的 `Voice`。
 *
 * 节点在 `source.onended` 里整组 disconnect —— 这是整个模块唯一的回收点。
 */
const startVoice = (spec: VoiceSpec, onEnded: () => void): Voice => {
    const ctx = spec.destination.context;
    const sampleRate = spec.buffer.sampleRate;
    const useLoop = spec.loop !== null;
    const source = ctx.createBufferSource();
    source.buffer = useLoop && spec.loop ? crossfadedLoop(spec.buffer, spec.loop) : spec.buffer;

    if (spec.glideFrom !== null && spec.glide > 0) {
        source.playbackRate.setValueAtTime(spec.glideFrom, spec.when);
        // 指数：滑音听起来匀速，指的是音高匀速，而音高是频率的对数。
        source.playbackRate.exponentialRampToValueAtTime(
            Math.max(spec.rate, 1e-4), spec.when + spec.glide
        );
    } else {
        source.playbackRate.value = spec.rate;
    }
    if (spec.detune !== 0) {
        source.detune.value = spec.detune;
    }
    if (useLoop && spec.loop) {
        source.loop = true;
        source.loopStart = spec.loop.start / sampleRate;
        source.loopEnd = spec.loop.end / sampleRate;
    }

    const env = planEnv(spec.env, spec.peak, spec.when, spec.duration);
    const gain = ctx.createGain();
    scheduleEnv(gain.gain, env);

    let head: AudioNode = gain;
    let filter: BiquadFilterNode | null = null;
    const settings = spec.filter;
    if (settings) {
        filter = ctx.createBiquadFilter();
        filter.type = settings.kind;
        filter.Q.value = settings.resonance;
        // 键盘跟随：1 表示截止频率整个跟着音高走，以中央 C 为支点。
        const tracked = settings.cutoff *
            Math.pow(2, ((spec.pitch - 60) / 12) * settings.keyTrack);
        const top = (ctx.sampleRate / 2) - 1;
        const base = Math.max(10, Math.min(tracked, top));
        if (settings.envAmount === 0) {
            filter.frequency.value = base;
        } else {
            // SamplerPatch 只有一条包络，滤波就跟着它走：envAmount 是 ±4 个八度。
            const swing = (v: number): number =>
                Math.max(10, Math.min(base * Math.pow(2, 4 * settings.envAmount * v), top));
            filter.frequency.setValueAtTime(base, env.when);
            filter.frequency.linearRampToValueAtTime(swing(1), env.attackEnd);
            if (env.decayEnd > env.attackEnd) {
                filter.frequency.linearRampToValueAtTime(swing(spec.env.sustain), env.decayEnd);
            }
            filter.frequency.linearRampToValueAtTime(base, env.releaseEnd);
        }
        source.connect(filter);
        filter.connect(gain);
    } else {
        source.connect(gain);
    }

    let panner: StereoPannerNode | null = null;
    if (spec.pan !== 0) {
        panner = ctx.createStereoPanner();
        panner.pan.value = Math.max(-1, Math.min(1, spec.pan));
        gain.connect(panner);
        head = panner;
    }
    head.connect(spec.destination);

    const playLength = spec.length > 0 ?
        Math.min(spec.length, spec.buffer.length - spec.offset) :
        spec.buffer.length - spec.offset;
    // 不循环时采样自己会先放完，这时候没必要等到 release 结束才 stop。
    const naturalEnd = spec.when + (playLength / sampleRate / Math.max(spec.rate, 1e-4));
    let endsAt = useLoop ? env.releaseEnd : Math.min(env.releaseEnd, naturalEnd);

    let done = false;
    const cleanup = (): void => {
        if (done) {
            return;
        }
        done = true;
        source.onended = null;
        source.disconnect();
        filter?.disconnect();
        gain.disconnect();
        panner?.disconnect();
        onEnded();
    };
    source.onended = cleanup;
    source.start(spec.when, spec.offset / sampleRate);
    source.stop(endsAt);

    /** 从 `at` 起，用 `time` 秒淡到静音，并把 stop 提前。 */
    const fadeOut = (at: Seconds, time: Seconds): void => {
        const level = levelAt(env, at);
        gain.gain.cancelScheduledValues(at);
        gain.gain.setValueAtTime(level, at);
        gain.gain.linearRampToValueAtTime(SILENT, at + time);
        env.releaseStart = at;
        env.releaseEnd = at + time;
        endsAt = at + time;
        try {
            source.stop(endsAt);
        } catch {
            // 已经停过的 source 再 stop 会抛；那就是已经结束了，没事。
        }
    };

    return {
        release(at: Seconds): void {
            // 排包络的时候就按 duration 把 release 排好了，只有提前松键才要重排。
            if (done || !spec.gated || at >= env.releaseStart) {
                return;
            }
            fadeOut(at, env.release);
        },
        steal(at: Seconds): void {
            if (done) {
                return;
            }
            fadeOut(at, STEAL_FADE);
        },
        get endsAt(): Seconds {
            return endsAt;
        },
        /*
         * 弯音和揉弦写这儿。采样器本来就是靠改播放速率变调的，`detune` 是
         * `AudioBufferSourceNode` 自带的、以音分为单位的那个参数，和 `rate`
         * 相乘，不会打架。
         */
        detune: source.detune
    };
};

/**
 * 一个音高 + 力度落在哪个音区。
 *
 * 命中多个时取**最匹配**的：先看根音离得近不近（离根音越近，变调越少，音色越
 * 像），再看力度层窄不窄（窄的是更专门的那一层），最后取音区窄的。力度层正常
 * 是互不重叠的，只有用户手动拖出重叠时才走到后面两条。
 *
 * @param patch 音色定义。
 * @param pitch MIDI 音高。
 * @param velocity 力度，0~127。
 * @returns 命中的音区；一个都不命中返回 null（调用方应当不发声，而不是硬找一个）。
 */
export const zoneFor = (patch: SamplerPatch, pitch: Midi, velocity: number): Zone | null => {
    let best: Zone | null = null;
    for (const zone of patch.zones) {
        if (pitch < zone.lo || pitch > zone.hi) {
            continue;
        }
        if (velocity < zone.velLo || velocity > zone.velHi) {
            continue;
        }
        if (!best) {
            best = zone;
            continue;
        }
        const near = Math.abs(pitch - zone.root) - Math.abs(pitch - best.root);
        if (near < 0) {
            best = zone;
            continue;
        }
        if (near > 0) {
            continue;
        }
        const vel = (zone.velHi - zone.velLo) - (best.velHi - best.velLo);
        if (vel < 0 || (vel === 0 && (zone.hi - zone.lo) < (best.hi - best.lo))) {
            best = zone;
        }
    }
    return best;
};

/**
 * 给一批只知道根音的采样铺音区。
 *
 * 按根音排序，相邻两个音区的边界取两个根音的**中点**。取音高的算术中点就是频率
 * 的几何中点 —— 音高本身已经是对数刻度了，不用再开方一次。首尾延伸到 0 和 127，
 * 这样键盘上不会有按下去没声音的洞。
 *
 * @param zones 除 `lo` `hi` 之外都填好的音区；顺序随意。
 * @returns 补上 `lo` `hi` 的新数组，按根音升序。入参不会被改动。
 */
export const autoLayout = (zones: Omit<Zone, 'lo' | 'hi'>[]): Zone[] => {
    const sorted = [...zones].sort((a, b) => a.root - b.root);
    return sorted.map((zone, i) => {
        const prev = sorted[i - 1];
        const next = sorted[i + 1];
        return {
            ...zone,
            lo: prev ? Math.floor((prev.root + zone.root) / 2) + 1 : 0,
            hi: next ? Math.floor((zone.root + next.root) / 2) : 127
        };
    });
};

/**
 * 造一个采样器实例。
 *
 * @param patch 音区表 + 包络 + 滤波。**play 的时候才读**，所以调用方可以在拿到
 *              player 之后再往 `patch.zones` 上补循环点（出厂乐器就是这么干的）。
 * @param resolve 拿采样：给 `Zone.soundId`，还 AudioBuffer。工程里的采样是异步
 *                加载的，还没到就返回 null —— 那个音就不发声，不是报错。
 * @returns 一个 `InstrumentPlayer`。`ready` 表示每个音区的采样都在手上了；
 *          `whenReady()` 会**轮询**等它们到齐（`resolve` 是同步的，没有通知机制），
 *          最多等 15 秒，超时也是 resolve 而不是 reject —— UI 不该被它挂住。
 */
export const createSampler = (
    patch: SamplerPatch,
    resolve: (soundId: string) => AudioBuffer | null
): InstrumentPlayer => {
    const active: Voice[] = [];
    let lastRate: number | null = null;
    let disposed = false;

    const allResolved = (): boolean =>
        patch.zones.length > 0 && patch.zones.every(z => resolve(z.soundId) !== null);

    const play: VoiceFactory = (pitch, velocity, when, duration, destination) => {
        if (disposed) {
            return null;
        }
        const zone = zoneFor(patch, pitch, velocity);
        if (!zone) {
            return null;
        }
        const buffer = resolve(zone.soundId);
        if (!buffer) {
            return null;
        }

        const offset = Math.max(0, Math.min(zone.start, buffer.length - 1));
        const end = zone.end > offset ? Math.min(zone.end, buffer.length) : buffer.length;
        const length = end - offset;
        // 鼓组模式不做音高伸缩：一个键一个采样，原速放，见设计文档 §9.4。
        const rate = patch.drumKit ? 1 : rateFor(pitch - zone.root);
        const playSeconds = length / buffer.sampleRate / Math.max(rate, 1e-4);
        // 鼓不因为音符短就被掐掉 —— music 积木的 `play drum for 0.25 beats` 也是
        // 整段放完再等拍子，掐一半的鼓声听起来是坏的。
        const noteSeconds = patch.drumKit ? playSeconds : duration;
        // 只有音符真的比采样长才循环：短音符走循环白白多复制一份采样。
        const loop = zone.loop && !patch.drumKit && noteSeconds > playSeconds ? zone.loop : null;

        if (active.length >= MAX_VOICES) {
            const oldest = active.shift();
            oldest?.steal(when);
        }

        const glideFrom = !patch.drumKit && patch.glide > 0 ? lastRate : null;
        lastRate = rate;

        const voice = startVoice({
            buffer,
            rate,
            detune: zone.tune,
            peak: (Math.max(velocity, 0) / 127) * zone.gain * patch.level,
            pan: zone.pan,
            offset,
            length,
            loop,
            env: patch.ampEnv,
            gated: !patch.drumKit,
            filter: filterIsOpen(patch.filter) ? null : patch.filter,
            pitch,
            glideFrom,
            glide: patch.glide,
            when,
            duration: noteSeconds,
            destination
        }, () => {
            const at = active.indexOf(voice);
            if (at >= 0) {
                active.splice(at, 1);
            }
        });
        active.push(voice);
        return voice;
    };

    return {
        play,
        get ready(): boolean {
            return allResolved();
        },
        whenReady(): Promise<void> {
            if (allResolved()) {
                return Promise.resolve();
            }
            return new Promise<void>(done => {
                const started = Date.now();
                const timer = setInterval(() => {
                    if (allResolved() || disposed || Date.now() - started > 15000) {
                        clearInterval(timer);
                        done();
                    }
                }, 120);
            });
        },
        dispose(): void {
            disposed = true;
            // steal(0) 里的时刻会被 Web Audio 钳到 currentTime，等于"立刻淡出"。
            for (const voice of [...active]) {
                voice.steal(0);
            }
            active.length = 0;
        }
    };
};
