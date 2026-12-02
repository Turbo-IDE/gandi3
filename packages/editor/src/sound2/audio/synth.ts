/*
 * 内置合成器：双振荡器减法合成 + 一点 FM（设计文档 §8）。
 *
 * 信号从左流到右，和面板上画的那张图一一对应：
 *
 *   OSC1 ─┐                        ┌── LFO1 ──┐
 *   OSC2 ─┼─▶ 混合 ─▶ 滤波器 ─▶ 放大器 ─▶ 输出 │  目标：音高/滤波/音量/声像
 *   噪声 ─┘             ▲          ▲          │
 *                    滤波包络    音量包络 ◀────┘
 *
 * 全部是浏览器原生节点 —— 没有 AudioWorklet，没有 WASM。Web Audio 最漂亮的
 * 设计就是 AudioParam 本身可以被音频信号驱动：FM 只是
 * `osc1.connect(osc2.frequency)`，齐奏只是把同一个波形开 n 份各自离调几音分。
 *
 * 这个文件里最容易出事的是**回收**。一个音符十几个节点，release 走完不
 * disconnect 的话，播十分钟整页就卡死 —— 这是 Web Audio 合成器最经典的内存
 * 泄漏。所以每个音符的节点全部记在 `nodes` 里，由 source 的 onended 一把拆掉，
 * 另外还挂了一个 setTimeout 兜底（onended 在"stop 时刻早于 start 时刻"这种
 * 边界情况下各浏览器行为不完全一致）。
 *
 * 另一件容易出事的是**包络值**。松键的时刻在未来，那一刻 AudioParam 是多少
 * 我们读不到（`cancelAndHoldAtTime` Firefox 长期没有）。所以这里的包络全部
 * 有一份**解析解**：知道 note-on 时刻和 ADSR 就能算出任意时刻的值，松键和
 * 抢占都拿这个算出来的值当起点，不依赖任何浏览器扩展 API。
 */

import type {
    Adsr, InstrumentPlayer, LfoSettings, Midi, OscSettings, Seconds,
    SynthPatch, Voice, VoiceFactory
} from '../model/types';

/* ======================================================================
 * 常量与小工具
 * ==================================================================== */

/** 复音上限。一个音符不管开几份齐奏都只算一个。 */
const MAX_VOICES = 32;

/** 抢占时的淡出长度。再短就是"啪"一声，再长就抢不动了。 */
const STEAL_FADE: Seconds = 0.01;

/** 滤波包络的调制范围：envAmount = 1 表示把截止往上推 4 个八度。 */
const ENV_OCTAVES = 4;

/** 噪声循环缓冲的长度。够长到听不出周期性，又不至于吃内存。 */
const NOISE_SECONDS = 2;

/** 低通/高通的 Q 上限。BiquadFilterNode 这两种滤波的 Q 是**分贝**，24 dB 已经很尖了。 */
const MAX_PEAK_DB = 24;

/** 带通/陷波的 Q 上限，这两种才是传统意义上的 Q。 */
const MAX_Q = 20;

/** 齐奏合法的副本数。patch 里存的是联合类型，但随机和外部数据都可能是脏的。 */
const UNISONS = [1, 3, 5, 7];

const clamp = (v: number, lo: number, hi: number): number =>
    (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);

const midiToHz = (m: Midi): number => 440 * Math.pow(2, (m - 69) / 12);

/**
 * 当前速度，LFO 同步用。
 *
 * 契约里 `createSynth` 只收一个 patch，拿不到乐谱，所以速度走这个模块级的值：
 * 走带在开始播放前设一次就行，没人设就按 120 走（大部分工程就是 120）。
 */
let tempoBpm = 120;

/**
 * 告诉合成器当前速度，`LfoSettings.sync` 为真的 LFO 据此折算频率。
 *
 * 不设也能用 —— 兜底 120 BPM。走带（audio/transport.ts）在 play() 和改速度时
 * 各调一次即可；已经在响的音符不会改速率，下一个音符才生效。
 *
 * @param bpm 每分钟多少拍，会被夹到 20~400。
 */
export const setSynthTempo = (bpm: number): void => {
    tempoBpm = clamp(bpm, 20, 400);
};

/* ======================================================================
 * 噪声：整个页面共用两段缓冲
 * ==================================================================== */

/**
 * 白噪和粉噪各一段，按采样率缓存。
 *
 * 每个音符现生成一段噪声是很常见的写法，也是很常见的卡顿来源 —— 44.1 kHz 下
 * 两秒就是 88200 次随机数。生成一次全局复用，音符只是开一个 BufferSource 循环。
 */
const noiseCache = new Map<string, AudioBuffer>();

/** 让每个音符从噪声的不同位置起播，用黄金比例步进而不是 Math.random —— 离线渲染要可复现。 */
let noisePhase = 0;

const noiseBuffer = (ctx: BaseAudioContext, color: 'white' | 'pink'): AudioBuffer => {
    const key = `${color}@${ctx.sampleRate}`;
    const hit = noiseCache.get(key);
    if (hit) {
        return hit;
    }

    const length = Math.floor(ctx.sampleRate * NOISE_SECONDS);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    if (color === 'white') {
        for (let i = 0; i < length; i++) {
            data[i] = (Math.random() * 2) - 1;
        }
    } else {
        // Paul Kellett 的经济版粉噪：七个一阶低通并联，误差 ±0.05 dB，
        // 比 Voss-McCartney 少一半运算，听感上没人分得出来。
        let b0 = 0;
        let b1 = 0;
        let b2 = 0;
        let b3 = 0;
        let b4 = 0;
        let b5 = 0;
        let b6 = 0;
        for (let i = 0; i < length; i++) {
            const w = (Math.random() * 2) - 1;
            b0 = (0.99886 * b0) + (w * 0.0555179);
            b1 = (0.99332 * b1) + (w * 0.0750759);
            b2 = (0.96900 * b2) + (w * 0.1538520);
            b3 = (0.86650 * b3) + (w * 0.3104856);
            b4 = (0.55000 * b4) + (w * 0.5329522);
            b5 = (-0.7616 * b5) - (w * 0.0168980);
            data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + (w * 0.5362)) * 0.11;
            b6 = w * 0.115926;
        }
    }

    noiseCache.set(key, buffer);
    return buffer;
};

/* ======================================================================
 * 软削波：最后一道保险
 * ==================================================================== */

/**
 * 一条 |x| < 0.65 时完全是直线、之后平滑压到 ±1 的曲线。
 *
 * 高 Q 的滤波自激、或者 FM 拉满，输出能冲到好几倍满幅；不拦一下就是一声爆音。
 * 直线段留得够宽，正常音量下这个节点等于不存在，不会给音色染色。
 * 曲线数组全页面共用一份 —— WaveShaperNode 只读它。
 */
let clipCurve: Float32Array<ArrayBuffer> | null = null;

const softClipCurve = (): Float32Array<ArrayBuffer> => {
    if (clipCurve) {
        return clipCurve;
    }
    const n = 1025;
    // 类型参数写死成 ArrayBuffer：WaveShaperNode.curve 不收 ArrayBufferLike
    // （SharedArrayBuffer 也算 ArrayBufferLike，但它不能拿来当曲线）。
    const curve: Float32Array<ArrayBuffer> = new Float32Array(n);
    const knee = 0.65;
    for (let i = 0; i < n; i++) {
        const x = ((i / (n - 1)) * 2) - 1;
        const a = Math.abs(x);
        const y = a <= knee ? a : knee + ((1 - knee) * Math.tanh((a - knee) / (1 - knee)));
        curve[i] = x < 0 ? -y : y;
    }
    clipCurve = curve;
    return curve;
};

/* ======================================================================
 * 包络
 * ==================================================================== */

/**
 * 一条正在跑的包络。
 *
 * `base` 是"没有包络时参数应该是多少"（音量包络是 0，滤波包络是键盘跟随后的
 * 截止频率），`peak` 是 attack 顶点。中间的形状：直线 attack + 指数 decay
 * （`setTargetAtTime`，比直线像真的包络）。
 */
interface EnvRun {
    /** 任意时刻的值。松键和抢占都要知道"现在跑到哪了"。 */
    valueAt: (t: Seconds) => number;
    /** 松键，返回 release 走完的绝对时刻。可以重复调用，后一次覆盖前一次。 */
    release: (t: Seconds) => Seconds;
    /** 抢占：10 ms 之内拉回 base。 */
    kill: (t: Seconds) => Seconds;
}

const startEnv = (
    param: AudioParam, env: Adsr, base: number, peak: number, when: Seconds, from: number
): EnvRun => {
    const a = Math.max(0.001, env.attack);
    const d = Math.max(0.001, env.decay);
    const s = clamp(env.sustain, 0, 1);
    const tau = d / 3;
    const sus = base + ((peak - base) * s);

    param.cancelScheduledValues(when);
    param.setValueAtTime(from, when);
    param.linearRampToValueAtTime(peak, when + a);
    param.setTargetAtTime(sus, when + a, tau);

    let releasedAt = Infinity;
    let releaseFrom = 0;
    let rtau = 0.001;

    const valueAt = (t: Seconds): number => {
        if (t >= releasedAt) {
            return base + ((releaseFrom - base) * Math.exp(-(t - releasedAt) / rtau));
        }
        const e = t - when;
        if (e <= 0) {
            return from;
        }
        if (e < a) {
            return from + ((peak - from) * (e / a));
        }
        return sus + ((peak - sus) * Math.exp(-(e - a) / tau));
    };

    const release = (t: Seconds): Seconds => {
        const at = Math.max(t, when);
        const v0 = valueAt(at);
        const r = Math.max(0.005, env.release);
        releasedAt = at;
        releaseFrom = v0;
        rtau = r / 4;

        const end = at + r;
        param.cancelScheduledValues(at);
        param.setValueAtTime(v0, at);
        param.setTargetAtTime(base, at, rtau);
        // setTargetAtTime 是指数逼近，永远到不了 base。最后 5 ms 用一段直线收干净，
        // 不然 stop() 的瞬间还剩百分之几的电平，那就是一声"啪"。
        const tail = Math.max(at, end - 0.005);
        param.setValueAtTime(base + ((v0 - base) * Math.exp(-(tail - at) / rtau)), tail);
        param.linearRampToValueAtTime(base, end);
        return end;
    };

    const kill = (t: Seconds): Seconds => {
        const at = Math.max(t, when);
        const v0 = valueAt(at);
        const end = at + STEAL_FADE;
        param.cancelScheduledValues(at);
        param.setValueAtTime(v0, at);
        param.linearRampToValueAtTime(base, end);
        // 抢占之后这条包络不该再被 valueAt 问到别的值。
        releasedAt = at;
        releaseFrom = v0;
        rtau = STEAL_FADE / 4;
        return end;
    };

    return {valueAt, release, kill};
};

/* ======================================================================
 * 一个正在发声的音符
 * ==================================================================== */

interface SynthVoice {
    /** 每次重触发 +1。mono 复用同一组节点时，旧音符发回来的 release 靠它作废。 */
    gen: number;
    startedAt: Seconds;
    endsAt: Seconds;
    pitch: Midi;
    dead: boolean;
    dest: AudioNode;
    retrigger: (pitch: Midi, velocity: number, when: Seconds, duration: Seconds) => void;
    release: (when: Seconds) => void;
    steal: (when: Seconds) => void;
    /** 整个音的音高微调（音分），演奏曲线写这儿。没有振荡器的音（纯噪声）是 null。 */
    detune: AudioParam | null;
}

/* ======================================================================
 * 合成器
 * ==================================================================== */

/**
 * 造一个合成器实例。
 *
 * `patch` 是**按引用读**的：每次起音都重新读一遍字段，所以面板改了旋钮、
 * 只要改的是同一个对象，下一个音符就生效，不必重建实例（正在响的音符不变，
 * 这和硬件合成器的行为一致）。React 那种"每次换新对象"的用法则要重新
 * `createSynth`。
 *
 * 返回的 player 永远是 ready 的 —— 合成器没有要加载的采样。
 *
 * @param patch 一套音色参数，见 `SynthPatch`。
 * @returns 一个 `InstrumentPlayer`；`play()` 的 `destination` 决定用哪个
 *          AudioContext（包括 OfflineAudioContext，离线渲染直接能用）。
 */
export const createSynth = (patch: SynthPatch): InstrumentPlayer => {
    const active: SynthVoice[] = [];
    /** mono 用：上一个还在响的音。 */
    let last: SynthVoice | null = null;
    /** 滑音用：上一个音的音高。mono 和复音都用得上。 */
    let lastPitch: Midi | null = null;
    let disposed = false;

    const lfoHz = (s: LfoSettings): number => (
        // sync 为真时 rate 的含义变成"每拍几个周期"：1 = 一拍一圈，2 = 八分音符，
        // 0.25 = 四小节一圈。数值越大越快，和不同步时的方向一致，旋钮不会反着走。
        s.sync ? clamp(s.rate, 0.01, 64) * (tempoBpm / 60) : clamp(s.rate, 0.01, 200)
    );

    const build = (
        pitch: Midi, velocity: number, when: Seconds, duration: Seconds, destination: AudioNode
    ): SynthVoice | null => {
        const ctx = destination.context;
        const nyquist = ctx.sampleRate * 0.45;

        const o1 = patch.osc1;
        const o2 = patch.osc2;
        const fm = clamp(patch.fm, 0, 1);
        const lv1 = clamp(o1.level, 0, 1);
        const lv2 = clamp(o2.level, 0, 1);
        const lvN = clamp(patch.noise.level, 0, 1);

        // OSC1 音量为 0 但开着 FM 时它仍然要发声 —— 只是不进混合，只去晃 OSC2。
        const need1 = lv1 > 0 || (fm > 0 && lv2 > 0);
        if (!need1 && lv2 <= 0 && lvN <= 0) {
            return null;   // 三个音源全哑：这不是音色，是静音，不占复音。
        }

        const nodes: AudioNode[] = [];
        const sources: AudioScheduledSourceNode[] = [];

        /* ---- 输出段：放大器 → 颤音 → 声像 → 软削波 → 目的地 ---- */

        const amp = ctx.createGain();
        amp.gain.value = 0;
        nodes.push(amp);
        let tail: AudioNode = amp;

        const wantsTrem = (patch.lfo1.target === 'volume' && patch.lfo1.depth > 0)
            || (patch.lfo2.target === 'volume' && patch.lfo2.depth > 0);
        const wantsPan = (patch.lfo1.target === 'pan' && patch.lfo1.depth > 0)
            || (patch.lfo2.target === 'pan' && patch.lfo2.depth > 0);

        let trem: GainNode | null = null;
        if (wantsTrem) {
            trem = ctx.createGain();
            // 基准电平先降一半，LFO 在上面加减，这样深度拉满也只是从 0 摆到 1，不会削顶。
            trem.gain.value = 1;
            nodes.push(trem);
            tail.connect(trem);
            tail = trem;
        }

        let panner: StereoPannerNode | null = null;
        if (wantsPan) {
            panner = ctx.createStereoPanner();
            nodes.push(panner);
            tail.connect(panner);
            tail = panner;
        }

        const shaper = ctx.createWaveShaper();
        shaper.curve = softClipCurve();
        nodes.push(shaper);
        tail.connect(shaper);
        shaper.connect(destination);

        /* ---- 滤波器 ---- */

        const filter = ctx.createBiquadFilter();
        filter.type = patch.filter.kind;
        // 低通/高通的 Q 是**分贝**（峰值增益），带通/陷波才是传统的 Q。
        // 这两组数量级不一样，同一个旋钮值切了类型就完全不是一回事，所以分开夹。
        filter.Q.value = patch.filter.kind === 'lowpass' || patch.filter.kind === 'highpass'
            ? clamp(patch.filter.resonance, 0, MAX_PEAK_DB)
            : clamp(patch.filter.resonance, 0.1, MAX_Q);
        nodes.push(filter);
        filter.connect(amp);

        /* ---- 混合 ---- */

        const mix = ctx.createGain();
        // 三路音量加起来可能超过 1，超了就整体缩回去 —— 与其在输出削波，不如源头不撞。
        mix.gain.value = 1 / Math.max(1, (need1 ? lv1 : 0) + lv2 + lvN);
        nodes.push(mix);
        mix.connect(filter);

        /* ---- 振荡器 ---- */

        const spawn = (s: OscSettings, level: number, tapTo: AudioNode | null): OscillatorNode[] => {
            const n = UNISONS.indexOf(s.unison) >= 0 ? s.unison : 1;
            const gain = ctx.createGain();
            // 齐奏的 n 份是同一个波形轻微离调，相位很快就散开，功率上按 √n 长而不是 n。
            gain.gain.value = level / Math.sqrt(n);
            nodes.push(gain);
            gain.connect(mix);

            const list: OscillatorNode[] = [];
            for (let i = 0; i < n; i++) {
                const osc = ctx.createOscillator();
                osc.type = s.wave;
                // 把 n 份均匀铺在 ±spread 音分之间；n = 1 时正好落在中间。
                const at = n === 1 ? 0 : ((i / (n - 1)) - 0.5) * 2;
                osc.detune.value = s.detune + (at * clamp(s.spread, 0, 100));

                let into: AudioNode = gain;
                if (n > 1 && s.stereo > 0) {
                    const p = ctx.createStereoPanner();
                    p.pan.value = at * clamp(s.stereo, 0, 1);
                    nodes.push(p);
                    p.connect(gain);
                    into = p;
                }
                osc.connect(into);
                // FM 的抽头在音量之前 —— OSC1 音量拉到 0 也照样能调制 OSC2。
                if (tapTo) {
                    osc.connect(tapTo);
                }
                nodes.push(osc);
                sources.push(osc);
                list.push(osc);
            }
            return list;
        };

        let fmDepth: GainNode | null = null;
        let fmTap: GainNode | null = null;
        if (need1 && fm > 0 && lv2 > 0) {
            fmTap = ctx.createGain();
            fmTap.gain.value = 1 / Math.sqrt(
                UNISONS.indexOf(o1.unison) >= 0 ? o1.unison : 1
            );
            fmDepth = ctx.createGain();
            fmDepth.gain.value = 0;
            nodes.push(fmTap, fmDepth);
            fmTap.connect(fmDepth);
        }

        const oscs1 = need1 ? spawn(o1, lv1, fmTap) : [];
        const oscs2 = lv2 > 0 ? spawn(o2, lv2, null) : [];
        // 这一行就是 FM：AudioParam 本身可以被音频信号驱动。
        if (fmDepth) {
            for (const osc of oscs2) {
                fmDepth.connect(osc.frequency);
            }
        }

        if (lvN > 0) {
            const src = ctx.createBufferSource();
            const buf = noiseBuffer(ctx, patch.noise.color);
            src.buffer = buf;
            src.loop = true;
            const gain = ctx.createGain();
            gain.gain.value = lvN;
            src.connect(gain);
            gain.connect(mix);
            nodes.push(src, gain);
            sources.push(src);
            // 每个音符从不同位置起播，否则重复的音会带上同一段噪声的"沙沙节奏"。
            noisePhase = (noisePhase + 0.6180339887) % 1;
            src.start(when, noisePhase * (buf.duration - 0.05));
        }

        for (const osc of oscs1) {
            osc.start(when);
        }
        for (const osc of oscs2) {
            osc.start(when);
        }

        /* ---- 弯音总线 ---- */

        /*
         * 走带要把演奏曲线（弯音、揉弦）写进 `Voice.detune`，可是一个音在这里是
         * 一把振荡器，没有"一个" detune。所以拉一条常数源接到每个振荡器的
         * detune 上，把它的 `offset` 当成整个音的音高微调交出去。
         *
         * 用 ConstantSourceNode 而不是逐个排自动化：齐奏最多 7 份 × 两个振荡器，
         * 每个控制点要写 14 次，而这样只写一次。齐奏本来的离调是各振荡器
         * `detune.value` 的初值，两者相加，互不干扰。
         */
        let bend: ConstantSourceNode | null = null;
        if (oscs1.length || oscs2.length) {
            bend = ctx.createConstantSource();
            bend.offset.value = 0;
            for (const osc of [...oscs1, ...oscs2]) {
                bend.connect(osc.detune);
            }
            nodes.push(bend);
            sources.push(bend);
            bend.start(when);
        }

        /* ---- LFO ---- */

        const startLfo = (s: LfoSettings, at: Seconds): void => {
            const depth = clamp(s.depth, 0, 1);
            if (depth <= 0) {
                return;
            }
            if (s.target === 'pitch' && !oscs1.length && !oscs2.length) {
                return;
            }
            const osc = ctx.createOscillator();
            osc.type = s.wave;
            osc.frequency.value = lfoHz(s);
            const gain = ctx.createGain();
            osc.connect(gain);
            nodes.push(osc, gain);
            sources.push(osc);

            let amount = 0;
            switch (s.target) {
            case 'pitch':
                // 深度取平方：0.1 只是 12 音分的轻微揉弦，拉满才是一整个八度的怪叫。
                amount = depth * depth * 1200;
                for (const o of [...oscs1, ...oscs2]) {
                    gain.connect(o.detune);
                }
                break;
            case 'filter':
                // 调 detune 不调 frequency：detune 的单位是音分，在对数域上摆动，
                // 听起来才是均匀的"哇哇"，直接加减 Hz 在低频区会摆得太狠。
                amount = depth * 2400;
                gain.connect(filter.detune);
                break;
            case 'volume':
                if (!trem) {
                    return;
                }
                amount = depth * 0.5;
                trem.gain.value = 1 - amount;
                gain.connect(trem.gain);
                break;
            case 'pan':
                if (!panner) {
                    return;
                }
                amount = depth;
                gain.connect(panner.pan);
                break;
            }

            // 起振延迟：先按住 0，到点了用 30 ms 淡入，突然接上会"咔"一下。
            const delay = Math.max(0, s.delay);
            gain.gain.setValueAtTime(0, at);
            if (delay > 0) {
                gain.gain.setValueAtTime(0, at + delay);
            }
            gain.gain.linearRampToValueAtTime(amount, at + delay + 0.03);
            osc.start(at);
        };

        startLfo(patch.lfo1, when);
        startLfo(patch.lfo2, when);

        /* ---- 回收 ---- */

        let torn = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const teardown = (): void => {
            if (torn) {
                return;
            }
            torn = true;
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
            for (const n of nodes) {
                try {
                    n.disconnect();
                } catch {
                    // 已经断开过就算了，这里只是保证不留引用。
                }
            }
            nodes.length = 0;
            voice.dead = true;
            const i = active.indexOf(voice);
            if (i >= 0) {
                active.splice(i, 1);
            }
            if (last === voice) {
                last = null;
            }
        };
        if (sources.length) {
            sources[0].onended = teardown;
        }

        let stopAt = Infinity;
        const scheduleStop = (t: Seconds): void => {
            // 只准往前挪。重复调用 stop() 各浏览器都接受"最后一次为准"，
            // 但已经停掉的节点再 stop 会抛，所以包一层。
            if (t >= stopAt) {
                return;
            }
            stopAt = t;
            for (const s of sources) {
                try {
                    s.stop(t);
                } catch {
                    // 已经停了。
                }
            }
            if (timer !== null) {
                clearTimeout(timer);
            }
            // onended 兜底：stop 时刻早于 start 时刻这种边界情况下它不一定会来。
            timer = setTimeout(teardown, Math.max(0, (t - ctx.currentTime) * 1000) + 250);
        };

        /* ---- 触发 ---- */

        let ampRun: EnvRun | null = null;
        let filtRun: EnvRun | null = null;
        /** 自动松键的时刻。调度器不主动松键时（预览音、忘了调）也不会漏音。 */
        let autoAt = 0;

        const tune = (p: Midi, at: Seconds, from: Midi | null): void => {
            const glide = Math.max(0, patch.glide);
            const pairs: {list: OscillatorNode[]; s: OscSettings}[] = [
                {list: oscs1, s: o1}, {list: oscs2, s: o2}
            ];
            const sliding = glide > 0 && from !== null;
            for (const {list, s} of pairs) {
                const hz = midiToHz(p + (s.octave * 12) + s.semis);
                const was = from === null ? hz : midiToHz(from + (s.octave * 12) + s.semis);
                for (const osc of list) {
                    osc.frequency.cancelScheduledValues(at);
                    if (sliding && was !== hz) {
                        // 指数逼近，glide 秒后到 95%：耳朵听到的滑音就是这个形状。
                        osc.frequency.setValueAtTime(was, at);
                        osc.frequency.setTargetAtTime(hz, at, glide / 3);
                    } else {
                        osc.frequency.setValueAtTime(hz, at);
                    }
                }
            }
            if (fmDepth) {
                // 调制量跟着载波走，不然低音区的 FM 轻得听不见、高音区直接炸。
                const carrier = midiToHz(p + (o2.octave * 12) + o2.semis);
                const depth = fm * fm * 8 * carrier;
                fmDepth.gain.cancelScheduledValues(at);
                if (sliding) {
                    fmDepth.gain.setTargetAtTime(depth, at, glide / 3);
                } else {
                    fmDepth.gain.setValueAtTime(depth, at);
                }
            }
        };

        const trigger = (
            p: Midi, vel: number, at: Seconds, dur: Seconds, from: Midi | null
        ): void => {
            // velocity 按 MIDI 的 0~127 理解（和采样器的 velLo/velHi 一致）。
            // 下限留 0.02：调用方漏传 0 时也别整个音符哑掉。
            const v = clamp((Number.isFinite(vel) ? vel : 100) / 127, 0.02, 1);
            const peak = clamp(patch.level, 0, 1) * Math.pow(v, 1.5) * 0.9;

            tune(p, at, from);

            const cut = clamp(patch.filter.cutoff, 20, nyquist);
            // 键盘跟随：1 表示截止完全跟着音高走（高八度就高八度），以 C4 为基准。
            const keyed = clamp(
                cut * Math.pow(2, clamp(patch.filter.keyTrack, 0, 1) * ((p - 60) / 12)),
                20, nyquist
            );
            const env = clamp(patch.filter.envAmount, -1, 1);
            if (env !== 0) {
                const top = clamp(keyed * Math.pow(2, env * ENV_OCTAVES), 20, nyquist);
                filtRun = startEnv(
                    filter.frequency, patch.filterEnv, keyed, top, at,
                    filtRun ? filtRun.valueAt(at) : keyed
                );
            } else {
                filter.frequency.cancelScheduledValues(at);
                filter.frequency.setValueAtTime(keyed, at);
                filtRun = null;
            }

            ampRun = startEnv(
                amp.gain, patch.ampEnv, 0, peak, at,
                // 重触发（mono 连奏）时从当前电平接着往上爬，不要回 0 —— 回 0 就是一声断点。
                ampRun ? ampRun.valueAt(at) : 0
            );

            autoAt = at + Math.max(0.01, Number.isFinite(dur) ? dur : 0.01);
            const end = ampRun.release(autoAt);
            if (filtRun) {
                filtRun.release(autoAt);
            }
            voice.endsAt = end + 0.01;
            stopAt = Infinity;
            scheduleStop(voice.endsAt);
        };

        const voice: SynthVoice = {
            gen: 0,
            startedAt: when,
            endsAt: when,
            pitch,
            dead: false,
            dest: destination,
            detune: bend ? bend.offset : null,
            retrigger: (p, vel, at, dur) => {
                voice.gen++;
                voice.pitch = p;
                voice.startedAt = at;
                trigger(p, vel, at, dur, lastPitch);
            },
            release: at => {
                if (voice.dead || !ampRun || at >= autoAt) {
                    return;   // 已经排好在更早的时刻松键了，别把它往后拖。
                }
                const end = ampRun.release(at);
                if (filtRun) {
                    filtRun.release(at);
                }
                autoAt = at;
                voice.endsAt = end + 0.01;
                scheduleStop(voice.endsAt);
            },
            steal: at => {
                if (voice.dead || !ampRun) {
                    return;
                }
                const end = ampRun.kill(at);
                if (filtRun) {
                    filtRun.kill(at);
                }
                autoAt = at;
                voice.endsAt = end + 0.002;
                scheduleStop(voice.endsAt);
            }
        };

        trigger(pitch, velocity, when, duration, lastPitch);
        return voice;
    };

    /** 把内部的 voice 包一层再交出去：mono 复用同一组节点时，旧音符的松键必须作废。 */
    const handle = (voice: SynthVoice): Voice => {
        const gen = voice.gen;
        return {
            release: at => {
                if (voice.gen === gen) {
                    voice.release(at);
                }
            },
            steal: at => {
                if (voice.gen === gen) {
                    voice.steal(at);
                }
            },
            get endsAt() {
                return voice.endsAt;
            },
            detune: voice.detune
        };
    };

    const play: VoiceFactory = (pitch, velocity, when, duration, destination) => {
        if (disposed) {
            return null;
        }
        const ctx = destination.context;
        const at = Math.max(0, when);

        for (let i = active.length - 1; i >= 0; i--) {
            if (active[i].dead || active[i].endsAt <= ctx.currentTime) {
                active.splice(i, 1);
            }
        }

        // 单音模式：后按的音打断先按的。节点整组复用，滑音才有得滑。
        if (patch.mono && last && !last.dead && last.endsAt > at && last.dest === destination) {
            const reused = last;
            reused.retrigger(pitch, velocity, at, duration);
            lastPitch = pitch;
            return handle(reused);
        }

        // 超了偷最老的音。淡出 10 ms 再掐，直接断会"啪"。
        while (active.length >= MAX_VOICES) {
            let oldest = 0;
            for (let i = 1; i < active.length; i++) {
                if (active[i].startedAt < active[oldest].startedAt) {
                    oldest = i;
                }
            }
            active[oldest].steal(at);
            active.splice(oldest, 1);
        }

        const voice = build(pitch, velocity, at, duration, destination);
        if (!voice) {
            return null;
        }
        active.push(voice);
        last = voice;
        lastPitch = pitch;
        return handle(voice);
    };

    return {
        play,
        ready: true,
        whenReady: () => Promise.resolve(),
        dispose: () => {
            disposed = true;
            // 复制一份再遍历：steal 会把自己从 active 里摘掉。
            for (const v of [...active]) {
                v.steal(0);
            }
            active.length = 0;
            last = null;
        }
    };
};

/* ======================================================================
 * 随机音色
 * ==================================================================== */

/**
 * 一个线性同余发生器。
 *
 * 不用 Math.random 是为了**可复现**：撞到一个好听的音色，记下种子就能再撞出来，
 * 也能存进工程里。参数取自 Numerical Recipes，周期 2^32，够随机也够便宜。
 */
const lcg = (seed: number): (() => number) => {
    let s = (seed >>> 0) || 1;
    return () => {
        s = ((Math.imul(s, 1664525) + 1013904223) >>> 0);
        return s / 4294967296;
    };
};

/**
 * 撞一个音色出来。
 *
 * 这是设计文档 §8.2 里"学合成器最有效的方式"：先随机撞出一个喜欢的，再回头
 * 一个一个旋钮改，看哪个是哪个。所以它必须**总是出得了声**，不然按十次有八次
 * 是静音，谁也学不到东西。约束有三条：
 *
 *   1. 不静音 —— OSC1 音量至少 0.5；sustain 很低时 decay 一定够长；起音不超过
 *      0.35 秒，听得出音头。
 *   2. 不爆音 —— 共振不顶到自激；低通截止配上负的包络量也不会掉到 200 Hz 以下；
 *      高通不会高到把基音全滤掉。
 *   3. 不难听 —— 两个振荡器的半音差从一张"好听的音程"表里抽，不是 -12~12 均匀
 *      乱撒；LFO 调音高的深度压着，不然全是晕船的声音。
 *
 * @param seed 给了就是确定性的，同一个种子永远是同一个音色；不给按时间随机。
 * @returns 一套可以直接交给 `createSynth` 的参数。
 */
export const randomPatch = (seed?: number): SynthPatch => {
    const rnd = lcg(seed === undefined ? (Date.now() & 0x7fffffff) : seed);

    const range = (lo: number, hi: number): number => lo + (rnd() * (hi - lo));
    /** 对数均匀 —— 频率和时间这两类量，线性抽出来会全挤在高端。 */
    const logRange = (lo: number, hi: number): number =>
        lo * Math.pow(hi / lo, rnd());
    const pick = <T>(list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(rnd() * list.length))];
    const chance = (p: number): boolean => rnd() < p;
    const round = (v: number, step: number): number => Math.round(v / step) * step;

    const waves = ['sawtooth', 'square', 'triangle', 'sine'] as const;
    /** 好听的音程：同度、五度、八度、四度、大小三度。均匀乱抽会撞出一堆小二度。 */
    const intervals = [0, 0, 0, 0, 7, 12, -12, 5, 3, 4, -5];
    const unisons = [1, 1, 3, 3, 5, 7] as const;

    const osc = (level: number, lead: boolean): OscSettings => {
        const unison = pick(unisons);
        return {
            wave: pick(waves),
            octave: lead ? pick([0, 0, -1, 1]) : pick([0, -1, -1, -2, 1]),
            semis: lead ? 0 : pick(intervals),
            detune: round(range(-8, 8), 1),
            unison,
            spread: unison === 1 ? 0 : round(range(6, 35), 1),
            stereo: unison === 1 ? 0 : round(range(0.2, 1), 0.05),
            level: round(level, 0.05)
        };
    };

    // OSC1 永远有音量：这是"不出静音"的第一道保证。
    const osc1 = osc(range(0.55, 1), true);
    const osc2 = osc(chance(0.35) ? 0 : range(0.25, 0.9), false);
    const noiseLevel = chance(0.7) ? 0 : round(range(0.05, 0.35), 0.05);

    const kind = pick(['lowpass', 'lowpass', 'lowpass', 'lowpass', 'highpass', 'bandpass'] as const);
    // 包络量为负时截止会往下掉 envAmount*4 个八度，所以先定包络量、再据此定截止下限，
    // 保证最闷的那一刻也还在 200 Hz 以上 —— 低于这个就只剩"嗡"了。
    const envAmount = chance(0.25) ? -round(range(0.1, 0.3), 0.05) : round(range(0, 0.8), 0.05);
    // 截止会被包络推着走 envAmount*4 个八度，所以上下限都得按包络量先折算一遍：
    // 往下掉的那一端不能掉进"只剩嗡嗡"，往上跑的那一端不能跑出人耳
    // —— 一个停在 30 kHz 的带通就是一段静音，比爆音还让人摸不着头脑。
    const climb = Math.pow(2, Math.max(0, envAmount) * ENV_OCTAVES);
    const floor = envAmount < 0 ? 200 / Math.pow(2, envAmount * ENV_OCTAVES) : 200;
    let cutoff: number;
    if (kind === 'highpass') {
        // 高通再往上就把基音也滤没了。
        cutoff = logRange(80, Math.max(120, 900 / climb));
    } else if (kind === 'bandpass') {
        cutoff = logRange(Math.max(180, floor), Math.max(400, 3500 / climb));
    } else {
        cutoff = logRange(Math.max(400, floor), 9000);
    }
    cutoff = Math.round(cutoff);
    const filter = {
        kind,
        cutoff,
        // 低通/高通的 Q 是分贝，带通才是传统 Q，两者数量级不同，上限也不同。
        // 都压在自激线以下 —— 一次爆音就够劝退一个孩子。
        resonance: kind === 'bandpass'
            ? round(range(0.8, 4), 0.1)
            : round(range(0, 9), 0.5),
        envAmount,
        keyTrack: round(range(0, 0.7), 0.05)
    } as const;

    const attack = chance(0.55) ? round(range(0.001, 0.03), 0.001) : round(range(0.05, 0.35), 0.01);
    const sustain = round(range(0, 1), 0.05);
    const ampEnv: Adsr = {
        attack,
        // sustain 低就是"拨弦"，那就得给足 decay，不然音符还没听清就没了。
        decay: sustain < 0.15 ? round(range(0.25, 1.4), 0.01) : round(range(0.05, 0.9), 0.01),
        // 起音慢的音色必须有持续段，不然爬到一半就开始掉，等于没声音。
        sustain: attack > 0.12 ? Math.max(0.4, sustain) : sustain,
        release: round(range(0.05, 1.5), 0.01)
    };

    const filterEnv: Adsr = {
        attack: chance(0.7) ? round(range(0.001, 0.05), 0.001) : round(range(0.05, 0.3), 0.01),
        decay: round(range(0.05, 1.2), 0.01),
        sustain: round(range(0, 1), 0.05),
        release: round(range(0.05, 1), 0.01)
    };

    const lfo = (on: boolean): LfoSettings => {
        const target = pick(['pitch', 'filter', 'filter', 'volume', 'pan'] as const);
        const sync = chance(0.3);
        // 音高抖太狠就是晕船，音量抖到底就是断续 —— 这两个目标的深度单独压。
        const cap = target === 'pitch' ? 0.3 : (target === 'volume' ? 0.65 : 1);
        return {
            wave: pick(waves),
            rate: sync ? pick([0.25, 0.5, 1, 2, 4] as const) : round(logRange(0.15, 9), 0.05),
            sync,
            depth: on ? round(range(0.1, cap), 0.05) : 0,
            target,
            delay: chance(0.6) ? 0 : round(range(0.05, 0.6), 0.05)
        };
    };

    return {
        osc1,
        osc2,
        noise: {color: chance(0.5) ? 'white' : 'pink', level: noiseLevel},
        fm: chance(0.6) || osc2.level <= 0 ? 0 : round(range(0.04, 0.45), 0.01),
        filter: {...filter},
        ampEnv,
        filterEnv,
        lfo1: lfo(chance(0.55)),
        lfo2: lfo(chance(0.25)),
        glide: chance(0.8) ? 0 : round(range(0.02, 0.2), 0.01),
        mono: chance(0.15),
        level: round(range(0.6, 0.9), 0.05)
    };
};
