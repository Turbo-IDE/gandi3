/*
 * 均衡的曲线编辑器：三个点，拖着调。
 *
 * ## 为什么不是七根滑块
 *
 * 检查器里所有效果都是照 `EFFECT_SPECS` 泛型生成的一排滑块，只有 EQ 破了例。
 * 理由是 EQ 要解决的问题本身是**形状**的：用户心里想的是"把这块凸起压下去"
 * 「让高音往上抬一点」，而不是"把 highGain 从 0 改成 3.4"。七根滑块能表达
 * 同样的数，但要在脑子里把七个数拼成一条曲线 —— 那正是所有 DAW 都画一条
 * 可拖曲线的原因。
 *
 * 滑块那条路没有删：这块画布下面仍然列着全部参数（Inspector 里照常渲染），
 * 想输精确值的人还有地方输。
 *
 * ## 曲线是算出来的，不是画出来的
 *
 * 背景那条实线来自 `BiquadFilterNode.getFrequencyResponse()` —— 是**真的**把
 * 三个滤波器串起来问出来的响应，不是照着增益值手画一条像那么回事的曲线。
 * 手画的那种在 Q 很大或者两段靠得很近时会和实际听感对不上，而那正是用户最
 * 需要看清楚的时候。
 *
 * 为此这里自己建了一个 `OfflineAudioContext`（1 帧，不渲染，只借它造节点）。
 * 不碰 `audio/context.ts` 的实时上下文：那条上下文可能还没解锁，而且往它上面
 * 挂一堆临时节点只为了算曲线是不礼貌的。
 */

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {Effect, EffectSpec} from '../model/types';
import {fitCanvas, usePalette} from '../render/palette';
import './css/eq.css';
import {tm} from '@/i18n';

/** 画多宽的频率范围。20 Hz 以下听不见，20 kHz 以上也是。 */
const F_MIN = 20;
const F_MAX = 20000;
/** 纵轴范围，dB。比参数本身的 ±18 留一点余量，拉到头时曲线不会顶出画布。 */
const DB_MAX = 20;
/** 拖动圆点的半径，也是命中半径。 */
const DOT_R = 6;

/*
 * 三段各自对应哪几个参数。顺序就是画布上从左到右。
 *
 * 曲线下面原来还有一行图例（「1 低音 200Hz +0.0dB…」），去掉了：紧接着就是
 * 那七根滑块，每根都带标签和读数，图例说的是同一组数 —— 同一份信息在相邻
 * 两处各写一遍，只是让面板更长。点上的编号仍然在，它和滑块的顺序对得上。
 */
const BANDS = [
    {key: 'low', freq: 'lowFreq', gain: 'lowGain', q: null, label: tm('低音')},
    {key: 'mid', freq: 'midFreq', gain: 'midGain', q: 'midQ', label: tm('中音')},
    {key: 'high', freq: 'highFreq', gain: 'highGain', q: null, label: tm('高音')}
] as const;

/** 频率 → 0~1 的横向位置。对数轴 —— 线性轴上整个低频区会挤成左边一小条。 */
const xOf = (f: number): number =>
    (Math.log(Math.max(F_MIN, Math.min(F_MAX, f))) - Math.log(F_MIN))
    / (Math.log(F_MAX) - Math.log(F_MIN));

const fOf = (x: number): number =>
    Math.exp(Math.log(F_MIN) + (Math.min(1, Math.max(0, x)) * (Math.log(F_MAX) - Math.log(F_MIN))));

/** dB → 0~1 的纵向位置，0 在正中间。 */
const yOf = (db: number): number => 0.5 - (db / (DB_MAX * 2));
const dbOf = (y: number): number => (0.5 - Math.min(1, Math.max(0, y))) * DB_MAX * 2;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export interface EqCurveProps {
    effect: Effect;
    spec: EffectSpec;
    onChange: (effect: Effect) => void;
}

const EqCurve: React.FC<EqCurveProps> = ({effect, spec, onChange}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    /** 正在拖第几段，−1 = 没在拖。也用来决定哪个点画高亮。 */
    const [drag, setDrag] = useState(-1);
    const [hover, setHover] = useState(-1);

    const at = useCallback((key: string): number => {
        const got = effect.params[key];
        const def = spec.params.find(p => p.key === key)?.default ?? 0;
        return typeof got === 'number' && Number.isFinite(got) ? got : def;
    }, [effect.params, spec.params]);

    const rangeOf = useCallback((key: string): {min: number; max: number} => {
        const p = spec.params.find(s => s.key === key);
        return {min: p?.min ?? 0, max: p?.max ?? 1};
    }, [spec.params]);

    /*
     * 借一个离线上下文造三个 biquad，专门用来问频率响应。
     *
     * 一次建好一直用，参数变了只改它们的 `.value` —— 每次渲染重建三个节点是
     * 白做工，而且 `getFrequencyResponse` 本身就不便宜。
     */
    const probe = useMemo(() => {
        const ac = new OfflineAudioContext(1, 1, 44100);
        const low = ac.createBiquadFilter();
        low.type = 'lowshelf';
        const mid = ac.createBiquadFilter();
        mid.type = 'peaking';
        const high = ac.createBiquadFilter();
        high.type = 'highshelf';
        return {low, mid, high};
    }, []);

    const p = usePalette();

    /* 画。参数一变就重画，不需要动画帧 —— 它只在拖动和改值时变。 */
    useEffect(() => {
        const cv = ref.current;
        const fit = cv && fitCanvas(cv);
        if (!cv || !fit) {
            return;
        }
        const {ctx, width: w, height: h} = fit;

        ctx.clearRect(0, 0, w, h);

        /* 底 */
        ctx.fillStyle = p.bg;
        ctx.fillRect(0, 0, w, h);

        /* 竖着的频率刻度线，横着的 0 dB 线。 */
        ctx.strokeStyle = p.grid;
        ctx.lineWidth = 1;
        for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
            const x = Math.round(xOf(f) * w) + 0.5;
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, h);
            ctx.stroke();
        }
        ctx.strokeStyle = p.gridStrong;
        const mid0 = Math.round(yOf(0) * h) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, mid0);
        ctx.lineTo(w, mid0);
        ctx.stroke();

        /* 真实响应曲线。 */
        probe.low.frequency.value = at('lowFreq');
        probe.low.gain.value = at('lowGain');
        probe.mid.frequency.value = at('midFreq');
        probe.mid.gain.value = at('midGain');
        probe.mid.Q.value = at('midQ');
        probe.high.frequency.value = at('highFreq');
        probe.high.gain.value = at('highGain');

        const n = Math.max(2, Math.round(w));
        const freqs = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            freqs[i] = fOf(i / (n - 1));
        }
        const mag = new Float32Array(n);
        const phase = new Float32Array(n);
        const total = new Float32Array(n);
        for (const node of [probe.low, probe.mid, probe.high]) {
            node.getFrequencyResponse(freqs, mag, phase);
            /* 串联 = 幅度相乘 = dB 相加。 */
            for (let i = 0; i < n; i++) {
                total[i] += 20 * Math.log10(Math.max(1e-6, mag[i]));
            }
        }

        /* 曲线下方填一层淡色，让"加了还是减了"一眼看得出来。 */
        ctx.beginPath();
        ctx.moveTo(0, yOf(total[0]) * h);
        for (let i = 1; i < n; i++) {
            ctx.lineTo((i / (n - 1)) * w, yOf(total[i]) * h);
        }
        ctx.lineTo(w, mid0);
        ctx.lineTo(0, mid0);
        ctx.closePath();
        ctx.fillStyle = p.selection;
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(0, yOf(total[0]) * h);
        for (let i = 1; i < n; i++) {
            ctx.lineTo((i / (n - 1)) * w, yOf(total[i]) * h);
        }
        ctx.strokeStyle = p.accent;
        ctx.lineWidth = 2;
        ctx.stroke();

        /* 三个可拖的点。 */
        BANDS.forEach((band, i) => {
            const x = xOf(at(band.freq)) * w;
            const y = yOf(at(band.gain)) * h;
            const on = drag === i || hover === i;
            ctx.beginPath();
            ctx.arc(x, y, on ? DOT_R + 2 : DOT_R, 0, Math.PI * 2);
            ctx.fillStyle = on ? p.accent : p.panel;
            ctx.fill();
            ctx.strokeStyle = p.accent;
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.fillStyle = on ? p.bg : p.textDim;
            ctx.font = '9px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(i + 1), x, y + 0.5);
        });
    }, [at, probe, drag, hover, effect.params, p]);

    /* ---- 拖动 ---- */

    /** 指针在画布里的归一化坐标。双击那条走的是 MouseEvent，所以放宽到两者的交集。 */
    const local = (
        e: {clientX: number; clientY: number; currentTarget: Element}
    ): {x: number; y: number} => {
        const box = e.currentTarget.getBoundingClientRect();
        return {x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height};
    };

    /** 离哪个点最近，够近才算命中。 */
    const pick = (x: number, y: number, w: number, h: number): number => {
        let best = -1;
        let bestD = (DOT_R + 6) ** 2;
        BANDS.forEach((band, i) => {
            const dx = (x - xOf(at(band.freq))) * w;
            const dy = (y - yOf(at(band.gain))) * h;
            const d = (dx * dx) + (dy * dy);
            if (d < bestD) {
                bestD = d;
                best = i;
            }
        });
        return best;
    };

    const move = (i: number, x: number, y: number): void => {
        const band = BANDS[i];
        const fr = rangeOf(band.freq);
        const gr = rangeOf(band.gain);
        onChange({
            ...effect,
            params: {
                ...effect.params,
                [band.freq]: clamp(fOf(x), fr.min, fr.max),
                [band.gain]: clamp(dbOf(y), gr.min, gr.max)
            }
        });
    };

    return (
        <div className="s2-eq">
            <canvas
                className="s2-eq-canvas"
                ref={ref}
                onPointerDown={e => {
                    const {x, y} = local(e);
                    const box = e.currentTarget.getBoundingClientRect();
                    const i = pick(x, y, box.width, box.height);
                    if (i < 0) {
                        return;
                    }
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setDrag(i);
                    move(i, x, y);
                }}
                onPointerMove={e => {
                    const {x, y} = local(e);
                    const box = e.currentTarget.getBoundingClientRect();
                    if (drag < 0) {
                        setHover(pick(x, y, box.width, box.height));
                        return;
                    }
                    move(drag, x, y);
                }}
                onPointerUp={e => {
                    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                        e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                    setDrag(-1);
                }}
                onPointerLeave={() => setHover(-1)}
                onDoubleClick={e => {
                    /* 双击一个点 = 那一段回到 0 dB。和滑块双击复位是同一个手势。 */
                    const {x, y} = local(e);
                    const box = e.currentTarget.getBoundingClientRect();
                    const i = pick(x, y, box.width, box.height);
                    if (i < 0) {
                        return;
                    }
                    onChange({
                        ...effect,
                        params: {...effect.params, [BANDS[i].gain]: 0}
                    });
                }}
                onWheel={e => {
                    /*
                     * 滚轮改中段的宽窄。
                     *
                     * 只有中段有 Q，所以只在指着中段那个点时才响应 —— 指着别处
                     * 滚就让页面正常滚动，不然在一块只有 120px 高的画布上会把
                     * 整个右栏卡住。
                     */
                    const box = e.currentTarget.getBoundingClientRect();
                    const x = (e.clientX - box.left) / box.width;
                    const y = (e.clientY - box.top) / box.height;
                    if (pick(x, y, box.width, box.height) !== 1) {
                        return;
                    }
                    e.preventDefault();
                    const r = rangeOf('midQ');
                    onChange({
                        ...effect,
                        params: {
                            ...effect.params,
                            midQ: clamp(at('midQ') * (e.deltaY > 0 ? 0.88 : 1.14), r.min, r.max)
                        }
                    });
                }}
            />
        </div>
    );
};

export default EqCurve;
