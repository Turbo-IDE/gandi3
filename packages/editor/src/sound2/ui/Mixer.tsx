/*
 * 混音台：左边一排通道条，右边一栏当前这条的详情。
 *
 * ## 版式，以及上一版为什么不行
 *
 * 上一版把效果编辑做成一个**浮在通道条上面**的小窗：268px 宽、绝对定位在左上
 * 角。结果是你正在编的那条轨被自己的面板挡住了；而每个参数底下还有一两句说明
 * （那是有意的，见 UI-SPEC §2.3），一个三段均衡就有七个参数、十几行字，
 * 一个效果撑满整块面板。
 *
 * 现在改成**并排的两栏**：
 *
 *     ┌ 混音台 ─────────────────────────────────── × ┐
 *     │ ┌ 通道条（横向滚）──────┬ 详情（纵向滚）──┐ │
 *     │ │ [Brass][贝斯][鼓]…    │ Brass           │ │
 *     │ │                       │ 效果链 / 发送    │ │
 *     │ └───────────────────────┴─────────────────┘ │
 *     └─────────────────────────────────────────────┘
 *
 * 两栏各滚各的，谁都不挡谁。详情栏跟着**选中的那一条**走，所以点通道条既是
 * "选中它"也是"看它的细节"，不用再有一个专门的按钮。
 *
 * ## 通道条上放什么、不放什么
 *
 * 只放**要横向比较**的东西：电平、推子、声像、静音独奏、以及"挂了几个效果"。
 * 效果的名字和参数、发送量的细调，全部挪进详情栏 —— 一条 68px 宽的柱子上塞
 * 不下文字，上一版硬塞的结果是插槽区被切成半行。
 *
 * ## 电平表为什么不走 React
 *
 * 电平一秒变六十次。进 state 就是每秒六十次整棵子树重渲染，而它只是几十像素
 * 的一根条。所以表是一块 canvas，自己在 rAF 里向走带要读数、自己画（{@link Meter}）。
 * 面板关着的时候那个 rAF 根本不启动，一分钱不花。
 */

import React, {useCallback, useEffect, useRef, useState} from 'react';
import type {Bus, Effect, Score, Track, Unit} from '../model/types';
import type {MeterRead, Transport} from '../audio/transport';
import {
    addBus, busesOf, masterOf, removeBus, setMaster, setSend, setTrackOutput, updateBus
} from '../model/score';
import {EFFECT_SPECS, defaultEffect} from '../audio/effects';
import {blend, palette, trackColour, usePalette} from '../render/palette';
import {EffectRow} from './Inspector';
import {Btn, Select, Slider} from './bits';
import Icon from './icons';
import './css/mixer.css';
import {t as i18nT} from '@/i18n';

/* ======================================================================
 * 电平表
 * ==================================================================== */

/** 表的下限，dBFS。再往下的动静在一根 200px 的条上已经看不出差别了。 */
const FLOOR_DB = -60;
/**
 * 下落速度，dB/秒。
 *
 * 真实调音台上的表是有**弹道**的：上升瞬间到位（不然鼓点会被平滑掉，而峰值
 * 正是要看的东西），下落缓慢。20 dB/s 是 VU 表那一档的传统值 —— 快了看着像
 * 在抽搐，慢了跟不上句子。
 */
const FALL_DB_PER_S = 20;
/** 峰值线停留多久再开始掉。够一眼看清"刚才冲到哪儿了"。 */
const PEAK_HOLD_MS = 800;
/** 到这个值就算削顶了。1.0 是满刻度，留一点余量给浮点。 */
const CLIP_AT = 0.999;
/** 削顶灯亮多久。 */
const CLIP_HOLD_MS = 1500;

const dbOf = (v: number): number => (v > 0 ? 20 * Math.log10(v) : FLOOR_DB);
/** dB 映到 0~1 的条高。 */
const normOf = (db: number): number =>
    Math.max(0, Math.min(1, (db - FLOOR_DB) / (0 - FLOOR_DB)));

/**
 * 一根电平表。
 *
 * 画三样东西：实心的**有效值**条（对应人耳觉得的响度）、条顶上一根跟随的
 * **峰值**线、以及超过 0 dB 时的红色削顶段。只画一根有效值条的表看不出瞬态，
 * 只画峰值的表又跟响度对不上，两个都要。
 */
/**
 * 一根表的弹道状态。每根表一份，活在 `MeterHub` 的表里。
 */
interface Ballistics {
    /** 缓存下来的 2d 上下文。`getContext` 不贵，但每帧每根表要一次，白给的。 */
    ctx: CanvasRenderingContext2D | null;
    level: number;
    peak: number;
    peakAt: number;
    clipAt: number;
    /** 上一次画出来的条高（像素）。没变就不重画。 */
    lastLv: number;
    lastPk: number;
    /** 画布的后备存储尺寸，用来避免每帧都去读 clientWidth。 */
    w: number;
    h: number;
}

/**
 * 所有表共用的那一个绘制循环。
 *
 * **一个 rAF，不是每根表一个。** 上一版每根表各开一个 rAF，17 条通道就是每帧
 * 17 次回调、17 次 `fitCanvas` —— 而 `fitCanvas` 要读 `clientWidth`，那是一次
 * **强制布局**。十七次强制布局摊在一帧里，实测最差一帧到 954 ms，声音直接断。
 *
 * 现在：一次读走带的电平快照，一个循环画完全部；画布尺寸缓存在 `Ballistics`
 * 里，只在 `ResizeObserver` 报告变了的时候才重新量。表在 30 Hz 上刷新 ——
 * 电平表的弹道时间常数是几百毫秒，60 Hz 和 30 Hz 人眼分不出，但省一半的画。
 */
const METER_HZ = 30;

class MeterHub {
    private readonly items = new Map<string, {
        canvas: HTMLCanvasElement;
        read: () => MeterRead | null;
        b: Ballistics;
    }>();

    private raf = 0;
    private last = 0;
    private due = 0;

    add(id: string, canvas: HTMLCanvasElement, read: () => MeterRead | null): void {
        this.items.set(id, {
            canvas,
            read,
            b: {
                ctx: canvas.getContext('2d'),
                level: FLOOR_DB, peak: FLOOR_DB, peakAt: 0, clipAt: 0,
                lastLv: -1, lastPk: -1, w: 0, h: 0
            }
        });
        this.start();
    }

    remove(id: string): void {
        this.items.delete(id);
        if (!this.items.size) {
            cancelAnimationFrame(this.raf);
            this.raf = 0;
        }
    }

    /** 外面说"可以歇了"。停手，等下次 `wake`。 */
    idle(): void {
        cancelAnimationFrame(this.raf);
        this.raf = 0;
    }

    /** 外面说"要动了"。 */
    wake(): void {
        this.start();
    }

    private start(): void {
        if (this.raf || !this.items.size) {
            return;
        }
        this.last = 0;
        const step = (now: number): void => {
            this.raf = requestAnimationFrame(step);
            const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
            /* 限速到 METER_HZ：省一半的画，弹道的时间常数上看不出差别。 */
            if (now < this.due) {
                return;
            }
            this.due = now + (1000 / METER_HZ);
            this.last = now;
            this.paint(now, dt);
        };
        this.raf = requestAnimationFrame(step);
    }

    private paint(now: number, dt: number): void {
        const p = palette();
        const warnColour = blend(p.accent, p.danger, 0.55);
        for (const {canvas, read, b} of this.items.values()) {
            const r = read();
            const rms = dbOf(r?.rms ?? 0);
            const pk = dbOf(r?.peak ?? 0);
            /* 上升立刻到位，下落按速度慢慢来。 */
            b.level = rms > b.level ? rms : Math.max(rms, b.level - (FALL_DB_PER_S * dt));
            if (pk >= b.peak || now - b.peakAt > PEAK_HOLD_MS) {
                if (pk >= b.peak) {
                    b.peakAt = now;
                }
                b.peak = pk > b.peak ? pk : Math.max(pk, b.peak - (FALL_DB_PER_S * dt));
            }
            const clipping = (r?.peak ?? 0) >= CLIP_AT;
            if (clipping) {
                b.clipAt = now;
            }

            /*
             * 尺寸只在变了的时候重量。
             *
             * `clientWidth` 是一次强制布局 —— 每帧对十几张画布各读一次，就是这
             * 块面板拖慢整个页面的原因。这里缓存下来，靠 `ResizeObserver` 打破。
             */
            if (!b.w || !b.h) {
                const dpr = Math.min(2, window.devicePixelRatio || 1);
                const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
                const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
                if (canvas.width !== w || canvas.height !== h) {
                    canvas.width = w;
                    canvas.height = h;
                }
                b.w = canvas.clientWidth;
                b.h = canvas.clientHeight;
            }

            const lv = Math.round(normOf(b.level) * b.h);
            const pkY = b.peak > FLOOR_DB ? Math.round(normOf(b.peak) * b.h) : -1;
            /* 一像素都没变就别画。静音的一排表因此完全不花钱。 */
            if (lv === b.lastLv && pkY === b.lastPk && now - b.clipAt >= CLIP_HOLD_MS) {
                continue;
            }
            b.lastLv = lv;
            b.lastPk = pkY;

            const ctx = b.ctx;
            if (!ctx) {
                continue;
            }
            const dpr = canvas.width / Math.max(1, b.w);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            const w = b.w;
            const h = b.h;
            ctx.clearRect(0, 0, w, h);

            const warn = normOf(-6) * h;
            if (lv > 0) {
                ctx.fillStyle = p.accent;
                ctx.fillRect(0, h - Math.min(lv, warn), w, Math.min(lv, warn));
                if (lv > warn) {
                    ctx.fillStyle = warnColour;
                    ctx.fillRect(0, h - lv, w, lv - warn);
                }
            }
            if (pkY >= 0) {
                ctx.fillStyle = p.text;
                ctx.fillRect(0, Math.max(0, h - pkY - 1), w, 1.5);
            }
            if (now - b.clipAt < CLIP_HOLD_MS) {
                ctx.fillStyle = p.danger;
                ctx.fillRect(0, 0, w, 3);
            }
        }
    }

    /** 画布尺寸变了（面板开合、窗口缩放）：下一帧重新量。 */
    invalidate(): void {
        for (const {b} of this.items.values()) {
            b.w = 0;
            b.h = 0;
            b.lastLv = -1;
            b.lastPk = -1;
        }
    }
}

/** 整块面板共用一个。面板关掉时最后一根表注销，循环自己停。 */
const hub = new MeterHub();

/**
 * 一根电平表。
 *
 * 画三样东西：实心的**有效值**条（对应人耳觉得的响度）、条顶上一根跟随的
 * **峰值**线、以及超过 0 dB 时的红色削顶段。只画一根有效值条的表看不出瞬态，
 * 只画峰值的表又跟响度对不上，两个都要。
 *
 * 组件本身只负责"把自己登记到那个共用循环里"，一帧都不自己画。
 */
const Meter: React.FC<{id: string; read: () => MeterRead | null}> = ({id, read}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const cv = ref.current;
        if (!cv) {
            return undefined;
        }
        hub.add(id, cv, read);
        const ro = new ResizeObserver(() => hub.invalidate());
        ro.observe(cv);
        return () => {
            ro.disconnect();
            hub.remove(id);
        };
    }, [id, read]);
    return <canvas className="s2-mx-meter" ref={ref} />;
};

/* ======================================================================
 * 通道条
 * ==================================================================== */

/** 声像读数。和轨道头、曲线那边说的是同一套话，不说百分比。 */
const panText = (v: number): string => {
    if (Math.abs(v) < 0.01) {
        return i18nT('居中');
    }
    return `${v < 0 ? i18nT('左') : i18nT('右')} ${Math.round(Math.abs(v) * 100)}`;
};

/**
 * 通道条上那一小排效果指示。
 *
 * **只显示状态，不显示名字。** 一条 76px 宽的柱子放不下"均衡"两个字再加旁通
 * 按钮，上一版硬塞的结果是插槽区被裁成半行。这里退到一排小格子：几个效果就
 * 几格，旁通的那格空心。想知道是什么、想改参数，点这条轨，右边详情栏里全都有。
 *
 * 一格一个效果，最多画到 6 个，再多显示 `+n` —— 六个以上的插入链在这个编辑器
 * 里不存在，真出现了也不该让通道条为它变高。
 */
const MAX_DOTS = 6;

const FxDots: React.FC<{effects: Effect[]}> = ({effects}) => {
    if (!effects.length) {
        return <div className="s2-mx-dots is-empty" title={i18nT('还没有效果')} />;
    }
    const shown = effects.slice(0, MAX_DOTS);
    const rest = effects.length - shown.length;
    const names = effects
        .map(e => `${i18nT(EFFECT_SPECS.find(s => s.kind === e.kind)?.label ?? e.kind)}${
            e.bypass ? i18nT('（旁通）') : ''}`)
        .join('、');
    return (
        <div className="s2-mx-dots" title={names}>
            {shown.map((e, i) => (
                <i
                    key={e.id ?? `${e.kind}-${i}`}
                    className={e.bypass ? 's2-mx-dot is-off' : 's2-mx-dot'}
                />
            ))}
            {rest > 0 ? <span className="s2-mx-dots-more">{`+${rest}`}</span> : null}
        </div>
    );
};

/**
 * 一条通道条。
 *
 * 从上到下：色条、名字、效果指示、表 + 推子、读数、声像、M/S。
 * 顺序是按"看的频率"排的 —— 混音时眼睛在表和推子上，它们占中间最大的一块。
 */
const Strip: React.FC<{
    name: string;
    colour: string;
    read: () => MeterRead | null;
    volume: Unit;
    onVolume: (v: Unit) => void;
    selected: boolean;
    onSelect: () => void;
    effects?: Effect[];
    /** 有声像的才画（总线和主输出没有）。 */
    pan?: number;
    onPan?: (v: number) => void;
    /** 属于哪个编组。给了就在名字底下写一行小字。 */
    group?: string;
    /** 底下那一行按钮。轨道是 M/S，总线是删除，主输出是防爆音。 */
    foot?: React.ReactNode;
    kind?: 'bus' | 'master';
}> = ({
    name, colour, read, volume, onVolume, selected, onSelect,
    effects, pan, onPan, group, foot, kind
}) => (
    <div
        className={`s2-mx-strip${selected ? ' is-on' : ''}${kind ? ` is-${kind}` : ''}`}
        onPointerDown={onSelect}
    >
        <div className="s2-mx-cap" style={{background: colour}} />
        <div className="s2-mx-name" title={name}>{name}</div>
        {/*
          * 属于哪个组，写在名字底下。
          *
          * **这一行永远占位**（没有组时是个空的 `↳`），否则编了组的那几条会比
          * 别人高一行，一排推子就此错开 —— 通道条上每一格定高的理由见 mixer.css。
          */}
        <div className={`s2-mx-group${group ? '' : ' is-none'}`} title={group ? i18nT('编组：{group}', {group}) : ''}>
            {group ? `↳ ${group}` : '↳'}
        </div>
        <FxDots effects={effects ?? []} />

        <div className="s2-mx-body">
            <Meter id={name} read={read} />
            <div className="s2-mx-fader">
                <Slider
                    vertical
                    value={volume}
                    min={0}
                    max={1}
                    step={0.01}
                    reset={0.8}
                    onChange={v => onVolume(v as Unit)}
                    aria-label={i18nT('{name} 音量', {name})}
                />
            </div>
        </div>

        <div className="s2-mx-read">{Math.round(volume * 100)}</div>

        {onPan ? (
            <div className="s2-mx-pan">
                <Slider
                    value={pan ?? 0}
                    min={-1}
                    max={1}
                    step={0.01}
                    reset={0}
                    onChange={onPan}
                    aria-label={i18nT('{name} 声像', {name})}
                />
                <span className="s2-mx-pan-read">{panText(pan ?? 0)}</span>
            </div>
        ) : null}

        <div className="s2-mx-foot">{foot}</div>
    </div>
);

/* ======================================================================
 * 详情栏
 * ==================================================================== */

/**
 * 右边那一栏：当前选中那条通道的全部细节。
 *
 * 效果链用检查器里那个 `EffectRow`，不重画一遍 —— 加一种效果只该改一个地方，
 * 而且「均衡自己画一条曲线」那种特例一定会漏掉另一边。
 */
const Detail: React.FC<{
    title: string;
    effects: Effect[];
    onEffects: (fx: Effect[]) => void;
    /** 轨道才有发送。总线和主输出不往别处发（会绕成环）。 */
    sends?: {bus: Bus; amount: Unit}[];
    onSend?: (busId: string, amount: Unit) => void;
    /** 轨道才有"输出到"。总线固定汇进主输出，主输出就是终点。 */
    output?: {value: string; buses: Bus[]; onChange: (busId: string | null) => void};
    /** 额外的一段，比如总线的"删掉这条总线"。 */
    extra?: React.ReactNode;
}> = ({title, effects, onEffects, sends, onSend, output, extra}) => {
    const [adding, setAdding] = useState(false);
    return (
        <div className="s2-mx-detail">
            <div className="s2-mx-detail-head" title={title}>{title}</div>
            <div className="s2-mx-detail-body">
                <div className="s2-mx-sec">{i18nT('效果链')}</div>
                {effects.length === 0 && !adding ? (
                    <div className="s2-mx-empty">{i18nT('还没有效果')}</div>
                ) : null}
                {effects.map((fx, i) => (
                    <EffectRow
                        key={fx.id ?? `${fx.kind}-${i}`}
                        secKey={`mx-${title}-${fx.id ?? i}`}
                        effect={fx}
                        onChange={next => onEffects(effects.map((e, j) => (j === i ? next : e)))}
                        onRemove={() => onEffects(effects.filter((_, j) => j !== i))}
                    />
                ))}
                {adding ? (
                    <div className="s2-mx-pick">
                        {EFFECT_SPECS.map(spec => (
                            <Btn
                                key={spec.kind}
                                size="sm"
                                onClick={() => {
                                    setAdding(false);
                                    onEffects([...effects, defaultEffect(spec.kind)]);
                                }}
                            >
                                {i18nT(spec.label)}
                            </Btn>
                        ))}
                        <Btn icon="close" size="sm" title={i18nT('不加了')} onClick={() => setAdding(false)} />
                    </div>
                ) : (
                    <Btn icon="plus" size="sm" onClick={() => setAdding(true)}>{i18nT('加效果')}</Btn>
                )}

                {output ? (
                    <>
                        <div className="s2-mx-sec">{i18nT('输出到')}</div>
                        <Select
                            value={output.value}
                            options={[
                                {value: '', label: i18nT('主输出')},
                                ...output.buses.map(b => ({value: b.id, label: b.name}))
                            ]}
                            onChange={v => output.onChange(v === '' ? null : v)}
                            aria-label={i18nT('输出到')}
                        />
                        {/*
                          * 说清楚它和"发送"的区别 —— 这两件事长得像、结果完全不同，
                          * 而它是这块面板里唯一会让人搞错的地方。
                          */}
                        <div className="s2-hint">
                            {i18nT('将整条轨道移到该总线上（编组）。发送则是将一份信号复制到总线。')}
                        </div>
                    </>
                ) : null}

                {sends?.length ? (
                    <>
                        <div className="s2-mx-sec">{i18nT('发送')}</div>
                        {sends.map(s => (
                            <div className="s2-mx-send" key={s.bus.id}>
                                <span className="s2-mx-send-name" title={s.bus.name}>
                                    {s.bus.name}
                                </span>
                                <Slider
                                    value={s.amount}
                                    min={0}
                                    max={1}
                                    step={0.01}
                                    reset={0}
                                    onChange={v => onSend?.(s.bus.id, v as Unit)}
                                    aria-label={i18nT('发往 {name}', {name: s.bus.name})}
                                />
                                <span className="s2-mx-send-read">
                                    {Math.round(s.amount * 100)}
                                </span>
                            </div>
                        ))}
                    </>
                ) : null}

                {extra}
            </div>
        </div>
    );
};

/* ======================================================================
 * 面板
 * ==================================================================== */

export interface MixerProps {
    score: Score;
    onScore: (score: Score) => void;
    selectedTrackId: string | null;
    onSelectTrack: (id: string) => void;
    transport?: Transport | null;
    onClose: () => void;
}

/** 详情栏当前指着谁。轨道用 id，总线用 id，主输出是一个固定值。 */
type Focus = {kind: 'track' | 'bus'; id: string} | {kind: 'master'};

const Mixer: React.FC<MixerProps> = ({
    score, onScore, selectedTrackId, onSelectTrack, transport, onClose
}) => {
    const pal = usePalette();
    useEffect(() => {
        hub.invalidate();
    }, [pal]);
    const master = masterOf(score);
    const buses = busesOf(score);
    const [focus, setFocus] = useState<Focus>({kind: 'track', id: selectedTrackId ?? ''});

    /*
     * 每帧的读数在一个 ref 里，由**一个** rAF 统一刷新。
     *
     * 不让每根表各自去问走带：那是每帧 N 次 `levels()`，而 `levels()` 每次都要
     * 把所有分析器扫一遍 —— 十六条轨就是每帧扫二百五十六次。一次取回来，各表
     * 从这份快照里读自己那一格。
     */
    const snap = useRef<{master: MeterRead; tracks: ReadonlyMap<string, MeterRead>}>({
        master: {peak: 0, rms: 0}, tracks: new Map()
    });
    useEffect(() => {
        if (!transport) {
            return undefined;
        }
        let raf = 0;
        let due = 0;
        /** 停下之后再多跑一会儿，让表落回零而不是僵在半空。 */
        let until = 0;
        const tick = (now: number): void => {
            /* 和表的绘制同一个节流档：30 Hz，看不出差别，省一半。 */
            if (now >= due) {
                due = now + (1000 / METER_HZ);
                snap.current = transport.levels();
            }
            if (now < until) {
                raf = requestAnimationFrame(tick);
            } else {
                raf = 0;
                hub.idle();
            }
        };
        /*
         * **只在播放时跑。**
         *
         * 停着的时候一切都是静音，每秒三十次去扫十七个分析器、再画十七张画布，
         * 是纯粹的空转 —— 而混音台是那种"开着就不关了"的面板，这份空转会一直
         * 跟着用户。停下后多跑 1.5 秒让弹道落回零，然后彻底停手。
         */
        const kick = (ms: number): void => {
            until = performance.now() + ms;
            if (!raf) {
                hub.wake();
                raf = requestAnimationFrame(tick);
            }
        };
        if (transport.state.playing) {
            kick(1e9);
        } else {
            kick(1500);
        }
        const off = transport.subscribe(state => {
            kick(state.playing ? 1e9 : 1500);
        });
        return () => {
            off();
            cancelAnimationFrame(raf);
            hub.idle();
        };
    }, [transport]);

    const readMaster = useCallback((): MeterRead => snap.current.master, []);
    /*
     * 每一条的读取函数要**稳定**：它进了 `Meter` 的 effect 依赖，每次渲染换一个
     * 新函数就等于每次渲染重启一遍 rAF 循环，弹道状态跟着清零，表会一跳一跳。
     * 所以按 id 缓存。
     */
    const readers = useRef(new Map<string, () => MeterRead | null>());
    const readerFor = (id: string): (() => MeterRead | null) => {
        let hit = readers.current.get(id);
        if (!hit) {
            hit = () => snap.current.tracks.get(id) ?? null;
            readers.current.set(id, hit);
        }
        return hit;
    };

    const patchTrack = (id: string, patch: Partial<Track>): void => {
        onScore({
            ...score,
            tracks: score.tracks.map(t => (t.id === id ? {...t, ...patch} : t))
        });
    };

    /*
     * 详情栏画谁。
     *
     * 选中的轨道被删掉之后 `focus` 会指向一个不存在的 id —— 那时回落到主输出，
     * 而不是画一栏空白：主输出永远在，也永远有东西可看。
     */
    const focusTrack = focus.kind === 'track'
        ? score.tracks.find(t => t.id === focus.id)
        : undefined;
    const focusBus = focus.kind === 'bus'
        ? buses.find(b => b.id === focus.id)
        : undefined;

    const detail = focusTrack ? (
        <Detail
            title={focusTrack.name}
            effects={focusTrack.effects}
            onEffects={fx => patchTrack(focusTrack.id, {effects: fx})}
            sends={buses.map(b => ({bus: b, amount: focusTrack.sends?.[b.id] ?? 0}))}
            onSend={(busId, v) => onScore(setSend(score, focusTrack.id, busId, v))}
            output={buses.length ? {
                value: focusTrack.output ?? '',
                buses,
                onChange: id => onScore(setTrackOutput(score, focusTrack.id, id))
            } : undefined}
        />
    ) : focusBus ? (
        <Detail
            title={focusBus.name}
            effects={focusBus.effects}
            onEffects={fx => onScore(updateBus(score, focusBus.id, {effects: fx}))}
            extra={
                <>
                    <div className="s2-mx-sec">{i18nT('这条总线')}</div>
                    <Btn
                        icon="trash"
                        size="sm"
                        variant="danger"
                        onClick={() => {
                            onScore(removeBus(score, focusBus.id));
                            setFocus({kind: 'master'});
                        }}
                    >
                        {i18nT('删掉')}
                    </Btn>
                </>
            }
        />
    ) : (
        <Detail
            title={i18nT('主输出')}
            effects={master.effects ?? []}
            onEffects={fx => onScore(setMaster(score, {effects: fx}))}
            extra={
                <>
                    <div className="s2-mx-sec">{i18nT('防爆音')}</div>
                    <Btn
                        size="sm"
                        on={master.limiter}
                        onClick={() => onScore(setMaster(score, {limiter: !master.limiter}))}
                    >
                        <Icon name={master.limiter ? 'check' : 'warn'} size={13} />
                        {master.limiter ? i18nT('开着') : i18nT('关着')}
                    </Btn>
                    <div className="s2-hint">
                        {master.limiter
                            ? i18nT('压低超出范围的峰值。多轨叠加容易超过满刻度，数字削顶是最刺耳的失真之一。')
                            : i18nT('关闭时，超过满刻度的信号会被削顶。除非需要在其他软件中对导出文件做母带处理，否则建议开启。')}
                    </div>
                </>
            }
        />
    );

    return (
        <div className="s2-mx">
            <div className="s2-mx-head">
                <span className="s2-mx-title">{i18nT('混音台')}</span>
                <Btn icon="close" size="sm" title={i18nT('关闭')} onClick={onClose} />
            </div>

            <div className="s2-mx-main">
                <div className="s2-mx-strips">
                    {score.tracks.map(track => (
                        <Strip
                            key={track.id}
                            name={track.name}
                            colour={trackColour(pal, track.colour)}
                            read={readerFor(track.id)}
                            effects={track.effects}
                            volume={track.volume}
                            onVolume={v => patchTrack(track.id, {volume: v})}
                            pan={track.pan}
                            onPan={v => patchTrack(track.id, {pan: v})}
                            group={buses.find(b => b.id === track.output)?.name}
                            selected={focus.kind === 'track' && focus.id === track.id}
                            onSelect={() => {
                                setFocus({kind: 'track', id: track.id});
                                onSelectTrack(track.id);
                            }}
                            foot={
                                <>
                                    <Btn
                                        size="sm"
                                        on={track.mute}
                                        title={i18nT('静音')}
                                        onClick={() => patchTrack(track.id, {mute: !track.mute})}
                                    >
                                        {'M'}
                                    </Btn>
                                    <Btn
                                        size="sm"
                                        on={track.solo}
                                        title={i18nT('独奏')}
                                        onClick={() => patchTrack(track.id, {solo: !track.solo})}
                                    >
                                        {'S'}
                                    </Btn>
                                </>
                            }
                        />
                    ))}

                    {/*
                      * 总线条排在轨道之后、主输出之前 —— 信号就是这个顺序流的：
                      * 轨道送进总线，总线汇进主输出。
                      */}
                    {buses.map(b => (
                        <Strip
                            key={b.id}
                            kind="bus"
                            name={b.name}
                            colour={pal.accent}
                            read={readerFor(b.id)}
                            effects={b.effects}
                            volume={b.volume}
                            onVolume={v => onScore(updateBus(score, b.id, {volume: v}))}
                            selected={focus.kind === 'bus' && focus.id === b.id}
                            onSelect={() => setFocus({kind: 'bus', id: b.id})}
                        />
                    ))}

                    <div className="s2-mx-add">
                        <Btn
                            icon="plus"
                            size="sm"
                            title={i18nT('添加效果总线：多条轨道共用一份混响')}
                            onClick={() => onScore(addBus(score))}
                        >
                            {i18nT('总线')}
                        </Btn>
                    </div>

                    <Strip
                        kind="master"
                        name={i18nT('主输出')}
                        colour={pal.accent}
                        read={readMaster}
                        effects={master.effects ?? []}
                        volume={master.volume}
                        onVolume={v => onScore(setMaster(score, {volume: v}))}
                        selected={focus.kind === 'master'}
                        onSelect={() => setFocus({kind: 'master'})}
                    />
                </div>

                {detail}
            </div>
        </div>
    );
};

export default Mixer;
