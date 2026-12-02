/*
 * 乐器工坊：一段音频 → 一件能弹的乐器。
 *
 * ## 为什么整个重写
 *
 * 上一版是把采样器面板塞进声音编辑器的外壳里，于是这个界面顶上有一条对乐器
 * 毫无意义的走带条（`00:00.000 / 00:00.000`）、有一条"声音库 /"的面包屑、
 * 右下角一个"存回声音"的按钮压在提示文字上、右边还站着一条图标栏。真正的
 * 内容是顶上一张小卡片，下面是九百像素的空白，键盘孤零零钉在最底下。
 *
 * 那些东西都不是这个界面的，它们属于"编辑一条声音"。做乐器不是编辑一条声音。
 *
 * 所以这一版是**一个独立的对话框**，只回答一件事：这段声音怎么变成乐器。
 * 固定宽度、内容从上到下一条线走完、底下两个按钮收尾 —— 没有空白可留，因为
 * 盒子只有内容那么大。
 *
 * ## 三档「怎么弹」
 *
 * 这是各家采样器（Ableton Simpler、Logic Quick Sampler）的通用分法，也是把
 * 一堆参数收成一个选择的关键：用户想的是"这是个什么东西"，不是"要不要按根音
 * 变调、要不要循环"。选完档，那些参数自己就定了。
 *
 * ## 自动做的三件事
 *
 * 音源一进来就跑 `detectPitch` / `trimSilence` / `findLoop`。其中**定根音最
 * 要紧** —— 根音不对的话弹哪个键都是走调的，而新手根本不会想到问题出在"这段
 * 采样本身是什么音"。测出来了就在波形上标出来，让人看得见它做了什么。
 */

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {toast} from '@/ui/toast';
import {useThemeRevision} from '@/theme';
import type {Instrument, Midi, SamplerPatch, Zone} from '../model/types';
import {DEFAULT_SAMPLER} from '../model/presets';
import {newId} from '../model/score';
import {noteName} from '../model/scale';
import {detectPitch} from '../model/dsp/pitchDetect';
import {findLoop, trimSilence} from '../model/dsp/loopFinder';
import {addInstrument, type PlayMode} from '../audio/instrumentLibrary';
import {ctx} from '../audio/context';
import {setLooseSample} from '../audio/graph';
import {encodeWav} from '../io/wav';
import {Btn, Slider} from './bits';
import {Icon} from './icons';
import Keyboard from './Keyboard';
import './css/maker.css';
import {t as i18nT, tm} from '@/i18n';

/* ======================================================================
 * 三档
 * ==================================================================== */

const MODES: {value: PlayMode; label: string; hint: string}[] = [
    {value: 'melodic', label: tm('旋律'), hint: tm('一段声音覆盖整个键盘，按音高演奏。适用于人声、吉他、笛子。')},
    {value: 'oneshot', label: tm('单击'), hint: tm('每个键均以原速播放，不变调。适用于鼓、音效、语音。')},
    {value: 'sliced', label: tm('切片'), hint: tm('按节奏切分，每片对应一个键。导入完整鼓点循环可自动生成一套鼓组。')}
];

/** 切片模式最多切几片。一个八度多一点，再多就没手按了。 */
const MAX_SLICES = 16;
/** 切片的最低那个键。和鼓组面板对齐，C2。 */
const SLICE_LO: Midi = 36;

/* ======================================================================
 * 分析
 * ==================================================================== */

/** 一段音频进来之后自动量出来的那几件事。 */
interface Analysis {
    /** 测出来的根音；测不出来（鼓、噪声、和弦）就是 null。 */
    root: Midi | null;
    start: number;
    end: number;
    loop: {start: number; end: number; xfade: number} | null;
    /** 切片模式用的切点，帧。第一个一定是 `start`。 */
    slices: number[];
}

/**
 * 找瞬态：能量突然变大的地方。
 *
 * 用短时能量的一阶差分而不是过零率 —— 后者对噪声敏感，一段有底噪的手机录音
 * 能给出几百个假切点。窗取 512 帧（44.1k 下约 12 毫秒），比一次鼓击短，
 * 比一个周期长。
 *
 * 两个切点之间至少隔 50 毫秒：再密的话人耳听到的是一次击打，切开只会得到两个
 * 半截。
 */
const findSlices = (channel: Float32Array, rate: number, from: number, to: number): number[] => {
    const win = 512;
    const gap = Math.floor(rate * 0.05);
    /** 每一窗的能量。 */
    const energy: number[] = [];
    for (let i = from; i + win < to; i += win) {
        let sum = 0;
        for (let j = 0; j < win; j++) {
            sum += channel[i + j] * channel[i + j];
        }
        energy.push(Math.sqrt(sum / win));
    }
    if (energy.length < 3) {
        return [from];
    }
    /* 阈值取整段平均的两倍：只要明显高过平常的那几下。 */
    const mean = energy.reduce((a, b) => a + b, 0) / energy.length;
    const cuts: number[] = [from];
    for (let k = 1; k < energy.length; k++) {
        const rise = energy[k] - energy[k - 1];
        if (energy[k] > mean * 1.6 && rise > mean * 0.6) {
            const at = from + (k * win);
            if (at - cuts[cuts.length - 1] >= gap) {
                cuts.push(at);
            }
        }
    }
    return cuts.slice(0, MAX_SLICES);
};

/**
 * 这段音频是不是根本没有声音。
 *
 * **这是"上传了没声音"最可能的那个原因，而且它一声不吭。** 一首还没渲染过的
 * 乐曲，在声音列表里是一条正常的资源，但它的音频只是**一帧静音的壳**（真正的
 * 内容在 `gsco` 数据块里）。拿它做乐器，得到的是一件所有参数都能调、就是永远
 * 不响的乐器 —— 而界面上没有任何东西说得出问题在哪。
 *
 * 所以在门口就拦掉，并且把话说明白：去把那首曲子渲染成音频，再回来。
 *
 * 只扫前两秒：静音的壳只有一帧，而一段真的声音不可能前两秒全是数字零。
 */
const isSilent = (buffer: AudioBuffer): boolean => {
    const data = buffer.getChannelData(0);
    const upto = Math.min(data.length, buffer.sampleRate * 2);
    for (let i = 0; i < upto; i++) {
        if (Math.abs(data[i]) > 1e-4) {
            return false;
        }
    }
    return true;
};

const analyse = (buffer: AudioBuffer): Analysis => {
    const channel = buffer.getChannelData(0);
    const pitch = detectPitch(channel, buffer.sampleRate);
    const trim = trimSilence(channel);
    return {
        root: pitch ? Math.round(pitch.midi) : null,
        start: trim.start,
        end: trim.end,
        loop: findLoop(channel, buffer.sampleRate, pitch?.hz),
        slices: findSlices(channel, buffer.sampleRate, trim.start, trim.end)
    };
};

/* ======================================================================
 * 音色
 * ==================================================================== */

/**
 * 按当前的档位和参数拼出一份音色。
 *
 * 每次改动整份重算而不是就地改：这份东西小（几个音区），而重算保证了"档位
 * 一换，跟这档不相干的设置一定被清掉" —— 增量改的话，从切片切回旋律会留下
 * 十六个音区。
 */
const buildPatch = (
    soundId: string, name: string, mode: PlayMode, a: Analysis,
    root: Midi, gain: number, attack: number, release: number,
    tune: number, cutoff: number
): SamplerPatch => {
    const base: Omit<Zone, 'lo' | 'hi' | 'root' | 'start' | 'end' | 'loop' | 'id'> = {
        soundId, name, velLo: 0, velHi: 127, gain, pan: 0, tune
    };
    const env = {...DEFAULT_SAMPLER.ampEnv, attack, release};
    const filter = {...DEFAULT_SAMPLER.filter, cutoff};

    if (mode === 'sliced') {
        return {
            ...DEFAULT_SAMPLER,
            filter,
            /* 切片就是一套鼓：一格一个键，不按根音变调。 */
            drumKit: true,
            ampEnv: env,
            zones: a.slices.map((at, i) => ({
                ...base,
                id: newId(),
                lo: SLICE_LO + i,
                hi: SLICE_LO + i,
                root: SLICE_LO + i,
                start: at,
                end: a.slices[i + 1] ?? a.end,
                loop: null
            }))
        };
    }
    return {
        ...DEFAULT_SAMPLER,
        filter,
        /* 单击也是"不变调"，走 drumKit 那条路，只是整个键盘一个音区。 */
        drumKit: mode === 'oneshot',
        ampEnv: env,
        zones: [{
            ...base,
            id: newId(),
            lo: 0,
            hi: 127,
            root,
            start: a.start,
            end: a.end,
            /* 只有旋律档才循环：一次性的东西循环起来就没完了。 */
            loop: mode === 'melodic' ? a.loop : null
        }]
    };
};

/* ======================================================================
 * 波形
 * ==================================================================== */

/**
 * 波形的峰值表。
 *
 * **拖把手卡就卡在这儿。** 上一版每重画一帧都要把整个 buffer 扫一遍算每列的
 * 最大最小值 —— 十秒立体声是四十多万个采样，而拖动时每个 pointermove 都要重画
 * 一次。现在一份音源只扫一次，存成两千个格子，画的时候只是把格子映射到像素。
 *
 * 顺带记下整段的峰值：一段录得轻的声音，按 ±1 画出来就是一条平线（用户看到的
 * 正是这个），按自己的峰值归一化之后才看得出形状。
 */
interface Peaks {
    lo: Float32Array;
    hi: Float32Array;
    /** 整段的最大绝对值，用来归一化显示。太小就不放大，免得把底噪放成一堵墙。 */
    scale: number;
}

const PEAK_BINS = 2048;

const buildPeaks = (buffer: AudioBuffer): Peaks => {
    const data = buffer.getChannelData(0);
    const n = data.length;
    const lo = new Float32Array(PEAK_BINS);
    const hi = new Float32Array(PEAK_BINS);
    let peak = 0;
    for (let b = 0; b < PEAK_BINS; b++) {
        const i0 = Math.floor((b / PEAK_BINS) * n);
        const i1 = Math.max(i0 + 1, Math.floor(((b + 1) / PEAK_BINS) * n));
        let mn = 0;
        let mx = 0;
        for (let i = i0; i < i1 && i < n; i++) {
            const v = data[i];
            if (v < mn) {
                mn = v;
            }
            if (v > mx) {
                mx = v;
            }
        }
        lo[b] = mn;
        hi[b] = mx;
        peak = Math.max(peak, -mn, mx);
    }
    return {lo, hi, scale: peak > 0.02 ? 1 / peak : 1};
};

/** 裁剪点和循环点。把手拖的就是它。 */
interface Trim {
    start: number;
    end: number;
    loop: {start: number; end: number; xfade: number} | null;
}

/** 离指针最近的那根把手，超过这么多像素就当没抓住。 */
const GRAB_PX = 14;

/** 循环区最短多少帧。再短的循环听起来是一声嗡，不是延续。 */
const MIN_LOOP = 512;

/**
 * 把循环区收进裁剪范围里。
 *
 * 拖的时候**不夹**（夹了会和另一头的条件打架，把手就拖不动了），松手时才收拾
 * 一次。收不进去（裁剪范围比循环区还短）就干脆把循环去掉 —— 一个落在播放范围
 * 外面的循环点是没有意义的，留着只会让声音行为无法解释。
 */
const clampLoop = (t: Trim): Trim => {
    if (!t.loop) {
        return t;
    }
    /*
     * 先定终点再倒推起点，而不是反过来。
     *
     * 反过来写的话，循环区被推到裁剪范围右边时，起点先被压到 `end - 1`，
     * 于是循环长度变成 1 帧，被下面那条判成"退化了"直接丢掉 —— **两根橙色
     * 把手就这么无声无息地消失了**，比拖不动更让人摸不着头脑。
     *
     * 现在是把它整个**推回范围里**并保住最短长度，只有裁剪范围本身比一个
     * 最短循环还短时才真的没有循环可言。
     */
    const room = t.end - t.start;
    if (room < MIN_LOOP * 2) {
        return {...t, loop: null};
    }
    const length = Math.max(MIN_LOOP, Math.min(t.loop.end - t.loop.start, room));
    const start = Math.max(t.start, Math.min(t.loop.start, t.end - length));
    return {...t, loop: {...t.loop, start, end: start + length}};
};

/**
 * 画波形：裁剪范围、循环区、切点，以及四条能拖的把手。
 *
 * 只读预先算好的峰值表（`Peaks`），不碰原始采样 —— 这是拖动能跟手的原因。
 */
const drawWave = (
    canvas: HTMLCanvasElement, peaks: Peaks, frames: number,
    slices: number[], mode: PlayMode, edit: Trim
): void => {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (w < 1 || h < 1) {
        return;
    }
    if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
    }
    const c = canvas.getContext('2d');
    if (!c) {
        return;
    }
    const css = getComputedStyle(canvas);
    const ink = css.getPropertyValue('--wave-ink').trim() || '#7aa2f7';
    const dim = css.getPropertyValue('--wave-dim').trim() || '#2a2f3a';
    const mark = css.getPropertyValue('--wave-mark').trim() || '#e0af68';

    c.clearRect(0, 0, w, h);
    const mid = h / 2;
    const amp = mid * 0.92 * peaks.scale;
    /** 像素 x → 帧。 */
    const frameAtX = (x: number): number => (x / w) * frames;

    for (const [color, from, to] of [
        [dim, 0, frames] as const,
        [ink, edit.start, edit.end] as const
    ]) {
        c.fillStyle = color;
        for (let x = 0; x < w; x++) {
            const at = frameAtX(x);
            if (at < from || at >= to) {
                continue;
            }
            const b = Math.min(PEAK_BINS - 1, Math.floor((at / frames) * PEAK_BINS));
            const top = mid + (peaks.lo[b] * amp);
            const bottom = mid + (peaks.hi[b] * amp);
            c.fillRect(x, top, 1, Math.max(1, bottom - top));
        }
    }

    /* 切点：切片档才画，一片一条竖线。 */
    if (mode === 'sliced' && slices.length > 1) {
        c.strokeStyle = mark;
        c.lineWidth = dpr;
        for (const at of slices.slice(1)) {
            const x = Math.round((at / frames) * w) + 0.5;
            c.beginPath();
            c.moveTo(x, 0);
            c.lineTo(x, h);
            c.stroke();
        }
    }

    /* 循环区：旋律档且有循环点时，底下一条横杠。 */
    if (mode === 'melodic' && edit.loop) {
        c.fillStyle = mark;
        const x0 = (edit.loop.start / frames) * w;
        const x1 = (edit.loop.end / frames) * w;
        c.fillRect(x0, h - (4 * dpr), Math.max(2 * dpr, x1 - x0), 4 * dpr);
    }

    /** 把手：上下两个小三角夹一条竖线，三角朝内，所以不用标签也分得清哪边是里面。 */
    const handle = (frame: number, color: string, size: number): void => {
        const x = Math.round((frame / frames) * w) + 0.5;
        c.strokeStyle = color;
        c.fillStyle = color;
        c.lineWidth = dpr;
        c.beginPath();
        c.moveTo(x, 0);
        c.lineTo(x, h);
        c.stroke();
        const t = size * dpr;
        for (const [y, dir] of [[0, 1], [h, -1]] as const) {
            c.beginPath();
            c.moveTo(x, y + (dir * t));
            c.lineTo(x + t, y);
            c.lineTo(x - t, y);
            c.closePath();
            c.fill();
        }
    };
    handle(edit.start, ink, 5);
    handle(edit.end, ink, 5);
    if (mode === 'melodic' && edit.loop) {
        handle(edit.loop.start, mark, 4);
        handle(edit.loop.end, mark, 4);
    }
};

/* ======================================================================
 * 组件
 * ==================================================================== */

export interface InstrumentMakerProps {
    /** 当前角色声音列表里能拿来做乐器的那些。 */
    sounds: {soundId: string; name: string}[];
    /** 按 soundId 取音频。 */
    bufferOf: (soundId: string) => AudioBuffer | null;
    /**
     * 开这个对话框时就带着的那段声音（右键「做成乐器」走这条）。
     *
     * 不给就是空手进来，先选音源。给了要**一开门就已经在那儿了** —— 用户点的
     * 是"用这条做成乐器"，再让他从下拉里把同一条挑一遍是白走一步。
     */
    from?: string | null;
    /** 做好了。返回的是已经落进库里的那件乐器，外面可以直接选中它。 */
    onDone: (id: string) => void;
    onClose: () => void;
}

export const InstrumentMaker: React.FC<InstrumentMakerProps> = ({
    sounds, bufferOf, from, onDone, onClose
}) => {
    /** 音源。`soundId` 为空表示是从文件/麦克风来的，还没进作品。 */
    const [source, setSource] = useState<
        {buffer: AudioBuffer; label: string; soundId: string} | null
    >(null);
    const [name, setName] = useState('');
    const [mode, setMode] = useState<PlayMode>('melodic');
    const [root, setRoot] = useState<Midi>(60);
    const [gain, setGain] = useState(1);
    const [attack, setAttack] = useState(DEFAULT_SAMPLER.ampEnv.attack);
    const [release, setRelease] = useState(DEFAULT_SAMPLER.ampEnv.release);
    /** 微调，音分。测出来的根音差半个音的时候用它，不用去动根音。 */
    const [tune, setTune] = useState(0);
    /** 低通截止。整段声音太亮/太闷时最直接的一个旋钮。 */
    /*
     * 上限跟着默认值走。
     *
     * 默认是 20000，而上一版滑杆写的 max 是 18000 —— 一个越界的初值让滑杆一
     * 上来就把它压到两百多赫兹，等于开机就套了一个闷罩子。截图里那个「223 Hz」
     * 就是这么来的。
     */
    const [cutoff, setCutoff] = useState(DEFAULT_SAMPLER.filter.cutoff);
    /** 循环开关。找得到循环点也可能不想要（一次性的采样循环起来就没完了）。 */
    const [looping, setLooping] = useState(true);
    const [busy, setBusy] = useState(false);
    const [over, setOver] = useState(false);

    /**
     * 自动量出来的那一份，只读。
     *
     * 用户拖过把手之后**不能改它** —— 它是"机器猜的"，下面那句提示要一直说
     * 得出机器猜了什么，而 `edit` 才是"现在实际用的"。两者混成一个的话，拖一下
     * 把手，那句"裁掉了开头 0.12 秒"就跟着变，看起来像是机器又重算了一遍。
     */
    const analysis = useMemo(
        () => (source ? analyse(source.buffer) : null),
        [source]
    );

    /** 现在实际用的裁剪点和循环点。把手拖的是它。 */
    const [edit, setEdit] = useState<Trim | null>(null);

    /** 峰值表：一份音源算一次。 */
    const peaks = useMemo(() => (source ? buildPeaks(source.buffer) : null), [source]);

    /**
     * 裁剪之后实际用的切点。
     *
     * **「裁了音频但试音没变化」就是这里漏的。** 上一版切片档用的是 `analysis`
     * 里那份原始切点，跟裁剪范围完全无关 —— 于是在切片档下拖把手，波形上的
     * 蓝色范围变了，声音一点没变。
     *
     * 不重新跑一遍 `findSlices`（那是整段扫描，拖动时每一帧都跑会卡），而是把
     * 原来那份**筛进裁剪范围**：切点是音频里的瞬态，裁剪只是决定留哪几个。
     */
    const slices = useMemo(() => {
        if (!analysis || !edit) {
            return [];
        }
        const kept = analysis.slices.filter(at => at > edit.start && at < edit.end);
        return [edit.start, ...kept];
    }, [analysis, edit]);

    /* 音源一换就把自动量出来的结果落到控件上，让人看得见它做了什么。 */
    useEffect(() => {
        if (!analysis) {
            setEdit(null);
            return;
        }
        /*
         * 一开门就把循环区收进裁剪范围。
         *
         * `trimSilence` 和 `findLoop` 是各算各的，循环点完全可能落在裁剪起点
         * 外面 —— 那时候两根橙色把手会孤零零地待在左边的暗区里，看着就像坏了。
         */
        setEdit(clampLoop({start: analysis.start, end: analysis.end, loop: analysis.loop}));
        setRoot(analysis.root ?? 60);
        /*
         * 档位也自动挑一个：测得出音高的多半是要当旋律弹的，测不出来的多半是
         * 鼓或效果音。猜错了改一下就行，但绝大多数时候省掉了这一步。
         */
        setMode(analysis.root !== null ? 'melodic' : 'oneshot');
    }, [analysis]);

    /** 试听用的音色。参数一动就重拼，键盘立刻是新的声音。 */
    const preview = useMemo((): Instrument | undefined => {
        if (!source || !analysis || !edit) {
            return undefined;
        }
        return {
            type: 'sampler',
            patch: buildPatch(
                source.soundId, source.label, mode,
                {...analysis, ...edit, slices, loop: looping ? edit.loop : null},
                root, gain, attack, release, tune, cutoff
            )
        };
    }, [source, analysis, edit, slices, looping, mode, root, gain, attack, release, tune, cutoff]);

    /*
     * 把音源挂到采样器找得到的地方。
     *
     * **这是"上传了没声音"的那个 bug。** 采样器按 `Zone.soundId` 到当前角色的
     * 声音列表里找音频，而工坊里拖进来的这段还没进作品 —— 于是每个音区都不
     * 就绪，整件乐器是哑的。用户能调所有参数，就是听不到任何东西。
     *
     * 从声音列表选的那条路本来是好的（那个 soundId 是真的），但两条路得一样，
     * 否则"为什么选的能响拖的不能响"没人解释得清。
     */
    useEffect(() => {
        if (!source) {
            return;
        }
        setLooseSample(source.soundId, source.buffer);
        return () => setLooseSample(source.soundId, null);
    }, [source]);

    /* ---- 波形 ---- */

    const waveRef = useRef<HTMLCanvasElement>(null);
    const themeRev = useThemeRevision();
    useEffect(() => {
        const el = waveRef.current;
        if (!el || !source || !analysis) {
            return;
        }
        const paint = (): void => {
            if (edit && peaks) {
                drawWave(el, peaks as Peaks, source.buffer.length, slices, mode, edit);
            }
        };
        const id = requestAnimationFrame(paint);
        const ro = new ResizeObserver(paint);
        ro.observe(el);
        return () => {
            cancelAnimationFrame(id);
            ro.disconnect();
        };
    }, [source, peaks, slices, mode, edit, themeRev]);

    /* ---- 把手 ---- */

    /**
     * 在波形上按下：抓最近的那根把手，然后跟着指针拖。
     *
     * 用指针捕获而不是在 window 上加监听：拖出画布外面（很容易，画布只有 96px
     * 高）时事件还得继续来，否则把手会停在半路，而用户以为自己还在拖。
     */
    /**
     * 在波形上按下：抓最近的那根把手，跟着指针拖。
     *
     * ## 拖动期间不碰 React
     *
     * 上一版每个 pointermove 都 `setEdit`，于是整个对话框重渲染一次 —— 七个
     * 滑杆、三张卡片、二十九个琴键，只为了把一条竖线挪几个像素。那就是"还是
     * 卡"。现在拖的是一个 ref，每一步只重画那一张画布，松手时才提交一次 state。
     * 这和编曲台播放头的做法是同一条路子（`ArrangeView` 的 `headRef`）。
     */
    const onWaveDown = useCallback((e: React.PointerEvent<HTMLCanvasElement>): void => {
        if (!source || !edit || !peaks) {
            return;
        }
        const el = e.currentTarget;
        const box = el.getBoundingClientRect();
        const n = source.buffer.length;
        const frameAt = (clientX: number): number =>
            Math.max(0, Math.min(n, Math.round(((clientX - box.left) / box.width) * n)));
        const px = (frame: number): number => (frame / n) * box.width;

        /*
         * 四根把手，按离指针的像素距离挑最近的一根。
         *
         * 循环那两根排在前面：它们和裁剪把手重合时，**上面那根（橙色）才是
         * 用户看得见、想抓的那根** —— 距离相等时先到的赢。
         */
        const pins: {key: 'loopStart' | 'loopEnd' | 'start' | 'end'; at: number}[] = [];
        if (mode === 'melodic' && looping && edit.loop) {
            pins.push({key: 'loopStart', at: edit.loop.start});
            pins.push({key: 'loopEnd', at: edit.loop.end});
        }
        pins.push({key: 'start', at: edit.start});
        pins.push({key: 'end', at: edit.end});

        const here = e.clientX - box.left;
        let best = pins[0];
        for (const p of pins) {
            if (Math.abs(px(p.at) - here) < Math.abs(px(best.at) - here)) {
                best = p;
            }
        }
        if (Math.abs(px(best.at) - here) > GRAB_PX) {
            return;
        }
        el.setPointerCapture(e.pointerId);

        /** 拖动期间的实时值。松手前不进 state。 */
        let live: Trim = edit;
        let raf = 0;
        const repaint = (): void => {
            raf = 0;
            const kept = analysis
                ? [live.start, ...analysis.slices.filter(at => at > live.start && at < live.end)]
                : [live.start];
            drawWave(el, peaks, n, kept, mode, live);
        };

        const move = (ev: PointerEvent): void => {
            const at = frameAt(ev.clientX);
            const loop = live.loop;
            switch (best.key) {
            case 'start':
                live = {...live, start: Math.min(at, live.end - 1)};
                break;
            case 'end':
                live = {...live, end: Math.max(at, live.start + 1)};
                break;
            case 'loopStart':
                /*
                 * **只夹在循环终点这一边。**
                 *
                 * 上一版还夹了"不许小于裁剪起点"，而循环区本来就可能落在裁剪
                 * 范围外面（两份分析各算各的）。两个条件一矛盾，`Math.max` 和
                 * `Math.min` 互相抵消，这根把手就被钉死在原地拖不动 —— 那正是
                 * 橙色拖不动的原因。范围的事交给下面 `clampLoop` 在松手时收拾。
                 */
                if (loop) {
                    live = {...live, loop: {...loop, start: Math.min(at, loop.end - 1)}};
                }
                break;
            default:
                if (loop) {
                    live = {...live, loop: {...loop, end: Math.max(at, loop.start + 1)}};
                }
                break;
            }
            if (!raf) {
                raf = requestAnimationFrame(repaint);
            }
        };

        const up = (): void => {
            el.removeEventListener('pointermove', move);
            el.removeEventListener('pointerup', up);
            el.removeEventListener('pointercancel', up);
            if (raf) {
                cancelAnimationFrame(raf);
            }
            setEdit(clampLoop(live));
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
    }, [source, peaks, analysis, edit, mode, looping]);

    /* ---- 音源进来 ---- */

    const takeFile = useCallback(async (file: File): Promise<void> => {
        setBusy(true);
        try {
            const buffer = await ctx().decodeAudioData(await file.arrayBuffer());
            if (isSilent(buffer)) {
                toast.error('这个文件是静音的，做出来的乐器不会响');
                return;
            }
            const label = file.name.replace(/\.[^.]+$/, '') || i18nT('采样');
            setSource({buffer, label, soundId: `maker:${newId()}`});
            setName(prev => prev || label);
        } catch {
            toast.error('这个文件解不开，换个 wav 或 mp3 试试');
        } finally {
            setBusy(false);
        }
    }, []);

    const takeExisting = useCallback((soundId: string): void => {
        const buffer = bufferOf(soundId);
        const label = sounds.find(s => s.soundId === soundId)?.name ?? i18nT('采样');
        if (!buffer) {
            toast.error('这条声音读不出来');
            return;
        }
        if (isSilent(buffer)) {
            /*
             * 多半是一首还没渲染过的乐曲。说清楚下一步该干嘛 —— 光说"这是
             * 静音的"，用户看着一条明明在列表里、还标着时长的声音，只会更懵。
             */
            toast.error('这条声音里没有音频（还没渲染过的乐曲）。先右键把它渲染成音频。');
            return;
        }
        setSource({buffer, label, soundId});
        setName(prev => prev || label);
    }, [bufferOf, sounds]);

    /* 带着一条声音进来的：开门就载入它，只做一次。 */
    const loaded = useRef(false);
    useEffect(() => {
        if (from && !loaded.current) {
            loaded.current = true;
            takeExisting(from);
        }
    }, [from, takeExisting]);

    /* ---- 存进库 ---- */

    const save = useCallback(async (): Promise<void> => {
        if (!source || !analysis || !preview) {
            return;
        }
        setBusy(true);
        try {
            const patch = (preview as {patch: SamplerPatch}).patch;
            /*
             * 音频跟着乐器一起进库 —— 库要能跨作品用，只存一个 soundId 的话
             * 换个作品就是空引用（见 `instrumentLibrary.ts` 顶上的说明）。
             */
            const wav = encodeWav(source.buffer);
            const made = await addInstrument(name || source.label, mode, patch, [{
                id: source.soundId,
                wav: wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer
            }]);
            toast.success(i18nT('「{name}」已加入乐器库', {name: made.name}));
            onDone(made.id);
        } catch (e) {
            toast.error(e instanceof Error ? e.message : i18nT('存不进去'));
        } finally {
            setBusy(false);
        }
    }, [source, analysis, preview, name, mode, onDone]);

    /* ---- 画 ---- */

    const filePick = useRef<HTMLInputElement>(null);

    return (
        <div className="s2 s2-mk-backdrop" onMouseDown={onClose}>
            <div
                className="s2-mk"
                role="dialog"
                aria-label={i18nT('做一个乐器')}
                onMouseDown={e => e.stopPropagation()}
                onDragOver={e => {
                    e.preventDefault();
                    setOver(true);
                }}
                onDragLeave={() => setOver(false)}
                onDrop={e => {
                    e.preventDefault();
                    setOver(false);
                    const file = e.dataTransfer?.files?.[0];
                    if (file) {
                        void takeFile(file);
                    }
                }}
            >
                <div className="s2-mk-head">
                    <span className="s2-mk-title">{i18nT('做一个乐器')}</span>
                    <Btn icon="close" size="sm" title={i18nT('关闭')} onClick={onClose} />
                </div>

                <input
                    ref={filePick}
                    type="file"
                    accept="audio/*"
                    hidden
                    onChange={e => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (f) {
                            void takeFile(f);
                        }
                    }}
                />

                {!source ? (
                    /*
                      * 空状态就是**整个对话框**，不是一张小卡片浮在空白里。
                      * 这一步只有一个问题要回答：声音从哪来。
                      */
                    <div className={`s2-mk-drop${over ? ' is-over' : ''}`}>
                        <Icon name="upload" size={28} />
                        <div className="s2-mk-drop-main">{i18nT('拖入音频文件')}</div>
                        <div className="s2-mk-drop-or">{i18nT('或者')}</div>
                        <div className="s2-mk-drop-acts">
                            <Btn icon="folder" onClick={() => filePick.current?.click()}>
                                {i18nT('选个文件')}
                            </Btn>
                            {sounds.length ? (
                                <select
                                    className="s2-select is-sm"
                                    defaultValue=""
                                    aria-label={i18nT('从声音列表选')}
                                    onChange={e => e.target.value && takeExisting(e.target.value)}
                                >
                                    <option value="" disabled>{i18nT('从声音列表选择…')}</option>
                                    {sounds.map(s => (
                                        <option key={s.soundId} value={s.soundId}>{s.name}</option>
                                    ))}
                                </select>
                            ) : null}
                        </div>
                        <div className="s2-mk-drop-tip">
                            {i18nT('较长的元音（如「啊——」）效果最佳：可找到循环点，按住按键即可持续发声。')}
                        </div>
                    </div>
                ) : (
                    <div className="s2-mk-body">
                        <label className="s2-mk-name">
                            <span>{i18nT('名字')}</span>
                            <input
                                value={name}
                                placeholder={source.label}
                                onChange={e => setName(e.target.value)}
                            />
                            <Btn
                                icon="upload"
                                size="sm"
                                title={i18nT('换一段声音')}
                                onClick={() => filePick.current?.click()}
                            />
                        </label>

                        <canvas
                            ref={waveRef}
                            className="s2-mk-wave"
                            aria-label={i18nT('波形：拖动两端把手进行裁剪')}
                            onPointerDown={onWaveDown}
                        />
                        {/*
                          * 自动做了什么，用一行说清楚。
                          *
                          * 这一行是这个界面上信息密度最高的地方：它同时回答了
                          * "它认出这是什么音了吗"和"它替我改了什么"。不写的话
                          * 用户只会看到一条波形和一个莫名其妙的根音。
                          */}
                        <div className="s2-mk-auto">
                            {analysis?.root !== null && analysis
                                ? i18nT('检测到 {p}，根音按此设定', {p: noteName(analysis.root as Midi)})
                                : i18nT('未检测到固定音高，按单击音处理')}
                            {analysis && analysis.start > 0
                                ? i18nT(' · 裁掉了开头 {p} 秒静音', {p: (analysis.start / source.buffer.sampleRate)
                                    .toFixed(2)})
                                : ''}
                            {analysis?.loop ? i18nT(' · 已找到循环点，按住可持续发声') : ''}
                        </div>
                        <div className="s2-mk-auto is-tip">
                            {mode === 'sliced'
                                ? i18nT('切分为 {length} 片，自 {p} 起每片对应一个键', {length: slices.length, p: noteName(SLICE_LO)})
                                + i18nT('。拖动蓝色把手调整范围，片数随之变化。')
                                : i18nT('拖动蓝色把手裁剪，拖动橙色把手调整循环区。')}
                        </div>

                        <div className="s2-mk-modes">
                            {MODES.map(m => (
                                <button
                                    key={m.value}
                                    type="button"
                                    className={mode === m.value
                                        ? 's2-mk-mode is-on'
                                        : 's2-mk-mode'}
                                    onClick={() => setMode(m.value)}
                                >
                                    <span className="s2-mk-mode-name">{i18nT(m.label)}</span>
                                    <span className="s2-mk-mode-hint">{i18nT(m.hint)}</span>
                                </button>
                            ))}
                        </div>

                        <div className="s2-mk-knobs">
                            {/* 根音只在会变调的那一档有意义。 */}
                            {mode === 'melodic' ? (
                                <label className="s2-mk-knob">
                                    <span>{i18nT('根音')}</span>
                                    <input
                                        type="range"
                                        min={24}
                                        max={96}
                                        step={1}
                                        value={root}
                                        onChange={e => setRoot(Number(e.target.value))}
                                    />
                                    <b>{noteName(root)}</b>
                                </label>
                            ) : null}
                            <label className="s2-mk-knob">
                                <span>{i18nT('音量')}</span>
                                <Slider
                                    value={gain}
                                    min={0}
                                    max={2}
                                    step={0.01}
                                    aria-label={i18nT('音量')}
                                    onChange={setGain}
                                />
                                <b>{`${Math.round(gain * 100)}%`}</b>
                            </label>
                            <label className="s2-mk-knob">
                                <span>{i18nT('起音')}</span>
                                <Slider
                                    value={attack}
                                    min={0}
                                    max={1}
                                    step={0.005}
                                    aria-label={i18nT('起音')}
                                    onChange={setAttack}
                                />
                                <b>{`${Math.round(attack * 1000)} ms`}</b>
                            </label>
                            {/* 微调：根音差半个音的时候动它，比去挪根音直观。 */}
                            {mode === 'melodic' ? (
                                <label className="s2-mk-knob">
                                    <span>{i18nT('微调')}</span>
                                    <Slider
                                        value={tune}
                                        min={-100}
                                        max={100}
                                        step={1}
                                        reset={0}
                                        aria-label={i18nT('微调')}
                                        onChange={setTune}
                                    />
                                    <b>{`${tune > 0 ? '+' : ''}${tune}`}</b>
                                </label>
                            ) : null}
                            <label className="s2-mk-knob">
                                <span>{i18nT('音色')}</span>
                                <Slider
                                    value={cutoff}
                                    min={200}
                                    max={20000}
                                    step={10}
                                    log
                                    aria-label={i18nT('音色明暗')}
                                    onChange={setCutoff}
                                />
                                <b>{cutoff >= 19000 ? i18nT('原样') : `${Math.round(cutoff)} Hz`}</b>
                            </label>
                            <label className="s2-mk-knob">
                                <span>{i18nT('释放')}</span>
                                <Slider
                                    value={release}
                                    min={0}
                                    max={3}
                                    step={0.01}
                                    aria-label={i18nT('释放')}
                                    onChange={setRelease}
                                />
                                <b>{`${release.toFixed(2)} s`}</b>
                            </label>
                        </div>

                        {/*
                          * 循环开关。只在旋律档、而且真的找到了循环点时才有意义
                          *（别的情况下它没有可开关的东西）。
                          */}
                        {mode === 'melodic' && analysis?.loop ? (
                            <label className="s2-mk-loop">
                                <input
                                    type="checkbox"
                                    checked={looping}
                                    onChange={e => setLooping(e.target.checked)}
                                />
                                <span>{i18nT('按住即持续发声（循环）')}</span>
                            </label>
                        ) : null}

                        {/* 试听。改完立刻能弹，这是这个界面唯一的验收方式。 */}
                        <div className="s2-mk-keys">
                            <Keyboard
                                instrument={preview}
                                octaves={2}
                                octave={mode === 'sliced' ? 2 : 4}
                                bare
                            />
                        </div>
                    </div>
                )}

                <div className="s2-mk-foot">
                    <span className="s2-mk-foot-tip">
                        {source ? i18nT('加入乐器库后，所有作品的乐器选择器中均可选用') : ''}
                    </span>
                    <Btn onClick={onClose}>{i18nT('取消')}</Btn>
                    <Btn
                        variant="primary"
                        disabled={!source || busy}
                        onClick={() => void save()}
                    >
                        {busy ? i18nT('处理中…') : i18nT('加进乐器库')}
                    </Btn>
                </div>
            </div>
        </div>
    );
};

export default InstrumentMaker;
