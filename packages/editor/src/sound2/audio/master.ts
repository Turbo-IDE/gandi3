/*
 * 主输出：所有轨道汇总之后、送到扬声器之前的那一段。
 *
 * 上一版这里什么都没有 —— 每条轨道的声像器直接接 `destination`。后果是三件
 * 事：没有主音量；十几条轨一起响必然削顶，而削顶在数字域里是最难听的一种失真；
 * 看不出哪条轨在出声。这个文件把这三件事一次补上。
 *
 * ## 为什么防爆音是"软削"而不是真正的限幅器
 *
 * 直觉的做法是拿 `DynamicsCompressorNode` 当限幅器。它在实时播放时没问题，
 * **但导出那条路是分段渲染的**（`render.ts`，一段一个 OfflineAudioContext），
 * 而压缩器是有状态的：每一段开头它的增益衰减都从零开始，段与段的接缝上就会
 * 冒出一下。段之间还有重叠相加，两段各自压过一遍再相加，结果和整首一次压完
 * 也不是一回事。
 *
 * 所以这里用 `WaveShaperNode` 做**无状态**的软削：同一条曲线，实时和离线逐样本
 * 完全一致，分不分段都无所谓，也没有前瞻延迟。代价是它靠"把峰顶弯下去"而不是
 * "把整体音量压下来"，推得很过时听感是变暖/变糊而不是变小 —— 但它的定位本来
 * 就是安全带，不是音色处理。真要做母带级的限幅器，那是另一件事。
 *
 * 曲线在 |x| ≤ `KNEE` 之内是**严格的直通**（斜率 1，而且 WaveShaper 在直线段上
 * 线性插值是精确的，没有查表误差），只有超过 KNEE 才开始弯。所以正常音量下它
 * 一点影响都没有。
 *
 * ## 电平表为什么在软削之前
 *
 * 表要说的是"你送进来多大"，不是"削完剩多大"。挂在软削之后的话，一推爆表就
 * 顶死在满格，用户反而看不出自己过了多少。挂在推子之后、软削之前，表上的读数
 * 和"过载灯亮不亮"是同一个数，逻辑只有一条。
 */

import type {Effect, Unit} from '../model/types';
import {buildEffectChain} from './effects';

/* ======================================================================
 * 电平表
 * ==================================================================== */

/** 一支电平表。挂在图上的一个 AnalyserNode，加一个"读一次"的方法。 */
export interface Meter {
    /** 接进来的那个节点。调用方把要测的东西接到它上面。 */
    node: AnalyserNode;
    /**
     * 读一次瞬时电平，都是 0~1 的线性值。
     *
     * `peak` 是这一窗里的最大绝对值，`rms` 是均方根。两个都要：峰值决定会不会
     * 削顶，有效值才对应人耳觉得的响度，只画一个的表都是残的。
     */
    read(): {peak: number; rms: number};
    dispose(): void;
}

/**
 * 建一支电平表。
 *
 * `fftSize` 取 1024 —— 44.1 kHz 下大约 23 ms 一窗。再短的话 60 Hz 的贝斯一个
 * 周期都装不下，读数会随波形相位上下跳；再长就跟不上鼓点了。
 *
 * ⚠️ 只在实时那条路上建。离线渲染挂分析器纯属浪费：没有人在渲染过程中看表，
 * 而每一个 AnalyserNode 都要在渲染线程上多拷一遍数据。
 */
export const createMeter = (ac: BaseAudioContext): Meter => {
    const node = ac.createAnalyser();
    node.fftSize = 1024;
    /* 分析器自带的时域平滑只对频域有效，时域这条路要自己算，所以关掉。 */
    node.smoothingTimeConstant = 0;
    const buf = new Float32Array(node.fftSize);
    return {
        node,
        read: () => {
            node.getFloatTimeDomainData(buf);
            let peak = 0;
            let sum = 0;
            for (let i = 0; i < buf.length; i++) {
                const v = buf[i];
                const a = v < 0 ? -v : v;
                if (a > peak) {
                    peak = a;
                }
                sum += v * v;
            }
            return {peak, rms: Math.sqrt(sum / buf.length)};
        },
        dispose: () => node.disconnect()
    };
};

/* ======================================================================
 * 软削曲线
 * ==================================================================== */

/** 拐点。到这儿为止完全直通，超过才开始弯。−3 dBFS 附近。 */
const KNEE = 0.7;
/**
 * 曲线覆盖到输入的几倍。
 *
 * `WaveShaperNode` 永远把输入的 [−1, 1] 映到整张表，超出这个范围的样本**钳到
 * 表的两端**。所以想让 |x| = 3 也能被正确地弯下去，必须先把输入缩小到 1/DRIVE
 * 再查表，表里存的是"缩小前那个值该输出多少"。不做这一步的话，超过 1 的样本
 * 会被钳成一个常数 —— 那就是最难听的那种硬削，等于没做。
 */
const DRIVE = 4;
const TABLE = 8192;

/** 一个样本的软削。`|x| ≤ KNEE` 原样返回，之后用 tanh 平滑地趋近 1。 */
const softClip = (x: number): number => {
    const a = x < 0 ? -x : x;
    if (a <= KNEE) {
        return x;
    }
    const over = (a - KNEE) / (1 - KNEE);
    /*
     * `tanh` 在 0 处的导数是 1，所以拐点两侧斜率连续 —— 曲线上没有折角，
     * 听感上也就没有"到某个音量突然变了个音色"的那道坎。
     */
    const y = KNEE + ((1 - KNEE) * Math.tanh(over));
    return x < 0 ? -y : y;
};

/*
 * 建一张软削曲线表。整个模块只建一次，所有上下文共用同一份。
 *
 * 不写显式返回类型：`Float32Array` 在新版 lib 里是泛型的，写成 `Float32Array`
 * 会被推成 `Float32Array<ArrayBufferLike>`，而 `WaveShaperNode.curve` 要的是
 * `Float32Array<ArrayBuffer>` —— 让它自己从 `new Float32Array(n)` 推就对了。
 */
const curve = (() => {
    const out = new Float32Array(TABLE);
    for (let i = 0; i < TABLE; i++) {
        /* i 从 0 到 TABLE−1 对应输入 −1 到 1，再按 DRIVE 还原成真实幅度。 */
        const x = (((i / (TABLE - 1)) * 2) - 1) * DRIVE;
        out[i] = softClip(x);
    }
    return out;
})();

/* ======================================================================
 * 主链
 * ==================================================================== */

export interface MasterChain {
    /** 各条轨道接这里。 */
    input: GainNode;
    setVolume(v: Unit): void;
    /** 主输出上的效果。排在主推子之前，理由见 `MasterSettings.effects`。 */
    setEffects(fx: Effect[]): void;
    /** 防爆音开关。关掉就是直连，一个节点都不经过。 */
    setLimiter(on: boolean): void;
    /** 实时那条路才有；离线是 null。 */
    meter: Meter | null;
    dispose(): void;
}

/** 改主音量的时间常数。和轨道推子一样，直接赋值会"啪"一声。 */
const GLIDE = 0.015;

/**
 * 建一条主输出链，接到 `destination` 上。
 *
 *     各轨道 → input → 主推子 → [电平表] → [软削] → destination
 *
 * 实时和导出**必须共用这一条**，否则导出来的和听到的不是一个东西 —— 上一版
 * 就是两边各接各的，那是这一层最容易埋进去的坑。
 *
 * 节点全部从 `destination.context` 建，不碰 `context.ts` 的 `ctx()`：离线渲染
 * 时传进来的是 OfflineAudioContext 上的节点，跨上下文的节点连不起来。
 */
export const createMasterChain = (
    destination: AudioNode,
    opts?: {
        /** 建电平表吗。离线渲染不要。 */
        meter?: boolean;
        volume?: Unit;
        limiter?: boolean;
        effects?: Effect[];
    }
): MasterChain => {
    const ac = destination.context;
    const input = ac.createGain();
    const volume = ac.createGain();
    const shaper = ac.createWaveShaper();
    /* 查表前先缩小 DRIVE 倍，理由见 DRIVE 那条注释。 */
    const pre = ac.createGain();
    pre.gain.value = 1 / DRIVE;
    shaper.curve = curve;
    /* 不要过采样：软削只在峰顶那一点点弯，2 倍过采样换来的那点混叠改善，
       抵不过它在每一帧上多花的时间 —— 这条链是全曲每一个样本都要过的。 */
    shaper.oversample = 'none';

    const meter = opts?.meter ? createMeter(ac) : null;
    /*
     * 效果链插在入口和推子之间。
     *
     * `input` 单独一个节点而不是直接拿链头当入口，理由和轨道总线那边一样：
     * 效果表随时会被改，重建链时**不能让已经接进来的轨道断掉**。
     */
    let chain = buildEffectChain(opts?.effects ?? [], volume);
    input.connect(chain.input);
    /* 表是**旁路**接的（tap），不在主通路上 —— 分析器不改信号，但把它串进
       通路会多一次拷贝，而且它一旦被断开，声音就跟着没了。 */
    if (meter) {
        volume.connect(meter.node);
    }

    let limiting = false;
    const route = (on: boolean): void => {
        volume.disconnect();
        if (meter) {
            volume.connect(meter.node);
        }
        if (on) {
            volume.connect(pre);
            pre.connect(shaper);
            shaper.connect(destination);
        } else {
            pre.disconnect();
            shaper.disconnect();
            volume.connect(destination);
        }
        limiting = on;
    };
    route(opts?.limiter ?? true);

    let level = opts?.volume ?? 1;
    /* 和轨道推子同一条规矩：滑块取平方才接近人耳觉得的"一半"。 */
    volume.gain.value = level * level;

    return {
        input,
        setVolume: v => {
            level = Math.min(1, Math.max(0, v));
            volume.gain.setTargetAtTime(level * level, ac.currentTime, GLIDE);
        },
        setEffects: fx => {
            // 先断开再拆，和轨道总线同一条规矩：拆到一半的链上还有信号会响一下。
            input.disconnect();
            chain.dispose();
            chain = buildEffectChain(fx, volume);
            input.connect(chain.input);
        },
        setLimiter: on => {
            if (on !== limiting) {
                route(on);
            }
        },
        meter,
        dispose: () => {
            input.disconnect();
            chain.dispose();
            volume.disconnect();
            pre.disconnect();
            shaper.disconnect();
            meter?.dispose();
        }
    };
};
