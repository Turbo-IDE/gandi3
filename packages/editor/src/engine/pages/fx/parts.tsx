import React, {useRef, useState} from 'react';
import {LuChevronRight} from 'react-icons/lu';
import {NumberField, Segmented} from '@/paint2/ui/bits';
import {t} from '@/i18n';

/**
 * 「光与粒子」页右卡片里的几样小件。
 *
 * 行的写法和造型画板的属性卡、碰撞页「物理」一节是同一种：左名字右控件（`.p2-field`），节是一行小字
 * 标题、能折（`.p2-group`），不常用的收进节内「更多」，没改过、跟着上一级的行调灰，改过的行尾一颗
 * 小标记、点一下改回去。控件本身全是画板的（NumberField、Segmented、ColourField、Select）。
 */

/* 哪些节、哪些「更多」是开着的：这个人在这台机器上的习惯，不进作品。 */
const OPEN_KEY = 'gandi3.fx.open';
let openMemo: Record<string, boolean> | null = null;

const openTable = (): Record<string, boolean> => {
    if (!openMemo) {
        try {
            openMemo = JSON.parse(window.localStorage.getItem(OPEN_KEY) ?? '{}') as Record<string, boolean>;
        } catch {
            openMemo = {};
        }
    }
    return openMemo as Record<string, boolean>;
};

const useOpen = (id: string, initial: boolean): [boolean, () => void] => {
    const [open, setOpen] = useState<boolean>(() => openTable()[id] ?? initial);
    const toggle = (): void => {
        const next = !open;
        openTable()[id] = next;
        try {
            window.localStorage.setItem(OPEN_KEY, JSON.stringify(openTable()));
        } catch {
            // 存不了就不记
        }
        setOpen(next);
    };
    return [open, toggle];
};

/** 一节：一行小字标题，点它开合；右边可以放一个开关或者「改了几项」。 */
export const Sec: React.FC<{
    id: string;
    title: string;
    right?: React.ReactNode;
    /** 第一次见到这一节时是开是合。 */
    open?: boolean;
    children?: React.ReactNode;
}> = ({id, title, right, open: initial = true, children}) => {
    const [open, toggle] = useOpen(`sec:${id}`, initial);
    return (
        <div className={`p2-group fx-sec${open ? '' : ' is-collapsed'}`}>
            <div className="p2-group-head">
                <button type="button" className={`p2-group-toggle${open ? ' is-open' : ''}`} aria-expanded={open} onClick={toggle}>
                    <span className="p2-caret"><LuChevronRight size={12} /></span>
                    <span className="p2-group-title">{title}</span>
                </button>
                <span className="p2-group-right">{right}</span>
            </div>
            {open ? <div className="p2-group-body">{children}</div> : null}
        </div>
    );
};

/**
 * 一行。`inherit`：这一行没改过，跟着上一级（或跟着效果），控件调灰但照样能改；
 * `tag`：这一行是这一层自己改过的，行尾一颗小标记，点它改回去。
 */
export const Row: React.FC<{
    label?: React.ReactNode;
    title?: string;
    inherit?: boolean;
    tag?: string;
    tagTitle?: string;
    onReset?: () => void;
    /** 分段项多的时候铺满一行、自己换行。 */
    fill?: boolean;
    off?: boolean;
    children: React.ReactNode;
}> = ({label, title, inherit, tag, tagTitle, onReset, fill, off, children}) => (
    <div className={`p2-field${inherit ? ' is-inherit' : ''}${fill ? ' fx-fill' : ''}${off ? ' is-off' : ''}`} title={title}>
        {label === undefined ? null : <span className="p2-field-label">{label}</span>}
        {children}
        {tag ? (
            <button type="button" className="fx-tag" title={tagTitle ?? t('点击以恢复')} onClick={onReset}>{tag}</button>
        ) : null}
    </div>
);

/** 节内「更多」：收着时右边一行灰字说里面有什么；这一层在里面改过东西就说改了几项。 */
export const More: React.FC<{
    id: string;
    summary: string;
    children: React.ReactNode;
}> = ({id, summary, children}) => {
    const [open, toggle] = useOpen(`more:${id}`, false);
    return (
        <>
            <button type="button" className="fx-more" aria-expanded={open} onClick={toggle}>
                <span className={`p2-caret${open ? ' is-open' : ''}`}><LuChevronRight size={12} /></span>
                <span>{t('更多选项')}</span>
                {open ? null : <span className="fx-more-sum">{summary}</span>}
            </button>
            {open ? children : null}
        </>
    );
};

/** 关 · 开。和碰撞页「物理」一节的开关一个样子。 */
export const OnOff: React.FC<{on: boolean; onChange: (on: boolean) => void; disabled?: boolean; title?: string}> = ({on, onChange, disabled, title}) => (
    <Segmented<'0' | '1'>
        value={on ? '1' : '0'}
        options={[{value: '0', label: t('关')}, {value: '1', label: t('开')}]}
        onChange={v => onChange(v === '1')}
        disabled={disabled}
        title={title}
    />
);

/** 带范围的数：底边一道细线说现在在范围里的哪儿；`hard` 是打字能到的上下限。 */
export const Num: React.FC<{
    value: number | null;
    onChange: (v: number) => void;
    label?: React.ReactNode;
    min?: number;
    max?: number;
    hard?: [number, number];
    step?: number;
    suffix?: string;
    title?: string;
    disabled?: boolean;
}> = ({value, onChange, label, min, max, hard, step = 1, suffix, title, disabled}) => {
    const ranged = min !== undefined && max !== undefined;
    // 拖一像素走多少：整条线大约 160 像素拖完
    const scale = ranged ? Math.max(step, ((max as number) - (min as number)) / 160) : step;
    // 拖出来的数落在步长上（存档里不留 53.5 这种拖出来的零头）；打字填的照填
    const digits = Math.max(0, Math.ceil(-Math.log10(step)));
    const snapped = (v: number): void => onChange(Number((Math.round(v / step) * step).toFixed(digits)));
    if (!hard) {
        // 线的范围就是能填的范围：直接用画板数值框自己的那道线
        return (
            <NumberField value={value} onChange={snapped} label={label} min={min} max={max} step={step} scale={scale}
                suffix={suffix} title={title} disabled={disabled} track={ranged} />
        );
    }
    /*
     * 能填的范围比线宽（强度的线画到 600，能填到 2000）：画板那道线是按 min / max 画的，这里自己画一道
     * 一样的（样子见 page.css 的 .fx-num），数值框只管夹在能填的范围里。
     */
    const frac = ranged && value !== null ? Math.max(0, Math.min(1, (value - (min as number)) / Math.max(1e-9, (max as number) - (min as number)))) : 0;
    return (
        <span className={`fx-num${ranged ? ' is-ranged' : ''}`} style={ranged ? {['--p2-track' as string]: `${(frac * 100).toFixed(1)}%`} : undefined}>
            <NumberField value={value} onChange={snapped} label={label} min={hard[0]} max={hard[1]} step={step} scale={scale}
                suffix={suffix} title={title} disabled={disabled} />
        </span>
    );
};

/** 方向：一个小表盘，按住拖着转；旁边再配一个数。角度是 Scratch 的（0 上、顺时针）。 */
export const Dial: React.FC<{value: number; onChange: (deg: number) => void; disabled?: boolean; title?: string}> = ({value, onChange, disabled, title}) => {
    const box = useRef<HTMLSpanElement>(null);
    const at = (e: React.PointerEvent): number => {
        const r = box.current?.getBoundingClientRect();
        if (!r) {
            return value;
        }
        const deg = (Math.atan2(e.clientX - (r.left + (r.width / 2)), (r.top + (r.height / 2)) - e.clientY) * 180) / Math.PI;
        const snapped = e.shiftKey ? Math.round(deg / 15) * 15 : Math.round(deg);
        return ((snapped + 540) % 360) - 180;
    };
    return (
        <span
            ref={box}
            className={`fx-dial${disabled ? ' is-off' : ''}`}
            role="slider"
            aria-valuemin={-180}
            aria-valuemax={180}
            aria-valuenow={value}
            title={title}
            style={{['--fx-angle' as string]: `${value}deg`}}
            onPointerDown={e => {
                if (disabled || e.button > 0) {
                    return;
                }
                (e.currentTarget as Element).setPointerCapture(e.pointerId);
                onChange(at(e));
            }}
            onPointerMove={e => {
                if (!disabled && e.buttons === 1 && (e.currentTarget as Element).hasPointerCapture(e.pointerId)) {
                    onChange(at(e));
                }
            }}
        />
    );
};

/** 一句状态（这一行为什么是这样），不是说明书。 */
export const Note: React.FC<{warn?: boolean; children: React.ReactNode}> = ({warn, children}) => (
    <div className={`fx-note${warn ? ' is-warn' : ''}`}>{children}</div>
);
