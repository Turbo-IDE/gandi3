/*
 * sound2 共用的小件：按钮、按钮组、折叠区、滑块、旋钮、下拉、数字框。
 *
 * 全部模块都用这里的，**不要自己再写一个按钮**。十几个人各写各的按钮，出来
 * 的东西就是十几种圆角。样式在 css/tokens.css，这里只管行为。
 *
 * 一条产品上的规矩写在代码里：`hint` 不是 tooltip，是直接画在控件旁边的一句
 * 人话（设计文档 §2.3）。合成器和采样器的每个参数都该有一句 —— 这是这个东西
 * 和专业软件最大的区别。
 */

import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Icon, type IconName} from './icons';
import {t} from '@/i18n';

/* ======================================================================
 * 按钮
 * ==================================================================== */

export interface BtnProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    icon?: IconName;
    /** 按下去保持的状态：工具选中、静音开着。 */
    on?: boolean;
    variant?: 'default' | 'primary' | 'danger';
    size?: 'sm' | 'md' | 'lg';
    /** 只有图标、没有文字时给一个，无障碍和 tooltip 都靠它。 */
    title?: string;
}

export const Btn: React.FC<BtnProps> = ({
    icon, on, variant = 'default', size = 'md', className, children, ...rest
}) => {
    const classes = ['s2-btn'];
    if (on) {
        classes.push('is-on');
    }
    if (variant === 'primary') {
        classes.push('is-primary');
    }
    if (variant === 'danger') {
        classes.push('is-danger');
    }
    if (size !== 'md') {
        classes.push(`is-${size}`);
    }
    if (icon && children === undefined) {
        classes.push('is-icon');
    }
    if (className) {
        classes.push(className);
    }
    return (
        <button type="button" className={classes.join(' ')} {...rest}>
            {icon ? <Icon name={icon} size={size === 'sm' ? 14 : 16} /> : null}
            {children}
        </button>
    );
};

/** 一排连在一起的按钮。里面放 Btn，选中的那个给 on。 */
export const Group: React.FC<{children: React.ReactNode; className?: string}> =
    ({children, className}) => (
        <div className={className ? `s2-group ${className}` : 's2-group'}>{children}</div>
    );

/* ======================================================================
 * 折叠区
 * ==================================================================== */

export interface SecProps {
    title: string;
    /** 展开吗。不给 `onOpenChange` 时它只是初值（非受控）。 */
    open?: boolean;
    /**
     * 给了就是**受控模式** —— 外面自己存开合状态。
     *
     * 折叠区的开合要能被记住（右栏收起再打开还是原样，见 UI-SPEC §4），
     * 非受控的话外面看不见它翻开没有，只能各家自己再写一个一模一样的组件。
     */
    onOpenChange?: (open: boolean) => void;
    right?: React.ReactNode;
    children: React.ReactNode;
}

export const Sec: React.FC<SecProps> = ({title, open = false, onOpenChange, right, children}) => {
    const [inner, setInner] = useState(open);
    const controlled = onOpenChange !== undefined;
    const shown = controlled ? open : inner;
    const setShown = (next: boolean): void => {
        if (controlled) {
            onOpenChange(next);
        } else {
            setInner(next);
        }
    };
    return (
        <div className="s2-sec">
            <button
                type="button"
                className={shown ? 's2-section is-open' : 's2-section'}
                onClick={() => setShown(!shown)}
            >
                <Icon name="chevron" size={12} className="s2-caret" />
                <span>{title}</span>
                {right ? <span className="s2-sec-right">{right}</span> : null}
            </button>
            {shown ? <div className="s2-section-body">{children}</div> : null}
        </div>
    );
};

/* ======================================================================
 * 一行控件
 * ==================================================================== */

export const Row: React.FC<{
    label?: string;
    value?: React.ReactNode;
    children: React.ReactNode;
}> = ({label, value, children}) => (
    <div className="s2-row">
        {label === undefined ? null : <span className="s2-label">{label}</span>}
        {children}
        {value === undefined ? null : <span className="s2-value">{value}</span>}
    </div>
);

/** 控件下面那句人话。 */
export const Hint: React.FC<{children: React.ReactNode}> = ({children}) => (
    <div className="s2-hint">{children}</div>
);

/* ======================================================================
 * 开关
 * ==================================================================== */

/**
 * 开 / 关。
 *
 * 用真的 `<input type="checkbox">` 而不是 `<div onClick>` 铺一个：键盘的空格、
 * 读屏软件念出来的"复选框，已勾选"、表单语义，全是白送的。视觉上那个滑块是
 * `::before` / `::after` 画的，input 本身透明地盖在整行上。
 *
 * 和 `Btn on` 的分工：`Btn on` 是**当场生效的动作**（静音、独奏、选中某个工具），
 * `Toggle` 是**一个设置项**。两者形状不同不是随意的 —— 用户据此知道哪个是
 * "现在按一下"，哪个是"以后一直这样"。
 */
export const Toggle: React.FC<{
    on: boolean;
    onChange: (on: boolean) => void;
    label: string;
    disabled?: boolean;
}> = ({on, onChange, label, disabled}) => (
    <label className={`s2-toggle${disabled ? ' is-disabled' : ''}`}>
        <input
            type="checkbox"
            checked={on}
            disabled={disabled}
            onChange={e => onChange(e.currentTarget.checked)}
        />
        <span className="s2-toggle-track" aria-hidden="true" />
        <span className="s2-toggle-label">{label}</span>
    </label>
);

/* ======================================================================
 * 滑块
 * ==================================================================== */

export interface SliderProps {
    value: number;
    min: number;
    max: number;
    step?: number;
    /** 按对数取值。频率类的必须开，不然低频区全挤在左边一点点。 */
    log?: boolean;
    onChange: (value: number) => void;
    /** 双击回到这个值。 */
    reset?: number;
    disabled?: boolean;
    /**
     * 竖着放。混音台的推子要的。
     *
     * 靠 CSS 的 `writing-mode: vertical-lr` + `direction: rtl` 转向，不用早年那个
     * `-webkit-appearance: slider-vertical` —— 后者已经废弃，Chrome 也不再认。
     * 转向之后**值的方向也跟着反**（下小上大），正是推子该有的样子。
     */
    vertical?: boolean;
    'aria-label'?: string;
}

/**
 * 一根滑块。
 *
 * 对数模式下滑块内部走 0~1000 的线性刻度，对外仍然是真实值 —— 不然
 * `<input type=range>` 的 step 在对数轴上没有意义。
 */
export const Slider: React.FC<SliderProps> = ({
    value, min, max, step = 0.001, log, onChange, reset, disabled, vertical, ...rest
}) => {
    const toSlider = (v: number): number => {
        if (!log) {
            return v;
        }
        const lo = Math.log(Math.max(1e-6, min));
        const hi = Math.log(Math.max(1e-6, max));
        return ((Math.log(Math.max(1e-6, v)) - lo) / (hi - lo)) * 1000;
    };
    const fromSlider = (s: number): number => {
        if (!log) {
            return s;
        }
        const lo = Math.log(Math.max(1e-6, min));
        const hi = Math.log(Math.max(1e-6, max));
        return Math.exp(lo + ((s / 1000) * (hi - lo)));
    };
    return (
        <input
            type="range"
            className={vertical ? 's2-slider is-vertical' : 's2-slider'}
            disabled={disabled}
            min={log ? 0 : min}
            max={log ? 1000 : max}
            step={log ? 1 : step}
            value={toSlider(value)}
            onChange={e => onChange(fromSlider(Number(e.target.value)))}
            onDoubleClick={() => {
                if (reset !== undefined) {
                    onChange(reset);
                }
            }}
            {...rest}
        />
    );
};

/* ======================================================================
 * 旋钮
 * ==================================================================== */

export interface KnobProps {
    value: number;
    min: number;
    max: number;
    log?: boolean;
    onChange: (value: number) => void;
    label?: string;
    /** 显示成什么字，比如 '2.4 kHz'。不给就显示两位小数。 */
    format?: (value: number) => string;
    /** 双击回到这个值。 */
    reset?: number;
    size?: number;
    disabled?: boolean;
}

/**
 * 一个旋钮。
 *
 * 上下拖动改值（不是转圈 —— 转圈在鼠标上很难用，所有正经软件都是上下拖），
 * 按住 Shift 是微调，双击回默认值。整个拖动过程锁指针，所以拖到屏幕边缘也
 * 不会停。
 */
export const Knob: React.FC<KnobProps> = ({
    value, min, max, log, onChange, label, format, reset, size = 44, disabled
}) => {
    const ref = useRef<HTMLDivElement>(null);
    const drag = useRef<{y: number; start: number} | null>(null);

    const norm = useCallback((v: number): number => {
        if (log) {
            const lo = Math.log(Math.max(1e-6, min));
            const hi = Math.log(Math.max(1e-6, max));
            return (Math.log(Math.max(1e-6, v)) - lo) / (hi - lo);
        }
        return (v - min) / (max - min);
    }, [log, min, max]);

    const denorm = useCallback((t: number): number => {
        const c = Math.min(1, Math.max(0, t));
        if (log) {
            const lo = Math.log(Math.max(1e-6, min));
            const hi = Math.log(Math.max(1e-6, max));
            return Math.exp(lo + (c * (hi - lo)));
        }
        return min + (c * (max - min));
    }, [log, min, max]);

    const onDown = (e: React.PointerEvent): void => {
        if (disabled) {
            return;
        }
        (e.target as Element).setPointerCapture(e.pointerId);
        drag.current = {y: e.clientY, start: norm(value)};
    };

    const onMove = (e: React.PointerEvent): void => {
        const d = drag.current;
        if (!d) {
            return;
        }
        // 一屏 180 像素走满量程，Shift 之后走 1/6 —— 微调的手感。
        const span = e.shiftKey ? 1080 : 180;
        onChange(denorm(d.start + ((d.y - e.clientY) / span)));
    };

    const onUp = (e: React.PointerEvent): void => {
        drag.current = null;
        if ((e.target as Element).hasPointerCapture?.(e.pointerId)) {
            (e.target as Element).releasePointerCapture(e.pointerId);
        }
    };

    // 弧线：从七点钟到五点钟，270 度。
    const t = Math.min(1, Math.max(0, norm(value)));
    const a0 = Math.PI * 0.75;
    const a1 = a0 + (Math.PI * 1.5);
    const at = a0 + (Math.PI * 1.5 * t);
    const r = (size / 2) - 5;
    const c = size / 2;
    const arc = (from: number, to: number): string => {
        const x0 = c + (r * Math.cos(from));
        const y0 = c + (r * Math.sin(from));
        const x1 = c + (r * Math.cos(to));
        const y1 = c + (r * Math.sin(to));
        return `M ${x0} ${y0} A ${r} ${r} 0 ${to - from > Math.PI ? 1 : 0} 1 ${x1} ${y1}`;
    };

    return (
        <div
            ref={ref}
            className={disabled ? 's2-knob is-disabled' : 's2-knob'}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onDoubleClick={() => {
                if (reset !== undefined) {
                    onChange(reset);
                }
            }}
        >
            <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
                <path className="s2-knob-track" d={arc(a0, a1)} />
                {t > 0.001 ? <path className="s2-knob-fill" d={arc(a0, at)} /> : null}
                <line
                    className="s2-knob-pin"
                    x1={c + (r * 0.35 * Math.cos(at))}
                    y1={c + (r * 0.35 * Math.sin(at))}
                    x2={c + (r * 0.82 * Math.cos(at))}
                    y2={c + (r * 0.82 * Math.sin(at))}
                />
            </svg>
            {label ? <div className="s2-knob-label">{label}</div> : null}
            <div className="s2-knob-value">{format ? format(value) : value.toFixed(2)}</div>
        </div>
    );
};

/* ======================================================================
 * 下拉、数字框
 * ==================================================================== */

export interface SelectProps<T extends string | number> {
    value: T;
    /**
     * 给了 `group` 的项会被收进 `<optgroup>`，按**第一次出现的顺序**分组。
     * 不用先排序：同一组的项散落在数组各处也会归到一起。
     */
    options: {value: T; label: string; group?: string}[];
    onChange: (value: T) => void;
    disabled?: boolean;
    className?: string;
    'aria-label'?: string;
}

export function Select<T extends string | number>({
    value, options, onChange, disabled, className, ...rest
}: SelectProps<T>): React.ReactElement {
    const numeric = typeof value === 'number';
    /* 无分组的走老路子，免得给只有几项的下拉平白套一层。 */
    const grouped = options.some(o => o.group !== undefined);
    const groups: {name: string | undefined; items: typeof options}[] = [];
    if (grouped) {
        for (const o of options) {
            const last = groups[groups.length - 1];
            const hit = last && last.name === o.group
                ? last
                : groups.find(g => g.name === o.group);
            if (hit) {
                hit.items.push(o);
            } else {
                groups.push({name: o.group, items: [o]});
            }
        }
    }
    const item = (o: {value: T; label: string}): React.ReactElement => (
        <option key={String(o.value)} value={String(o.value)}>{t(o.label)}</option>
    );
    return (
        <select
            className={className ? `s2-select ${className}` : 's2-select'}
            disabled={disabled}
            value={String(value)}
            onChange={e => onChange((numeric ? Number(e.target.value) : e.target.value) as T)}
            {...rest}
        >
            {grouped
                ? groups.map(g => (g.name === undefined
                    /* 没写 group 的项直接铺在最外层，不套 optgroup。 */
                    ? <React.Fragment key="__ungrouped">{g.items.map(item)}</React.Fragment>
                    : <optgroup key={g.name} label={t(g.name)}>{g.items.map(item)}</optgroup>))
                : options.map(item)}
        </select>
    );
}

export interface NumInputProps {
    value: number;
    onChange: (value: number) => void;
    min?: number;
    max?: number;
    step?: number;
    width?: number;
    disabled?: boolean;
    'aria-label'?: string;
}

/**
 * 一个数字框。
 *
 * 打字的时候不往外报 —— 输到一半的 `1` 不该被当成 BPM 1 立刻生效。回车或者
 * 失焦才提交，Esc 放弃。
 */
export const NumInput: React.FC<NumInputProps> = ({
    value, onChange, min, max, step, width = 64, disabled, ...rest
}) => {
    const [text, setText] = useState(String(value));
    const editing = useRef(false);

    useEffect(() => {
        if (!editing.current) {
            setText(String(value));
        }
    }, [value]);

    const commit = (): void => {
        editing.current = false;
        const n = Number(text);
        if (!Number.isFinite(n)) {
            setText(String(value));
            return;
        }
        let clamped = n;
        if (min !== undefined) {
            clamped = Math.max(min, clamped);
        }
        if (max !== undefined) {
            clamped = Math.min(max, clamped);
        }
        setText(String(clamped));
        if (clamped !== value) {
            onChange(clamped);
        }
    };

    return (
        <input
            className="s2-input"
            style={{width}}
            type="number"
            disabled={disabled}
            min={min}
            max={max}
            step={step}
            value={text}
            onChange={e => {
                editing.current = true;
                setText(e.target.value);
            }}
            onBlur={commit}
            onKeyDown={e => {
                if (e.key === 'Enter') {
                    commit();
                    (e.target as HTMLInputElement).blur();
                } else if (e.key === 'Escape') {
                    editing.current = false;
                    setText(String(value));
                    (e.target as HTMLInputElement).blur();
                }
                // 卷帘和波形都吃键盘，别让方向键穿透过去动了音符。
                e.stopPropagation();
            }}
            {...rest}
        />
    );
};

/* ======================================================================
 * 杂项
 * ==================================================================== */

/** 走带条上的大号数字。 */
export const Readout: React.FC<{children: React.ReactNode; dim?: React.ReactNode}> =
    ({children, dim}) => (
        <span className="s2-readout">
            {children}
            {dim === undefined ? null : <span className="s2-readout-dim">{dim}</span>}
        </span>
    );

/**
 * 什么都没有的时候。
 *
 * 每个可见区域都必须有（UI-SPEC 铁律 2）—— 第一版最刺眼的就是一整块什么都
 * 没有的黑。图标上限 32px，整体放在上三分之一而不是大片空白的正中，那两条
 * 都在 tokens.css 的 `.s2-empty` 里。
 */
export const Empty: React.FC<{
    icon?: IconName;
    /** 上限 32（UI-SPEC §7）。 */
    iconSize?: number;
    /** 底下那个主按钮，给用户一个明确的下一步。 */
    action?: React.ReactNode;
    children: React.ReactNode;
}> = ({icon, iconSize = 28, action, children}) => (
    <div className="s2-empty">
        {icon ? <Icon name={icon} size={Math.min(32, iconSize)} className="s2-empty-icon" /> : null}
        <div className="s2-empty-text">{children}</div>
        {action}
    </div>
);

/** 竖着的一道分隔线，工具栏里分组用。 */
export const Sep: React.FC = () => <span className="s2-sep" />;

/**
 * 横向滚动条。
 *
 * 编曲台、卷帘、波形编辑器的横轴都是"一段视窗看一条很长的东西"，原先只能靠滚轮
 * （`Shift` 平移、`Ctrl` 缩放）推，屏幕上没有任何东西告诉人"现在看的是全曲的哪一
 * 段、后面还有多少"。这条就是把那件事画出来，并且能直接拖。
 *
 * 单位不管：拍也好、采样帧也好，四个数是同一个尺子上的刻度就行。
 */
export interface HScrollProps {
    /** 视窗的左边。 */
    from: number;
    /** 视窗的右边。 */
    to: number;
    /** 能滚到的最左。 */
    min: number;
    /** 能滚到的最右。 */
    max: number;
    /** 拖到新位置：给的是新的左边，视窗宽度不变。 */
    onPan: (from: number) => void;
    className?: string;
}

/** 滑块再短也有这么宽，不然拉不住。 */
const THUMB_MIN_PX = 28;

export const HScroll: React.FC<HScrollProps> = ({from, to, min, max, onPan, className}) => {
    const track = useRef<HTMLDivElement>(null);
    /*
     * 手势期间把尺子冻住。
     *
     * "能滚多远"有时候是被"已经滚到哪"撑出来的（空曲子的编曲台就是），那样一边拖
     * 一边算，滑块会自己变宽变窄，拖到头还会整条消失 —— 手指还按着呢。按下去那一刻
     * 定死，抬手再恢复。
     */
    const [held, setHeld] = useState<{min: number; max: number} | null>(null);
    const lo = held ? held.min : min;
    const hi = held ? held.max : max;
    const total = hi - lo;
    const width = to - from;
    /* 全看得见就不占地方。 */
    if (!(total > 0) || !(width > 0) || width >= total) {
        return null;
    }
    const frac = Math.min(1, width / total);
    /* 滑块走到哪儿了，0 是最左、1 是最右。 */
    const at = Math.min(1, Math.max(0, (from - lo) / (total - width)));

    const grab = (e: React.PointerEvent): void => {
        const el = track.current;
        if (!el) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        setHeld({min, max});
        const box = el.getBoundingClientRect();
        const thumb = Math.max(THUMB_MIN_PX, frac * box.width);
        const run = Math.max(1, box.width - thumb);
        /* 抓住的那一点在滑块里的位置，拖的时候保持不变。 */
        const held = (e.clientX - box.left) - (at * run);
        /* 按在空白处：直接跳过去，滑块中心对准指针。 */
        const off = held < 0 || held > thumb ? thumb / 2 : held;
        const to0 = (x: number): void => {
            const k = Math.min(1, Math.max(0, (x - box.left - off) / run));
            onPan(lo + (k * (total - width)));
        };
        to0(e.clientX);
        const move = (ev: PointerEvent): void => to0(ev.clientX);
        const up = (): void => {
            setHeld(null);
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    return (
        <div
            ref={track}
            className={`s2-hscroll${className ? ` ${className}` : ''}`}
            onPointerDown={grab}
        >
            <div
                className="s2-hscroll-thumb"
                /*
                 * `left` 配 `translateX` 的负同比例：滑块多宽都不用管，0 贴左边、
                 * 1 贴右边，中间按比例走 —— 不然要先量出滑块的像素宽才算得出位置。
                 */
                style={{
                    width: `max(${THUMB_MIN_PX}px, ${(frac * 100).toFixed(3)}%)`,
                    left: `${(at * 100).toFixed(3)}%`,
                    transform: `translateX(-${(at * 100).toFixed(3)}%)`
                }}
            />
        </div>
    );
};

/**
 * 挂在整块编辑区根上的 `onContextMenu`：没有自己菜单的边角（琴键列、路径条、曲线槽的
 * 表头）不弹浏览器菜单。
 *
 * 有自己菜单的地方先处理过了，冒到这儿再 `preventDefault` 一次没有副作用。输入框
 * 留着浏览器那份 —— 改名时右键粘贴文字靠的就是它。
 */
export const noBrowserMenu = (e: React.MouseEvent): void => {
    if (!(e.target as Element).closest?.('input, textarea, [contenteditable="true"]')) {
        e.preventDefault();
    }
};
