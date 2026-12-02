/*
 * 拍 ↔ 秒 ↔ 小节。
 *
 * 乐谱里一切时间都是**拍**（设计文档 §3.4）：改 BPM 不动音符，变速点才有
 * 意义，量化才是纯数学。折算成秒只发生在两个地方 —— 调度器排音符的时候，
 * 和离线渲染的时候。
 *
 * 小节同理是算出来的，不是存出来的。音符挂在小节上的话，改一次拍号就要重排
 * 全部音符。
 *
 * 这里的东西被所有模块用，所以：纯函数、不依赖 DOM、不依赖 AudioContext。
 */

import type {Beats, MeterChange, Score, Seconds, TempoChange, Unit} from './types';

/* ======================================================================
 * 拍号
 * ==================================================================== */

/**
 * 一个小节有几拍。
 *
 * 拍 = 四分音符，所以 6/8 是三拍不是六拍：6 个八分音符 = 3 个四分音符。
 * 记谱上说"六八拍有六拍"是另一回事，那说的是记谱单位，不是我们的时间单位。
 */
export const beatsPerBar = (meter: MeterChange): Beats =>
    meter.num * (4 / meter.den);

/** 拍号表里管着第 bar 小节的那一条。 */
export const meterAt = (meters: MeterChange[], bar: number): MeterChange => {
    let found = meters[0] ?? {bar: 0, num: 4, den: 4};
    for (const m of meters) {
        if (m.bar <= bar) {
            found = m;
        } else {
            break;
        }
    }
    return found;
};

/**
 * 第 bar 小节从第几拍开始。
 *
 * 拍号表按 bar 升序，逐段累加。段数是个位数，没必要建索引。
 */
export const barToBeats = (meters: MeterChange[], bar: number): Beats => {
    const list = sortedMeters(meters);
    let beats = 0;
    for (let i = 0; i < list.length; i++) {
        const from = list[i].bar;
        if (from >= bar) {
            break;
        }
        // 这一段管到下一条拍号出现为止，或者管到我们要的那小节为止。
        const to = Math.min(list[i + 1]?.bar ?? bar, bar);
        beats += (to - from) * beatsPerBar(list[i]);
    }
    return beats;
};

/** 第 beats 拍落在第几小节的第几拍上。bar 和 beat 都从 0 起算。 */
export const beatsToBar = (
    meters: MeterChange[], beats: Beats
): {bar: number; beat: Beats} => {
    const list = sortedMeters(meters);
    let acc = 0;
    for (let i = 0; i < list.length; i++) {
        const per = beatsPerBar(list[i]);
        const next = list[i + 1];
        const span = next ? (next.bar - list[i].bar) * per : Infinity;
        if (beats < acc + span) {
            const into = beats - acc;
            const bar = list[i].bar + Math.floor(into / per);
            return {bar, beat: into - (Math.floor(into / per) * per)};
        }
        acc += span;
    }
    return {bar: 0, beat: beats};
};

const sortedMeters = (meters: MeterChange[]): MeterChange[] => {
    const list = meters.length ? [...meters] : [{bar: 0, num: 4, den: 4}];
    list.sort((a, b) => a.bar - b.bar);
    if (list[0].bar !== 0) {
        list.unshift({bar: 0, num: 4, den: 4});
    }
    return list;
};

/* ======================================================================
 * 速度
 * ==================================================================== */

/**
 * 变速点摊平成一张"从第几拍起是多少 BPM"的表。
 *
 * 变速点存的是小节号（作曲的人是按小节想的），但折算成秒要按拍积分，所以
 * 先换成拍。
 */
export interface TempoSegment {
    from: Beats;
    bpm: number;
    /** 这一段起点对应的秒数，预先累好，查询时就不用从头再加一遍。 */
    at: Seconds;
}

export const tempoSegments = (score: Score): TempoSegment[] => {
    const changes: TempoChange[] = score.tempoMap.length ? [...score.tempoMap] : [];
    changes.sort((a, b) => a.bar - b.bar);
    if (!changes.length || changes[0].bar !== 0) {
        changes.unshift({bar: 0, bpm: score.bpm});
    }

    const segments: TempoSegment[] = [];
    let at = 0;
    for (let i = 0; i < changes.length; i++) {
        const from = barToBeats(score.meter, changes[i].bar);
        const bpm = Math.max(1, changes[i].bpm);
        if (i > 0) {
            const prev = segments[segments.length - 1];
            at += ((from - prev.from) * 60) / prev.bpm;
        }
        // 同一小节上写了两个变速点：后写的赢，不要产生一段长度为 0 的段。
        if (segments.length && segments[segments.length - 1].from === from) {
            segments[segments.length - 1] = {from, bpm, at: segments[segments.length - 1].at};
        } else {
            segments.push({from, bpm, at});
        }
    }
    return segments;
};

/** 第 beats 拍是第几秒。 */
export const beatsToSeconds = (segments: TempoSegment[], beats: Beats): Seconds => {
    const seg = segmentAt(segments, beats);
    return seg.at + ((beats - seg.from) * 60) / seg.bpm;
};

/** 第 seconds 秒是第几拍。 */
export const secondsToBeats = (segments: TempoSegment[], seconds: Seconds): Beats => {
    let seg = segments[0];
    for (const s of segments) {
        if (s.at <= seconds) {
            seg = s;
        } else {
            break;
        }
    }
    return seg.from + ((seconds - seg.at) * seg.bpm) / 60;
};

const segmentAt = (segments: TempoSegment[], beats: Beats): TempoSegment => {
    let seg = segments[0];
    for (const s of segments) {
        if (s.from <= beats) {
            seg = s;
        } else {
            break;
        }
    }
    return seg;
};

/** 一段拍数在当前速度下有多少秒。跨变速点也对。 */
export const beatSpanToSeconds = (
    segments: TempoSegment[], from: Beats, length: Beats
): Seconds =>
    beatsToSeconds(segments, from + length) - beatsToSeconds(segments, from);

/* ======================================================================
 * 摇摆
 * ==================================================================== */

/**
 * 把一个拍位置按摇摆量挪一挪。
 *
 * 每一拍内部分成前后两个八分：swing = 0 时正好在 0.5，swing = 1 时挪到 2/3
 * （三连音感）。中间的位置分段线性插值 —— 这样十六分音符也跟着摆，而不是
 * 只有正好落在八分格上的音符才动。
 *
 * 只在**播放和渲染**时用，不改音符数据 —— 摇摆是一个演奏方式，不是记谱。
 */
export const applySwing = (beats: Beats, swing: Unit): Beats => {
    if (swing <= 0) {
        return beats;
    }
    const bar = Math.floor(beats);
    const f = beats - bar;
    const pivot = 0.5 + (Math.min(1, swing) / 6);
    const moved = f <= 0.5
        ? (f / 0.5) * pivot
        : pivot + (((f - 0.5) / 0.5) * (1 - pivot));
    return bar + moved;
};

/* ======================================================================
 * 给画东西的人用的
 * ==================================================================== */

export interface BarLine {
    bar: number;
    beats: Beats;
    /** 这一小节有几拍，画拍线用。 */
    per: Beats;
    /** 这一小节头上要不要写拍号（因为拍号在这里变了）。 */
    meterChanged: boolean;
}

/**
 * 视口里能看见的小节线。
 *
 * 卷帘、五线谱、简谱、鼓机都要画小节线，四个地方各写一遍循环就会各错一次，
 * 所以放在这里。
 */
export const barsInRange = (
    meters: MeterChange[], from: Beats, to: Beats
): BarLine[] => {
    const list = sortedMeters(meters);
    const out: BarLine[] = [];
    const start = beatsToBar(list, Math.max(0, from)).bar;
    let bar = start;
    let beats = barToBeats(list, bar);
    // 上限只是防呆：视口再宽也不该画出几万条线，那说明缩放算错了。
    for (let guard = 0; guard < 4096 && beats <= to; guard++) {
        const m = meterAt(list, bar);
        out.push({
            bar,
            beats,
            per: beatsPerBar(m),
            meterChanged: list.some(x => x.bar === bar) && bar > 0
        });
        beats += beatsPerBar(m);
        bar++;
    }
    return out;
};

/** `1:2:480` 那种位置显示：小节:拍:细分。给走带条用。 */
export const formatPosition = (meters: MeterChange[], beats: Beats): string => {
    const {bar, beat} = beatsToBar(meters, Math.max(0, beats));
    const whole = Math.floor(beat);
    const ticks = Math.round((beat - whole) * 480);
    return `${bar + 1}:${whole + 1}:${String(ticks).padStart(3, '0')}`;
};

/** `01:23.456` 那种时间显示。 */
export const formatSeconds = (seconds: Seconds): string => {
    const s = Math.max(0, seconds);
    const min = Math.floor(s / 60);
    const rest = s - (min * 60);
    return `${String(min).padStart(2, '0')}:${rest.toFixed(3).padStart(6, '0')}`;
};
