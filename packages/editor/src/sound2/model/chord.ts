/*
 * 和弦：形态表、级数和弦、常用走向、一键铺伴奏。
 *
 * 这是设计文档 §7.5 那个和弦面板背后的全部逻辑，也是整份设计里"对不懂乐理
 * 但想写歌的人帮助最大"的一块：点一下"流行 I-V-vi-IV"，空白工程就有了四小节
 * 骨架。
 *
 * 有两条决定它好不好用的规矩，写在这里免得以后被"简化"掉：
 *
 *   1. **和弦按级数生成，不按半音间隔生成。** 先按调号排出七声音阶，再在音阶
 *      内隔一个音叠一个音，大小增减自然就出来了 —— 大调是 I ii iii IV V vi vii°，
 *      小调是 i ii° III iv v VI VII，多利亚是 i ii III IV v vi° VII，一套代码。
 *      硬编码"大调第二级是小三和弦"就得为每个调式再抄一遍表。
 *
 *   2. **相邻和弦要做转位（voice leading）。** 一路按根位堆和弦，C-G-Am-F 的
 *      低音会 60→67→69→65 地乱跳，听起来像在按琴键而不是在弹和弦。让每个声部
 *      走最近的路，同一串和弦立刻变成"能用的伴奏"。这一条就是"点一下就好听"
 *      和"点一下很难听"的全部区别。
 */

import type {Beats, KeyChange, Midi, Note} from './types';
import {DIATONIC_STEPS, pitchClassName} from './scale';
import {newId} from './score';
import {tm} from '@/i18n';

/* ======================================================================
 * 和弦形态
 * ==================================================================== */

/**
 * 和弦形态：从根音起算的半音间隔。
 *
 * 加九写成 14 而不是 2，因为九音就该在上方八度 —— 挤成二度会糊成一团。
 *
 * 键名是稳定的内部 id（存进走向、存进面板状态），显示名去 `CHORD_LABELS` 取。
 */
export const CHORD_SHAPES: Record<string, number[]> = {
    major: [0, 4, 7],
    minor: [0, 3, 7],
    dim: [0, 3, 6],
    aug: [0, 4, 8],
    maj7: [0, 4, 7, 11],
    dom7: [0, 4, 7, 10],
    min7: [0, 3, 7, 10],
    halfDim7: [0, 3, 6, 10],
    dim7: [0, 3, 6, 9],
    sus2: [0, 2, 7],
    sus4: [0, 5, 7],
    add9: [0, 4, 7, 14],
    minAdd9: [0, 3, 7, 14]
};

/**
 * 每种形态怎么显示：`suffix` 接在音名后面（`C` + `m` = `Cm`），`name` 是
 * 给下拉菜单看的中文。
 */
export const CHORD_LABELS: Record<string, {suffix: string; name: string}> = {
    major: {suffix: '', name: tm('大三和弦')},
    minor: {suffix: 'm', name: tm('小三和弦')},
    dim: {suffix: '°', name: tm('减三和弦')},
    aug: {suffix: '+', name: tm('增三和弦')},
    maj7: {suffix: 'maj7', name: tm('大七和弦')},
    dom7: {suffix: '7', name: tm('属七和弦')},
    min7: {suffix: 'm7', name: tm('小七和弦')},
    halfDim7: {suffix: 'm7b5', name: tm('半减七和弦')},
    dim7: {suffix: '°7', name: tm('减七和弦')},
    sus2: {suffix: 'sus2', name: tm('挂二和弦')},
    sus4: {suffix: 'sus4', name: tm('挂四和弦')},
    add9: {suffix: 'add9', name: tm('加九和弦')},
    minAdd9: {suffix: 'madd9', name: tm('小加九和弦')}
};

/**
 * 按形态堆一个和弦。
 *
 * @param root  根音的 MIDI 号
 * @param shape `CHORD_SHAPES` 的键；不认识的键当大三和弦
 * @returns 根位、升序的 MIDI 音高数组
 */
export const chordPitches = (root: Midi, shape: string): Midi[] =>
    (CHORD_SHAPES[shape] ?? CHORD_SHAPES.major).map(s => Math.round(root) + s);

/* ======================================================================
 * 级数和弦
 * ==================================================================== */

/** 一个级数和弦：显示标签、罗马级数、根位音高。 */
export interface DiatonicChord {
    /** 用户认得的写法：`C` `Dm` `G7` `B°`，按调号拼写根音。 */
    label: string;
    /** `I` `ii` `V7` `vii°`。 */
    roman: string;
    /** 根位、升序。 */
    pitches: Midi[];
    /** 1~7，和 `PROGRESSIONS` 里的 degrees 对得上。 */
    degree: number;
    /** `CHORD_SHAPES` 的键，方便面板显示"这是个什么和弦"。 */
    shape: string;
}

/** 和弦质量：由音程组合反查出来的显示方式。 */
interface Quality {
    shape: string;
    /** 级数用大写罗马数字（大、增）还是小写（小、减）。 */
    upper: boolean;
    /** 罗马级数的后缀。 */
    roman: string;
}

/**
 * 音程组合 → 和弦质量。
 *
 * 键是"除根音外每个音距根音几个半音"，逗号分隔。七声音阶里叠三度只可能叠出
 * 这九种，叠不出来的（真要出现只能是调式表被改坏了）走 major 兜底。
 */
const QUALITIES: Record<string, Quality> = {
    '4,7': {shape: 'major', upper: true, roman: ''},
    '3,7': {shape: 'minor', upper: false, roman: ''},
    '3,6': {shape: 'dim', upper: false, roman: '°'},
    '4,8': {shape: 'aug', upper: true, roman: '+'},
    '4,7,11': {shape: 'maj7', upper: true, roman: 'maj7'},
    '4,7,10': {shape: 'dom7', upper: true, roman: '7'},
    '3,7,10': {shape: 'min7', upper: false, roman: '7'},
    '3,6,10': {shape: 'halfDim7', upper: false, roman: 'ø7'},
    '3,6,9': {shape: 'dim7', upper: false, roman: '°7'}
};

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

/**
 * 主音摆在哪个八度。
 *
 * 一律 60 + tonic 的话，B 调的和弦会整体飞到 71 以上，和别的调差半个八度，
 * 面板试听时忽高忽低。所以主音高过 F♯ 就往下挪一个八度，结果永远落在
 * 55~66（G3~F♯4）这一小段里，围着中央 C。
 */
const baseOctave = (tonic: number): Midi => {
    const t = ((tonic % 12) + 12) % 12;
    return t <= 6 ? 60 + t : 48 + t;
};

/**
 * 当前调的级数和弦。
 *
 * 音阶取 `DIATONIC_STEPS`（七声参照音阶），所以五声调和蓝调也能给出七个和弦
 * —— 用户在五声调里照样需要 IV 和 V，只是旋律不用它们。
 *
 * @param key   调号
 * @param shape `'triad'` 三和弦（默认，面板上那一排就是它）或 `'seventh'` 七和弦
 * @returns 七个和弦，按级数 1~7 排；根位音高在中央 C 附近
 */
export const diatonicChords = (
    key: KeyChange, shape: 'triad' | 'seventh' = 'triad'
): DiatonicChord[] => {
    const steps = DIATONIC_STEPS[key.mode];
    const base = baseOctave(key.tonic);
    const picks = shape === 'seventh' ? [0, 2, 4, 6] : [0, 2, 4];

    const out: DiatonicChord[] = [];
    for (let i = 0; i < 7; i++) {
        // 隔一个音取一个；绕过音阶末尾时整体升八度，保证结果是升序的。
        const pitches = picks.map(k => {
            const at = i + k;
            return base + steps[at % 7] + (Math.floor(at / 7) * 12);
        });
        const gaps = pitches.slice(1).map(p => p - pitches[0]).join(',');
        const q = QUALITIES[gaps] ?? QUALITIES['4,7'];
        const roman = (q.upper ? ROMAN[i] : ROMAN[i].toLowerCase()) + q.roman;
        out.push({
            label: pitchClassName(pitches[0], key) + CHORD_LABELS[q.shape].suffix,
            roman,
            pitches,
            degree: i + 1,
            shape: q.shape
        });
    }
    return out;
};

/* ======================================================================
 * 常用走向
 * ==================================================================== */

/** 一条和弦走向。 */
export interface Progression {
    /** 中文名，面板上直接显示。 */
    name: string;
    /** 一句人话：什么感觉、谁用过。设计文档 §2.3 要求提示写在界面上而不是 tooltip。 */
    hint: string;
    /**
     * 级数，**1-based**：1 = 主和弦（大调的 I / 小调的 i），7 = 七级。
     * 一个数字铺一小节。超出 1~7 的数字按模 7 绕回，不报错。
     */
    degrees: number[];
}

/**
 * 出厂走向。
 *
 * 都是三和弦的级数序列，配大调或小调都能用 —— 同一串 [1,5,6,4] 在 C 大调是
 * C-G-Am-F，在 a 小调是 Am-Em-F-Dm，两个都成立，因为级数是相对主音的。
 * 名字后面括号里写的是它在大调里的样子，用户按那个找歌。
 */
export const PROGRESSIONS: Progression[] = [
    {
        name: tm('流行万能 I-V-vi-IV'),
        hint: tm('最常用的四和弦进行。《Let It Be》《告白气球》均采用此进行。'),
        degrees: [1, 5, 6, 4]
    },
    {
        name: tm('卡农 I-V-vi-iii-IV-I-IV-V'),
        hint: tm('低音持续下行，推进感强。《卡农》《一路上有你》即采用此进行。'),
        degrees: [1, 5, 6, 3, 4, 1, 4, 5]
    },
    {
        name: tm('小调忧伤 vi-IV-I-V'),
        hint: tm('与「流行万能」使用相同的四个和弦，起点不同；从小和弦开始，色彩偏忧伤。'),
        degrees: [6, 4, 1, 5]
    },
    {
        name: tm('五十年代 I-vi-IV-V'),
        hint: tm('具有老摇滚和校园民谣的风格，干净、怀旧，听感稳妥。'),
        degrees: [1, 6, 4, 5]
    },
    {
        name: tm('爵士 ii-V-I'),
        hint: tm('爵士中最常见的三步进行，循环后稳定回到主和弦。改用七和弦效果更佳。'),
        degrees: [2, 5, 1]
    },
    {
        name: tm('蓝调十二小节'),
        hint: tm('蓝调和早期摇滚的基本框架，十二小节一轮。搭配属七和弦效果最佳。'),
        degrees: [1, 1, 1, 1, 4, 4, 1, 1, 5, 4, 1, 5]
    },
    {
        name: tm('民谣三和弦 I-IV-V-I'),
        hint: tm('仅用三个和弦的最简单进行，常见于儿歌和民谣，收束干净。'),
        degrees: [1, 4, 5, 1]
    },
    {
        name: tm('王道进行 IV-V-iii-vi'),
        hint: tm('日系动画歌曲的典型进行，开头即有导向副歌的推进感。'),
        degrees: [4, 5, 3, 6]
    },
    {
        name: tm('小调环行 i-VI-III-VII'),
        hint: tm('用于小调，循环后回到起点，适合循环段落和游戏背景音乐。'),
        degrees: [1, 6, 3, 7]
    },
    {
        name: tm('温柔上行 I-iii-IV-V'),
        hint: tm('逐级上行，适合放在主歌与副歌之间的两小节。'),
        degrees: [1, 3, 4, 5]
    }
];

/* ======================================================================
 * 铺伴奏
 * ==================================================================== */

/** 转位搜索的参照中心：让整串和弦围着中央 C，不要一路爬走。 */
const CENTRE: Midi = 60;

/**
 * 一个和弦的全部转位，外加上下各一个八度。
 *
 * 转位就是把最低的音搬到最上面去，音级不变、听感是同一个和弦，但每个声部
 * 到哪去了完全不同 —— 这正是我们要挑的东西。
 */
const voicings = (pitches: Midi[]): Midi[][] => {
    const out: Midi[][] = [];
    const n = pitches.length;
    for (let rot = 0; rot < n; rot++) {
        const rotated = pitches.map((_, i) => {
            const at = rot + i;
            return pitches[at % n] + (at >= n ? 12 : 0);
        });
        for (const shift of [-12, 0, 12]) {
            out.push(rotated.map(p => p + shift));
        }
    }
    return out;
};

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * 挑一个离上一个和弦最近的转位。
 *
 * 代价 = 各声部位移的平均值。平手时（比如第一个和弦之后两种转位一样近）用
 * "离中央 C 多远"当极小的加权来破，权重只有千分之一，够破平手又不会盖过
 * 位移本身 —— 少了它，一串 I-IV-I-IV 会在两个等价转位之间随机横跳。
 */
const leadTo = (prev: Midi[], root: Midi[]): Midi[] => {
    let best = root;
    let bestCost = Infinity;
    for (const v of voicings(root)) {
        const n = Math.min(v.length, prev.length);
        let cost = 0;
        for (let i = 0; i < n; i++) {
            cost += Math.abs(v[i] - prev[i]);
        }
        cost /= n;
        // 声部数变了（三和弦接七和弦）时，多出来的声部没有对手可比，
        // 按它离中央 C 多远记账，免得七音被推到极高。
        for (let i = n; i < v.length; i++) {
            cost += Math.abs(v[i] - CENTRE) / 12;
        }
        cost += Math.abs(mean(v) - CENTRE) / 1000;
        if (cost < bestCost) {
            bestCost = cost;
            best = v;
        }
    }
    return best;
};

const clampPitch = (p: Midi): Midi => Math.min(127, Math.max(0, Math.round(p)));

/**
 * 把一串级数铺成音符：一个级数一小节，做过转位处理。
 *
 * 每小节一个长音（时值 = 整小节）。想要分解和弦、想要节奏型，是上层的事 ——
 * 这里给的是"和声骨架"，节奏化只要把这些音符再切一刀就行，反过来（从一堆
 * 碎音符里还原和声）就难了。
 *
 * 第一个和弦用根位，之后每个和弦挑离前一个最近的转位，所以相邻和弦之间
 * 每个声部的移动通常在 4 个半音以内，最坏也不会超过一个八度。
 *
 * @param key       调号，决定这些级数具体是哪些音
 * @param degrees   1-based 级数序列，见 `Progression.degrees`
 * @param startBeat 从第几拍开始铺
 * @param barBeats  一小节几拍；调用方用 time.ts 的 `beatsPerBar` 算好传进来
 *                  （这里不接 Score，所以看不到拍号）
 * @param shape     三和弦或七和弦，默认三和弦
 * @returns 新的 Note 数组，已带 id，按时间升序；不改动任何入参
 */
export const buildProgression = (
    key: KeyChange, degrees: number[], startBeat: Beats, barBeats: Beats,
    shape: 'triad' | 'seventh' = 'triad'
): Note[] => {
    const chords = diatonicChords(key, shape);
    const length = Math.max(0.25, barBeats);
    const notes: Note[] = [];
    let prev: Midi[] | null = null;

    for (let bar = 0; bar < degrees.length; bar++) {
        const at = ((Math.round(degrees[bar]) - 1) % 7 + 7) % 7;
        const root = chords[at].pitches;
        // 标注类型不是多余的：prev 由 voiced 赋值、voiced 又读 prev，
        // TS 会认为这是循环推断而退化成 any。
        const voiced: Midi[] = prev ? leadTo(prev, root) : root.slice();
        prev = voiced;
        for (const p of voiced) {
            notes.push({
                id: newId(),
                start: startBeat + (bar * length),
                length,
                // 力度给中等偏下：伴奏垫在旋律底下，跟旋律一样响就把旋律盖掉了。
                velocity: 72,
                pitch: clampPitch(p)
            });
        }
    }
    return notes;
};
