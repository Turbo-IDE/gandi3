/*
 * 实时录制：把"什么时候按下、什么时候松开"变成音符。
 *
 * 纯数据，不碰 Web Audio、也不碰 React —— 输入是一串带拍数的按下/松开，输出是
 * 一批 `Note`。屏幕键盘、MIDI 键盘、将来的电脑键盘映射都往这一份里喂，所以
 * "录出来的音符长什么样"只有一处说了算。
 *
 * ## 预备拍（pre-roll）
 *
 * 按下录音不是立刻开始录，而是先把播放头往前挪一小节、放着节拍器跑过来 ——
 * 没有这一段，第一个音永远是抢拍的（人要听到拍子才跟得上）。所以这里分两个
 * 位置：`from` 是**开始收音符**的那一拍，播放是从 `from - preRoll` 起的。
 * 预备拍里弹的东西一律丢掉。
 *
 * ## 量化
 *
 * 可开可关。开着时起点吸到格子上、长度至少一格 —— 那是"录进来能直接用"和
 * "录进来是我弹的样子"之间的取舍，两种人都有，所以做成开关而不是替谁决定。
 *
 * **只在收尾时量化一次**，不在按下的那一刻就吸：按下时还不知道这个音多长，
 * 而"起点吸到下一格、长度按原始时值算"会得到一个跨在格子上的怪音符。
 */

import type {Beats, Midi, Note} from './types';
import {newId} from './score';

/** 一个还按着的键。 */
interface Held {
    pitch: Midi;
    velocity: number;
    /** 按下时播放头在第几拍（绝对拍）。 */
    at: Beats;
}

export interface RecorderOptions {
    /** 从第几拍开始收。比这早的（预备拍里的）一律丢掉。 */
    from: Beats;
    /** 量化格，拍。0 或不给 = 不量化，录成什么样就是什么样。 */
    grid?: Beats;
    /** 最短音符。太短的按键（手滑碰到）会被抬到这个长度而不是变成一个点。 */
    minLength?: Beats;
}

/**
 * 一次录制。
 *
 * 用法：`noteOn` / `noteOff` 一路喂，最后 `finish(atBeat)` 收尾拿结果。
 * 收尾时还按着的键按 `atBeat` 结束 —— 停止录音时手还在琴键上是常态。
 */
export interface Recorder {
    noteOn(pitch: Midi, velocity: number, at: Beats): void;
    noteOff(pitch: Midi, at: Beats): void;
    /** 收尾，返回录到的音符（**绝对拍**，调用方自己减去片段起点）。 */
    finish(at: Beats): Note[];
    /** 已经录到几个了。界面上拿它决定要不要提示"没录到东西"。 */
    readonly count: number;
}

const DEFAULT_MIN: Beats = 1 / 16;

export const createRecorder = (opts: RecorderOptions): Recorder => {
    const from = Math.max(0, opts.from);
    const grid = Math.max(0, opts.grid ?? 0);
    const minLength = Math.max(1 / 64, opts.minLength ?? DEFAULT_MIN);

    /**
     * 还按着的键，一个音高一条。
     *
     * 同一个音高重复按下（有些 MIDI 键盘会在没发 note off 的情况下再发一个
     * note on）**覆盖**旧的那条，而不是堆两条：堆着的话松开时只关得掉一个，
     * 另一个会一直挂到收尾，变成一个长得离谱的音符。
     */
    const held = new Map<Midi, Held>();
    const out: Note[] = [];

    /** 吸到最近的格子。grid 为 0 时原样返回。 */
    const snap = (beat: Beats): Beats =>
        (grid > 0 ? Math.round(beat / grid) * grid : beat);

    const close = (h: Held, at: Beats): void => {
        const rawStart = h.at;
        const rawEnd = Math.max(rawStart, at);
        let start = snap(rawStart);
        let length = grid > 0
            /* 长度也吸到格子，但**至少一格** —— 吸成 0 的音符不发声。 */
            ? Math.max(grid, Math.round((rawEnd - rawStart) / grid) * grid)
            : rawEnd - rawStart;
        if (start < 0) {
            start = 0;
        }
        length = Math.max(minLength, length);
        out.push({
            id: newId(),
            start,
            length,
            pitch: h.pitch,
            velocity: h.velocity
        });
    };

    return {
        noteOn: (pitch, velocity, at) => {
            /* 预备拍里弹的不算。 */
            if (at < from) {
                return;
            }
            held.set(pitch, {pitch, velocity, at});
        },
        noteOff: (pitch, at) => {
            const h = held.get(pitch);
            if (!h) {
                return;
            }
            held.delete(pitch);
            close(h, at);
        },
        finish: at => {
            for (const h of held.values()) {
                close(h, at);
            }
            held.clear();
            out.sort((a, b) => (a.start - b.start) || (a.pitch - b.pitch));
            return out;
        },
        get count() {
            return out.length + held.size;
        }
    };
};
