/*
 * 出厂音色。
 *
 * 合成器面板一打开总得有点声音可弹，而且 —— 按设计文档 §8.2 的说法 —— 预设
 * 是这个产品里最好的**教材**：先撞一个喜欢的音色，再回头看它跟别的差在哪个
 * 旋钮上。所以每个预设都带一句 `hint`，直说"这个音色的关键在哪"。那句话是
 * 产品的一部分，面板上直接显示，不是注释也不是 tooltip。
 *
 * 挑预设的两条标准：
 *   1. **必须出得了声** —— 振荡器不能全零，音量包络的持续和衰减不能同时短到
 *      听不见，低通截止不能低到只剩"嗡"。文件末尾那张表就是照这几条排的。
 *   2. **必须互相听得出区别** —— 二十个音色如果有五个都是"锯齿 + 低通"，那
 *      预设库就白做了。所以从正弦到噪声、从 1 毫秒起音到 2.5 秒起音都铺到。
 *
 * 这里只有数据，没有逻辑。真正把它变成声音的是 `audio/synth.ts`。
 * 一个坑写在这里省得每个人再踩一遍：`FilterSettings.resonance` 交给
 * `BiquadFilterNode` 之后，**低通/高通时它的单位是分贝**（0 = 平，12 = 很尖），
 * **带通/陷波时才是传统的 Q**（0.7 = 宽，8 = 窄）。同一个数字换个滤波类型
 * 完全不是一回事，下面的预设是按这个规则调的。
 */

import type {
    Adsr, FilterKind, FilterSettings, LfoSettings, LfoTarget, NoiseSettings,
    OscSettings, OscWave, SamplerPatch, SynthPatch
} from './types';
import {tm} from '@/i18n';

/* ======================================================================
 * 小积木
 *
 * 每个预设都写全 12 个字段的话，这个文件会有一千行，而且一眼看不出两个预设
 * 到底差在哪。所以给每一段一个"中庸的默认"，预设只写它改动的那几个字段 ——
 * 差异一目了然，正好也是 hint 想说的东西。
 * ==================================================================== */

const osc = (wave: OscWave, o: Partial<OscSettings> = {}): OscSettings => ({
    wave,
    octave: 0,
    semis: 0,
    detune: 0,
    unison: 1,
    spread: 0,
    stereo: 0,
    level: 0.8,
    ...o
});

const adsr = (attack: number, decay: number, sustain: number, release: number): Adsr =>
    ({attack, decay, sustain, release});

const filt = (kind: FilterKind, cutoff: number, o: Partial<FilterSettings> = {}): FilterSettings => ({
    kind,
    cutoff,
    resonance: 0,
    envAmount: 0,
    keyTrack: 0,
    ...o
});

const lfo = (target: LfoTarget = 'pitch', o: Partial<LfoSettings> = {}): LfoSettings => ({
    wave: 'sine',
    rate: 5,
    sync: false,
    depth: 0,
    target,
    delay: 0,
    ...o
});

const noise = (color: NoiseSettings['color'], level: number): NoiseSettings => ({color, level});

/** 一张空白底板。每次都新造一份 —— 预设之间共享对象的话，面板改一个会改一片。 */
const base = (): SynthPatch => ({
    osc1: osc('sawtooth'),
    osc2: osc('sawtooth', {level: 0}),
    noise: noise('white', 0),
    fm: 0,
    filter: filt('lowpass', 12000),
    ampEnv: adsr(0.005, 0.2, 0.8, 0.25),
    filterEnv: adsr(0.005, 0.3, 0.3, 0.25),
    lfo1: lfo('pitch'),
    lfo2: lfo('filter'),
    glide: 0,
    mono: false,
    level: 0.8
});

const patch = (o: Partial<SynthPatch>): SynthPatch => ({...base(), ...o});

/* ======================================================================
 * 默认音色
 * ==================================================================== */

/**
 * 新建音色时的起点。
 *
 * 刻意选了个"中庸"的锯齿主音：三份齐奏够厚但不糊，滤波留在中间偏开让每个旋钮
 * 往哪边拧都听得出变化。第一次打开面板的人应该能直接按键盘就有声音，而不是
 * 先找哪里没打开。
 */
export const DEFAULT_SYNTH: SynthPatch = patch({
    osc1: osc('sawtooth', {unison: 3, spread: 12, stereo: 0.4, level: 0.75}),
    osc2: osc('square', {octave: -1, level: 0.35}),
    filter: filt('lowpass', 3000, {resonance: 3, envAmount: 0.35, keyTrack: 0.35}),
    ampEnv: adsr(0.01, 0.25, 0.75, 0.3),
    filterEnv: adsr(0.005, 0.35, 0.35, 0.3),
    level: 0.8
});

/** 采样器和波形编辑器共用的一条"温和"包络：不削音头，松键不留尾巴。 */
export const DEFAULT_ADSR: Adsr = adsr(0.01, 0.15, 0.8, 0.25);

/**
 * 新建采样器音色时的起点。
 *
 * 音区是空的 —— 采样器的入口是"录一声"或"从声音列表选"（设计文档 §9.2），
 * 由那一步往 `zones` 里塞东西。滤波器默认全开：采样本身已经有音色了，
 * 一上来就压掉一半高频只会让人以为录坏了。
 */
export const DEFAULT_SAMPLER: SamplerPatch = {
    zones: [],
    ampEnv: adsr(0.004, 0.1, 1, 0.12),
    filter: filt('lowpass', 20000),
    glide: 0,
    level: 0.9,
    drumKit: false
};

/* ======================================================================
 * 出厂预设
 * ==================================================================== */

/**
 * 出厂预设库。
 *
 * `hint` 是给人看的一句话，面板上直接显示在预设名旁边，说的是**这个音色的
 * 关键在哪个旋钮**，以及"把它调回去会变成什么" —— 后半句才是让人真正学会
 * 那个旋钮的部分。
 *
 * 顺序是编排过的：主音 → 低音 → 铺底 → 短音 → 特色 → 打击，面板从上往下
 * 扫一遍就是一趟"合成器能做什么"的导览。
 */
export const SYNTH_PRESETS: {name: string; hint: string; patch: SynthPatch}[] = [
    {
        name: tm('超级锯主音'),
        hint: tm('关键在 OSC1 的「齐奏」：副本数设为 7、离调 28 音分，厚度主要由此产生。')
            + tm('将离调调回 0，七份声部重合为一份，即变为普通锯齿波。'),
        patch: patch({
            osc1: osc('sawtooth', {unison: 7, spread: 28, stereo: 0.9, level: 0.8}),
            osc2: osc('sawtooth', {octave: -1, unison: 7, spread: 18, stereo: 0.6, level: 0.5}),
            filter: filt('lowpass', 8000, {resonance: 2, envAmount: 0.3, keyTrack: 0.4}),
            ampEnv: adsr(0.01, 0.4, 0.85, 0.4),
            filterEnv: adsr(0.02, 0.5, 0.6, 0.4),
            level: 0.75
        })
    },
    {
        name: tm('口哨主音'),
        hint: tm('关键在两个正弦波的「微调」相差 8 音分：略有差异才有漂移感，相差 0 则是生硬的电子音。')
            + tm('再设置 50 毫秒滑音，听感类似哼唱。'),
        patch: patch({
            osc1: osc('sine', {level: 0.95}),
            osc2: osc('sine', {detune: 8, level: 0.3}),
            filter: filt('lowpass', 9000),
            ampEnv: adsr(0.03, 0.2, 0.95, 0.2),
            lfo1: lfo('pitch', {rate: 5.5, depth: 0.09, delay: 0.25}),
            glide: 0.05,
            mono: true,
            level: 0.8
        })
    },
    {
        name: tm('8-bit 主音'),
        hint: tm('8-bit 的要点是不启用滤波：方波、齐奏 1 份、包络均设为最短，截止保持在最右。')
            + tm('截止向左调低会带有模拟音色，不再是红白机风格。'),
        patch: patch({
            osc1: osc('square', {level: 0.9}),
            osc2: osc('square', {octave: 1, level: 0}),
            filter: filt('lowpass', 18000),
            ampEnv: adsr(0.001, 0.02, 1, 0.02),
            lfo1: lfo('pitch', {rate: 6, depth: 0.06, delay: 0.15}),
            level: 0.7
        })
    },
    {
        name: tm('圆润贝斯'),
        hint: tm('关键在「包络→滤波」：截止压到 700 Hz 时声音较闷，由滤波包络在音头处提升，')
            + tm('形成低频冲击。将包络量调回 0，则只剩一团低频。'),
        patch: patch({
            osc1: osc('sawtooth', {octave: -1, level: 0.9}),
            osc2: osc('square', {octave: -2, level: 0.5}),
            filter: filt('lowpass', 700, {resonance: 6, envAmount: 0.45, keyTrack: 0.3}),
            ampEnv: adsr(0.005, 0.25, 0.55, 0.15),
            filterEnv: adsr(0.002, 0.18, 0.1, 0.15),
            mono: true,
            level: 0.85
        })
    },
    {
        name: tm('Sub 低音'),
        hint: tm('关键在「波形」：正弦波降两个八度，不添加其他成分。')
            + tm('如觉得过于单薄，可少量开启 OSC2 的三角波；过多会使声音浑浊，sub 的作用是铺底而非突出。'),
        patch: patch({
            osc1: osc('sine', {octave: -2, level: 1}),
            osc2: osc('triangle', {octave: -1, level: 0.12}),
            filter: filt('lowpass', 1200),
            ampEnv: adsr(0.008, 0.1, 1, 0.12),
            glide: 0.06,
            mono: true,
            level: 0.9
        })
    },
    {
        name: tm('酸性贝斯'),
        hint: tm('关键在「共振」：设为 12 以上才会出现“哇”音。')
            + tm('搭配单音模式和 60 毫秒滑音可得到 303 的 acid 音色；将共振调回 2 则变为普通贝斯。'),
        patch: patch({
            osc1: osc('sawtooth', {octave: -1, level: 0.95}),
            filter: filt('lowpass', 400, {resonance: 14, envAmount: 0.7, keyTrack: 0.5}),
            ampEnv: adsr(0.003, 0.5, 0.9, 0.08),
            filterEnv: adsr(0.002, 0.25, 0.1, 0.1),
            glide: 0.06,
            mono: true,
            level: 0.75
        })
    },
    {
        name: tm('Wobble 低音'),
        hint: tm('关键在 LFO1 作用于「滤波」并开启「同步」：速率 2 表示每拍调制两次，并跟随曲速。')
            + tm('共振低于 10 时无法形成该音色的口型感，关闭同步则无法对齐节拍。'),
        patch: patch({
            osc1: osc('sawtooth', {unison: 3, spread: 15, stereo: 0.5, level: 0.9}),
            osc2: osc('square', {octave: -1, level: 0.5}),
            filter: filt('lowpass', 500, {resonance: 10, envAmount: 0.5, keyTrack: 0.2}),
            ampEnv: adsr(0.005, 0.2, 1, 0.1),
            lfo1: lfo('filter', {rate: 2, sync: true, depth: 0.85}),
            level: 0.75
        })
    },
    {
        name: tm('温暖铺底'),
        hint: tm('关键在音量包络的「起音」：设为 1 秒以上，才有逐渐涌现的效果。')
            + tm('缩短起音后，同一音色即成为主音。'),
        patch: patch({
            osc1: osc('sawtooth', {unison: 5, spread: 20, stereo: 0.8, level: 0.7}),
            osc2: osc('triangle', {octave: -1, semis: 7, unison: 3, spread: 12, stereo: 0.5, level: 0.5}),
            filter: filt('lowpass', 1800, {resonance: 2, envAmount: 0.4, keyTrack: 0.2}),
            ampEnv: adsr(1.2, 1.5, 0.9, 1.8),
            filterEnv: adsr(1.5, 2, 0.6, 1.5),
            lfo1: lfo('pan', {rate: 0.15, depth: 0.6}),
            level: 0.7
        })
    },
    {
        name: tm('玻璃铺底'),
        hint: tm('关键在将滤波器设为「高通」：滤除全部低频，仅保留高频空气感。')
            + tm('截止越向右越薄，超过 1 kHz 后基本不剩任何内容。'),
        patch: patch({
            osc1: osc('triangle', {unison: 5, spread: 8, stereo: 0.9, level: 0.65}),
            osc2: osc('sine', {octave: 2, semis: 7, level: 0.35}),
            noise: noise('pink', 0.06),
            filter: filt('highpass', 400, {resonance: 2}),
            ampEnv: adsr(0.8, 1.2, 0.8, 1.6),
            lfo1: lfo('filter', {rate: 0.3, depth: 0.35}),
            level: 0.7
        })
    },
    {
        name: tm('弦乐群'),
        hint: tm('关键在 LFO1 的「延迟」：颤音延迟 0.45 秒后才进入，如同真人拉弓时先稳住再揉弦。')
            + tm('延迟设为 0 时，第一个音就开始抖动，听起来不自然。'),
        patch: patch({
            osc1: osc('sawtooth', {unison: 5, spread: 14, stereo: 0.7, level: 0.7}),
            osc2: osc('sawtooth', {detune: 6, unison: 3, spread: 9, stereo: 0.4, level: 0.6}),
            filter: filt('lowpass', 3200, {resonance: 1, envAmount: 0.25, keyTrack: 0.3}),
            ampEnv: adsr(0.25, 0.6, 0.9, 0.7),
            filterEnv: adsr(0.3, 0.8, 0.7, 0.6),
            lfo1: lfo('pitch', {rate: 5, depth: 0.07, delay: 0.45}),
            level: 0.72
        })
    },
    {
        name: tm('铜管'),
        hint: tm('关键在滤波包络的「起音」：设为 90 毫秒左右，音头即有铜管般上扬的冲劲。')
            + tm('将此起音设为 0，同一组参数即变为风琴音色。'),
        patch: patch({
            osc1: osc('sawtooth', {unison: 3, spread: 10, stereo: 0.3, level: 0.8}),
            osc2: osc('sawtooth', {detune: -7, level: 0.6}),
            filter: filt('lowpass', 1200, {resonance: 4, envAmount: 0.55, keyTrack: 0.3}),
            ampEnv: adsr(0.06, 0.3, 0.85, 0.25),
            filterEnv: adsr(0.09, 0.4, 0.5, 0.25),
            lfo1: lfo('pitch', {rate: 5.5, depth: 0.05, delay: 0.35}),
            level: 0.75
        })
    },
    {
        name: tm('管风琴'),
        hint: tm('关键在音量包络：起音、衰减、释放均设为最短，持续设为最大。管风琴没有强弱变化，')
            + tm('按下即发声，松开即停止。如需更明亮，可将 OSC2 再升高一个八度。'),
        patch: patch({
            osc1: osc('sine', {level: 0.7}),
            osc2: osc('sine', {octave: 1, level: 0.5}),
            filter: filt('lowpass', 6000),
            ampEnv: adsr(0.01, 0.01, 1, 0.05),
            level: 0.8
        })
    },
    {
        name: tm('拨弦'),
        hint: tm('关键在两条包络的「持续」都设为 0：按下后立即衰减，“叮”的音头完全来自滤波包络 0.16 秒的衰减。')
            + tm('将持续调回 0.8，即成为可持续按住发声的音色。'),
        patch: patch({
            osc1: osc('sawtooth', {level: 0.85}),
            osc2: osc('square', {octave: 1, level: 0.3}),
            filter: filt('lowpass', 900, {resonance: 8, envAmount: 0.65, keyTrack: 0.5}),
            ampEnv: adsr(0.002, 0.35, 0, 0.2),
            filterEnv: adsr(0.001, 0.16, 0, 0.1),
            level: 0.8
        })
    },
    {
        name: tm('马林巴'),
        hint: tm('关键在音量包络的「持续」设为 0：正弦波触发后即衰减，木质感取决于 0.5 秒的衰减时长。')
            + tm('OSC2 高两个八度的少量成分，模拟槌头敲击的“嗒”声。'),
        patch: patch({
            osc1: osc('sine', {level: 0.9}),
            osc2: osc('sine', {octave: 2, level: 0.25}),
            filter: filt('lowpass', 5000),
            ampEnv: adsr(0.002, 0.5, 0, 0.35),
            level: 0.85
        })
    },
    {
        name: tm('和弦砸击'),
        hint: tm('关键在两条包络的「衰减」都设在 0.2 秒以内：短促而硬朗，适合和弦短击。')
            + tm('如需保留尾音，仅加长「释放」，不要改动衰减，否则声音会变软。'),
        patch: patch({
            osc1: osc('sawtooth', {unison: 3, spread: 20, stereo: 0.6, level: 0.85}),
            osc2: osc('square', {octave: -1, level: 0.4}),
            filter: filt('lowpass', 1600, {resonance: 7, envAmount: 0.5, keyTrack: 0.2}),
            ampEnv: adsr(0.003, 0.22, 0, 0.12),
            filterEnv: adsr(0.002, 0.12, 0, 0.08),
            level: 0.8
        })
    },
    {
        name: tm('铃铛'),
        hint: tm('关键在「FM」：一个正弦波调制另一个正弦波，才能产生金属质感。')
            + tm('OSC1 音量为 0 时仍有作用，此时它仅作为调制源。将 FM 从 0 缓慢调高，')
            + tm('可听到音色从长笛逐渐变为铃铛。'),
        patch: patch({
            osc1: osc('sine', {semis: 7, level: 0}),
            osc2: osc('sine', {level: 0.9}),
            fm: 0.4,
            filter: filt('lowpass', 12000),
            ampEnv: adsr(0.002, 1.6, 0, 1.2),
            level: 0.75
        })
    },
    {
        name: tm('电钢琴'),
        hint: tm('关键在少量「FM」（0.18 左右）加上作用于「音量」的 LFO：')
            + tm('FM 提供金属质感，音量的抖动即电钢琴的颤音效果。FM 超过 0.4 后会变成铃声。'),
        patch: patch({
            osc1: osc('sine', {octave: 1, level: 0}),
            osc2: osc('sine', {level: 0.9}),
            fm: 0.18,
            filter: filt('lowpass', 6000, {keyTrack: 0.3}),
            ampEnv: adsr(0.004, 1.1, 0.25, 0.5),
            lfo1: lfo('volume', {rate: 4.5, depth: 0.35}),
            level: 0.8
        })
    },
    {
        name: tm('扫频过门'),
        hint: tm('关键在「包络→滤波」接近最大，且滤波包络的起音在 2 秒以上：')
            + tm('截止从 300 Hz 逐步升高，形成过门前的扫频声。起音缩短后只剩普通铺底。'),
        patch: patch({
            osc1: osc('sawtooth', {unison: 7, spread: 30, stereo: 0.9, level: 0.8}),
            osc2: osc('sawtooth', {octave: -1, unison: 3, spread: 20, stereo: 0.5, level: 0.4}),
            noise: noise('white', 0.12),
            filter: filt('lowpass', 300, {resonance: 9, envAmount: 0.9}),
            ampEnv: adsr(0.4, 1, 1, 0.8),
            filterEnv: adsr(2.5, 1, 1, 0.6),
            level: 0.7
        })
    },
    {
        name: tm('长鸣底噪'),
        hint: tm('关键在两条包络均设为最长，LFO 极慢（0.08 Hz，十几秒一个周期）。')
            + tm('它不适合演奏旋律，而是用于铺满整个段落；需持续按住才能听出变化。'),
        patch: patch({
            osc1: osc('sawtooth', {unison: 5, spread: 35, stereo: 1, level: 0.7}),
            osc2: osc('sawtooth', {octave: -1, unison: 3, spread: 25, stereo: 0.6, level: 0.6}),
            noise: noise('pink', 0.08),
            filter: filt('lowpass', 1400, {resonance: 5, envAmount: 0.2}),
            ampEnv: adsr(2.5, 2, 1, 3),
            filterEnv: adsr(3, 2, 0.8, 2),
            lfo1: lfo('filter', {rate: 0.08, depth: 0.5}),
            lfo2: lfo('pan', {rate: 0.05, depth: 0.8}),
            level: 0.65
        })
    },
    {
        name: tm('噪声打击'),
        hint: tm('关键在「噪声」音量调至最大、两个振荡器均设为 0，此音色不含振荡器。')
            + tm('再用带通滤波选取一段频率：截止调低近似军鼓，调高近似沙锤。'),
        patch: patch({
            osc1: osc('sawtooth', {level: 0}),
            osc2: osc('sawtooth', {level: 0}),
            noise: noise('white', 0.9),
            filter: filt('bandpass', 2200, {resonance: 3, envAmount: 0.5}),
            ampEnv: adsr(0.001, 0.09, 0, 0.06),
            filterEnv: adsr(0.001, 0.06, 0, 0.05),
            level: 0.85
        })
    }
];
