import React from 'react';
import {ColourStop, Fill, GradientFill, isGradient} from '../model/doc';
import {Vec, vec} from '../model/geom';
import {expandStops, stopColourAt} from '../render/gradient';
import {ColourField, IconButton, RowActions, Select, joinColour, splitColour} from './bits';
import {Scrub} from './Scrub';
import {t, tm} from '@/i18n';

/**
 * 一层填充的编辑器：纯色、四种渐变、图片。
 *
 * 从原来的「线性 / 径向两选一 + 一行一个色标」改成设计工具那一套：一排种类图标、
 * 一条能直接拖色标的预览条、选中的那个色标才展开它的颜色和位置。理由是色标多起
 * 来之后，一行一个的排法把右栏撑得很长，而且「这个色标在渐变的哪儿」只能靠读百
 * 分比想象 —— 预览条上它就在它该在的地方。
 */

/* 种类 -------------------------------------------------------------------- */

export type FillKind = Fill['kind'];

export const kindIcon = (kind: FillKind): React.ReactNode => {
    const id = `p2fk${kind}`;
    if (kind === 'solid') {
        return (
            <svg width="14" height="14" viewBox="0 0 12 12" aria-hidden="true">
                <rect x="1.5" y="1.5" width="9" height="9" rx="1.5" fill="currentColor" />
            </svg>
        );
    }
    if (kind === 'image') {
        return (
            <svg width="14" height="14" viewBox="0 0 12 12" aria-hidden="true">
                <rect
                    x="1.5" y="1.5" width="9" height="9" rx="1.5"
                    fill="none" stroke="currentColor" strokeWidth="1.2"
                />
                <circle cx="4.4" cy="4.4" r="1" fill="currentColor" />
                <path
                    d="M2 9.2 5 6.3l2 1.8 1.4-1.2L10 8.4v1.1a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"
                    fill="currentColor"
                />
            </svg>
        );
    }
    if (kind === 'linear') {
        return (
            <svg width="14" height="14" viewBox="0 0 12 12" aria-hidden="true">
                <defs>
                    <linearGradient id={id} x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0" stopColor="currentColor" stopOpacity="1" />
                        <stop offset="1" stopColor="currentColor" stopOpacity="0.12" />
                    </linearGradient>
                </defs>
                <rect x="1.5" y="1.5" width="9" height="9" rx="1.5" fill={`url(#${id})`} />
            </svg>
        );
    }
    if (kind === 'radial') {
        return (
            <svg width="14" height="14" viewBox="0 0 12 12" aria-hidden="true">
                <defs>
                    <radialGradient id={id}>
                        <stop offset="0" stopColor="currentColor" stopOpacity="1" />
                        <stop offset="1" stopColor="currentColor" stopOpacity="0.12" />
                    </radialGradient>
                </defs>
                <rect x="1.5" y="1.5" width="9" height="9" rx="1.5" fill={`url(#${id})`} />
            </svg>
        );
    }
    if (kind === 'angular') {
        // 圆锥渐变画不出来，用四个深浅递减的扇形表示「绕一圈」。
        return (
            <svg width="14" height="14" viewBox="0 0 12 12" aria-hidden="true">
                <g transform="translate(6 6)">
                    {[0, 1, 2, 3].map(i => (
                        <path
                            key={i}
                            d="M0 0 L4.5 0 A4.5 4.5 0 0 1 0 4.5 Z"
                            transform={`rotate(${i * 90})`}
                            fill="currentColor"
                            fillOpacity={1 - (i * 0.24)}
                        />
                    ))}
                </g>
            </svg>
        );
    }
    return (
        <svg width="14" height="14" viewBox="0 0 12 12" aria-hidden="true">
            <g transform="translate(6 6)">
                {[4.8, 3.2, 1.6].map((r, i) => (
                    <path
                        key={r}
                        d={`M0 ${-r} L${r} 0 L0 ${r} L${-r} 0 Z`}
                        fill="currentColor"
                        fillOpacity={0.3 + (i * 0.35)}
                    />
                ))}
            </g>
        </svg>
    );
};

/** 拿得出色标的填充都拿它的，纯色 / 图片给一条从它自己出发的两色渐变。 */
export const stopsOf = (fill: Fill): ColourStop[] => {
    if (isGradient(fill)) {
        return fill.stops;
    }
    return [
        {at: 0, colour: fill.kind === 'solid' ? fill.colour : '#4c97ff'},
        {at: 1, colour: '#ffffff'}
    ];
};

const rotateVec = (v: Vec, angle: number): Vec => ({
    x: (v.x * Math.cos(angle)) - (v.y * Math.sin(angle)),
    y: (v.x * Math.sin(angle)) + (v.y * Math.cos(angle))
});

/**
 * 换一种填充，几何尽量接着用。
 *
 * 换种类不该把人刚调好的东西清空：色标一律带过去，中心 / 半径 / 角度在三种「绕
 * 着中心」的渐变之间原样传递，线性和它们之间按轴换算（轴的中点就是中心，轴的一
 * 半就是半径）。
 */
export const asKind = (fill: Fill, kind: FillKind, image?: Fill): Fill => {
    if (kind === fill.kind) {
        return fill;
    }
    const keep = {opacity: fill.opacity, on: fill.on};
    const stops = stopsOf(fill);
    if (kind === 'solid') {
        return {kind: 'solid', colour: stops[0]?.colour ?? '#4c97ff', ...keep};
    }
    if (kind === 'image') {
        return image ? {...image, ...keep} : fill;
    }

    if (kind === 'linear') {
        if (isGradient(fill) && fill.kind !== 'linear') {
            const a = fill.angle ?? 0;
            const arm = rotateVec(vec(fill.radius.x, 0), a);
            return {
                kind: 'linear',
                from: vec(fill.centre.x - arm.x, fill.centre.y - arm.y),
                to: vec(fill.centre.x + arm.x, fill.centre.y + arm.y),
                stops, ...keep
            };
        }
        // 默认从左到右，不是从左上到右下 —— 对角线的两个端点正好压在选框的缩放
        // 把手上，两套把手会抢同一个点。
        return {kind: 'linear', from: vec(0, 0.5), to: vec(1, 0.5), stops, ...keep};
    }

    let centre = vec(0.5, 0.5);
    let radius = vec(0.5, 0.5);
    let angle = 0;
    if (fill.kind === 'linear') {
        centre = vec((fill.from.x + fill.to.x) / 2, (fill.from.y + fill.to.y) / 2);
        const dx = (fill.to.x - fill.from.x) / 2;
        const dy = (fill.to.y - fill.from.y) / 2;
        const len = Math.max(Math.hypot(dx, dy), 0.02);
        radius = vec(len, len);
        angle = Math.atan2(dy, dx);
    } else if (isGradient(fill)) {
        centre = fill.centre;
        radius = fill.radius;
        angle = fill.angle ?? 0;
    }
    return {kind, centre, radius, angle, stops, ...keep} as Fill;
};

/** 色标整体反过来。力度是「到下一个色标那一段」的，反过来之后归到另一个色标上。 */
export const reverseStops = (stops: ColourStop[]): ColourStop[] => {
    const sorted = [...stops].sort((a, b) => a.at - b.at);
    const out: ColourStop[] = sorted
        .map(s => ({at: 1 - s.at, colour: s.colour}))
        .reverse();
    for (let i = 0; i < sorted.length - 1; i++) {
        const bias = sorted[i].bias;
        if (bias !== undefined) {
            out[sorted.length - 2 - i].bias = 1 - bias;
        }
    }
    return out;
};

/** 整条渐变转 90 度。 */
export const turnGradient = (fill: GradientFill): GradientFill => {
    if (fill.kind === 'linear') {
        const cx = (fill.from.x + fill.to.x) / 2;
        const cy = (fill.from.y + fill.to.y) / 2;
        const half = rotateVec(vec((fill.to.x - fill.from.x) / 2, (fill.to.y - fill.from.y) / 2),
            Math.PI / 2);
        return {...fill, from: vec(cx - half.x, cy - half.y), to: vec(cx + half.x, cy + half.y)};
    }
    return {...fill, angle: (fill.angle ?? 0) + (Math.PI / 2)};
};

/** 预览条上画的就是真正会画出来的颜色，力度摊开之后交给 CSS。 */
export const cssStops = (stops: ColourStop[]): string =>
    expandStops(stops)
        .map(s => `${s.colour} ${(s.at * 100).toFixed(2)}%`)
        .join(', ');

/* 色标条 ------------------------------------------------------------------- */

/** 往下拖多远算「拖出去扔掉」，屏幕像素。 */
const DROP_AWAY = 30;

export const StopsBar: React.FC<{
    stops: ColourStop[];
    selected: number;
    onSelect: (index: number) => void;
    /** 拖动过程中的实时改动，不记撤销。 */
    onLive: (stops: ColourStop[]) => void;
    /** 一次手势结束：落地并记一步撤销，before 是手势开始前的样子。 */
    onEnd: (stops: ColourStop[], before: ColourStop[]) => void;
    /** 离散的一次改动，自己记一步撤销。 */
    onChange: (stops: ColourStop[]) => void;
}> = ({stops, selected, onSelect, onLive, onEnd, onChange}) => {
    const bar = React.useRef<HTMLDivElement>(null);
    const drag = React.useRef<{index: number; before: ColourStop[]; moved: boolean} | null>(null);
    const [dropping, setDropping] = React.useState(false);

    const fractionAt = (clientX: number): number => {
        const box = bar.current?.getBoundingClientRect();
        if (!box || box.width <= 0) {
            return 0;
        }
        return Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    };

    return (
        <div className="p2-stops">
            <div
                className="p2-stops-bar"
                ref={bar}
                style={{backgroundImage: `linear-gradient(90deg, ${cssStops(stops)})`}}
                title={t('双击添加色标，拖动可移动，向下拖出可删除')}
                onDoubleClick={event => {
                    const at = fractionAt(event.clientX);
                    const next = [...stops, {at, colour: stopColourAt(expandStops(stops), at)}]
                        .sort((a, b) => a.at - b.at);
                    onChange(next);
                    onSelect(next.findIndex(s => s.at === at));
                }}
            />
            {stops.map((stop, i) => (
                <button
                    type="button"
                    key={i}
                    className={`p2-stop${i === selected ? ' is-on' : ''}${
                        dropping && drag.current?.index === i ? ' is-dropping' : ''}`}
                    style={{left: `${Math.min(1, Math.max(0, stop.at)) * 100}%`}}
                    title={`${Math.round(stop.at * 100)}%`}
                    onPointerDown={event => {
                        onSelect(i);
                        drag.current = {index: i, before: stops, moved: false};
                        (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
                    }}
                    onPointerMove={event => {
                        const d = drag.current;
                        if (!d) {
                            return;
                        }
                        d.moved = true;
                        const box = bar.current?.getBoundingClientRect();
                        const away = !!box && stops.length > 2 &&
                            event.clientY - box.bottom > DROP_AWAY;
                        setDropping(away);
                        if (away) {
                            return;
                        }
                        const at = fractionAt(event.clientX);
                        onLive(stops.map((s, j) => (j === d.index ? {...s, at} : s)));
                    }}
                    onPointerUp={event => {
                        const d = drag.current;
                        drag.current = null;
                        (event.currentTarget as Element).releasePointerCapture?.(event.pointerId);
                        if (!d || !d.moved) {
                            setDropping(false);
                            return;
                        }
                        if (dropping && stops.length > 2) {
                            setDropping(false);
                            onEnd(stops.filter((_, j) => j !== d.index), d.before);
                            onSelect(Math.max(0, d.index - 1));
                            return;
                        }
                        setDropping(false);
                        // 排序放在抬手时做：拖过头的一路上换序号，手上那颗会跳到别处。
                        const sorted = [...stops].sort((a, b) => a.at - b.at);
                        onEnd(sorted, d.before);
                        onSelect(sorted.indexOf(stops[d.index]));
                    }}
                >
                    <span className="p2-stop-chip" style={{background: stop.colour}} />
                </button>
            ))}
        </div>
    );
};

/* 一层填充 ----------------------------------------------------------------- */

export const pickImage = (): Promise<Fill | null> => new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = () => {
        const file = input.files?.[0];
        if (!file) {
            resolve(null);
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            const dataURI = String(reader.result);
            const image = new Image();
            image.onload = () => resolve({
                kind: 'image', image, mode: 'cover', source: {dataURI}
            });
            image.onerror = () => resolve(null);
            image.src = dataURI;
        };
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
    };
    input.click();
});

export const toGradient = (fill: Fill): Fill => asKind(fill, 'linear');

const KINDS: {kind: FillKind; title: string}[] = [
    {kind: 'solid', title: tm('纯色')},
    {kind: 'linear', title: tm('线性渐变')},
    {kind: 'radial', title: tm('径向渐变')},
    {kind: 'angular', title: tm('角度渐变')},
    {kind: 'diamond', title: tm('菱形渐变')},
    {kind: 'image', title: tm('图片填充')}
];

export const PaintRow: React.FC<{
    fill: Fill;
    onChange: (fill: Fill) => void;
    onRemove: () => void;
    /** 画布上的渐变控制器正盯着这一行。 */
    active?: boolean;
    onActivate?: () => void;
    /** 拖动中的实时预览，不记撤销。没给就退回 onChange。 */
    onLive?: (fill: Fill) => void;
    /** 一次拖动结束：落地，并把 before 记成撤销点。 */
    onEnd?: (fill: Fill, before: Fill) => void;
    /** 只给这几种可选（描边只有纯色、线性、径向）。没给就是全部。 */
    kinds?: FillKind[];
    /**
     * 多选时几个图形这一层的颜料不一样。
     *
     * 这时 fill 只是第一个图形的那份，不能照着画（那等于说大家都是它）：颜色留空，
     * 类型哪颗都不亮。选一个颜色或一种类型，就是全部换成它。
     */
    mixed?: boolean;
    /** 眼睛的状态另外给（描边的开关在描边上，不在颜料上）。没给就看 fill.on。 */
    shown?: boolean;
    onToggle?: () => void;
    /** 接在这一行底下的别的控件（描边的粗细、端点那几排）。 */
    children?: React.ReactNode;
}> = ({
    fill, onChange, onRemove, active, onActivate, onLive, onEnd, kinds, mixed, shown, onToggle, children
}) => {
    const on = shown ?? (fill.on !== false);
    const toggle = onToggle ?? (() => onChange({...fill, on: !on}));
    const [selected, setSelected] = React.useState(0);
    const live = onLive ?? onChange;
    const end = onEnd ?? ((next: Fill) => onChange(next));

    const kindRow = (
        <div className="p2-kinds" role="group" aria-label={t('填充类型')}>
            {KINDS.filter(item => !kinds || kinds.includes(item.kind)).map(item => (
                <button
                    type="button"
                    key={item.kind}
                    className={`p2-kind${!mixed && fill.kind === item.kind ? ' is-on' : ''}`}
                    title={t(item.title)}
                    aria-pressed={!mixed && fill.kind === item.kind}
                    onClick={() => {
                        if (item.kind === fill.kind) {
                            // 不一致时点第一个图形本来的那种，也要把别的都换过来。
                            if (mixed) {
                                onChange(fill);
                            }
                            return;
                        }
                        if (item.kind === 'image') {
                            pickImage().then(picked => {
                                if (picked) {
                                    onChange(asKind(fill, 'image', picked));
                                }
                            });
                            return;
                        }
                        onChange(asKind(fill, item.kind));
                        onActivate?.();
                    }}
                >{kindIcon(item.kind)}</button>
            ))}
        </div>
    );

    if (mixed) {
        return (
            <div className={`p2-row p2-row-tall${on ? '' : ' is-off'}`}>
                <div className="p2-row-line">
                    {kindRow}
                    <RowActions on={on} onToggle={toggle} onRemove={onRemove} />
                </div>
                <div className="p2-row-line p2-row-indent">
                    <ColourField
                        mixed
                        value="#000000"
                        onChange={colour => onChange({kind: 'solid', colour})}
                    />
                </div>
                {children}
            </div>
        );
    }

    if (fill.kind === 'solid') {
        const {hex, opacity} = splitColour(fill.colour);
        return (
            <div className={`p2-row p2-row-tall${on ? '' : ' is-off'}`}>
                <div className="p2-row-line">
                    {kindRow}
                    <RowActions
                        on={on}
                        onToggle={toggle}
                        onRemove={onRemove}
                    />
                </div>
                <div className="p2-row-line p2-row-indent">
                    <ColourField
                        value={fill.colour}
                        onChange={colour => onChange({...fill, colour})}
                        alpha={(fill.opacity ?? 1) * opacity}
                        onAlpha={a => onChange({...fill, colour: joinColour(hex, 1), opacity: a})}
                        onPick={(h, a) => onChange({...fill, colour: joinColour(h, 1), opacity: a})}
                    />
                </div>
                {children}
            </div>
        );
    }

    /*
     * 图片填充只能选怎么摆；换图片是重新选一张（点那颗图片图标）。
     */
    if (fill.kind === 'image') {
        return (
            <div className={`p2-row p2-row-tall${on ? '' : ' is-off'}`}>
                <div className="p2-row-line">
                    {kindRow}
                    <RowActions
                        on={on}
                        onToggle={toggle}
                        onRemove={onRemove}
                    />
                </div>
                <div className="p2-row-line p2-row-indent">
                    <Select
                        value={fill.mode ?? 'cover'}
                        options={[
                            {value: 'cover', label: t('铺满')},
                            {value: 'contain', label: t('放下')},
                            {value: 'stretch', label: t('拉伸')},
                            {value: 'tile', label: t('平铺')}
                        ]}
                        onChange={mode => onChange({
                            ...fill, mode: mode as 'cover' | 'contain' | 'stretch' | 'tile'
                        })}
                    />
                    <button
                        type="button"
                        className="p2-text-button"
                        onClick={() => pickImage().then(picked => {
                            if (picked) {
                                onChange({...picked, opacity: fill.opacity, on: fill.on});
                            }
                        })}
                    >{t('换一张')}</button>
                </div>
                {children}
            </div>
        );
    }

    const stops = fill.stops;
    const here = Math.min(selected, stops.length - 1);
    const stop = stops[here];
    const withStops = (next: ColourStop[]): Fill => ({...fill, stops: next});

    return (
        <div
            className={`p2-row p2-row-tall${on ? '' : ' is-off'}${active ? ' is-active' : ''}`}
            onPointerDownCapture={() => onActivate?.()}
        >
            <div className="p2-row-line">
                {kindRow}
                <RowActions
                    on={on}
                    onToggle={toggle}
                    onRemove={onRemove}
                />
            </div>

            <div className="p2-row-line p2-row-indent">
                <StopsBar
                    stops={stops}
                    selected={here}
                    onSelect={setSelected}
                    onLive={next => live(withStops(next))}
                    onEnd={(next, before) => end(withStops(next), withStops(before))}
                    onChange={next => onChange(withStops(next))}
                />
            </div>

            <div className="p2-row-line p2-row-indent">
                <ColourField
                    value={stop?.colour ?? '#ffffff'}
                    onChange={colour => onChange(withStops(
                        stops.map((s, j) => (j === here ? {...s, colour} : s))
                    ))}
                />
                <IconButton
                    title={t('反转')}
                    onClick={() => onChange(withStops(reverseStops(stops)))}
                >
                    <svg width="16" height="16" viewBox="0 0 12 12" aria-hidden="true">
                        <path
                            d="M2 4h6.2M6.4 2 8.6 4 6.4 6M10 8H3.8M5.6 6 3.4 8l2.2 2"
                            fill="none" stroke="currentColor" strokeWidth="1.2"
                            strokeLinecap="round" strokeLinejoin="round"
                        />
                    </svg>
                </IconButton>
                <IconButton
                    title={t('旋转 90°')}
                    onClick={() => onChange(turnGradient(fill))}
                >
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                        <path
                            d="M6 1.8v3.4M6 1.8 4.4 3.4M6 1.8l1.6 1.6"
                            fill="none" stroke="currentColor" strokeWidth="1.2"
                            strokeLinecap="round" strokeLinejoin="round"
                        />
                        <path
                            d="M2.4 9.6a4 4 0 0 1 7.2 0"
                            fill="none" stroke="currentColor" strokeWidth="1.2"
                            strokeLinecap="round"
                        />
                    </svg>
                </IconButton>
                <IconButton
                    title={t('删除此色标')}
                    disabled={stops.length <= 2}
                    onClick={() => {
                        onChange(withStops(stops.filter((_, j) => j !== here)));
                        setSelected(Math.max(0, here - 1));
                    }}
                >
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                        <path
                            d="M3 3l6 6M9 3l-6 6"
                            stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"
                        />
                    </svg>
                </IconButton>
            </div>

            <div className="p2-row-line p2-row-indent">
                <Scrub
                    label={t('位置')}
                    value={Math.round((stop?.at ?? 0) * 100)}
                    min={0}
                    max={100}
                    suffix="%"
                    onChange={n => onChange(withStops(
                        stops.map((s, j) => (j === here ? {...s, at: n / 100} : s))
                    ))}
                />
                <Scrub
                    label={t('力度', {_: '渐变'})}
                    value={Math.round((stop?.bias ?? 0.5) * 100)}
                    min={5}
                    max={95}
                    suffix="%"
                    title={t('此段 50% 混色的位置')}
                    onChange={n => onChange(withStops(
                        stops.map((s, j) => (j === here ? {...s, bias: n / 100} : s))
                    ))}
                />
            </div>

            <div className="p2-row-line p2-row-indent">
                <button
                    type="button"
                    className="p2-text-button"
                    onClick={() => {
                        /*
                         * 插在最大的那个空档正中间，颜色从渐变上取。
                         *
                         * 原来一律加在 at: 1 —— 末端本来就有一个色标时，新的正好叠在它
                         * 身上、颜色还一样，看着就是「点了没反应」（用户报过）。和条上
                         * 双击插入走同一套取色，加出来的那一下画面不变，是对的：色标是
                         * 用来接着调的，不该自己先把渐变改样。
                         */
                        const sorted = [...stops].sort((a, b) => a.at - b.at);
                        let at = 0.5;
                        let widest = -1;
                        for (let i = 0; i < sorted.length - 1; i++) {
                            const gap = sorted[i + 1].at - sorted[i].at;
                            if (gap > widest) {
                                widest = gap;
                                at = sorted[i].at + gap / 2;
                            }
                        }
                        // 一个色标都没有、或只有一个：补在另一头，不然没有空档可用。
                        if (sorted.length < 2) {
                            at = sorted.length === 1 && sorted[0].at < 0.5 ? 1 : 0;
                        }
                        const colour = sorted.length
                            ? stopColourAt(expandStops(stops), at)
                            : '#ffffff';
                        const next = [...stops, {at, colour}].sort((a, b) => a.at - b.at);
                        onChange(withStops(next));
                        setSelected(next.findIndex(s => s.at === at));
                    }}
                >{t('添加色标')}</button>
            </div>
            {children}
        </div>
    );
};
