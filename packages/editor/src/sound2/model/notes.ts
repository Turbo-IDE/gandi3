/*
 * 音符的成批编辑：切分、粘合、连奏、人性化。
 *
 * 和 `quantize.ts` 分开，因为那一份只干一件事（往格子上吸），而这四个是
 * "选中一片音符，让它们整体变成另一个样子"。共同点是它们全都**只是数组
 * 到数组的纯函数**：不认识 Score、不认识片段、不认识轨道，所以卷帘、编曲台、
 * 以后的批处理都能直接用同一份，也能不开浏览器就测。
 *
 * 四个函数的共同约定：
 *
 * - 入参数组不被改动；返回的是新数组。
 * - **没被改动的音符保持原来的对象引用**。卷帘和轨道列表靠引用相等决定重画，
 *   全量新建对象会让一次"连奏"触发整屏重绘（`quantize` 上面写着同一句话）。
 * - 顺序按 `start` 排好。切分会凭空多出音符，粘合会少掉音符，调用方拿回去
 *   直接换整片段就行，不用自己再排一次。
 */

import {newId} from './score';
import type {Beats, Note} from './types';

/** 抹掉浮点尾巴。理由同 `quantize.ts`：拍的有效精度到千分之一已经远超听觉。 */
const tidy = (beats: Beats): Beats => Math.round(beats * 1e6) / 1e6;

/**
 * 切完还算数的最短音符。
 *
 * 比这还短的碎片没有意义：三十二分音符在 120 BPM 下是 62 毫秒，再短就只是
 * 一声"嗒"。切分时两边都短于它就干脆不切 —— 与其给两个听不出来的碎片，
 * 不如什么都不做。
 */
const MIN_LENGTH: Beats = 1 / 32;

/** 按开始时间排；同一时刻的按音高排，好让结果稳定。 */
const ordered = (notes: Note[]): Note[] =>
    notes.slice().sort((a, b) => (a.start - b.start) || (a.pitch - b.pitch));

/**
 * 在某一拍处把音符切成两段。
 *
 * 只切**跨过那一点**的音符：正好从那儿开始的、已经结束了的、还没开始的，
 * 一律原样。切点落在音符两端 `MIN_LENGTH` 以内也不切。
 *
 * 后半段是一个**新 id**。这不是实现细节 —— 切完之后两半要能分别选中、分别
 * 拖动，共用一个 id 的话选中一个就会选中两个。
 *
 * @param notes 旧音符；不会被改动
 * @param at    切点，和 `Note.start` 同一套坐标（片段内的相对拍）
 * @param only  只切这些 id；不给就切全部
 */
export const splitNotes = (notes: Note[], at: Beats, only?: Set<string>): Note[] => {
    const out: Note[] = [];
    for (const n of notes) {
        const end = n.start + n.length;
        const wanted = !only || only.has(n.id);
        const head = at - n.start;
        const tail = end - at;
        if (!wanted || head < MIN_LENGTH || tail < MIN_LENGTH) {
            out.push(n);
            continue;
        }
        out.push({...n, length: tidy(head)});
        out.push({...n, id: newId(), start: tidy(at), length: tidy(tail)});
    }
    return ordered(out);
};

/**
 * 把每个音符按格子切成若干段。
 *
 * "整音符变八个八分"就是这个 —— 做节奏型时比一刀一刀切快得多。
 *
 * 切点落在**格线上**，不是从音符自己的起点起算：一个起点没对齐的音符切出来
 * 的第一段会短一点，正好把它带回格子上，这是想要的。
 *
 * @param notes 旧音符；不会被改动
 * @param grid  格子大小，拍。<= 0 时什么都不做
 * @param only  只切这些 id；不给就切全部
 */
export const sliceNotes = (notes: Note[], grid: Beats, only?: Set<string>): Note[] => {
    if (!(grid > 0)) {
        return notes.slice();
    }
    const out: Note[] = [];
    for (const n of notes) {
        const end = n.start + n.length;
        if ((only && !only.has(n.id)) || n.length <= grid + MIN_LENGTH) {
            out.push(n);
            continue;
        }
        let at = n.start;
        let first = true;
        while (at < end - MIN_LENGTH) {
            /* 下一条格线；正好站在格线上时要往前跨一整格，否则原地死循环。 */
            const line = Math.floor((at / grid) + 1 + 1e-9) * grid;
            const to = Math.min(line, end);
            out.push({
                ...n,
                id: first ? n.id : newId(),
                start: tidy(at),
                length: tidy(to - at)
            });
            first = false;
            at = to;
        }
    }
    return ordered(out);
};

/**
 * 把同一音高上首尾相接的音符并成一个。
 *
 * "相接"包含重叠和中间有一点点缝：缝小于 `gap` 就当它们本来是一个音。默认的
 * 一个三十二分是切分留下的浮点误差量级，不是一个真的休止。
 *
 * 力度取**第一个**的，不取平均：并起来的这一个音是从第一个音开始响的，人听到
 * 的强弱就是那一下的强弱，平均出来的数在波形上对不上。
 *
 * @param notes 旧音符；不会被改动
 * @param only  只并这些 id；不给就并全部。没被选中的音符不参与，也不挡路
 * @param gap   算作"接上了"的最大缝隙，拍
 */
export const glueNotes = (notes: Note[], only?: Set<string>, gap: Beats = 1 / 32): Note[] => {
    const wanted = ordered(notes.filter(n => !only || only.has(n.id)));
    const rest = notes.filter(n => only && !only.has(n.id));
    /** 每个音高上，正在攒的那一个音。 */
    const open = new Map<number, Note>();
    const out: Note[] = [];
    /** 攒完了，收进结果。长度没变就还给原来那个对象。 */
    const close = (grown: Note, from: Note): void => {
        out.push(grown.length === from.length ? from : grown);
    };
    /** 每个音高上最后一个进来的原始音符，用来判断"还回不回得去"。 */
    const source = new Map<number, Note>();

    for (const n of wanted) {
        const held = open.get(n.pitch);
        if (held && n.start <= held.start + held.length + gap) {
            const end = Math.max(held.start + held.length, n.start + n.length);
            open.set(n.pitch, {...held, length: tidy(end - held.start)});
            continue;
        }
        if (held) {
            close(held, source.get(n.pitch) as Note);
        }
        open.set(n.pitch, n);
        source.set(n.pitch, n);
    }
    for (const [pitch, held] of open) {
        close(held, source.get(pitch) as Note);
    }
    return ordered(out.concat(rest));
};

/**
 * 连奏：把每个音拉长到下一个音开始的地方。
 *
 * 下一个音**不分音高**。这是 Cubase / Logic 的 Legato 的做法，也是唯一说得通
 * 的一种：连奏想要的是"这条线中间没有缝"，而一条旋律线上的下一个音本来就
 * 可能是任何音高。按音高各连各的会让和弦里的每个音各自拉到很远的地方去。
 *
 * 同时开始的一堆音（和弦）算一个事件：它们一起拉到再下一个事件那里，不会
 * 互相把对方截断。
 *
 * 最后那个音（或者最后那个和弦）不动 —— 它后面没有"下一个"，拉到哪里都是
 * 编出来的。
 *
 * @param notes 旧音符；不会被改动
 * @param only  只连这些 id；不给就连全部。**没选中的音符也算"下一个"**：
 *              连奏问的是"这条线上下一个音在哪"，那和选中了谁没有关系
 * @param gap   两个音之间留多大的缝，拍。0 是真正的首尾相接；留一点点可以
 *              避免同音高上前一个音的收尾掐掉后一个音的起音
 */
export const legatoNotes = (notes: Note[], only?: Set<string>, gap: Beats = 0): Note[] => {
    /* 所有音符的起点，去重排序 —— "下一个事件"要从这里面找，不是只从选中的里面找。 */
    const starts = [...new Set(notes.map(n => tidy(n.start)))].sort((a, b) => a - b);
    return notes.map(n => {
        if (only && !only.has(n.id)) {
            return n;
        }
        const next = starts.find(s => s > n.start + 1e-9);
        if (next === undefined) {
            return n;
        }
        const length = tidy(Math.max(MIN_LENGTH, next - n.start - gap));
        return length === n.length ? n : {...n, length};
    });
};

/** 人性化的抖动量。 */
export interface HumanizeAmount {
    /** 起始时间最多抖多少拍。0 就不抖时间。 */
    time: Beats;
    /** 力度最多抖多少（力度是 0~127）。0 就不抖力度。 */
    velocity: number;
}

/**
 * 人性化：给起始时间和力度加一点随机偏差。
 *
 * 为什么需要它：写在格子上的音符每一个都精确到毫秒、力度全都一模一样，听起来
 * 就是"电脑打的"。真人弹奏的偏差在几十毫秒和十几个力度值的量级 —— 加回这点
 * 偏差是让一段 MIDI 听起来像演奏的最便宜的一招。
 *
 * 抖动是**双向**的（正负都有），所以整体节奏不会越走越慢。起点不会被抖到
 * 负数：片段里的负拍是不存在的位置。
 *
 * 用 `Math.random`，不接种子。这是一个用户点一下的动作，不是要复现的流水线；
 * 不满意就撤销再点一次，那本来就是这个功能的用法。
 *
 * @param notes 旧音符；不会被改动
 * @param amount 抖多少
 * @param only  只抖这些 id；不给就全抖
 */
export const humanizeNotes = (
    notes: Note[], amount: HumanizeAmount, only?: Set<string>
): Note[] => {
    const {time, velocity} = amount;
    if (time <= 0 && velocity <= 0) {
        return notes.slice();
    }
    return notes.map(n => {
        if (only && !only.has(n.id)) {
            return n;
        }
        const start = time > 0
            ? Math.max(0, tidy(n.start + ((Math.random() - 0.5) * 2 * time)))
            : n.start;
        const vel = velocity > 0
            ? Math.round(Math.min(127, Math.max(1,
                n.velocity + ((Math.random() - 0.5) * 2 * velocity))))
            : n.velocity;
        return (start === n.start && vel === n.velocity) ? n : {...n, start, velocity: vel};
    });
};
