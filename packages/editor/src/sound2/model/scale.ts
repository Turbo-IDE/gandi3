/*
 * 音阶：调号、音名拼写、音级、吸附。
 *
 * 这是"音阶与和弦助手"（设计文档 §7.5）最底下的一块，也是简谱视图（§7.3）
 * 和五线谱视图（§7.2）共同的拼写依据。三个视图各自去算一遍"这个音在这个调
 * 里写成 F♯ 还是 G♭"，一定会算出三个不一样的答案，所以只在这里算一次。
 *
 * 只有纯函数：不认识 DOM，不认识 AudioContext，不认识 React。
 *
 * 一个贯穿全文件的约定：音高一律是 MIDI 号（60 = 中央 C = C4），
 * 而 KeyChange.tonic 是 0~11 的**音级**（0 = C），两者不能直接比较，
 * 要比就先各自 mod 12。
 */

import type {Beats, KeyChange, Midi, ScaleMode, Score} from './types';
import {beatsToBar} from './time';

/* ======================================================================
 * 音阶表
 * ==================================================================== */

/**
 * 每种调式从主音起算的半音级数。
 *
 * pentatonic 取**五声宫调**（1 2 3 5 6），不是小调五声 —— 中国孩子在课本上
 * 见到的五声就是这一个，而且它没有小二度，随便点都不难听，正好配合
 * "锁"模式（§7.5）。blues 是小调蓝调音阶，多出来的 ♭5 就是那个"蓝音"。
 *
 * chromatic 全通过，等于把音阶高亮关掉，但仍然能走同一套代码路径 ——
 * UI 不用为"没有调"写一个分支。
 */
export const SCALE_STEPS: Record<ScaleMode, number[]> = {
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    pentatonic: [0, 2, 4, 7, 9],
    blues: [0, 3, 5, 6, 7, 10],
    dorian: [0, 2, 3, 5, 7, 9, 10],
    chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
};

/**
 * 每种调式背后那个**七声**参照音阶，音级和级数和弦都按它算。
 *
 * 为什么不直接用 SCALE_STEPS：五声只有五个音，按它数出来的音级会是 1~5，
 * 于是 C 宫五声里的 A 变成"5"而不是"6"，简谱就全错了。五声和蓝调在乐理上
 * 是七声音阶的子集，缺的那几级留白（degreeOf 返回 null，简谱视图自己加
 * ♯/♭），这才是简谱本来的写法。
 */
export const DIATONIC_STEPS: Record<ScaleMode, number[]> = {
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    pentatonic: [0, 2, 4, 5, 7, 9, 11],
    blues: [0, 2, 3, 5, 7, 8, 10],
    dorian: [0, 2, 3, 5, 7, 9, 10],
    chromatic: [0, 2, 4, 5, 7, 9, 11]
};

/**
 * 各调式的主音，比它的"关系大调"主音高几个半音。
 *
 * 拿来算调号里有几个升降号：升降号是**关系大调**的属性，a 小调和 C 大调
 * 共用一个空调号。多利亚调的主音是大调的第 2 级，所以往回退 2（= +10）。
 */
const RELATIVE_MAJOR: Record<ScaleMode, number> = {
    major: 0,
    pentatonic: 0,
    chromatic: 0,
    minor: 3,
    blues: 3,
    dorian: 10
};

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

/** JS 的 % 对负数返回负数，音级换算一步都不能出负。 */
const mod12 = (n: number): number => (((n % 12) + 12) % 12);

/* ======================================================================
 * 调号
 * ==================================================================== */

/**
 * 这个调的调号里有几个升号（0~11，超过 6 的那部分其实是降号）。
 *
 * 走五度圈：大调主音每升一个纯五度（+7 半音）就多一个升号，而 7 在模 12
 * 下的逆元还是 7，所以升号数 = 主音音级 × 7 mod 12。C=0、G=1、D=2……F 会
 * 算出 11，也就是"11 个升号"= 1 个降号，正是 F 大调。
 */
const sharpCount = (key: KeyChange): number =>
    mod12((mod12(key.tonic) + RELATIVE_MAJOR[key.mode]) * 7);

/**
 * 这个调该用降号拼写吗。
 *
 * 六个升号和六个降号是同一批黑键（F♯ 大调 = G♭ 大调），平手时选升号 ——
 * 因为 tonic 只是个音级，写不出 G♭ 和 F♯ 的区别，总得挑一个，挑常见的那个。
 *
 * @param key 调号
 * @returns 真表示 D♭/E♭/B♭ 这套拼写，假表示 C♯/D♯/A♯ 这套
 */
export const usesFlats = (key: KeyChange): boolean => sharpCount(key) > 6;

/* ======================================================================
 * 音名
 * ==================================================================== */

/**
 * 音级名，不带八度。
 *
 * 给和弦标签（`Bb` `F#m`）和调号显示用；要带八度的用 `noteName`。
 *
 * @param pitch MIDI 音高，只看它模 12 的部分
 * @param key   调号；不给就默认升号拼写
 * @returns `'C'` `'F#'` `'Bb'` 这样的字符串（ASCII 的 `#`/`b`，不是 ♯/♭ ——
 *          它们要进 canvas、进积木 XML、进文件名，符号字体不一定有）
 */
export const pitchClassName = (pitch: Midi, key?: KeyChange): string =>
    (key && usesFlats(key) ? FLAT_NAMES : SHARP_NAMES)[mod12(Math.round(pitch))];

/**
 * 按调号拼写的音名。
 *
 * 中央 C（MIDI 60）是 C4。F 大调里的 MIDI 70 是 `Bb4` 而不是 `A#4` ——
 * 这一条就是"按调号拼写"的全部意思。
 *
 * @param pitch MIDI 音高，非整数会先四舍五入
 * @param key   调号；不给按升号拼写（C 大调、没设调的时候就是这样）
 * @returns `'F#4'` / `'Gb4'` / `'C-1'`（MIDI 0 是 C-1，负八度是正常的）
 */
export const noteName = (pitch: Midi, key?: KeyChange): string => {
    const p = Math.round(pitch);
    return `${pitchClassName(p, key)}${Math.floor(p / 12) - 1}`;
};

/* ======================================================================
 * 音级与吸附
 * ==================================================================== */

/**
 * 这个音在不在调内。
 *
 * 按 `SCALE_STEPS`（实际调式）判断，所以五声调里的 F（4 级）算调外音 ——
 * 卷帘上它的行底色就该是暗的，这正是我们要的（设计文档 §7.5）。
 *
 * @param pitch MIDI 音高
 * @param key   调号
 */
export const inScale = (pitch: Midi, key: KeyChange): boolean =>
    SCALE_STEPS[key.mode].indexOf(mod12(Math.round(pitch) - key.tonic)) >= 0;

/**
 * 简谱要的音级：1~7，调外音返回 null。
 *
 * **返回值里没有八度信息** —— 简谱的高低八度是加点表示的，点几个由简谱视图
 * 自己按 pitch 算，塞进这个返回值反而会让它多一层解包。
 *
 * 音级按七声参照音阶（`DIATONIC_STEPS`）数，不按实际调式：C 宫五声里的 A
 * 是 6 不是 5。调外音（含五声里缺的那两级、蓝调的 ♭5）一律 null，由简谱
 * 视图在数字前面自己加 ♯/♭。
 *
 * 小调按**首调**处理：a 小调里的 A 返回 1，不是 6。国内简谱习惯写
 * "1 = C" 把 a 小调记成 6 起头，那是简谱视图选择怎么显示表头的事 ——
 * 它拿 keyAt 得到的 mode 就能自己换算，而这里若返回 6，
 * `diatonicChords` 的 i 级又对不上，两边就会打架。
 *
 * @param pitch MIDI 音高
 * @param key   调号
 * @returns 1~7，或 null（调外音）
 */
export const degreeOf = (pitch: Midi, key: KeyChange): number | null => {
    const i = DIATONIC_STEPS[key.mode].indexOf(mod12(Math.round(pitch) - key.tonic));
    return i < 0 ? null : i + 1;
};

/**
 * 吸附到最近的调内音。
 *
 * 等距时**向下**取。往上偏听起来像"唱高了"，往下偏像"唱稳了" —— 一个半音
 * 的差别，但在"锁"模式下每一次拖动都会撞上这个选择（设计文档 §7.5）。
 *
 * chromatic 调下原样返回，因为十二个音都在调内。
 *
 * @param pitch MIDI 音高
 * @param key   调号
 * @returns 调内的 MIDI 音高；输入是小数会先取整
 */
export const snapToScale = (pitch: Midi, key: KeyChange): Midi => {
    const p = Math.round(pitch);
    // 先下后上，所以平手自然落在低的那个；音阶最疏也是五声，6 步之内必中。
    for (let d = 0; d <= 6; d++) {
        if (inScale(p - d, key)) {
            return p - d;
        }
        if (inScale(p + d, key)) {
            return p + d;
        }
    }
    return p;
};

/* ======================================================================
 * 调号表
 * ==================================================================== */

/**
 * 管着第 beat 拍的那条调号。
 *
 * 调号存的是**小节号**（写谱的人是按小节想的），所以要先把拍换成小节 ——
 * 拍号中途变了的话，"第 9 拍是第几小节"不是一个除法能算出来的，交给
 * time.ts 的 `beatsToBar`。
 *
 * 表里没有能管到这一拍的条目（理论上不该发生，`Score.key` 约定至少有
 * bar 0 的一条）时退回 C 大调，不抛异常 —— 这个函数在绘制循环里被调用，
 * 一条脏数据不该让整个卷帘白屏。
 *
 * @param score 乐谱，只用到 `meter` 和 `key`
 * @param beat  拍号位置，负数按 0 算
 * @returns 一条 KeyChange；永远不为空
 */
export const keyAt = (score: Score, beat: Beats): KeyChange => {
    const {bar} = beatsToBar(score.meter, Math.max(0, beat));
    let found: KeyChange | null = null;
    let earliest: KeyChange | null = null;
    // 调号表通常只有一两条，线性扫比排序便宜；也不假设它已经排好序，
    // UI 插入一条调号时不一定会顺手排。
    for (const k of score.key) {
        if (!earliest || k.bar < earliest.bar) {
            earliest = k;
        }
        if (k.bar <= bar && (!found || k.bar >= found.bar)) {
            found = k;
        }
    }
    return found ?? earliest ?? {bar: 0, tonic: 0, mode: 'major'};
};
