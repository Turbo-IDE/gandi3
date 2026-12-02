import React from 'react';
import {AnchorPop, type PopRect} from '@/ui/AnchorPop';
import {CurveEditor, type CurvePoint} from './CurveEditor';
import './curve.css';

/**
 * 「这个数会变」的小入口和它的弹层。
 *
 *   <CurveButton>   行尾一颗 34×30 的小钮，上面画着曲线现在的样子。平的 = 不变（灰），有起伏 = 亮。
 *   <CurveBar>      只有曲线、没有数的那种行（不透明度）：整格就是曲线。
 *   <CurvePop>      点开之后的弹层：一排带形状的现成曲线 + 曲线本身（CurveEditor）。
 *
 * 钮只管画和报「我被点了」，弹层开没开、开在哪由调用方管（它知道该贴着哪张卡片）。
 */

const flatOf = (points: CurvePoint[]): boolean => points.every(p => Math.abs(p[1] - points[0][1]) < 1e-6);

/** 画一条折线。平的画在中间（不然 0 贴底、1 贴顶，看着像两种状态）。 */
const linePath = (points: CurvePoint[], w: number, h: number, pad: number): string => {
    const ys = points.map(p => p[1]);
    const flat = flatOf(points);
    const lo = Math.min(0, ...ys), hi = Math.max(lo + 1e-9, ...ys);
    return points.map(([x, y], i) => {
        const fy = flat ? 0.5 : (y - lo) / (hi - lo);
        return `${i ? 'L' : 'M'}${(pad + x * (w - pad * 2)).toFixed(1)} ${(h - pad - fy * (h - pad * 2)).toFixed(1)}`;
    }).join(' ');
};

export const CurveGlyph: React.FC<{points: CurvePoint[]; width?: number; height?: number}> = ({points, width = 26, height = 16}) => (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        <path d={linePath(points, width, height, 2)} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

export const CurveButton = React.forwardRef<HTMLButtonElement, {
    points: CurvePoint[];
    title: string;
    open?: boolean;
    disabled?: boolean;
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
}>(({points, title, open, disabled, onClick}, ref) => (
    <button
        ref={ref}
        type="button"
        className={`crv-btn${flatOf(points) ? '' : ' is-on'}${open ? ' is-open' : ''}`}
        title={title}
        aria-label={title}
        aria-expanded={open}
        disabled={disabled}
        onClick={onClick}
    ><CurveGlyph points={points} /></button>
));
CurveButton.displayName = 'CurveButton';

export const CurveBar = React.forwardRef<HTMLButtonElement, {
    points: CurvePoint[];
    /** 纵轴的范围（画多高按它算）。 */
    min?: number;
    max?: number;
    title: string;
    open?: boolean;
    disabled?: boolean;
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
}>(({points, min = 0, max = 1, title, open, disabled, onClick}, ref) => {
    const w = 200, h = 30;
    const at = points.map(([x, y]) => [x * w, Math.min(h - 1.5, Math.max(1.5, h - ((y - min) / Math.max(max - min, 1e-9)) * h))]);
    const d = at.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    return (
        <button ref={ref} type="button" className={`crv-bar${open ? ' is-open' : ''}`} title={title} aria-label={title} aria-expanded={open} disabled={disabled} onClick={onClick}>
            <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
                <path d={`${d} L${w} ${h} L0 ${h} Z`} fill="currentColor" fillOpacity={0.14} />
                <path d={d} fill="none" stroke="currentColor" strokeWidth={1.6} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            </svg>
        </button>
    );
});
CurveBar.displayName = 'CurveBar';

export interface CurveShape {
    label: string;
    points: CurvePoint[];
}

export const CurvePop: React.FC<{
    anchor: PopRect;
    beside?: PopRect | null;
    opener?: Element | null;
    label: string;
    points: CurvePoint[];
    /** 拖动过程中（不记撤销）。 */
    onLive: (points: CurvePoint[]) => void;
    /** 一次改动落地（记一步撤销）。 */
    onCommit: (points: CurvePoint[]) => void;
    min: number;
    max: number;
    viewMin?: number;
    viewMax?: number;
    shapes?: CurveShape[];
    xLabel?: string;
    yLabel?: string;
    formatY?: (y: number) => string;
    onClose: () => void;
    children?: React.ReactNode;
}> = ({anchor, beside, opener, label, points, onLive, onCommit, min, max, viewMin, viewMax, shapes = [], xLabel, yLabel, formatY, onClose, children}) => {
    const sameAs = (a: CurvePoint[]): boolean => a.length === points.length && a.every((p, i) => Math.abs(p[0] - points[i][0]) < 1e-6 && Math.abs(p[1] - points[i][1]) < 1e-6);
    return (
        <AnchorPop anchor={anchor} beside={beside} opener={opener} label={label} width={344} className="crv-pop" onClose={onClose}>
            {shapes.length ? (
                <div className="crv-shapes">
                    {shapes.map(s => (
                        <button type="button" key={s.label} className={`crv-shape${sameAs(s.points) ? ' is-on' : ''}`}
                            onClick={() => onCommit(s.points.map(p => [...p] as CurvePoint))}>
                            <CurveGlyph points={s.points} width={44} height={22} />
                            <span>{s.label}</span>
                        </button>
                    ))}
                </div>
            ) : null}
            <CurveEditor points={points} onLive={onLive} onCommit={p => onCommit(p)} min={min} max={max} viewMin={viewMin} viewMax={viewMax}
                xLabel={xLabel} yLabel={yLabel} formatY={formatY} height={150} />
            {children}
        </AnchorPop>
    );
};
