import React, {useMemo, useRef, useState} from 'react';
import {t} from '@/i18n';
import './curve.css';

/**
 * 通用曲线编辑器：横轴 0–1，纵轴一段数值，点之间按折线插值（和粒子引擎的 sampleCurve 一样，
 * 所见即所得）。
 *
 * - 拖点改位置；两个端点只能上下动（横轴永远从 0 到 1 铺满）。
 * - 双击空白处在那一点加一个点（落在当前曲线上，形状不变）。
 * - 把中间的点拖出框外松手就删掉；选中后按 Delete 也行。方向键微调选中的点。
 * - 上方一排常用形状，点一下整条换掉。
 *
 * 拖动中走 onLive（不记撤销），松手走 onCommit(新的, 手势前的)；其余离散改动也走 onCommit。
 */

export type CurvePoint = [number, number];

export interface CurvePreset {
    label: string;
    points: CurvePoint[];
}

export interface CurveEditorProps {
    points: CurvePoint[];
    onLive?: (points: CurvePoint[]) => void;
    onCommit: (points: CurvePoint[], before: CurvePoint[]) => void;
    /** 纵轴的硬范围（引擎会夹到这里）。 */
    min: number;
    max: number;
    /** 默认显示到多高；点超出了就跟着放大。 */
    viewMax?: number;
    viewMin?: number;
    presets?: CurvePreset[];
    xLabel?: string;
    yLabel?: string;
    /** 横轴刻度的写法，默认两位小数。 */
    formatX?: (x: number) => string;
    formatY?: (y: number) => string;
    maxPoints?: number;
    height?: number;
    disabled?: boolean;
}

const W = 320;
const PAD = {l: 30, r: 10, t: 10, b: 20};
const DROP_AWAY = 28;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round = (v: number, step = 0.01): number => Math.round(v / step) * step;

/** 折线在 x 处的值（两端外按端点值）。 */
export const sampleCurve = (points: CurvePoint[], x: number): number => {
    if (!points.length) {
        return 0;
    }
    if (x <= points[0][0]) {
        return points[0][1];
    }
    for (let i = 1; i < points.length; i++) {
        const [x1, y1] = points[i];
        if (x <= x1) {
            const [x0, y0] = points[i - 1];
            return y0 + ((y1 - y0) * (x - x0)) / Math.max(x1 - x0, 1e-9);
        }
    }
    return points[points.length - 1][1];
};

/** 小缩略图：只画线，不能点。模块收起时标题旁边用。 */
export const CurveSpark: React.FC<{points: CurvePoint[]; min?: number; max?: number; width?: number; height?: number}> = ({
    points, min = 0, max, width = 64, height = 18
}) => {
    const hi = max ?? Math.max(1, ...points.map(p => p[1]));
    const d = points.map(([x, y], i) => `${i ? 'L' : 'M'}${(x * width).toFixed(1)} ${(height - 1 - ((y - min) / Math.max(hi - min, 1e-9)) * (height - 2)).toFixed(1)}`).join('');
    return (
        <svg className="crv-spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
            <path d={d} />
        </svg>
    );
};

export const CurveEditor: React.FC<CurveEditorProps> = ({
    points, onLive, onCommit, min, max, viewMax, viewMin, presets = [], xLabel, yLabel,
    formatX = x => x.toFixed(2), formatY = y => y.toFixed(2), maxPoints = 32, height = 150, disabled
}) => {
    const svg = useRef<SVGSVGElement>(null);
    const [selected, setSelected] = useState(0);
    const drag = useRef<{index: number; before: CurvePoint[]; moved: boolean} | null>(null);
    const [dropping, setDropping] = useState(false);
    const H = height;

    // 纵轴显示范围：默认 [viewMin, viewMax]，点超出了就放大，留一成余量
    const [lo, hi] = useMemo(() => {
        const ys = points.map(p => p[1]);
        const top = Math.max(viewMax ?? max, ...ys);
        const bottom = Math.min(viewMin ?? min, ...ys);
        const span = top - bottom || 1;
        return [bottom === (viewMin ?? min) ? bottom : bottom - span * 0.1, top === (viewMax ?? max) ? top : top + span * 0.1];
    }, [points, min, max, viewMin, viewMax]);

    const toX = (x: number): number => PAD.l + x * (W - PAD.l - PAD.r);
    const toY = (y: number): number => PAD.t + (1 - (y - lo) / Math.max(hi - lo, 1e-9)) * (H - PAD.t - PAD.b);
    const fromEvent = (e: {clientX: number; clientY: number}): CurvePoint => {
        const r = svg.current!.getBoundingClientRect();
        const sx = ((e.clientX - r.left) / r.width) * W;
        const sy = ((e.clientY - r.top) / r.height) * H;
        const x = clamp((sx - PAD.l) / (W - PAD.l - PAD.r), 0, 1);
        const y = lo + (1 - (sy - PAD.t) / (H - PAD.t - PAD.b)) * (hi - lo);
        return [round(x, 0.005), clamp(round(y, (hi - lo) / 200), min, max)];
    };

    const moved = (list: CurvePoint[], index: number, [x, y]: CurvePoint): CurvePoint[] => {
        const last = list.length - 1;
        // 端点只能上下；中间的点夹在左右邻居之间，顺序永远不乱
        const nx = index === 0 ? list[0][0] : index === last ? list[last][0] :
            clamp(x, list[index - 1][0] + 0.001, list[index + 1][0] - 0.001);
        return list.map((p, i) => (i === index ? [nx, y] : p));
    };

    const commit = (next: CurvePoint[], before: CurvePoint[] = points): void => {
        onCommit(next, before);
    };

    const add = (at: CurvePoint): void => {
        if (points.length >= maxPoints) {
            return;
        }
        const y = sampleCurve(points, at[0]);
        const next = [...points, [at[0], round(y, 0.001)] as CurvePoint].sort((a, b) => a[0] - b[0]);
        commit(next);
        setSelected(next.findIndex(p => p[0] === at[0]));
    };

    const remove = (index: number): void => {
        if (points.length <= 2 || index === 0 || index === points.length - 1) {
            return;
        }
        commit(points.filter((_, i) => i !== index));
        setSelected(Math.max(0, index - 1));
    };

    const sel = points[Math.min(selected, points.length - 1)];
    const path = points.map(([x, y], i) => `${i ? 'L' : 'M'}${toX(x).toFixed(1)} ${toY(y).toFixed(1)}`).join('');
    const ticksY = [lo, (lo + hi) / 2, hi];
    const guide = lo <= 1 && hi >= 1 ? toY(1) : null;

    return (
        <div className={`crv${disabled ? ' is-off' : ''}`}>
            {presets.length ? (
                <div className="crv-presets">
                    {presets.map(p => (
                        <button type="button" key={p.label} disabled={disabled} onClick={() => commit(p.points.map(q => [...q] as CurvePoint))}>{p.label}</button>
                    ))}
                </div>
            ) : null}
            <svg
                ref={svg}
                className="crv-plot"
                viewBox={`0 0 ${W} ${H}`}
                tabIndex={disabled ? -1 : 0}
                role="application"
                aria-label={t('曲线：双击添加点，拖动修改数值，拖出框外删除点')}
                onDoubleClick={e => {
                    if (!disabled && (e.target as Element).tagName !== 'circle') {
                        add(fromEvent(e));
                    }
                }}
                onKeyDown={e => {
                    if (disabled || !sel) {
                        return;
                    }
                    const i = Math.min(selected, points.length - 1);
                    const dy = (hi - lo) / 100 * (e.shiftKey ? 10 : 1);
                    const dx = e.shiftKey ? 0.05 : 0.01;
                    let next: CurvePoint | null = null;
                    if (e.key === 'ArrowUp') {
                        next = [sel[0], clamp(sel[1] + dy, min, max)];
                    } else if (e.key === 'ArrowDown') {
                        next = [sel[0], clamp(sel[1] - dy, min, max)];
                    } else if (e.key === 'ArrowLeft') {
                        next = [sel[0] - dx, sel[1]];
                    } else if (e.key === 'ArrowRight') {
                        next = [sel[0] + dx, sel[1]];
                    } else if (e.key === 'Delete' || e.key === 'Backspace') {
                        e.preventDefault();
                        remove(i);
                        return;
                    }
                    if (next) {
                        e.preventDefault();
                        commit(moved(points, i, next));
                    }
                }}
            >
                <rect className="crv-bg" x={PAD.l} y={PAD.t} width={W - PAD.l - PAD.r} height={H - PAD.t - PAD.b} />
                {[0.25, 0.5, 0.75].map(x => <line key={x} className="crv-grid" x1={toX(x)} x2={toX(x)} y1={PAD.t} y2={H - PAD.b} />)}
                {guide !== null ? <line className="crv-one" x1={PAD.l} x2={W - PAD.r} y1={guide} y2={guide} /> : null}
                {ticksY.map(v => (
                    <text key={v} className="crv-tick" x={PAD.l - 4} y={toY(v) + 3} textAnchor="end">{formatY(v)}</text>
                ))}
                <text className="crv-tick" x={PAD.l} y={H - 5}>0</text>
                <text className="crv-tick" x={W - PAD.r} y={H - 5} textAnchor="end">1</text>
                {xLabel ? <text className="crv-tick" x={(PAD.l + W - PAD.r) / 2} y={H - 5} textAnchor="middle">{xLabel}</text> : null}
                <path className="crv-line" d={path} />
                {points.map(([x, y], i) => (
                    <circle
                        key={i}
                        className={`crv-pt${i === selected ? ' is-on' : ''}${dropping && drag.current?.index === i ? ' is-dropping' : ''}`}
                        cx={toX(x)}
                        cy={toY(y)}
                        r={i === selected ? 5 : 4}
                        onPointerDown={e => {
                            if (disabled) {
                                return;
                            }
                            e.stopPropagation();
                            setSelected(i);
                            drag.current = {index: i, before: points, moved: false};
                            (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                        }}
                        onPointerMove={e => {
                            const d = drag.current;
                            if (!d) {
                                return;
                            }
                            d.moved = true;
                            const r = svg.current!.getBoundingClientRect();
                            const inner = d.index > 0 && d.index < points.length - 1;
                            const away = inner && (e.clientY > r.bottom + DROP_AWAY || e.clientY < r.top - DROP_AWAY);
                            setDropping(away);
                            if (!away) {
                                onLive?.(moved(d.before, d.index, fromEvent(e)));
                            }
                        }}
                        onPointerUp={e => {
                            const d = drag.current;
                            drag.current = null;
                            (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
                            if (!d || !d.moved) {
                                setDropping(false);
                                return;
                            }
                            if (dropping) {
                                setDropping(false);
                                commit(d.before.filter((_, j) => j !== d.index), d.before);
                                setSelected(Math.max(0, d.index - 1));
                                return;
                            }
                            commit(moved(d.before, d.index, fromEvent(e)), d.before);
                        }}
                    />
                ))}
            </svg>
            {sel ? (
                <div className="crv-readout">
                    {t('选中点')} <b>{xLabel ?? 'x'} {formatX(sel[0])}</b> · <b>{yLabel ?? 'y'} {formatY(sel[1])}</b>
                </div>
            ) : null}
        </div>
    );
};

export default CurveEditor;
