import React, {useRef, useState} from 'react';
import {LuChevronRight, LuEllipsis, LuEye, LuEyeOff, LuPlus} from 'react-icons/lu';
import {NumberField, Segmented, Select} from '@/paint2/ui/bits';
import {AnchorPop, popRect, type PopRect} from '@/ui/AnchorPop';
import {CurveBar, CurveButton, CurvePop, type CurveShape} from '@/ui/curve/CurveButton';
import type {CurvePoint} from '@/ui/curve/CurveEditor';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {useEditor} from './ctx';
import {fmt, getPath} from './model';
import {TimeButton, besideOf, sourceItems, useSourceCell, type CellKind} from './sources';
import {t} from '@/i18n';

/**
 * 右卡片里的行。标记和类名是造型画板属性卡那一套（.p2-group / .p2-field / .p2-number / .p2-seg），
 * 这里只是把「读层上的哪个字段、改了写回去」包进去，外加粒子编辑器自己的几种行：
 *
 *   Section   一节：标题一行小字，点一下折起；开合记在这台机器上
 *   Row       一行：左名字右控件；右键（或行尾悬停才出现的「⋯」）是这一行各个数的来源菜单
 *   Num       一个数          Range   最小 – 最大，常驻两格
 *   Seg       一排互斥的小钮   Toggle  关 | 开
 *   LifeCurve 行尾的小曲线钮：这个数在粒子一生里怎么变
 *   More      节里最后一行「更多」：收着时后面写改过什么 / 里面有什么
 *   Item      一列里的一项：一行摘要 + 眼睛，点开在原地展开
 */

/* ---- 节 ------------------------------------------------------------------------ */

const OPEN_KEY = 'particles.editor.groups';

const readOpen = (): Record<string, boolean> => {
    try {
        return JSON.parse(localStorage.getItem(OPEN_KEY) || '{}') as Record<string, boolean>;
    } catch {
        return {};
    }
};

let groupOpen = readOpen();

export const Section: React.FC<{
    id: string;
    title: string;
    /** 没被动过时开着还是收着。 */
    open?: boolean;
    /** 标题右边的东西（「＋」）。 */
    right?: React.ReactNode;
    /** 收着时标题右边的一句（里面有什么）。 */
    closedNote?: React.ReactNode;
    children?: React.ReactNode;
}> = ({id, title, open: initial = true, right, closedNote, children}) => {
    const [, bump] = useState(0);
    const open = groupOpen[id] ?? initial;
    const toggle = (): void => {
        groupOpen = {...groupOpen, [id]: !open};
        try {
            localStorage.setItem(OPEN_KEY, JSON.stringify(groupOpen));
        } catch {
            // 只是个偏好
        }
        bump(n => n + 1);
    };
    return (
        <div className={`p2-group ped-group${open ? '' : ' is-collapsed'}${open && !children ? ' is-empty' : ''}`} data-group={id}>
            <div className="p2-group-head">
                <button type="button" className={`p2-group-toggle${open ? ' is-open' : ''}`} aria-expanded={open} onClick={toggle}>
                    <span className="p2-caret">
                        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                            <path d="M3.5 2l3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                    </span>
                    <span className="p2-group-title">{title}</span>
                </button>
                <span className="p2-group-right">{!open && closedNote ? <span className="ped-origin">{closedNote}</span> : null}{right}</span>
            </div>
            {open && children ? <div className="p2-group-body">{children}</div> : null}
        </div>
    );
};

/** 让一节开着（加了子粒子之后那一节要自己展开）。 */
export const openSection = (id: string): void => {
    groupOpen = {...groupOpen, [id]: true};
};

/* ---- 行 ------------------------------------------------------------------------ */

export interface RowSource {
    path: string;
    /** 这个数叫什么（做成参数时用它当名字；一行有两个数时也是子菜单的名字）。 */
    label: string;
    kind?: CellKind;
}

export const Row: React.FC<{
    label: React.ReactNode;
    title?: string;
    /** 这一行里能换来源的数。给了才有右键菜单和行尾的「⋯」。 */
    sources?: RowSource[];
    className?: string;
    children: React.ReactNode;
}> = ({label, title, sources, className, children}) => {
    const ed = useEditor();
    const itemsFor = (path?: string | null): ContextMenuItem[] => {
        const list = sources ?? [];
        const one = list.find(s => s.path === path) ?? (list.length === 1 ? list[0] : null);
        if (one) {
            return sourceItems(ed, one.path, one.label, one.kind ?? 'number');
        }
        return list.map(s => ({label: s.label, children: sourceItems(ed, s.path, s.label, s.kind ?? 'number')}));
    };
    const has = Boolean(sources?.length) && !ed.readOnly;
    return (
        <div
            className={`p2-field ped-row${className ? ` ${className}` : ''}`}
            title={title}
            data-row={typeof label === 'string' ? label : undefined}
            onContextMenu={has ? ev => {
                ev.preventDefault();
                ev.stopPropagation();
                const path = (ev.target as Element).closest('[data-path]')?.getAttribute('data-path');
                ed.menu({x: ev.clientX, y: ev.clientY}, itemsFor(path));
            } : undefined}
        >
            <span className="p2-field-label">{label}</span>
            {children}
            {has ? (
                <button type="button" className="ped-row-more" tabIndex={-1} aria-label={t('数值来源')} title={t('提升为参数、使用表达式等（也可右键）')}
                    onClick={ev => {
                        const r = ev.currentTarget.getBoundingClientRect();
                        ed.menu({x: r.right - 4, y: r.bottom + 2}, itemsFor(null));
                    }}><LuEllipsis size={12} /></button>
            ) : null}
        </div>
    );
};

/** 没有名字的一行：接在上一行下面（碰撞开着时多出来的那一行）。 */
export const SubRow: React.FC<{children: React.ReactNode; sources?: RowSource[]}> = ({children, sources}) => <Row label="" sources={sources} className="is-sub">{children}</Row>;

/* ---- 数 ------------------------------------------------------------------------ */

export interface NumProps {
    path: string;
    /** 框里左边的小字。 */
    label?: string;
    suffix?: string;
    min?: number;
    max?: number;
    step?: number;
    int?: boolean;
    track?: boolean;
    /** 写回去之前换算（界面上是百分比、数据里是 0–1）。 */
    scale?: number;
    /** 这一格占多宽（不给就平分）。 */
    width?: number;
    title?: string;
}

const stepOf = (step?: number): {step: number; scale: number} => ({step: step ?? 1, scale: step && step < 1 ? step : 1});

export const Num: React.FC<NumProps> = ({path, label, suffix, min, max, step, int, track, scale = 1, width, title}) => {
    const ed = useEditor();
    const cell = useSourceCell(path, 'number');
    const raw = Number(getPath(ed.layer, path) ?? 0);
    const s = stepOf(step);
    return (
        <span className="ped-cell" data-path={path} style={width ? {flex: `0 0 ${width}px`} : undefined}>
            {cell.node ?? (
                <NumberField value={raw * scale} label={label} suffix={suffix} min={min} max={max} step={s.step} scale={s.scale} track={track} title={title}
                    disabled={ed.readOnly} onChange={v => ed.set(path, (int ? Math.round(v) : v) / scale)} />
            )}
            {cell.time ? <TimeButton path={path} mod={cell.time} range={false} suffix={suffix} /> : null}
        </span>
    );
};

/** 最小 – 最大。两头相等就是固定值；填得比另一头还过，另一头跟着挪。 */
export const Range: React.FC<{path: string; suffix?: string; min?: number; max?: number; step?: number}> = ({path, suffix, min, max, step}) => {
    const ed = useEditor();
    const cell = useSourceCell(path, 'range');
    const [a, b] = (getPath(ed.layer, path) as [number, number] | undefined) ?? [0, 0];
    const s = stepOf(step);
    return (
        <span className="ped-cell is-range" data-path={path}>
            {cell.node ?? (
                <>
                    <NumberField value={a} min={min} max={max} step={s.step} scale={s.scale} disabled={ed.readOnly} onChange={v => ed.set(path, [v, Math.max(v, b)])} />
                    <span className="ped-dash">–</span>
                    <NumberField value={b} min={min} max={max} step={s.step} scale={s.scale} suffix={suffix} disabled={ed.readOnly} onChange={v => ed.set(path, [Math.min(a, v), v])} />
                </>
            )}
            {cell.time ? <TimeButton path={path} mod={cell.time} range suffix={suffix} /> : null}
        </span>
    );
};

/* ---- 选 ------------------------------------------------------------------------ */

export const Seg = <T extends string>({path, options, onPick}: {
    path: string;
    options: {value: T; label: string; title?: string}[];
    /** 不是直接写这个字段的（一个选择改几个字段）。 */
    onPick?: (value: T) => void;
}): React.ReactElement => {
    const ed = useEditor();
    return <Segmented value={String(getPath(ed.layer, path)) as T} options={options} disabled={ed.readOnly} onChange={v => (onPick ? onPick(v) : ed.set(path, v))} />;
};

export const Toggle: React.FC<{path: string; invert?: boolean; onPick?: (on: boolean) => void}> = ({path, invert, onPick}) => {
    const ed = useEditor();
    const on = Boolean(getPath(ed.layer, path)) !== Boolean(invert);
    return (
        <Segmented value={on ? 'on' : 'off'} disabled={ed.readOnly} options={[{value: 'off', label: t('关')}, {value: 'on', label: t('开')}]}
            onChange={v => (onPick ? onPick(v === 'on') : ed.set(path, (v === 'on') !== Boolean(invert)))} />
    );
};

export const Sel = <T extends string>({path, options}: {path: string; options: {value: T; label: string}[]}): React.ReactElement => {
    const ed = useEditor();
    return <Select value={String(getPath(ed.layer, path) ?? '') as T} options={options} disabled={ed.readOnly} onChange={v => ed.set(path, v)} />;
};

/** 不绑字段的数字框（一列里一项的字段、参数的默认值）：值和改法由调用方给。 */
export const N: React.FC<{
    value: number;
    onChange: (v: number) => void;
    label?: string;
    suffix?: string;
    min?: number;
    max?: number;
    step?: number;
    int?: boolean;
    track?: boolean;
    width?: number;
    title?: string;
}> = ({value, onChange, label, suffix, min, max, step, int, track, width, title}) => {
    const ed = useEditor();
    const s = stepOf(step);
    return (
        <span className="ped-cell" style={width ? {flex: `0 0 ${width}px`} : undefined}>
            <NumberField value={value} label={label} suffix={suffix} min={min} max={max} step={s.step} scale={s.scale} track={track} title={title}
                disabled={ed.readOnly} onChange={v => onChange(int ? Math.round(v) : v)} />
        </span>
    );
};

/** 不绑字段的开关 / 一排小钮。 */
export const Pick = <T extends string>({value, options, onChange}: {value: T; options: {value: T; label: string; title?: string}[]; onChange: (v: T) => void}): React.ReactElement => {
    const ed = useEditor();
    return <Segmented value={value} options={options} disabled={ed.readOnly} onChange={onChange} />;
};

export const OnOff: React.FC<{value: boolean; onChange: (on: boolean) => void}> = ({value, onChange}) => (
    <Pick value={value ? 'on' : 'off'} options={[{value: 'off', label: t('关')}, {value: 'on', label: t('开')}]} onChange={v => onChange(v === 'on')} />
);

/** 一行文字（回车或离开才算数）。 */
export const Text: React.FC<{value: string; onCommit: (v: string) => void; placeholder?: string; mono?: boolean}> = ({value, onCommit, placeholder, mono}) => {
    const ed = useEditor();
    const [draft, setDraft] = useState<string | null>(null);
    return (
        <div className={`p2-number ped-text${mono ? ' is-mono' : ''}`}>
            <input type="text" value={draft ?? value} placeholder={placeholder} disabled={ed.readOnly} spellCheck={false}
                onChange={ev => setDraft(ev.target.value)}
                onBlur={() => {
                    if (draft !== null && draft !== value) {
                        onCommit(draft.trim());
                    }
                    setDraft(null);
                }}
                onKeyDown={ev => {
                    ev.stopPropagation();
                    if (ev.key === 'Enter') {
                        (ev.target as HTMLInputElement).blur();
                    } else if (ev.key === 'Escape') {
                        setDraft(null);
                        requestAnimationFrame(() => (ev.target as HTMLInputElement).blur());
                    }
                }} />
        </div>
    );
};

/** 带小图的下拉（形状、子粒子生成哪一层）：长相是 .p2-select，选项里能放图。 */
export const IconSelect = <T extends string>({value, options, onChange, className}: {
    value: T;
    options: {value: T; label: string; icon?: React.ReactNode; border?: boolean}[];
    onChange: (v: T) => void;
    className?: string;
}): React.ReactElement => {
    const ed = useEditor();
    const [at, setAt] = useState<PopRect | null>(null);
    const btn = useRef<HTMLButtonElement>(null);
    const current = options.find(o => o.value === value);
    return (
        <>
            <button ref={btn} type="button" className={`p2-select ped-icon-select${at ? ' is-open' : ''}${className ? ` ${className}` : ''}`} disabled={ed.readOnly}
                aria-haspopup="listbox" aria-expanded={Boolean(at)} onClick={ev => setAt(at ? null : popRect(ev.currentTarget))}>
                {current?.icon ?? null}
                <span className="p2-select-value">{current?.label ?? ''}</span>
                <LuChevronRight className="p2-select-chev ped-chev-down" size={14} />
            </button>
            {at ? (
                <AnchorPop anchor={at} opener={btn.current} label={current?.label ?? ''} className="ped-select-pop" onClose={() => setAt(null)}>
                    {options.map(o => (
                        <button type="button" key={o.value} role="option" aria-selected={o.value === value}
                            className={`p2-select-opt ped-select-opt${o.value === value ? ' is-on' : ''}${o.border ? ' has-border' : ''}`}
                            style={{minWidth: Math.max(120, at.right - at.left - 12)}}
                            onClick={() => {
                                setAt(null);
                                onChange(o.value);
                            }}>{o.icon ?? null}<span>{o.label}</span></button>
                    ))}
                </AnchorPop>
            ) : null}
        </>
    );
};

/* ---- 随寿命变 -------------------------------------------------------------------- */

export interface LifeCurveDef {
    path: string;
    title: string;
    min: number;
    max: number;
    viewMin: number;
    viewMax: number;
    unit: string;
    yLabel: string;
    shapes: CurveShape[];
}

const useCurvePop = (): [{anchor: PopRect; beside: PopRect | null} | null, (el: Element | null) => void] => {
    const [at, setAt] = useState<{anchor: PopRect; beside: PopRect | null} | null>(null);
    return [at, el => setAt(el ? {anchor: popRect(el), beside: besideOf(el)} : null)];
};

/** 行尾的小曲线钮（bar = 整格都是曲线）。 */
export const LifeCurve: React.FC<{def: LifeCurveDef; bar?: boolean}> = ({def, bar}) => {
    const ed = useEditor();
    const [at, open] = useCurvePop();
    const btn = useRef<HTMLButtonElement>(null);
    const points = (getPath(ed.layer, def.path) as CurvePoint[] | undefined) ?? [[0, 1], [1, 1]];
    const click = (ev: React.MouseEvent<HTMLButtonElement>): void => open(at ? null : ev.currentTarget);
    return (
        <>
            {bar ?
                <CurveBar ref={btn} points={points} min={def.viewMin} max={def.viewMax} title={def.title} open={Boolean(at)} disabled={ed.readOnly} onClick={click} /> :
                <CurveButton ref={btn} points={points} title={def.title} open={Boolean(at)} disabled={ed.readOnly} onClick={click} />}
            {at ? (
                <CurvePop anchor={at.anchor} beside={at.beside} opener={btn.current} label={def.title} points={points}
                    onLive={p => ed.set(def.path, p)} onCommit={p => ed.set(def.path, p)}
                    min={def.min} max={def.max} viewMin={def.viewMin} viewMax={def.viewMax} shapes={def.shapes}
                    xLabel={t('生命周期')} yLabel={def.yLabel} formatY={v => `${fmt(v)}${def.unit}`} onClose={() => open(null)} />
            ) : null}
        </>
    );
};

/* ---- 更多 ---------------------------------------------------------------------- */

export const More: React.FC<{
    id: string;
    /** 改过的项（亮字）。 */
    set: string[];
    /** 都没改过时写里面有什么（灰字）。 */
    names: string;
    children: React.ReactNode;
}> = ({id, set, names, children}) => {
    const ed = useEditor();
    const key = `more:${id}`;
    const open = Boolean(ed.ui[key]);
    return (
        <>
            <button type="button" className="ped-more" data-more={id} aria-expanded={open} onClick={() => ed.setUi(key, !open)}>
                <span className={`p2-caret${open ? ' is-open' : ''}`}><LuChevronRight size={11} /></span>
                <span>{t('更多选项')}</span>
                {open ? null : <span className={`ped-more-sum${set.length ? ' is-set' : ''}`}>{set.length ? set.join(' · ') : names}</span>}
            </button>
            {open ? children : null}
        </>
    );
};

/* ---- 一列里的一项 ---------------------------------------------------------------- */

export const Item: React.FC<{
    id: string;
    /** 开合记在哪个键上（一列里同时只开一项）。 */
    group: string;
    on?: boolean;
    onToggle?: (on: boolean) => void;
    /** 右键菜单。 */
    items?: ContextMenuItem[];
    summary: React.ReactNode;
    children?: React.ReactNode;
    draggable?: boolean;
    onDropBefore?: (movingId: string) => void;
}> = ({id, group, on = true, onToggle, items, summary, children, draggable, onDropBefore}) => {
    const ed = useEditor();
    const key = `open:${group}`;
    const open = ed.ui[key] === id && Boolean(children);
    const [over, setOver] = useState(false);
    return (
        <>
            <div
                className={`ped-item${open ? ' is-open' : ''}${on ? '' : ' is-off'}${over ? ' is-drop' : ''}`}
                data-item={id}
                role="button"
                tabIndex={0}
                aria-expanded={children ? open : undefined}
                draggable={draggable && !ed.readOnly}
                onDragStart={draggable ? ev => {
                    ev.dataTransfer.effectAllowed = 'move';
                    ev.dataTransfer.setData(`application/x-ped-${group}`, id);
                } : undefined}
                onDragOver={onDropBefore ? ev => {
                    if (ev.dataTransfer.types.includes(`application/x-ped-${group}`)) {
                        ev.preventDefault();
                        setOver(true);
                    }
                } : undefined}
                onDragLeave={() => setOver(false)}
                onDrop={onDropBefore ? ev => {
                    ev.preventDefault();
                    setOver(false);
                    const moving = ev.dataTransfer.getData(`application/x-ped-${group}`);
                    if (moving && moving !== id) {
                        onDropBefore(moving);
                    }
                } : undefined}
                onClick={() => (children ? ed.setUi(key, open ? null : id) : undefined)}
                onKeyDown={ev => {
                    if ((ev.key === 'Enter' || ev.key === ' ') && children) {
                        ev.preventDefault();
                        ed.setUi(key, open ? null : id);
                    } else if ((ev.key === 'Delete' || ev.key === 'Backspace') && items) {
                        const del = items.find(i => i.dangerous);
                        if (del && !del.disabled && !ed.readOnly) {
                            ev.preventDefault();
                            ev.stopPropagation();
                            del.onClick?.();
                        }
                    }
                }}
                onContextMenu={items && !ed.readOnly ? ev => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    ed.menu({x: ev.clientX, y: ev.clientY}, items);
                } : undefined}
            >
                {summary}
                {onToggle ? (
                    <button type="button" className="p2-icon ped-item-eye" disabled={ed.readOnly} title={on ? t('禁用') : t('启用')} aria-pressed={on}
                        onClick={ev => {
                            ev.stopPropagation();
                            onToggle(!on);
                        }}>{on ? <LuEye size={13} /> : <LuEyeOff size={13} />}</button>
                ) : null}
            </div>
            {open ? <div className="ped-item-body">{children}</div> : null}
        </>
    );
};

export const AddButton = React.forwardRef<HTMLButtonElement, {label: string; disabled?: boolean; title?: string; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void}>(
    ({label, disabled, title, onClick}, ref) => (
        <button ref={ref} type="button" className="ped-add" disabled={disabled} title={title} onClick={onClick}><LuPlus size={13} />{label}</button>
    ));
AddButton.displayName = 'AddButton';

/** 一列东西竖着排（力场那一行右边、粒子变量那一行右边）。 */
export const Stack: React.FC<{children: React.ReactNode}> = ({children}) => <div className="ped-stack">{children}</div>;

/** 一句状态（「这一层现在不出粒子」）。 */
export const Note: React.FC<{children: React.ReactNode}> = ({children}) => <div className="ped-note">{children}</div>;
