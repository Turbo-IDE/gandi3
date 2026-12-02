/*
 * 和弦助手（设计文档 §7.5），右栏的一个页签。
 *
 * 整个编辑器里**对"不懂乐理但想写歌"帮助最大**的一块：点一下级数和弦，播放头
 * 处就多一个和弦；点一下"流行万能 I-V-vi-IV"，四小节伴奏直接铺好 —— 两次点击
 * 从空白到一首歌的骨架。
 *
 * 面板自己不懂乐理：级数和弦、常用走向、按走向铺音符全部来自 `model/chord.ts`。
 * 这里只做两件它管不了的事 —— **和弦形态**（三和弦/七和弦/挂四）和**转位**，
 * 因为这两个是"同一个和弦换个摆法"，属于摆放而不是乐理，放在纯函数那边会让
 * `buildProgression` 的签名多两个参数。
 *
 * 版式上这是**独占右栏 296px 的一整页**（同时只开一个页签），不再和检查器、
 * 键盘挤同一列。所以走向是一条一行、说明完整换行，形态和转位这种一次性设定
 * 收进折叠区 —— 第一版把这些横着塞进 296px，结果每一条都被截成省略号。
 */

import React, {useEffect, useMemo, useRef, useState} from 'react';
import type {Beats, Instrument, KeyChange, Midi, Note, ScaleMode} from '../model/types';
import {PROGRESSIONS, buildProgression, diatonicChords} from '../model/chord';
import {SCALE_STEPS, pitchClassName} from '../model/scale';
import {previewAllOff, previewNoteOff, previewNoteOn} from '../audio/transport';
import type {Transport} from '../audio/transport';
import {Btn, Group, Hint, Row, Sec, Select} from './bits';
import './css/chord.css';
import {t, tm} from '@/i18n';

/* ======================================================================
 * 形态与转位
 * ==================================================================== */

export type ChordShape = 'triad' | 'seventh' | 'sus4';

const SHAPE_OPTIONS: {value: ChordShape; label: string}[] = [
    {value: 'triad', label: tm('三和弦')},
    {value: 'seventh', label: tm('七和弦')},
    {value: 'sus4', label: tm('挂四')}
];

const INVERSION_OPTIONS: {value: number; label: string}[] = [
    {value: 0, label: tm('原位')},
    {value: 1, label: tm('第一转位')},
    {value: 2, label: tm('第二转位')}
];

/** [跟着音阶] 的三档（设计文档 §7.5）。 */
export type ScaleFollow = 'off' | 'on' | 'lock';

const FOLLOW_OPTIONS: {value: ScaleFollow; label: string; hint: string}[] = [
    {value: 'off', label: tm('关'), hint: tm('可点击任意音，十二个音均可用。')},
    {value: 'on', label: tm('开'), hint: tm('调外音变暗，仍可点击。')},
    {value: 'lock', label: tm('锁'), hint: tm('拖动时仅吸附到调内音，音高始终协调。')}
];

const MODE_LABELS: Record<ScaleMode, string> = {
    major: tm('大调'),
    minor: tm('小调'),
    pentatonic: tm('五声'),
    blues: tm('蓝调'),
    dorian: tm('多利亚'),
    chromatic: tm('半音')
};

/* ======================================================================
 * 摆法
 * ==================================================================== */

/**
 * 从 root 往上数 steps 个**音阶级**，返回音高。
 *
 * 挂四的那个四度是"调内往上第三级"，不是固定五个半音 —— 在小调里数固定半音
 * 会数出调外音。根音本身不在音阶里时（用户手改过的和弦）退回纯四度，总比返
 * 回一个跑调的音好。
 */
const diatonicUp = (root: Midi, steps: number, key: KeyChange): Midi => {
    const table = SCALE_STEPS[key.mode];
    const rel = (((root - key.tonic) % 12) + 12) % 12;
    const idx = table.indexOf(rel);
    if (idx < 0) {
        return root + 5;
    }
    const n = table.length;
    const target = idx + steps;
    const octaves = Math.floor(target / n);
    return root + (table[((target % n) + n) % n] - table[idx]) + (octaves * 12);
};

/**
 * 把一组同时响的音高换个摆法。
 *
 * 三和弦和七和弦不在这里做 —— `model/chord.ts` 自己就认 `'triad' | 'seventh'`，
 * 交给它才能连和弦名（`G` / `G7`）一起算对。这里只管它不认的那两样：挂四是
 * 换一个音，转位是同一堆音换个上下顺序。
 *
 * 传进来的必须已经按音高升序排好 —— 最低的那个当根音，转位就是把它抬上去。
 */
const revoice = (
    sorted: Midi[], shape: ChordShape, inversion: number, key: KeyChange
): Midi[] => {
    if (!sorted.length) {
        return sorted;
    }
    let out = sorted;
    if (shape === 'sus4') {
        // 挂四就是"把三音换成四度"，剩下的不动 —— 那个悬着不落地的味道全在这。
        out = [sorted[0], diatonicUp(sorted[0], 3, key), ...sorted.slice(2)];
    }
    out = [...out].sort((a, b) => a - b);
    for (let i = 0; i < inversion && i < out.length - 1; i++) {
        out = [...out.slice(1), out[0] + 12];
    }
    return out;
};

let seq = 0;

/** 音符 id。同一毫秒内连点也要不重样，所以带一个自增。 */
const uid = (): string => `ch${Date.now().toString(36)}${(seq++).toString(36)}`;

/** 试听力度。比插入的 90 轻一点 —— 试听是"顺手扫过去"，不该比正式的音还冲。 */
const AUDITION_VELOCITY = 80;

/* ======================================================================
 * 组件
 * ==================================================================== */

export interface ChordPanelProps {
    /** 当前调。用 `keyAt(score, playhead)` 取，别直接拿 score.key[0]。 */
    keySig: KeyChange;
    /** 一小节几拍。走向一小节一个和弦。 */
    barBeats: Beats;
    /** 播放头，单位拍。和弦放在这里。静止时的位置。 */
    playhead: Beats;
    /**
     * 走带本体。给了就在**插入的那一刻**现读位置。
     *
     * 这个面板不画播放头，所以不订阅（订阅了就是每帧白重渲染一次）；但边听
     * 边插和弦时，props 上那个位置停在最后一次静止的地方，插出来会差一大截。
     */
    transport?: Transport | null;
    /** 试听用的音源。不给就只插入不出声。 */
    instrument?: Instrument;
    /** 把音符交出去，由外面并进当前轨道（本面板不碰乐谱）。 */
    onInsert: (notes: Note[]) => void;
    /** [跟着音阶] 三档。不给这两个就不画那一行。 */
    scaleFollow?: ScaleFollow;
    onScaleFollow?: (value: ScaleFollow) => void;
}

/**
 * 和弦面板。
 *
 * 悬停试听、点击插入。试听是**必须**的 —— 一排 `[C][Dm][Em]` 对不认识和弦的
 * 人只是六个字母，听过一遍才知道自己想要哪个。
 */
export const ChordPanel: React.FC<ChordPanelProps> = ({
    keySig, barBeats, playhead, transport, instrument, onInsert, scaleFollow, onScaleFollow
}) => {
    /* 在放就以走带为准，没在放就是外面那份。 */
    const headNow = (): Beats => (
        transport && transport.state.playing ? transport.state.position : playhead
    );
    const [shape, setShape] = useState<ChordShape>('triad');
    const [inversion, setInversion] = useState(0);
    /*
     * 试听是"按下不放"式的（previewNoteOn / previewNoteOff）而不是定长的一声：
     * 鼠标停多久就响多久，扫过一排和弦时听到的是连续的对比，而不是一串被截断
     * 的短音。代价是**必须自己记住现在响着哪几个音**，松手时按 (乐器, 音高)
     * 一个个关掉 —— 引擎那边就是按这两样找音的。
     */
    const sounding = useRef<Midi[]>([]);
    /* 同一个和弦上 pointermove 会连着来几十个事件，只认"换了一个和弦"才重弹。 */
    const hoverKey = useRef<string | null>(null);

    /* 三和弦/七和弦交给 chord.ts，它连和弦名一起算（G 还是 G7）；挂四是我们
     * 自己换的音，名字仍按三和弦显示。 */
    const stacking: 'triad' | 'seventh' = shape === 'seventh' ? 'seventh' : 'triad';
    const chords = useMemo(() => diatonicChords(keySig, stacking), [keySig, stacking]);

    const keyLabel = `${pitchClassName(60 + keySig.tonic, keySig)} ${t(MODE_LABELS[keySig.mode])}`;

    /*
     * 面板被拆掉时不能留一个还在响的和弦：页签切走、形态换了，声音得跟着走。
     * 传 true 是立刻掐掉而不是走 release —— 这时候已经没有界面能解释它了。
     */
    useEffect(() => () => previewAllOff(true), []);

    const dress = (pitches: Midi[]): Midi[] =>
        revoice([...pitches].sort((a, b) => a - b), shape, inversion, keySig);

    const auditionOff = (): void => {
        if (instrument) {
            for (const p of sounding.current) {
                previewNoteOff(instrument, p);
            }
        }
        sounding.current = [];
        hoverKey.current = null;
    };

    const auditionOn = (key: string, pitches: Midi[]): void => {
        if (!instrument || hoverKey.current === key) {
            return;
        }
        auditionOff();
        hoverKey.current = key;
        sounding.current = dress(pitches);
        for (const p of sounding.current) {
            previewNoteOn(instrument, p, AUDITION_VELOCITY);
        }
    };

    /** 一组同时响的音符换个摆法。走向铺出来的音符也要跟着形态/转位走。 */
    const applyVoicing = (notes: Note[]): Note[] => {
        const groups = new Map<number, Note[]>();
        for (const n of notes) {
            const list = groups.get(n.start) ?? [];
            list.push(n);
            groups.set(n.start, list);
        }
        const out: Note[] = [];
        for (const group of groups.values()) {
            const sorted = [...group].sort((a, b) => a.pitch - b.pitch);
            const head = sorted[0];
            for (const pitch of revoice(sorted.map(n => n.pitch), shape, inversion, keySig)) {
                out.push({...head, id: uid(), pitch});
            }
        }
        return out;
    };

    const putChord = (pitches: Midi[]): void => {
        const at = headNow();
        onInsert(dress(pitches).map(pitch => ({
            id: uid(),
            start: at,
            length: barBeats,
            pitch,
            velocity: 90
        })));
    };

    const putProgression = (degrees: number[]): void => {
        onInsert(applyVoicing(buildProgression(keySig, degrees, headNow(), barBeats, stacking)));
    };

    return (
        <div className="s2 s2-ch">
            {/* 点两边的空格写在字符串里，不是靠 gap 撑出来的（UI-SPEC 铁律 4）。 */}
            <div className="s2-ch-head">{t('和弦 · {keyLabel}', {keyLabel})}</div>

            <div className="s2-ch-block">
                {/* 鼠标从格子之间的缝里溜出去时不会触发任何一个格子的 leave，
                    整块再兜一层，不然那个和弦会一直响下去。 */}
                <div className="s2-ch-grid" onPointerLeave={auditionOff}>
                    {chords.map((c, i) => (
                        <Btn
                            key={`${c.label}-${i}`}
                            className="s2-ch-cell"
                            title={t('在播放头处放一个 {label}', {label: c.label})}
                            onPointerEnter={() => auditionOn(`${c.label}-${i}`, c.pitches)}
                            onPointerLeave={auditionOff}
                            onClick={() => putChord(c.pitches)}
                        >
                            <span className="s2-ch-name">{c.label}</span>
                            <span className="s2-ch-roman">{c.roman}</span>
                        </Btn>
                    ))}
                </div>
                <Hint>{t('点击可在播放头处放置和弦；悬停可预听。')}</Hint>
            </div>

            <div className="s2-ch-block">
                <div className="s2-ch-caption">{t('常用走向')}</div>
                <div className="s2-ch-progs">
                    {PROGRESSIONS.map(p => (
                        <Btn
                            key={p.name}
                            className="s2-ch-prog"
                            onClick={() => putProgression(p.degrees)}
                        >
                            <span className="s2-ch-prog-name">{t(p.name)}</span>
                            <Hint>{t(p.hint)}</Hint>
                        </Btn>
                    ))}
                </div>
                <Hint>{t('点击一项，从播放头起每小节放置一个和弦。')}</Hint>
            </div>

            <div className="s2-ch-block">
                {/* 形态和转位是"设一次就不动"的东西，默认收起（UI-SPEC §4）。 */}
                <Sec title={t('摆法')}>
                    <Row label={t('形态')}>
                        <Select
                            value={shape}
                            options={SHAPE_OPTIONS}
                            aria-label={t('和弦形态')}
                            onChange={setShape}
                        />
                    </Row>
                    <Row label={t('转位')}>
                        <Select
                            value={inversion}
                            options={INVERSION_OPTIONS}
                            aria-label={t('转位')}
                            onChange={setInversion}
                        />
                    </Row>
                    <Hint>
                        {t('形态指和弦由几个音叠成；转位指将最低音移到最上方，')}
                        {t('和弦本身不变，但衔接更平滑，不会持续向上。')}
                    </Hint>
                </Sec>
            </div>

            {scaleFollow && onScaleFollow ? (
                <div className="s2-ch-block">
                    <div className="s2-ch-caption">{t('跟着音阶')}</div>
                    <Group className="s2-ch-follow">
                        {FOLLOW_OPTIONS.map(o => (
                            <Btn
                                key={o.value}
                                on={scaleFollow === o.value}
                                onClick={() => onScaleFollow(o.value)}
                            >
                                {t(o.label)}
                            </Btn>
                        ))}
                    </Group>
                    <Hint>{t(FOLLOW_OPTIONS.find(o => o.value === scaleFollow)?.hint ?? '')}</Hint>
                </div>
            ) : null}
        </div>
    );
};

export default ChordPanel;
