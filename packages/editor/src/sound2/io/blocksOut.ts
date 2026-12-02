/*
 * 乐谱 → music 扩展的积木堆（设计文档 §10.2）。
 *
 * 这是整个 sound2 里独一份的功能：孩子在卷帘上写的曲子，一键变成他看得懂、
 * 改得动的代码。生成的积木是活的 —— 能往中间插「如果…那么」，能被别的脚本
 * 调用，还比一个 WAV 小得多。
 *
 * 但 music 扩展只有一条"当前正在弹的音"，**一次只能响一个音**。所以这里做的
 * 不是翻译，是**改编**：和弦压成旋律、重叠的音符切开、多轨拆成多个自定义积木。
 * 每一处损失都会写进 `warnings` 由界面显示出来 —— 设计文档那句"别默默生成一个
 * 不响的东西"，反过来说就是：可以少响，但必须说清楚少了什么。
 *
 * 输出是 Blockly 的 XML 文本，和 `src/panels/BlocksPanel.tsx` 往工作区里塞积木
 * 走的是同一条路（`Blockly.Xml.textToDom` + `domToWorkspace`）。
 */

import {barToBeats} from '../model/time';
import {flattenTrack} from '../model/score';
import type {Beats, Note, Score, Track} from '../model/types';
import {t as i18nT} from '@/i18n';

/** VM 的 `BEAT_RANGE`：一条积木最多 100 拍，超了会被夹掉，只能拆成几条。 */
const MAX_BEATS = 100;

/** VM 的 `MIDI_NOTE_RANGE`。 */
const MAX_NOTE = 130;

/** 小于这个就当成"同一时刻"或者"没有间隙"。1/10000 拍在任何速度下都听不出来。 */
const EPS = 1e-4;

/** 一块还没串起来的积木。 */
interface Piece {
    type: string;
    /** `<value>` 之类的内容，不含 `<block>` 本身和 `<next>`。 */
    inner: string;
}

/* ======================================================================
 * XML 零件
 * ==================================================================== */

const esc = (s: string): string => s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** 数字输入槽。扩展积木的 NUMBER 参数外面套的是 `math_number`，字段名是 NUM。 */
const numberInput = (name: string, value: number): string =>
    `<value name="${name}"><shadow type="math_number">` +
    `<field name="NUM">${value}</field></shadow></value>`;

/** 音高输入槽用的是钢琴键选择器（ArgumentType.NOTE → `note` 积木）。 */
const noteInput = (value: number): string =>
    `<value name="NOTE"><shadow type="note">` +
    `<field name="NOTE">${value}</field></shadow></value>`;

/**
 * 下拉菜单输入槽。
 *
 * 扩展的菜单积木叫 `<扩展 id>_menu_<菜单名>`（VM 的 `_makeExtensionMenuId`），
 * 里面的字段名就是菜单名本身。music 的两个菜单是 INSTRUMENT 和 DRUM，两个都
 * `acceptReporters`，所以是能插报告积木的 `<value>` 而不是死的 `<field>`。
 */
const menuInput = (name: 'INSTRUMENT' | 'DRUM', value: number): string =>
    `<value name="${name}"><shadow type="music_menu_${name}">` +
    `<field name="${name}">${value}</field></shadow></value>`;

/**
 * 把一串积木串成一摞。
 *
 * 用前缀/后缀两趟拼而不是从后往前套 —— 一首歌几千块积木，从后往前每次都要把
 * 整个字符串再抄一遍，那是平方级的。
 */
const stack = (pieces: Piece[]): string => {
    if (!pieces.length) {
        return '';
    }
    const out: string[] = [];
    for (let i = 0; i < pieces.length; i++) {
        out.push(`<block type="${pieces[i].type}">${pieces[i].inner}`);
        if (i < pieces.length - 1) {
            out.push('<next>');
        }
    }
    for (let i = pieces.length - 1; i >= 0; i--) {
        out.push('</block>');
        if (i > 0) {
            out.push('</next>');
        }
    }
    return out.join('');
};

/**
 * 一个"定义 xxx"的帽子积木，身体接在它的 next 上。
 *
 * `procedures_prototype` 是 `custom_block` 这个语句槽里的**影子**积木，不是
 * 普通积木 —— 摆错了 Blockly 会当成一块能拖走的积木，自定义积木就废了。
 *
 * mutation 上那几个 Gandi 特有的属性（isglobal / targetid / returntype /
 * argumentoptions）在原版 scratch-blocks 里会被忽略，写上无害；不写的话
 * Gandi 那边 `JSON.parse(null)` 得到 null，行为要看它自己的兜底，不如写全。
 */
const definition = (
    procCode: string, targetId: string, body: string, x: number, y: number
): string =>
    `<block type="procedures_definition" x="${x}" y="${y}">` +
    '<statement name="custom_block">' +
    '<shadow type="procedures_prototype">' +
    `<mutation proccode="${esc(procCode)}" argumentids="[]" argumentnames="[]" ` +
    'argumentdefaults="[]" warp="false" isreporter="false" isglobal="false" ' +
    `targetid="${esc(JSON.stringify(targetId))}" returntype="none" argumentoptions="[]">` +
    '</mutation>' +
    '</shadow>' +
    '</statement>' +
    (body ? `<next>${body}</next>` : '') +
    '</block>';

/* ======================================================================
 * 拍数
 * ==================================================================== */

/**
 * 把拍数收拾成人能看的数。
 *
 * `0.3333333333333333` 写进积木又长又吓人。保留 4 位小数；离整数或者
 * 四分之一格很近的就凑过去（浮点算出来的 0.9999999 本来就该是 1）。
 * 三连音那种真的凑不整的就留 4 位 —— 0.3333 拍在 120 BPM 下差 0.02 毫秒，
 * 攒够听得出来的误差要几千个音符。
 */
const tidy = (beats: Beats): number => {
    const r = Math.round(beats * 10000) / 10000;
    const whole = Math.round(r);
    if (Math.abs(r - whole) < 0.005) {
        return whole;
    }
    const quarter = Math.round(r * 4) / 4;
    if (Math.abs(r - quarter) < 0.005) {
        return quarter;
    }
    return r;
};

/** 超过 100 拍的休止拆成几条，因为 VM 会把单条夹到 100。 */
const restPieces = (beats: Beats): Piece[] => {
    const out: Piece[] = [];
    let left = beats;
    while (left > EPS) {
        const step = tidy(Math.min(MAX_BEATS, left));
        out.push({type: 'music_restForBeats', inner: numberInput('BEATS', step)});
        left -= step;
    }
    return out;
};

/* ======================================================================
 * 一轨
 * ==================================================================== */

/** 压成单声部之后的一个音符。 */
interface Flat {
    start: Beats;
    length: Beats;
    pitch: number;
    /** 同一时刻被挤掉的音符数。 */
    dropped: number;
}

/**
 * 和弦压成旋律 + 切开重叠。
 *
 * 收的是 `flattenTrack()` 摊平过的**绝对时间**音符（片段、`repeat` 在那一步就
 * 展开完了），这里只管"一次只能响一个音"这件事。
 *
 * 同一时刻取**最高**的那个音：旋律基本都在和弦的最上面，取最高音听起来还是
 * 那首曲子，取最低音会变成一串低音伴奏。
 *
 * 重叠（前一个音还没结束后一个就开始）不能靠丢音符解决，那样会缺拍子；改成
 * 把前一个截短到后一个的起点，整体的节奏骨架就保住了。
 */
const monophonic = (input: Note[]): {notes: Flat[]; dropped: number; shortened: number} => {
    const sorted = [...input]
        .filter(n => n.length > EPS)
        .sort((a, b) => (a.start - b.start) || (b.pitch - a.pitch));

    const notes: Flat[] = [];
    let dropped = 0;
    for (const note of sorted) {
        const last = notes[notes.length - 1];
        if (last && Math.abs(last.start - note.start) < EPS) {
            // 已经排过序，同一时刻的第一个就是最高的，后面的全是被挤掉的。
            last.dropped++;
            dropped++;
            continue;
        }
        notes.push({start: note.start, length: note.length, pitch: note.pitch, dropped: 0});
    }

    let shortened = 0;
    for (let i = 0; i < notes.length - 1; i++) {
        const gap = notes[i + 1].start - notes[i].start;
        if (notes[i].length > gap + EPS) {
            notes[i].length = gap;
            shortened++;
        }
    }
    return {notes: notes.filter(n => n.length > EPS), dropped, shortened};
};

/** 变速点摊成"第几拍变成多少 BPM"。 */
const tempoPoints = (score: Score): {beat: Beats; bpm: number}[] =>
    [...score.tempoMap]
        .sort((a, b) => a.bar - b.bar)
        .map(t => ({beat: barToBeats(score.meter, t.bar), bpm: Math.round(t.bpm)}));

/**
 * 一条轨道的积木：设定乐器 → 设定速度 → 一串播放/休止。
 *
 * 鼓轨走 `music_playDrumForBeats`：鼓轨的 pitch 存的是 1~18 的打击乐编号，
 * 拿去当音高播是不响的（契约第 3 节没列这块积木，这是必须的偏离，见交付说明）。
 */
const trackPieces = (
    score: Score, track: Track, flat: Note[], warnings: string[]
): Piece[] => {
    const drums = track.instrument.type === 'drums';
    const {notes, dropped, shortened} = monophonic(flat);
    const pieces: Piece[] = [];

    if (!drums) {
        let index = 0;
        if (track.instrument.type === 'builtin') {
            index = track.instrument.index;
        } else {
            warnings.push(
                i18nT('「{name}」使用自制音色（合成器或采样器），music 积木中没有对应音色，', {name: track.name}) +
                i18nT('已替换为「(1) 钢琴」。如需保留该音色，请使用「存回声音」将其渲染为声音资源。')
            );
        }
        // 积木上的乐器号是 1 起算的，Instrument.index 是 0 起算的。
        pieces.push({
            type: 'music_setInstrument',
            inner: menuInput('INSTRUMENT', Math.min(21, Math.max(1, Math.round(index) + 1)))
        });
    }

    const tempos = tempoPoints(score);
    // 开头的速度：变速表里 0 拍那条说了算，没有就用 Score.bpm。
    const first = tempos.length && tempos[0].beat <= EPS ? tempos[0].bpm : Math.round(score.bpm);
    pieces.push({type: 'music_setTempo', inner: numberInput('TEMPO', first)});
    const pending = tempos.filter(t => t.beat > EPS);

    let cursor = 0;
    let at = 0;
    /** 走到 target 拍，路上该休止的休止、该变速的变速。 */
    const advanceTo = (target: Beats): void => {
        while (at < pending.length && pending[at].beat <= target + EPS) {
            const point = pending[at];
            if (point.beat > cursor + EPS) {
                pieces.push(...restPieces(tidy(point.beat - cursor)));
                cursor = point.beat;
            }
            pieces.push({type: 'music_setTempo', inner: numberInput('TEMPO', point.bpm)});
            at++;
        }
        if (target > cursor + EPS) {
            pieces.push(...restPieces(tidy(target - cursor)));
            cursor = target;
        }
    };

    for (const note of notes) {
        advanceTo(note.start);
        const beats = tidy(Math.min(MAX_BEATS, note.length));
        if (drums) {
            pieces.push({
                type: 'music_playDrumForBeats',
                inner: menuInput('DRUM', Math.min(18, Math.max(1, Math.round(note.pitch)))) +
                    numberInput('BEATS', beats)
            });
        } else {
            pieces.push({
                type: 'music_playNoteForBeats',
                inner: noteInput(Math.min(MAX_NOTE, Math.max(0, Math.round(note.pitch)))) +
                    numberInput('BEATS', beats)
            });
        }
        cursor = note.start + beats;
    }

    if (dropped > 0) {
        warnings.push(
            i18nT('「{name}」中有 {dropped} 个音符与其他音符同时开始。music 积木一次只能发', {name: track.name, dropped}) +
            i18nT('一个音，每处仅保留最高音，其余已舍弃。如需完整和弦，请使用「存回声音」。')
        );
    }
    if (shortened > 0) {
        warnings.push(
            i18nT('「{name}」中有 {shortened} 个音符被后一个音符覆盖，已截短至不重叠，', {name: track.name, shortened}) +
            i18nT('节拍位置不变。')
        );
    }
    return pieces;
};

/* ======================================================================
 * 入口
 * ==================================================================== */

/**
 * 把一份乐谱变成一堆 music 积木的 XML。
 *
 * 一轨一个自定义积木（`procedures_definition` + `procedures_prototype`），
 * 里面依次是「设定乐器」「设定演奏速度」和一串「播放音符 / 休止」；鼓轨用
 * 「播放鼓声」。中途的变速点会原地插一条「设定演奏速度」。
 *
 * 音符来自 `flattenTrack()`：片段的 `repeat` 在这里**展开成实打实的积木**，
 * 一段循环 8 遍的鼓会生成 8 遍的播放积木 —— 生成出来的是"听到的那个样子"，
 * 不是数据的样子。music 积木没有"重复这一段"的概念，展开是唯一的选择。
 *
 * **不是无损的。** 和弦只留最高音、重叠的音符会被截短、自制音色退回钢琴、
 * 多轨之间不会自己并行 —— 每一样都会在 `warnings` 里说清楚（连同怎么补救）。
 * 界面**必须**把 warnings 显示出来，这是设计文档 §10.2 的硬要求。
 *
 * 静音的轨道不生成；有轨道开了独奏时只生成独奏的那些 —— 和听到的一致。
 *
 * @param score 要转换的乐谱。
 * @param targetId 这些积木要放进哪个角色，写进 prototype 的 `targetid`。
 * @returns `xml` 是一份完整的 `<xml>` 文档，可以直接
 *          `Blockly.Xml.domToWorkspace(Blockly.Xml.textToDom(xml), ws)`；
 *          积木没有写 id，由 Blockly 自己发，所以重复放不会撞号。
 *          `warnings` 是给用户看的中文，可能为空。
 */
export const scoreToBlocks = (
    score: Score, targetId: string
): {xml: string; warnings: string[]} => {
    const warnings: string[] = [];
    const soloed = score.tracks.filter(t => t.solo);
    const chosen = (soloed.length ? soloed : score.tracks).filter(t => !t.mute);
    const skipped = score.tracks.length - chosen.length;
    if (skipped > 0) {
        warnings.push(
            i18nT('有 {skipped} 条轨道因静音或其他轨道处于独奏状态而未生成。', {skipped}) +
            i18nT('如需全部生成，请先关闭静音和独奏。')
        );
    }

    const defs: string[] = [];
    let used = 0;
    let mixedVelocity = false;
    for (const track of chosen) {
        // 摊平之后才知道这一轨到底响什么：片段是相对时间的，`repeat` 也在这一步展开。
        const flat = flattenTrack(track);
        // 一个音符都没有的轨道生成出来就是"设定乐器 + 设定速度"两块死积木。
        if (!flat.length) {
            warnings.push(i18nT('「{name}」中没有音符，已跳过。', {name: track.name}));
            continue;
        }
        if (flat.some(n => Math.round(n.velocity) !== Math.round(flat[0].velocity))) {
            mixedVelocity = true;
        }
        const pieces = trackPieces(score, track, flat, warnings);
        // proccode 里的 % 是参数占位符，名字里带 % 会把积木的形状搞坏。
        const name = track.name.replace(/%/g, '％') || i18nT('轨道 {p}', {p: used + 1});
        defs.push(definition(
            i18nT('播放 {name}', {name}), targetId, stack(pieces), 48 + (used * 360), 48
        ));
        used++;
    }

    // music 积木上没有力度这一栏，音符的强弱只能整段丢掉 —— 丢什么都要说。
    if (mixedVelocity) {
        warnings.push(
            i18nT('music 积木没有「力度」参数，所有音符将以相同音量播放，强弱对比会丢失。')
        );
    }
    if (score.swing > 0) {
        warnings.push(i18nT('摇摆（swing）仅在播放时生效，积木中没有对应设置，生成的节奏为均匀节奏。'));
    }

    if (!defs.length) {
        warnings.push(i18nT('乐谱中没有可生成的音符。'));
    } else if (defs.length > 1) {
        warnings.push(
            i18nT('已生成 {length} 个自定义积木，每轨一个。积木按顺序依次执行，', {length: defs.length}) +
            i18nT('首尾相接将变为「先播放第一轨，再播放第二轨」。如需多轨同时播放：') +
            i18nT('为每个自定义积木添加一个「当收到 播放全曲」的帽子（同一角色中允许存在多个同名帽子；') +
            i18nT('它们会同时启动），然后在主脚本中使用一条「广播并等待 播放全曲」，') +
            i18nT('各脚本将同时运行，全部播放完毕后才继续。也可以每轨使用一个克隆体，效果相同。')
        );
    }

    return {
        xml: `<xml xmlns="http://www.w3.org/1999/xhtml">${defs.join('')}</xml>`,
        warnings
    };
};
