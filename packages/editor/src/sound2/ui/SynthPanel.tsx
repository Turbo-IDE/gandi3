/*
 * 内置合成器面板（设计文档 §8.2）。
 *
 * 这个面板真正的难题不是功能，是**不吓人**：一个完整的减法合成器有三十几个
 * 参数，一次全摊开，没玩过合成器的人第一眼就关掉了。三条对策全在这份文件里：
 *
 *   1. 分三区，默认只展开「音色」—— 剩下两区是折起来的，想深入的人才点开；
 *   2. 每个控件底下一句人话（`Hint`），不是 tooltip —— 藏在悬停里的解释等于
 *      没有，小孩不会去悬停；
 *   3. 「随机音色 🎲」—— 学合成器最有效的方式是先撞出一个喜欢的音，再回头
 *      一个个旋钮拧过去看是谁在起作用。
 *
 * 顺带说明这个文件为什么胖了一圈：`KnobCtl` / `Ctl` / `Mod` / `AdsrEditor` /
 * `FilterMod` / `MiniKeys` 这几个小件采样器面板也要用，本该住在 `ui/bits.tsx`，
 * 但那份文件是冻结的，而这一格只分到三个文件，所以放在这里导出。整合的时候
 * 如果要把它们挪进 bits.tsx，接口原样搬即可。
 */

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';

import {resume} from '../audio/context';
import {randomPatch} from '../audio/synth';
import {previewNote} from '../audio/transport';
import {DEFAULT_SYNTH, SYNTH_PRESETS} from '../model/presets';
import {noteName} from '../model/scale';
import type {
    Adsr, FilterSettings, Instrument, LfoSettings, Midi, NoiseSettings,
    OscSettings, OscWave, Palette, SynthPatch
} from '../model/types';
import {fade, fitCanvas, usePalette} from '../render/palette';
import {Btn, Group, Hint, Knob, Sec, Select} from './bits';
import {Icon} from './icons';
import './css/instrument.css';
import {t as i18nT, tm} from '@/i18n';

/* ======================================================================
 * 数字怎么写给人看
 *
 * 面板上一个裸浮点数都不该出现：0.35 是多少？"35%" 才是。
 * ==================================================================== */

/** 0~1 → 百分比。 */
export const pct = (v: number): string => `${Math.round(v * 100)}%`;

/** 秒 → 毫秒或秒，自动换单位。起音常常是 5 ms，写成 0.005 s 没法读。 */
export const secs = (v: number): string =>
    (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);

/** Hz → 上千了换 kHz。 */
export const hz = (v: number): string =>
    (v >= 1000 ? `${(v / 1000).toFixed(2)} kHz` : `${Math.round(v)} Hz`);

/** 音分，带正负号。 */
export const cents = (v: number): string =>
    `${v > 0 ? '+' : ''}${Math.round(v)}¢`;

/** 带正负号的整数，八度和半音偏移用。 */
const signed = (v: number): string => `${v > 0 ? '+' : ''}${Math.round(v)}`;

const clamp = (v: number, lo: number, hi: number): number =>
    (v < lo ? lo : (v > hi ? hi : v));

/* ======================================================================
 * 面板骨架的小件
 * ==================================================================== */

export interface KnobCtlProps {
    label: string;
    /** 底下那句人话。**不许留空、不许写术语**（设计文档 §2.3）。 */
    hint: string;
    value: number;
    min: number;
    max: number;
    log?: boolean;
    step?: number;
    reset?: number;
    format?: (v: number) => string;
    onChange: (v: number) => void;
    disabled?: boolean;
}

/**
 * 一个旋钮 + 底下那句人话。
 *
 * 整数量（八度、半音）靠 `step` 吸附 —— 旋钮本身是连续的，量化放在这里做，
 * 免得每个调用方都写一遍 Math.round。
 */
export const KnobCtl: React.FC<KnobCtlProps> = ({
    label, hint, value, min, max, log, step, reset, format, onChange, disabled
}) => (
    <div className="s2-ctl">
        <Knob
            value={value}
            min={min}
            max={max}
            log={log}
            reset={reset}
            label={label}
            format={format}
            disabled={disabled}
            onChange={v => onChange(step ? Math.round(v / step) * step : v)}
        />
        <Hint>{hint}</Hint>
    </div>
);

/**
 * 一个不是旋钮的控件（下拉、开关）+ 底下那句人话。
 *
 * 和 `KnobCtl` 一样宽，这样一排里旋钮和下拉能对齐成一张仪表盘，而不是高低错落。
 */
export const Ctl: React.FC<{
    label: string;
    hint: string;
    wide?: boolean;
    children: React.ReactNode;
}> = ({label, hint, wide, children}) => (
    <div className={wide ? 's2-ctl is-wide' : 's2-ctl'}>
        <span className="s2-ctl-label">{label}</span>
        <div className="s2-ctl-body">{children}</div>
        <Hint>{hint}</Hint>
    </div>
);

export interface ModProps {
    title: string;
    badge?: string;
    right?: React.ReactNode;
    /**
     * 这块能不能折起来。
     *
     * 折起来的模组只剩一行标题，第一屏的可点控件就少一整片 —— UI-SPEC §0 那条
     * "默认可见的可点控件不超过 12 个"只能靠这个往下压。
     */
    fold?: boolean;
    /** 能折的那些默认是开着还是收着的。和 `Sec` 一样只作用于初次挂载。 */
    open?: boolean;
    children: React.ReactNode;
}

/**
 * 面板上的一块模组：OSC、滤波器、包络各占一块。
 *
 * 版式上它**不是一张卡片**（UI-SPEC §5）：没有边框背景阴影，只有一条上边线和
 * 一行小标题，样式全在 css/instrument.css。
 */
export const Mod: React.FC<ModProps> = ({title, badge, right, fold, open = true, children}) => {
    const [shown, setShown] = useState(open);
    const label = (
        <>
            <span className="s2-mod-title">{title}</span>
            {badge === undefined ? null : <span className="s2-mod-badge">{badge}</span>}
        </>
    );
    return (
        <section className="s2-mod">
            {/*
              * `right` 里常常是另一个按钮（"跟拍子""加一个采样"），所以它是折叠
              * 按钮的**兄弟**不是子节点 —— 按钮套按钮的 HTML 非法，点里面那个会
              * 连外面一起触发。
              */}
            <header className="s2-mod-head">
                {fold ? (
                    <button
                        type="button"
                        className={shown ? 's2-mod-toggle is-open' : 's2-mod-toggle'}
                        onClick={() => setShown(v => !v)}
                    >
                        <Icon name="chevron" size={12} className="s2-caret" />
                        {label}
                    </button>
                ) : label}
                {right === undefined ? null : <span className="s2-mod-right">{right}</span>}
            </header>
            {fold && !shown ? null : <div className="s2-mod-body">{children}</div>}
        </section>
    );
};

/* ======================================================================
 * 包络形状图
 * ==================================================================== */

/*
 * 四段各占一条固定宽度的横向预算，段内按 sqrt(t/4s) 铺开。
 *
 * 为什么不按真实时间线性画：起音 5 ms、释放 800 ms 是很常见的一组，线性画
 * 出来起音那段是零宽度，节点根本抓不住。开方之后 5 ms 仍有可见宽度，而且
 * 拖动手感在小值区更细 —— 那正是需要精细调的地方。
 */
const ENV_MAX = 4;
const ENV_A = 0.34;
const ENV_D = 0.28;
const ENV_HOLD = 0.16;
const ENV_R = 0.22;
const ENV_PAD = 10;

const envWidth = (t: number, span: number): number =>
    Math.sqrt(clamp(t / ENV_MAX, 0, 1)) * span;

const envTime = (w: number, span: number): number => {
    const f = clamp(w / span, 0, 1);
    return f * f * ENV_MAX;
};

type EnvNode = 'a' | 'd' | 'r';

const envNodes = (adsr: Adsr): {key: EnvNode; x: number; y: number}[] => {
    const a = envWidth(adsr.attack, ENV_A);
    const d = envWidth(adsr.decay, ENV_D);
    const r = envWidth(adsr.release, ENV_R);
    const s = clamp(adsr.sustain, 0, 1);
    return [
        {key: 'a', x: a, y: 1},
        {key: 'd', x: a + d, y: s},
        {key: 'r', x: a + d + ENV_HOLD + r, y: 0}
    ];
};

/**
 * 把包络画出来。
 *
 * 颜色全部走 `palette()` —— canvas 读不到 CSS 变量，主题一换这里得跟着换。
 */
const drawEnv = (
    ctx: CanvasRenderingContext2D, width: number, height: number, adsr: Adsr, p: Palette
): void => {
    const iw = width - (ENV_PAD * 2);
    const ih = height - (ENV_PAD * 2);
    const px = (nx: number): number => ENV_PAD + (nx * iw);
    const py = (ny: number): number => height - ENV_PAD - (ny * ih);

    ctx.clearRect(0, 0, width, height);

    // 底线和顶线：给"最响"和"没声音"一个参照，不然拖 sustain 时没有刻度感。
    ctx.strokeStyle = p.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px(0), py(0) + 0.5);
    ctx.lineTo(px(1), py(0) + 0.5);
    ctx.moveTo(px(0), py(1) + 0.5);
    ctx.lineTo(px(1), py(1) + 0.5);
    ctx.stroke();

    const n = envNodes(adsr);
    const path = new Path2D();
    path.moveTo(px(0), py(0));
    path.lineTo(px(n[0].x), py(n[0].y));
    path.lineTo(px(n[1].x), py(n[1].y));
    path.lineTo(px(n[1].x + ENV_HOLD), py(n[1].y));
    path.lineTo(px(n[2].x), py(n[2].y));

    const fill = new Path2D(path);
    fill.lineTo(px(n[2].x), py(0));
    fill.closePath();
    ctx.fillStyle = fade(p.accent, 0.18);
    ctx.fill(fill);

    ctx.strokeStyle = p.accent;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke(path);

    // 持续段用虚线补一道竖线，说明"松手之前一直在这个电平上"。
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = fade(p.accent, 0.5);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px(n[1].x + ENV_HOLD), py(n[1].y));
    ctx.lineTo(px(n[1].x + ENV_HOLD), py(0));
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = p.panel;
    ctx.strokeStyle = p.accent;
    ctx.lineWidth = 2;
    for (const node of n) {
        ctx.beginPath();
        ctx.arc(px(node.x), py(node.y), 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
    }

    ctx.fillStyle = p.textDim;
    ctx.font = '10px system-ui, sans-serif';
    ctx.textBaseline = 'bottom';
    const labels: [string, number][] = [
        [i18nT('起音'), n[0].x / 2],
        [i18nT('衰减'), (n[0].x + n[1].x) / 2],
        [i18nT('持续'), n[1].x + (ENV_HOLD / 2)],
        [i18nT('释放'), (n[1].x + ENV_HOLD + n[2].x) / 2]
    ];
    ctx.textAlign = 'center';
    for (const [text, at] of labels) {
        ctx.fillText(text, px(at), height - 1);
    }
};

export interface AdsrEditorProps {
    adsr: Adsr;
    onChange: (a: Adsr) => void;
}

/**
 * 可拖的包络形状图。
 *
 * 三个节点：起音顶点（横拖 = 起音时间）、衰减终点（横拖 = 衰减时间，纵拖 =
 * 持续电平）、末端（横拖 = 释放时间）。旁边的旋钮改的是同一份数据，图和旋钮
 * 谁动另一个都跟着走 —— 这是"看得见"和"调得准"两件事各自的入口。
 */
export const AdsrEditor: React.FC<AdsrEditorProps> = ({adsr, onChange}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    const pal = usePalette();
    const held = useRef<EnvNode | null>(null);
    const latest = useRef(adsr);
    latest.current = adsr;

    const paint = useCallback((): void => {
        const canvas = ref.current;
        if (!canvas) {
            return;
        }
        const fit = fitCanvas(canvas);
        if (fit) {
            drawEnv(fit.ctx, fit.width, fit.height, latest.current, pal);
        }
    }, [pal]);

    useEffect(() => {
        paint();
    }, [paint, adsr]);

    // 面板宽度会跟着侧栏变，尺寸一变必须重画，否则 dpr 缩放对不上就糊了。
    useEffect(() => {
        const canvas = ref.current;
        if (!canvas || typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const ob = new ResizeObserver(() => paint());
        ob.observe(canvas);
        return () => ob.disconnect();
    }, [paint]);

    /** 把指针位置换成归一化坐标（x 向右 0~1，y 向上 0~1）。 */
    const norm = (e: React.PointerEvent): {x: number; y: number; iw: number; ih: number} => {
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const iw = Math.max(1, rect.width - (ENV_PAD * 2));
        const ih = Math.max(1, rect.height - (ENV_PAD * 2));
        return {
            x: (e.clientX - rect.left - ENV_PAD) / iw,
            y: 1 - ((e.clientY - rect.top - ENV_PAD) / ih),
            iw,
            ih
        };
    };

    const onDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
        const {x, y, iw, ih} = norm(e);
        let best: EnvNode | null = null;
        let bestDist = 18;
        for (const node of envNodes(adsr)) {
            const dist = Math.hypot((x - node.x) * iw, (y - node.y) * ih);
            if (dist < bestDist) {
                bestDist = dist;
                best = node.key;
            }
        }
        if (!best) {
            return;
        }
        held.current = best;
        e.currentTarget.setPointerCapture(e.pointerId);
    };

    const onMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
        const key = held.current;
        if (!key) {
            return;
        }
        const {x, y} = norm(e);
        const a = envWidth(adsr.attack, ENV_A);
        const d = envWidth(adsr.decay, ENV_D);
        if (key === 'a') {
            onChange({...adsr, attack: envTime(x, ENV_A)});
        } else if (key === 'd') {
            onChange({...adsr, decay: envTime(x - a, ENV_D), sustain: clamp(y, 0, 1)});
        } else {
            onChange({...adsr, release: envTime(x - (a + d + ENV_HOLD), ENV_R)});
        }
    };

    const onUp = (e: React.PointerEvent<HTMLCanvasElement>): void => {
        held.current = null;
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
    };

    return (
        <canvas
            ref={ref}
            className="s2-canvas s2-env"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
        />
    );
};

/** 包络的形状图 + 四个旋钮，音量包络和滤波包络共用。 */
export const AdsrMod: React.FC<{
    title: string;
    adsr: Adsr;
    onChange: (a: Adsr) => void;
    /** 这条包络在管什么，写在标题旁边。 */
    badge: string;
    attackHint: string;
    decayHint: string;
    sustainHint: string;
    releaseHint: string;
}> = ({title, adsr, onChange, badge, attackHint, decayHint, sustainHint, releaseHint}) => (
    <Mod title={title} badge={badge}>
        <div className="s2-env-wrap">
            <AdsrEditor adsr={adsr} onChange={onChange} />
            <Hint>{i18nT('可直接拖动四个白点：水平拖动调整时间，拖动中间的点可调整按住琴键时保持的音量。')}</Hint>
        </div>
        <div className="s2-knobs">
            <KnobCtl
                label={i18nT('起音')}
                hint={attackHint}
                value={adsr.attack}
                min={0.001}
                max={4}
                log
                reset={0.005}
                format={secs}
                onChange={v => onChange({...adsr, attack: v})}
            />
            <KnobCtl
                label={i18nT('衰减')}
                hint={decayHint}
                value={adsr.decay}
                min={0.001}
                max={4}
                log
                reset={0.2}
                format={secs}
                onChange={v => onChange({...adsr, decay: v})}
            />
            <KnobCtl
                label={i18nT('持续')}
                hint={sustainHint}
                value={adsr.sustain}
                min={0}
                max={1}
                reset={0.7}
                format={pct}
                onChange={v => onChange({...adsr, sustain: v})}
            />
            <KnobCtl
                label={i18nT('释放')}
                hint={releaseHint}
                value={adsr.release}
                min={0.001}
                max={6}
                log
                reset={0.3}
                format={secs}
                onChange={v => onChange({...adsr, release: v})}
            />
        </div>
    </Mod>
);

/* ======================================================================
 * 滤波器
 * ==================================================================== */

const FILTER_KINDS: {value: FilterSettings['kind']; label: string}[] = [
    {value: 'lowpass', label: tm('低通 · 削减高频')},
    {value: 'highpass', label: tm('高通 · 削减低频')},
    {value: 'bandpass', label: tm('带通 · 仅保留中频')},
    {value: 'notch', label: tm('陷波 · 仅去除中频')}
];

/*
 * 共振这一个旋钮的量程和单位跟着滤波类型变，这是 BiquadFilterNode 的规矩，
 * 不是我们发明的：低通/高通的 Q 是**峰值增益的分贝数**（0~24 dB），带通/陷波
 * 才是传统的 Q 值（0.1~20）。同一个数字在两边完全不是一回事，所以切类型时
 * 面板必须跟着换刻度，否则用户会觉得"数没动，声音怎么变了"或者"拉满了没反应"。
 */
const RES_DB_MAX = 24;
const RES_Q_MIN = 0.1;
const RES_Q_MAX = 20;

const isPeaky = (kind: FilterSettings['kind']): boolean =>
    kind === 'lowpass' || kind === 'highpass';

/** 滤波包络能把截止推多远，和 audio/synth.ts 的 ENV_OCTAVES 对齐。 */
const ENV_OCTAVES = 4;

/** 滤波器模组。合成器和采样器用的是同一个 `FilterSettings`，所以共用一份界面。 */
export const FilterMod: React.FC<{
    filter: FilterSettings;
    onChange: (f: FilterSettings) => void;
    /** 采样器没有滤波包络，那两个旋钮就别露了。 */
    withEnv?: boolean;
}> = ({filter, onChange, withEnv = true}) => {
    const peaky = isPeaky(filter.kind);
    return (
        <Mod title={i18nT('滤波器')} badge={i18nT('音色亮度控制')}>
            <div className="s2-knobs">
                <Ctl label={i18nT('类型')} hint={i18nT('低通最为常用：削减高频后，声音会变得沉闷、遥远。')}>
                    <Select
                        value={filter.kind}
                        options={FILTER_KINDS}
                        aria-label={i18nT('滤波器类型')}
                        onChange={v => {
                            // 换类型时把共振夹进新刻度：不夹的话低通的 18 dB 换到带通
                            // 就成了一个荒唐的 Q，旋钮看起来像坏了。
                            const next = isPeaky(v)
                                ? clamp(filter.resonance, 0, RES_DB_MAX)
                                : clamp(filter.resonance, RES_Q_MIN, RES_Q_MAX);
                            onChange({...filter, kind: v, resonance: next});
                        }}
                    />
                </Ctl>
                <KnobCtl
                    label={i18nT('截止')}
                    hint={i18nT('数值越低越沉闷，越高越明亮。调至最低时声音会显得被遮挡。')}
                    value={filter.cutoff}
                    min={20}
                    max={20000}
                    log
                    reset={8000}
                    format={hz}
                    onChange={v => onChange({...filter, cutoff: v})}
                />
                <KnobCtl
                    label={i18nT('共振')}
                    hint={peaky
                        ? i18nT('数值越高，「哇」声越明显。截止点附近的频率被增强，扫动截止频率时的「哇呜」效果即由此产生。')
                        : i18nT('数值越高频带越窄，仅保留截止点附近的频率，声音类似电话。')}
                    value={filter.resonance}
                    min={peaky ? 0 : RES_Q_MIN}
                    max={peaky ? RES_DB_MAX : RES_Q_MAX}
                    log={!peaky}
                    reset={peaky ? 3 : 1}
                    format={v => (peaky ? `${v.toFixed(1)} dB` : `Q ${v.toFixed(1)}`)}
                    onChange={v => onChange({...filter, resonance: v})}
                />
                {withEnv ? (
                    <KnobCtl
                        label={i18nT('包络→截止')}
                        hint={i18nT('截止频率随包络自动变化：向右为按键后先亮后暗，向左则相反。最大可调制四个八度。')}
                        value={filter.envAmount}
                        min={-1}
                        max={1}
                        reset={0}
                        format={v => (Math.abs(v) < 0.005
                            ? i18nT('不动')
                            : i18nT('{dir} {n} 个八度', {
                                dir: v > 0 ? i18nT('推高') : i18nT('压低'),
                                n: Math.abs(v * ENV_OCTAVES).toFixed(1)
                            }))}
                        onChange={v => onChange({...filter, envAmount: v})}
                    />
                ) : null}
                <KnobCtl
                    label={i18nT('键盘跟随')}
                    hint={i18nT('高音自动变亮，使整个键盘的音色保持均匀，避免音越高越沉闷。')}
                    value={filter.keyTrack}
                    min={0}
                    max={1}
                    reset={0.3}
                    format={pct}
                    onChange={v => onChange({...filter, keyTrack: v})}
                />
            </div>
        </Mod>
    );
};

/* ======================================================================
 * 屏幕钢琴
 * ==================================================================== */

const BLACK = [1, 3, 6, 8, 10];

export interface MiniKeysProps {
    /** 弹的时候用哪个音源发声。 */
    instrument: Instrument;
    /** 最左边那个键，得是个 C。 */
    lo?: Midi;
    octaves?: number;
    /** 除了发声，还想知道弹了哪个音（采样器靠它选中音区）。 */
    onNote?: (pitch: Midi) => void;
    /** 键盘右边那句话。 */
    caption?: React.ReactNode;
    right?: React.ReactNode;
}

/**
 * 底部那排屏幕钢琴。
 *
 * 按下去就出声，按住横拖是滑奏 —— 所以这里**故意不锁指针**：锁了之后
 * `pointerenter` 全被吞掉，拖过去的键一个都不会响。
 */
export const MiniKeys: React.FC<MiniKeysProps> = ({
    instrument, lo = 48, octaves = 3, onNote, caption, right
}) => {
    const [base, setBase] = useState(lo);
    const [lit, setLit] = useState<Midi | null>(null);

    const layout = useMemo(() => {
        const whites: Midi[] = [];
        const blacks: {pitch: Midi; at: number}[] = [];
        for (let i = 0; i < octaves * 12; i++) {
            const pitch = base + i;
            if (BLACK.includes(((pitch % 12) + 12) % 12)) {
                blacks.push({pitch, at: whites.length});
            } else {
                whites.push(pitch);
            }
        }
        return {whites, blacks};
    }, [base, octaves]);

    const hit = useCallback((pitch: Midi): void => {
        // 浏览器的自动播放策略：第一次真人点击之前 AudioContext 是 suspended 的。
        void resume();
        previewNote(instrument, pitch, 100);
        setLit(pitch);
        onNote?.(pitch);
    }, [instrument, onNote]);

    const keyProps = (pitch: Midi): React.HTMLAttributes<HTMLDivElement> => ({
        onPointerDown: () => hit(pitch),
        onPointerEnter: e => {
            if (e.buttons === 1) {
                hit(pitch);
            }
        },
        onPointerUp: () => setLit(null),
        onPointerLeave: () => setLit(v => (v === pitch ? null : v))
    });

    const width = 100 / layout.whites.length;

    return (
        <div className="s2-keys-bar">
            <div className="s2-keys-oct">
                <Btn
                    icon="chevron"
                    size="sm"
                    className="s2-flip"
                    title={i18nT('往低八度')}
                    disabled={base <= 12}
                    onClick={() => setBase(v => Math.max(12, v - 12))}
                />
                <span className="s2-keys-name">{noteName(base)}</span>
                <Btn
                    icon="chevron"
                    size="sm"
                    title={i18nT('往高八度')}
                    disabled={base >= 96}
                    onClick={() => setBase(v => Math.min(96, v + 12))}
                />
            </div>
            <div className="s2-keys">
                {layout.whites.map(pitch => (
                    <div
                        key={pitch}
                        className={lit === pitch ? 's2-key is-lit' : 's2-key'}
                        {...keyProps(pitch)}
                    />
                ))}
                {layout.blacks.map(({pitch, at}) => (
                    <div
                        key={pitch}
                        className={lit === pitch ? 's2-key is-black is-lit' : 's2-key is-black'}
                        // 黑键宽度跟着白键走，所以只能行内算 —— CSS 不知道这一屏有几个白键。
                        style={{left: `${at * width}%`, width: `${width * 0.62}%`}}
                        {...keyProps(pitch)}
                    />
                ))}
            </div>
            {caption === undefined ? null : <span className="s2-keys-caption">{caption}</span>}
            {right === undefined ? null : <span className="s2-keys-right">{right}</span>}
        </div>
    );
};

/* ======================================================================
 * 振荡器 / 噪声
 * ==================================================================== */

const WAVES: {value: OscWave; label: string}[] = [
    {value: 'sawtooth', label: tm('锯齿 · 亮而厚')},
    {value: 'square', label: tm('方波 · 空心的电子音色')},
    {value: 'triangle', label: tm('三角 · 柔和')},
    {value: 'sine', label: tm('正弦 · 最纯净的音色')}
];

const UNISONS: {value: number; label: string}[] = [
    {value: 1, label: tm('1 份 · 干净')},
    {value: 3, label: tm('3 份 · 微厚')},
    {value: 5, label: tm('5 份 · 厚')},
    {value: 7, label: tm('7 份 · 超级锯')}
];

const OscMod: React.FC<{
    title: string;
    badge: string;
    osc: OscSettings;
    onChange: (o: OscSettings) => void;
    /** OSC 2 默认是折起来的，两个振荡器一起摊开就是十六个旋钮。 */
    fold?: boolean;
    open?: boolean;
}> = ({title, badge, osc, onChange, fold, open}) => (
    <Mod title={title} badge={badge} fold={fold} open={open}>
        <div className="s2-knobs">
            <Ctl label={i18nT('波形')} hint={i18nT('声音的基础波形。锯齿波谐波最丰富，正弦波最纯净。')} wide>
                <Select
                    value={osc.wave}
                    options={WAVES}
                    aria-label={i18nT('{title} 波形', {title})}
                    onChange={v => onChange({...osc, wave: v})}
                />
            </Ctl>
            <KnobCtl
                label={i18nT('八度')}
                hint={i18nT('整体升高或降低音高。两个振荡器相差一个八度时，声音会明显变厚。')}
                value={osc.octave}
                min={-3}
                max={3}
                step={1}
                reset={0}
                format={signed}
                onChange={v => onChange({...osc, octave: v})}
            />
            <KnobCtl
                label={i18nT('半音', {_: '移调'})}
                hint={i18nT('以半音为单位移调。+7 为纯五度，两个振荡器相差五度时音色类似风琴。')}
                value={osc.semis}
                min={-12}
                max={12}
                step={1}
                reset={0}
                format={signed}
                onChange={v => onChange({...osc, semis: v})}
            />
            <KnobCtl
                label={i18nT('微调')}
                hint={i18nT('相差的音分数。两个振荡器略微失谐后，声音会产生拍频的起伏。')}
                value={osc.detune}
                min={-50}
                max={50}
                reset={0}
                format={cents}
                onChange={v => onChange({...osc, detune: v})}
            />
            <Ctl label={i18nT('齐奏')} hint={i18nT('同一个音叠加的份数。份数越多，声音越厚，也越模糊。')} wide>
                <Select
                    value={osc.unison}
                    options={UNISONS}
                    aria-label={i18nT('{title} 齐奏份数', {title})}
                    onChange={v => onChange({...osc, unison: v as OscSettings['unison']})}
                />
            </Ctl>
            <KnobCtl
                label={i18nT('离调')}
                hint={i18nT('齐奏各份之间的音高差。过大会显得走音，过小则无明显效果。')}
                value={osc.spread}
                min={0}
                max={50}
                reset={12}
                format={cents}
                disabled={osc.unison === 1}
                onChange={v => onChange({...osc, spread: v})}
            />
            <KnobCtl
                label={i18nT('展开')}
                hint={i18nT('将齐奏各份向左右分开，0 为全部居中。佩戴耳机时最明显。')}
                value={osc.stereo}
                min={0}
                max={1}
                reset={0.5}
                format={pct}
                disabled={osc.unison === 1}
                onChange={v => onChange({...osc, stereo: v})}
            />
            <KnobCtl
                label={i18nT('音量')}
                hint={i18nT('此振荡器的占比。两个振荡器的比例决定音色。')}
                value={osc.level}
                min={0}
                max={1}
                reset={0.7}
                format={pct}
                onChange={v => onChange({...osc, level: v})}
            />
        </div>
    </Mod>
);

const NOISE_COLORS: {value: NoiseSettings['color']; label: string}[] = [
    {value: 'white', label: tm('白噪 · 像"嘶"')},
    {value: 'pink', label: tm('粉噪 · 像"呼"')}
];

/* ======================================================================
 * LFO
 * ==================================================================== */

const LFO_TARGETS: {value: LfoSettings['target']; label: string}[] = [
    {value: 'pitch', label: tm('音高 · 颤音')},
    {value: 'filter', label: tm('亮度 · 哇音')},
    {value: 'volume', label: tm('音量 · 震音')},
    {value: 'pan', label: tm('左右 · 来回飘')}
];

/* 同步开着的时候，rate 存的是"一个来回几拍"，由 audio/synth.ts 按当前速度折算。 */
/*
 * 同步档位。
 *
 * `LfoSettings.rate` 在 sync 打开时的含义是 **每拍几个周期**（audio/synth.ts
 * 里 `clamp(rate) * bpm / 60`），所以这里的 value 是标签的**倒数** ——
 * "4 拍一个来回"是每拍四分之一个周期。
 *
 * 写成"几拍一个来回"是因为作曲的人是这么想的；两边定义一度是反的，选最慢那档
 * 会得到最快的晃动。别把 value 和 label 对着写。
 */
const LFO_BEATS: {value: number; label: string}[] = [
    {value: 0.25, label: tm('每 4 拍一个周期')},
    {value: 0.5, label: tm('每 2 拍一个周期')},
    {value: 1, label: tm('每 1 拍一个周期')},
    {value: 2, label: tm('每半拍一个周期')},
    {value: 4, label: tm('四分之一拍')},
    {value: 8, label: tm('八分之一拍')}
];

const LfoMod: React.FC<{
    title: string;
    lfo: LfoSettings;
    onChange: (l: LfoSettings) => void;
}> = ({title, lfo, onChange}) => (
    <Mod
        title={title}
        badge={i18nT('让声音自己动起来')}
        right={
            <Btn
                size="sm"
                on={lfo.sync}
                title={i18nT('跟随乐曲速度')}
                onClick={() => onChange({...lfo, sync: !lfo.sync, rate: lfo.sync ? 5 : 1})}
            >{i18nT('跟随节拍')}</Btn>
        }
    >
        <div className="s2-knobs">
            <Ctl label={i18nT('调制目标')} hint={i18nT('选择调制目标。调制音高为颤音，调制亮度为哇音。')} wide>
                <Select
                    value={lfo.target}
                    options={LFO_TARGETS}
                    aria-label={i18nT('{title} 目标', {title})}
                    onChange={v => onChange({...lfo, target: v})}
                />
            </Ctl>
            {lfo.sync ? (
                <Ctl label={i18nT('速度')} hint={i18nT('与乐曲节拍同步，调整速度时保持对齐。')} wide>
                    <Select
                        value={lfo.rate}
                        options={LFO_BEATS}
                        aria-label={i18nT('{title} 速度', {title})}
                        onChange={v => onChange({...lfo, rate: v})}
                    />
                </Ctl>
            ) : (
                <KnobCtl
                    label={i18nT('速度')}
                    hint={i18nT('每秒调制的次数。约 5 次为常见的颤音，超过 20 次将成为音色的一部分。')}
                    value={lfo.rate}
                    min={0.05}
                    max={40}
                    log
                    reset={5}
                    format={v => `${v.toFixed(2)} Hz`}
                    onChange={v => onChange({...lfo, rate: v})}
                />
            )}
            <Ctl label={i18nT('形状')} hint={i18nT('正弦波平滑变化，方波在两个值之间跳变。')} wide>
                <Select
                    value={lfo.wave}
                    options={WAVES}
                    aria-label={i18nT('{title} 波形', {title})}
                    onChange={v => onChange({...lfo, wave: v})}
                />
            </Ctl>
            <KnobCtl
                label={i18nT('深度')}
                hint={i18nT('调制幅度。设为 0 时此 LFO 不起作用。')}
                value={lfo.depth}
                min={0}
                max={1}
                reset={0}
                format={pct}
                onChange={v => onChange({...lfo, depth: v})}
            />
            <KnobCtl
                label={i18nT('延迟')}
                hint={i18nT('按下琴键后，延迟多久开始调制。与歌唱类似，先发声，再加入颤音。')}
                value={lfo.delay}
                min={0}
                max={3}
                reset={0}
                format={secs}
                onChange={v => onChange({...lfo, delay: v})}
            />
        </div>
    </Mod>
);

/* ======================================================================
 * 面板本体
 * ==================================================================== */

export interface SynthPanelProps {
    /** 当前音色。这个组件不持有状态，改了立刻回吐。 */
    patch: SynthPatch;
    onChange: (patch: SynthPatch) => void;
    /** 标题上显示的音色名。 */
    name?: string;
    /** 给了才显示 [存为…]；参数是用户输入的名字。 */
    onSaveAs?: (name: string) => void;
    className?: string;
}

/**
 * 内置合成器的调音面板（设计文档 §8.2）。
 *
 * 受控组件：`patch` 进、`onChange` 出，自己只留"哪个预设"和"存为框开着吗"
 * 这类纯界面状态 —— 撤销栈在外面，面板里不留第二份真相。
 *
 * **这里每次改都产生一个新的 patch 对象**，不原地改字段。`audio/synth.ts` 是
 * 按引用读 patch 的（原地改字段下一个音就生效），所以拿着 `InstrumentPlayer`
 * 的那一方要么每次 `onChange` 之后重建，要么把新 patch 的字段拷回它持有的那个
 * 对象。不改成原地写，是因为撤销栈要求命令是纯函数（设计文档 D6），而且 React
 * 的 memo 全靠引用变化来发现"这块要重画了"。
 */
export const SynthPanel: React.FC<SynthPanelProps> = ({
    patch, onChange, name = i18nT('我的音色'), onSaveAs, className
}) => {
    const [preset, setPreset] = useState(-1);
    const [saving, setSaving] = useState(false);
    const [saveName, setSaveName] = useState(name);

    const merge = useCallback((part: Partial<SynthPatch>): void => {
        // 只要动过一个旋钮就不再是那个预设了，标题上的名字得诚实。
        setPreset(-1);
        onChange({...patch, ...part});
    }, [onChange, patch]);

    const instrument = useMemo((): Instrument => ({type: 'synth', patch}), [patch]);

    const presetOptions = useMemo(() => [
        {value: -1, label: i18nT('自定义')},
        ...SYNTH_PRESETS.map((p, i) => ({value: i, label: p.name}))
    ], []);

    const presetHint = preset >= 0 && preset < SYNTH_PRESETS.length
        ? SYNTH_PRESETS[preset].hint
        : null;

    return (
        <div className={className ? `s2 s2-inst ${className}` : 's2 s2-inst'}>
            <header className="s2-inst-head">
                <span className="s2-inst-title">
                    <Icon name="knob" size={16} />
                    <span>{i18nT('音色 · {name}', {name})}</span>
                </span>
                <span className="s2-inst-tools">
                    <span className="s2-inst-label">{i18nT('预设')}</span>
                    <Select
                        value={preset}
                        options={presetOptions}
                        aria-label={i18nT('出厂预设')}
                        className="s2-preset"
                        onChange={v => {
                            setPreset(v);
                            if (v >= 0) {
                                onChange(SYNTH_PRESETS[v].patch);
                            }
                        }}
                    />
                    <Btn
                        icon="undo"
                        title={i18nT('恢复为最基础的音色')}
                        onClick={() => {
                            setPreset(-1);
                            onChange(DEFAULT_SYNTH);
                        }}
                    >{i18nT('初始音色')}</Btn>
                    {onSaveAs ? (
                        <Btn icon="save" onClick={() => setSaving(v => !v)}>{i18nT('存为…')}</Btn>
                    ) : null}
                </span>
            </header>

            {presetHint ? (
                <div className="s2-inst-note">
                    <Icon name="check" size={14} />
                    <span>{i18nT(presetHint)}</span>
                </div>
            ) : null}

            {saving && onSaveAs ? (
                <div className="s2-inst-save">
                    <input
                        className="s2-input s2-save-name"
                        value={saveName}
                        aria-label={i18nT('音色名字')}
                        autoFocus
                        onChange={e => setSaveName(e.target.value)}
                        onKeyDown={e => e.stopPropagation()}
                    />
                    <Btn
                        variant="primary"
                        disabled={saveName.trim() === ''}
                        onClick={() => {
                            onSaveAs(saveName.trim());
                            setSaving(false);
                        }}
                    >{i18nT('存起来')}</Btn>
                    <Btn onClick={() => setSaving(false)}>{i18nT('算了')}</Btn>
                    <Hint>{i18nT('存成声音列表里的一个音色，别的角色也能用。')}</Hint>
                </div>
            ) : null}

            <div className="s2-inst-body">
                <Sec title={i18nT('音色')} open right={<span className="s2-sec-tag">{i18nT('先从这里开始')}</span>}>
                    <OscMod
                        title="OSC 1"
                        badge={i18nT('主音')}
                        osc={patch.osc1}
                        onChange={v => merge({osc1: v})}
                    />
                    {/*
                      * OSC 2 和噪声默认收起来。
                      *
                      * 展开的第一区原本一口气露出十九个可点的东西（UI-SPEC §0 的
                      * 上限是十二），而这两块都是"第二层"—— 先把 OSC 1 调出个音色
                      * 来的人根本还用不到它们。
                      */}
                    <OscMod
                        title="OSC 2"
                        badge={i18nT('叠加在下方的第二层')}
                        osc={patch.osc2}
                        onChange={v => merge({osc2: v})}
                        fold
                        open={false}
                    />
                    <Mod title={i18nT('噪声 · FM')} badge={i18nT('加入杂质，使音色更自然')} fold open={false}>
                        <div className="s2-knobs">
                            <Ctl label={i18nT('噪声')} hint={i18nT('少量噪声可模拟气声和打击感，鼓和风声主要依靠噪声实现。')} wide>
                                <Select
                                    value={patch.noise.color}
                                    options={NOISE_COLORS}
                                    aria-label={i18nT('噪声种类')}
                                    onChange={v => merge({noise: {...patch.noise, color: v}})}
                                />
                            </Ctl>
                            <KnobCtl
                                label={i18nT('噪声量')}
                                hint={i18nT('噪声的混入量。少量即可，过多会使音色整体发嘶。')}
                                value={patch.noise.level}
                                min={0}
                                max={1}
                                reset={0}
                                format={pct}
                                onChange={v => merge({noise: {...patch.noise, level: v}})}
                            />
                            <KnobCtl
                                label="FM"
                                hint={i18nT('OSC1 调制 OSC2 的音高，可产生金属和铃铛质感的声音。')}
                                value={patch.fm}
                                min={0}
                                max={1}
                                reset={0}
                                format={pct}
                                onChange={v => merge({fm: v})}
                            />
                        </div>
                    </Mod>
                </Sec>

                <Sec title={i18nT('塑形（滤波器 · 包络）')}>
                    <FilterMod filter={patch.filter} onChange={v => merge({filter: v})} />
                    <AdsrMod
                        title={i18nT('音量包络')}
                        badge={i18nT('音量包络')}
                        adsr={patch.ampEnv}
                        onChange={v => merge({ampEnv: v})}
                        attackHint={i18nT('音量从零升至最大所需的时间。较短时类似敲击，较长时类似拉弦。')}
                        decayHint={i18nT('音量达到峰值后回落所需的时间。钢琴的「叮」声即由此段决定。')}
                        sustainHint={i18nT('按住琴键时保持的音量。设为 0 时，音符在起音后立即消失。')}
                        releaseHint={i18nT('松开琴键后余音持续的时间。较长时类似教堂的混响。')}
                    />
                    <AdsrMod
                        title={i18nT('滤波包络')}
                        badge={i18nT('亮度包络')}
                        adsr={patch.filterEnv}
                        onChange={v => merge({filterEnv: v})}
                        attackHint={i18nT('亮度从暗升至亮所需的时间。需要「哇」声起音时可调短。')}
                        decayHint={i18nT('亮度达到峰值后回落所需的时间。回落较快时类似拨弦的「当」声。')}
                        sustainHint={i18nT('按住琴键时保持的亮度。')}
                        releaseHint={i18nT('松开琴键后亮度回落所需的时间。')}
                    />
                    <Hint>
                        {i18nT('滤波包络需配合上方滤波器中的「包络→截止」才会生效；该旋钮为 0 时，此包络不起作用。')}
                    </Hint>
                </Sec>

                <Sec title={i18nT('动态（LFO · 演奏）')}>
                    <LfoMod title="LFO 1" lfo={patch.lfo1} onChange={v => merge({lfo1: v})} />
                    <LfoMod title="LFO 2" lfo={patch.lfo2} onChange={v => merge({lfo2: v})} />
                    <Mod title={i18nT('演奏')} badge={i18nT('手感')}>
                        <div className="s2-knobs">
                            <KnobCtl
                                label={i18nT('滑音')}
                                hint={i18nT('从上一个音滑向下一个音所需的时间。0 表示不滑音。')}
                                value={patch.glide}
                                min={0}
                                max={1}
                                reset={0}
                                format={secs}
                                onChange={v => merge({glide: v})}
                            />
                            <Ctl label={i18nT('单音')} hint={i18nT('开启后同时只发一个音，适用于贝斯和主音。')} wide>
                                <Group>
                                    <Btn
                                        size="sm"
                                        on={!patch.mono}
                                        onClick={() => merge({mono: false})}
                                    >{i18nT('和弦')}</Btn>
                                    <Btn
                                        size="sm"
                                        on={patch.mono}
                                        onClick={() => merge({mono: true})}
                                    >{i18nT('单音')}</Btn>
                                </Group>
                            </Ctl>
                            <KnobCtl
                                label={i18nT('总音量')}
                                hint={i18nT('整个音色的音量。建议与其他乐器一起试听时再调整。')}
                                value={patch.level}
                                min={0}
                                max={1}
                                reset={0.8}
                                format={pct}
                                onChange={v => merge({level: v})}
                            />
                        </div>
                    </Mod>
                    <Hint>{i18nT('混响、延迟等效果属于轨道，而非音色，请在检查器中添加。')}</Hint>
                </Sec>
            </div>

            <footer className="s2-inst-foot">
                <MiniKeys
                    instrument={instrument}
                    lo={48}
                    octaves={3}
                    caption={i18nT('弹一下听听')}
                    right={
                        <Btn
                            icon="dice"
                            variant="primary"
                            title={i18nT('随机生成音色')}
                            onClick={() => {
                                setPreset(-1);
                                onChange(randomPatch());
                            }}
                        >{i18nT('随机音色')}</Btn>
                    }
                />
            </footer>
        </div>
    );
};

export default SynthPanel;
