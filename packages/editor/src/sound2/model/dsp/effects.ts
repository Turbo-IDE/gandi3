/*
 * 一键效果：回声、混响、变速、机器人、电话……
 *
 * 这些是**破坏性**的编辑，不是 `Effect` 那种挂在轨道上实时算的效果链。区别是
 * 用途：效果链是"这条轨听起来该是什么样"，随时能关；这里是"把这一段声音改成
 * 那样"，改完就是新的采样，靠撤销栈退回去。原版 Scratch 的声音编辑器给的就是
 * 这一类（更快 / 更慢 / 回声 / 机器人 / 更响 / 更轻 / 反转），这里是同一套加几个。
 *
 * ## 三条规矩
 *
 * 1. **纯函数，进来的不改。** 收 `Float32Array[]`（每声道一条）返回新的一批，
 *    调用方（`model/clip.ts` 的 `mapRangeSamples`）负责把结果splice 回文档。
 *    参数一律带默认值 —— 界面上是"一键"，没有旋钮。
 *
 * 2. **长度可以变。** 回声要留出尾巴、变速会整段伸缩。`replaceRange` 会把后面
 *    的剪辑整体挪开，所以这里放心返回不同长度。
 *
 * 3. **不许削顶。** 每个会加大振幅的效果末尾都过一次 `guard()`：超过 1 就整体
 *    缩回去。数字音频削顶是不可逆的"滋啦"声，而用户按的是一个写着"回声"的
 *    按钮，他没同意接受失真。
 *
 * ## 为什么不用 OfflineAudioContext
 *
 * 用它当然能写得更短（ConvolverNode、DelayNode 现成的）。但它是**异步**的，
 * 而这些编辑要进撤销栈 —— 撤销栈里的命令必须能同步重放（`model/doc.ts` 的
 * `Command.apply`）。异步的命令一旦混进去，"撤销之后重做"的时序就没法保证了。
 * 这里的算法都很轻，同步跑一秒钟的音频在毫秒级。
 */

import type {Seconds} from '../types';

/** 每声道一条采样。所有函数的输入输出都是它。 */
export type Channels = Float32Array[];

/**
 * 防削顶：峰值超过 1 就整体缩回 0.99。
 *
 * 整体缩而不是逐样本夹：逐样本夹（hard clip）会把波峰削平，那是失真；整体缩
 * 只是变轻一点，波形还是那个波形。
 */
const guard = (channels: Channels): Channels => {
    let peak = 0;
    for (const data of channels) {
        for (let i = 0; i < data.length; i++) {
            const v = Math.abs(data[i]);
            if (v > peak) {
                peak = v;
            }
        }
    }
    if (peak <= 1) {
        return channels;
    }
    const k = 0.99 / peak;
    for (const data of channels) {
        for (let i = 0; i < data.length; i++) {
            data[i] *= k;
        }
    }
    return channels;
};

/** 每声道开一条 `length` 长的新数组。 */
const alloc = (count: number, length: number): Channels =>
    Array.from({length: count}, () => new Float32Array(Math.max(0, Math.round(length))));

/* ======================================================================
 * 回声
 * ==================================================================== */

export interface EchoOpts {
    /** 每一声之间隔多久。 */
    delay?: Seconds;
    /** 每一声比上一声轻多少（0~0.95）。 */
    feedback?: number;
    /** 回声相对原声的音量。 */
    mix?: number;
    /** 尾巴留几声。留太多是几秒钟听不见的尾音，白占长度。 */
    taps?: number;
}

/**
 * 回声。
 *
 * 直接叠加延迟拷贝，不做反馈延迟线 —— 结果一样，而且**尾巴有多长是算得出来
 * 的**（`taps × delay`），可以据此把段落延长到正好装下最后一声。反馈延迟线的
 * 尾巴是渐近的，只能拍脑袋截一刀。
 *
 * 默认 0.22 秒 / 衰减 0.42 / 四声：短到能听出是"回声"而不是"又放了一遍"，
 * 长到在一句话上听得清楚。
 */
export const echo = (channels: Channels, rate: number, opts: EchoOpts = {}): Channels => {
    const delay = Math.max(0.01, opts.delay ?? 0.22);
    const feedback = Math.min(0.95, Math.max(0, opts.feedback ?? 0.42));
    const mix = Math.max(0, opts.mix ?? 0.9);
    const taps = Math.max(1, Math.round(opts.taps ?? 4));
    const step = Math.round(delay * rate);
    const length = (channels[0]?.length ?? 0) + (step * taps);
    const out = alloc(channels.length, length);

    for (let c = 0; c < channels.length; c++) {
        const src = channels[c];
        const dst = out[c];
        dst.set(src);
        let gain = feedback * mix;
        for (let tap = 1; tap <= taps; tap++) {
            const at = step * tap;
            for (let i = 0; i < src.length; i++) {
                dst[at + i] += src[i] * gain;
            }
            gain *= feedback;
        }
    }
    return guard(out);
};

/* ======================================================================
 * 混响
 * ==================================================================== */

/**
 * 梳状滤波器的四条延迟（秒）和全通的两条。
 *
 * Schroeder 那套经典值，互质是重点 —— 成整数倍的话回声会叠在一起，听起来是
 * "咚咚咚"的颤音而不是空间。
 */
const COMBS: Seconds[] = [0.0297, 0.0371, 0.0411, 0.0437];
const ALLPASS: Seconds[] = [0.005, 0.0017];

export interface ReverbOpts {
    /** 空间大小，0~1。越大衰减越慢。 */
    size?: number;
    /** 湿声比例。 */
    mix?: number;
}

/**
 * 混响。
 *
 * Schroeder：四个并联梳状 + 两个串联全通。三十行，没有脉冲响应要下载，听起来
 * 是个正经的房间。要更好的（板式、大厅）那是效果链那一层的事，不是一键按钮。
 *
 * 尾巴留 `size` 秒 —— 和衰减时间对得上，不然混响会被段落末尾一刀切断，那一下
 * 听得非常清楚。
 */
export const reverb = (channels: Channels, rate: number, opts: ReverbOpts = {}): Channels => {
    const size = Math.min(1, Math.max(0.05, opts.size ?? 0.5));
    const mix = Math.min(1, Math.max(0, opts.mix ?? 0.35));
    const tail = Math.round(rate * (0.6 + (size * 1.6)));
    const length = (channels[0]?.length ?? 0) + tail;
    const out = alloc(channels.length, length);
    const feedback = 0.7 + (size * 0.28);

    for (let c = 0; c < channels.length; c++) {
        const src = channels[c];
        const dst = out[c];
        const wet = new Float32Array(length);

        for (let k = 0; k < COMBS.length; k++) {
            // 每个声道错开一点，两边的尾巴才不会一模一样（那样听着是单声道）。
            const n = Math.max(1, Math.round((COMBS[k] + (c * 0.0013)) * rate));
            const line = new Float32Array(n);
            let at = 0;
            let damp = 0;
            for (let i = 0; i < length; i++) {
                const input = i < src.length ? src[i] : 0;
                const delayed = line[at];
                wet[i] += delayed;
                // 一阶低通：高频衰减得快，这是"房间"和"金属罐子"的区别。
                damp = (delayed * 0.6) + (damp * 0.4);
                line[at] = input + (damp * feedback);
                at = (at + 1) % n;
            }
        }

        for (const ms of ALLPASS) {
            const n = Math.max(1, Math.round(ms * rate));
            const line = new Float32Array(n);
            let at = 0;
            for (let i = 0; i < length; i++) {
                const delayed = line[at];
                const input = wet[i];
                wet[i] = -input + delayed;
                line[at] = input + (delayed * 0.5);
                at = (at + 1) % n;
            }
        }

        const scale = mix / COMBS.length;
        for (let i = 0; i < length; i++) {
            dst[i] = (i < src.length ? src[i] * (1 - (mix * 0.4)) : 0) + (wet[i] * scale);
        }
    }
    return guard(out);
};

/* ======================================================================
 * 变速
 * ==================================================================== */

/**
 * 改播放速度，音调跟着变 —— 和原版 Scratch 的「更快 / 更慢」一样。
 *
 * 线性插值重采样。想要"变速不变调"得上相位声码器，那是另一个量级的东西，而且
 * 在短音效上（这个编辑器的主要素材）反而会有金属味。这里明说它连音调一起改。
 *
 * @param rate 速度倍数。1.35 = 快三分之一，0.75 = 慢四分之一
 */
export const speed = (channels: Channels, _sampleRate: number, rate = 1.35): Channels => {
    const k = Math.min(4, Math.max(0.25, rate));
    const src0 = channels[0];
    if (!src0 || k === 1) {
        return channels;
    }
    const length = Math.max(1, Math.round(src0.length / k));
    const out = alloc(channels.length, length);
    for (let c = 0; c < channels.length; c++) {
        const src = channels[c];
        const dst = out[c];
        for (let i = 0; i < length; i++) {
            const at = i * k;
            const i0 = Math.floor(at);
            const i1 = Math.min(src.length - 1, i0 + 1);
            const f = at - i0;
            dst[i] = (src[i0] * (1 - f)) + (src[i1] * f);
        }
    }
    return out;
};

/* ======================================================================
 * 机器人
 * ==================================================================== */

/**
 * 机器人声。
 *
 * 环形调制：把声音乘上一个固定频率的正弦。乘法会把每个频率分量搬到
 * `f ± carrier` 两处，于是原来的谐波关系全被打乱 —— 那正是"机器人"这个音色的
 * 来源，也是它为什么听不出原来的音高。
 *
 * 载波 55 Hz：再低是"抖动"，再高就只剩金属噪声、词都听不清了。
 */
export const robot = (channels: Channels, rate: number, carrier = 55): Channels => {
    const w = (2 * Math.PI * carrier) / rate;
    const out = channels.map(src => {
        const dst = new Float32Array(src.length);
        for (let i = 0; i < src.length; i++) {
            // 留 30% 干声，不然辅音全没了，说话变成一串嗡嗡。
            dst[i] = (src[i] * 0.3) + (src[i] * Math.sin(w * i) * 0.9);
        }
        return dst;
    });
    return guard(out);
};

/* ======================================================================
 * 音量
 * ==================================================================== */

/** 整体乘一个倍数。「更响」是 1.4，「更轻」是 0.7。 */
export const gain = (channels: Channels, _rate: number, k = 1.4): Channels =>
    guard(channels.map(src => {
        const dst = new Float32Array(src.length);
        for (let i = 0; i < src.length; i++) {
            dst[i] = src[i] * k;
        }
        return dst;
    }));

/* ======================================================================
 * 电话
 * ==================================================================== */

/** 一阶双二次滤波的系数。手写是因为这里不能用 Web Audio（见文件头）。 */
interface Biquad {
    b0: number; b1: number; b2: number; a1: number; a2: number;
}

const bandpass = (rate: number, hz: number, q: number): Biquad => {
    const w = (2 * Math.PI * hz) / rate;
    const alpha = Math.sin(w) / (2 * q);
    const cos = Math.cos(w);
    const a0 = 1 + alpha;
    return {
        b0: alpha / a0,
        b1: 0,
        b2: -alpha / a0,
        a1: (-2 * cos) / a0,
        a2: (1 - alpha) / a0
    };
};

const runBiquad = (data: Float32Array, f: Biquad): void => {
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < data.length; i++) {
        const x = data[i];
        const y = (f.b0 * x) + (f.b1 * x1) + (f.b2 * x2) - (f.a1 * y1) - (f.a2 * y2);
        x2 = x1;
        x1 = x;
        y2 = y1;
        y1 = y;
        data[i] = y;
    }
};

/**
 * 电话音。
 *
 * 两级带通串起来，把 300 Hz 以下和 3.4 kHz 以上砍掉 —— 那正是电话线的频带。
 * 砍掉低频之后声音会小很多，所以后面补一道增益。
 */
export const telephone = (channels: Channels, rate: number): Channels => {
    const low = bandpass(rate, 900, 0.7);
    const out = channels.map(src => {
        const dst = Float32Array.from(src);
        runBiquad(dst, low);
        runBiquad(dst, low);
        for (let i = 0; i < dst.length; i++) {
            dst[i] *= 3.2;
        }
        return dst;
    });
    return guard(out);
};
