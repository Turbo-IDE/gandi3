/*
 * 量化：把音符往节奏格子上吸。
 *
 * 之所以是纯数学的一小段（设计文档 §3.4）：乐谱里的时间单位是**拍**，不是秒。
 * 拍的格子不随 BPM 变，也不随变速点变，所以这里既不需要 Score，也不需要
 * tempoMap —— 换个速度重新播放，量化过的音符还是在格子上。
 *
 * 强度这个参数不是装饰。实时录进来的演奏拉到 1（完全对齐）会变得像机器打的
 * 一样死板，拉到 0.5 只把偏差收一半，人味还在但不散架 —— 这是所有 DAW 都有
 * 而多数玩具编辑器没有的一档。
 */

import type {Beats, Note, Unit} from './types';
import {tm} from '@/i18n';

/**
 * 量化格子。
 *
 * 三连音写成 1/3 和 1/6 而不是 0.333 —— 让浮点误差只在最后一次乘除里出现一次。
 * 三十二分以下不给：再细的格子在屏幕上已经分不开，给了只会让人误点。
 */
export const GRIDS: {label: string; beats: Beats}[] = [
    {label: tm('全音符'), beats: 4},
    {label: tm('二分音符'), beats: 2},
    {label: tm('四分音符'), beats: 1},
    {label: tm('八分音符'), beats: 0.5},
    {label: tm('十六分音符'), beats: 0.25},
    {label: tm('三十二分音符'), beats: 0.125},
    {label: tm('八分三连音'), beats: 1 / 3},
    {label: tm('十六分三连音'), beats: 1 / 6}
];

/**
 * 抹掉浮点尾巴。
 *
 * 1/3 的格子会算出 0.30000000000000004 这种值，它本身无害，但它会被写进
 * 音符、被导出成 MIDI、被拿去和别的位置比相等，一路传染。拍的有效精度到
 * 千分之一已经远超听觉，六位小数是白送的余量。
 */
const tidy = (beats: Beats): Beats => Math.round(beats * 1e6) / 1e6;

/** 往最近的格线挪 strength 那么多。strength = 1 就是直接对齐。 */
const pull = (value: Beats, grid: Beats, strength: Unit): Beats =>
    tidy(value + ((Math.round(value / grid) * grid) - value) * strength);

/**
 * 量化一批音符。
 *
 * **只动 start，不动 length**（除非 `alsoLength` 为真）。这是有意的：把时值
 * 一起吸到格子上，会让所有音符长得一模一样，连奏和断奏的区别当场消失 ——
 * 而那正是人弹出来的东西里最值钱的部分。需要"音符也对齐"的场合（比如从
 * 积木导入的机械节奏）再显式打开。
 *
 * 没被挪动的音符**保持原来的对象**，只有返回的数组是新的。卷帘和轨道列表
 * 靠引用相等决定重画，全量新建对象会让一次量化触发整屏重绘。
 *
 * @param notes      旧音符；不会被改动
 * @param grid       格子大小，拍；从 `GRIDS` 里取。<= 0 时什么都不做
 * @param strength   0~1，默认 1。0 = 原样不动，0.5 = 偏差收一半，1 = 完全对齐
 * @param alsoLength 真的话时值也吸到格子上，且不短于一格
 * @returns 新数组，顺序和入参一致（**没有重新排序** —— 量化最多让相邻两个
 *          音符换位，调用方要有序的话自己排，或者走 score.ts 的编辑函数）
 */
export const quantize = (
    notes: Note[], grid: Beats, strength: Unit = 1, alsoLength = false
): Note[] => {
    if (!(grid > 0) || strength <= 0) {
        return notes.slice();
    }
    const s = Math.min(1, strength);
    return notes.map(n => {
        const start = Math.max(0, pull(n.start, grid, s));
        const length = alsoLength ? Math.max(grid, pull(n.length, grid, s)) : n.length;
        return (start === n.start && length === n.length) ? n : {...n, start, length};
    });
};

/**
 * 离一个拍位置最近的格线。
 *
 * 卷帘画音符、拖音符时要的是这个：拖到哪就吸到哪，不经过 Note。
 *
 * @param beat 拍位置
 * @param grid 格子大小，拍。<= 0 时原样返回（等于"关掉吸附"）
 */
export const snapBeat = (beat: Beats, grid: Beats): Beats =>
    (grid > 0 ? tidy(Math.round(beat / grid) * grid) : beat);
