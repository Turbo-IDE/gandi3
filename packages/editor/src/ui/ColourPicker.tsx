import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {parseColour} from '@/themes/colour';
import './colour-picker.css';
import {t} from '@/i18n';
import {uiPx} from '@/ui/uiScale';

/**
 * 通用 HSV 拾色器：一个饱和度/明度方块（正方形）、一条色相条、一条透明度条、hex 输入、
 * HSB / RGB / HSL 三种数值、一排备选色板、一支吸管（浏览器有 EyeDropper 才有）。
 *
 * 编辑器里**只有这一个**拾色器：造型编辑器、主题工作室、调试面板的发光色，全走它。
 * 以前造型编辑器自己有一份，两套外观各长各的（色板、吸管只有一边有），换个地方调
 * 颜色就要重新认一遍界面。
 *
 * portal 挂到 body，不会被面板裁掉。对外统一用 #rrggbb，带透明度时是 rgba()。
 */

/*
 * 界面上的数以这一份为准，不从颜色值反推（#409）。
 *
 * 颜色值在退化点上存不下这些数：灰色没有色相，纯黑没有饱和度，HSL 的亮度是 0 或 100 时
 * 没有 HSL 饱和度。所以 h、s 在退化点上保持用户最后给的值，sl 单独记 HSL 的饱和度
 * （它和 HSV 的 s 不是一回事，纯白时 HSV 那边一定是 0）。
 */
interface HSV {
    h: number;
    s: number;
    v: number;
    a: number;
    /** HSL 的饱和度。 */
    sl: number;
}

const EPS = 1e-9;

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);

const rgbToHsv = (r: number, g: number, b: number): {h: number; s: number; v: number} => {
    const rr = r / 255;
    const gg = g / 255;
    const bb = b / 255;
    const max = Math.max(rr, gg, bb);
    const min = Math.min(rr, gg, bb);
    const d = max - min;
    let h = 0;
    if (d > 1e-9) {
        if (max === rr) {
            h = ((gg - bb) / d) % 6;
        } else if (max === gg) {
            h = ((bb - rr) / d) + 2;
        } else {
            h = ((rr - gg) / d) + 4;
        }
        h *= 60;
        if (h < 0) {
            h += 360;
        }
    }
    return {h, s: max < 1e-9 ? 0 : d / max, v: max};
};

const hsvToRgb = (h: number, s: number, v: number): [number, number, number] => {
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0;
    let g = 0;
    let b = 0;
    if (h < 60) {
        [r, g, b] = [c, x, 0];
    } else if (h < 120) {
        [r, g, b] = [x, c, 0];
    } else if (h < 180) {
        [r, g, b] = [0, c, x];
    } else if (h < 240) {
        [r, g, b] = [0, x, c];
    } else if (h < 300) {
        [r, g, b] = [x, 0, c];
    } else {
        [r, g, b] = [c, 0, x];
    }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
};

/** HSL 的亮度（0..1）。 */
const lightOf = (s: number, v: number): number => v * (1 - s / 2);

/** 从 HSV 算 HSL 的饱和度；亮度是 0 或 1 时算不出来，沿用 prev。 */
const slOf = (s: number, v: number, prev: number): number => {
    const l = lightOf(s, v);
    return l <= EPS || l >= 1 - EPS ? prev : (v - l) / Math.min(l, 1 - l);
};

/** 一组 RGB 落到模型上：灰色沿用原来的色相，纯黑再沿用原来的饱和度。 */
const fromRgb = (prev: HSV, r: number, g: number, b: number, a: number): HSV => {
    const got = rgbToHsv(r, g, b);
    const black = got.v < EPS;
    const h = black || got.s < EPS ? prev.h : got.h;
    const s = black ? prev.s : got.s;
    return {h, s, v: got.v, a, sl: slOf(s, got.v, prev.sl)};
};

/** HSL 三个数落到模型上：纯黑时 HSV 的饱和度存不下，沿用原来的。 */
const fromHsl = (prev: HSV, h: number, sl: number, l: number): HSV => {
    const v = l + sl * Math.min(l, 1 - l);
    return {h, s: v < EPS ? prev.s : 2 * (1 - l / v), v, a: prev.a, sl};
};

const BLANK: HSV = {h: 0, s: 0, v: 0, a: 1, sl: 0};

const parse = (str: string, prev: HSV = BLANK): HSV => {
    const c = parseColour(str) ?? {r: 0, g: 0, b: 0, a: 1};
    return fromRgb(prev, c.r, c.g, c.b, c.a);
};

const hex2 = (n: number): string => n.toString(16).padStart(2, '0');

const toStr = (hsv: HSV): string => {
    const [r, g, b] = hsvToRgb(hsv.h, hsv.s, hsv.v);
    if (hsv.a >= 0.999) {
        return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
    }
    return `rgba(${r}, ${g}, ${b}, ${Number(hsv.a.toFixed(3))})`;
};

const hexOf = (hsv: HSV): string => {
    const [r, g, b] = hsvToRgb(hsv.h, hsv.s, hsv.v);
    return `${hex2(r)}${hex2(g)}${hex2(b)}`.toUpperCase();
};

/** 两种写法是不是同一个颜色（宿主可能把 #rrggbb 存成大写，或者 rgba 换个写法）。 */
const sameColour = (a: string, b: string): boolean => {
    const x = parseColour(a);
    const y = parseColour(b);
    return !!x && !!y && x.r === y.r && x.g === y.g && x.b === y.b &&
        Math.abs(x.a - y.a) < 1e-3;
};

/*
 * 数值的三种写法。HSB（也叫 HSV）排第一、是默认：上面那块方块就是它的饱和度 × 明度平面，
 * 数和方块上的点一一对得上，绘画软件默认也是它。
 */
type Mode = 'hsb' | 'rgb' | 'hsl';
const MODES: Mode[] = ['hsb', 'rgb', 'hsl'];
const CHANNEL_MAX = {hsb: [360, 100, 100], rgb: [255, 255, 255], hsl: [360, 100, 100]} as const;

/** 上次用的写法，下次打开还是它。 */
const MODE_KEY = 'gandi3.colourPicker.mode';
const loadMode = (): Mode => {
    try {
        const saved = localStorage.getItem(MODE_KEY) as Mode | null;
        return saved && MODES.includes(saved) ? saved : 'hsb';
    } catch {
        return 'hsb';
    }
};
const saveMode = (mode: Mode): void => {
    try {
        localStorage.setItem(MODE_KEY, mode);
    } catch {
        // 存不了就只管这一次。
    }
};

/** 拾色器卡片在 100% 界面大小下的尺寸，和 colour-picker.css 对齐（定位要用）。 */
const CARD_WIDTH = 248;
const CARD_HEIGHT = 372;
const SWATCHES_HEIGHT = 44;

/** 在一个矩形里拖动取相对位置（0..1），拖出去也不断。 */
const useDrag = (
    onMove: (fx: number, fy: number) => void
): ((e: React.PointerEvent) => void) => e => {
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    const move = (cx: number, cy: number): void =>
        onMove(clamp01((cx - r.left) / r.width), clamp01((cy - r.top) / r.height));
    move(e.clientX, e.clientY);
    el.setPointerCapture?.(e.pointerId);
    const onPointerMove = (ev: PointerEvent): void => move(ev.clientX, ev.clientY);
    const onUp = (): void => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onUp);
};

interface EyeDropperLike {
    open: () => Promise<{sRGBHex: string}>;
}

const hasEyeDropper = (): boolean =>
    typeof (window as unknown as {EyeDropper?: unknown}).EyeDropper === 'function';

export const ColourPicker: React.FC<{
    value: string;
    onChange: (value: string) => void;
    anchor: DOMRect;
    onClose: () => void;
    /** 要不要透明度那一条；主题里的实心色不要。 */
    alpha?: boolean;
    /** 一排备选：主题里已经在用的颜色。 */
    swatches?: string[];
}> = ({value, onChange, anchor, onClose, alpha = true, swatches}) => {
    const [hsv, setHsv] = useState<HSV>(() => parse(value));
    const [hexText, setHexText] = useState<string | null>(null);
    const [mode, setModeState] = useState<Mode>(loadMode);
    const setMode = (next: Mode): void => {
        setModeState(next);
        saveMode(next);
    };
    const root = useRef<HTMLDivElement>(null);
    /*
     * 自己刚发出去的那个值。
     *
     * 外面把它原样传回来时不能再 parse：hex 只有 8 位一个通道，暗色里色相和饱和度存不准
     * —— 在 HSL 里把亮度从 20 敲成 1，#020303 反算回来色相就从 192 跳成 180（#409）。
     * 只有外面真的换了颜色才重新读。
     */
    const emitted = useRef<string | null>(null);

    useEffect(() => {
        if (emitted.current !== null && sameColour(value, emitted.current)) {
            return;
        }
        emitted.current = null;
        setHsv(prev => parse(value, prev));
    }, [value]);

    useEffect(() => {
        const onDown = (e: PointerEvent): void => {
            if (!root.current?.contains(e.target as Node)) {
                onClose();
            }
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                onClose();
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [onClose]);

    const set = (next: HSV): void => {
        const clean = alpha ? next : {...next, a: 1};
        setHsv(clean);
        emitted.current = toStr(clean);
        onChange(emitted.current);
    };
    /** 改了 HSV 的 s、v：HSL 的饱和度跟着算，算不出来（纯黑、纯白）就留着原来的。 */
    const setSV = (s: number, v: number): void => set({...hsv, s, v, sl: slOf(s, v, hsv.sl)});

    const [hueR, hueG, hueB] = hsvToRgb(hsv.h, 1, 1);
    const [r, g, b] = hsvToRgb(hsv.h, hsv.s, hsv.v);

    /*
     * 方块是正方形，卡片因此比以前高。上下都放不下（窗口很矮）时贴着窗口底边放，
     * 宁可压住色块也别伸出窗口。
     */
    const width = uiPx(CARD_WIDTH);
    const height = uiPx(CARD_HEIGHT + (swatches?.length ? SWATCHES_HEIGHT : 0));
    const below = window.innerHeight - anchor.bottom;
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 12));
    const style: React.CSSProperties = below > height + 14
        ? {left, top: anchor.bottom + 6}
        : anchor.top > height + 14
            ? {left, bottom: window.innerHeight - anchor.top + 6}
            : {left, top: Math.max(8, window.innerHeight - height - 8)};

    const svDrag = useDrag((fx, fy) => setSV(fx, 1 - fy));
    const hueDrag = useDrag(fx => set({...hsv, h: fx * 360}));
    const alphaDrag = useDrag(fx => set({...hsv, a: fx}));

    const pickFromScreen = async (): Promise<void> => {
        try {
            const Ctor = (window as unknown as {EyeDropper: new () => EyeDropperLike}).EyeDropper;
            const got = await new Ctor().open();
            set({...parse(got.sRGBHex, hsv), a: hsv.a});
        } catch {
            // 按了 Esc 或者浏览器不让，什么都不做。
        }
    };

    return createPortal(
        <div ref={root} className="cp" style={style} role="dialog" aria-label={t('取色')}>
            <div
                className="cp-sv"
                style={{background:
                    `linear-gradient(to top, #000, transparent),
                     linear-gradient(to right, #fff, rgb(${hueR},${hueG},${hueB}))`}}
                onPointerDown={svDrag}
            >
                <span className="cp-sv-dot" style={{left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`}} />
            </div>
            <div className="cp-slider cp-hue" onPointerDown={hueDrag}>
                <span className="cp-knob" style={{left: `${(hsv.h / 360) * 100}%`}} />
            </div>
            {alpha ? (
                <div
                    className="cp-slider cp-alpha"
                    style={{'--c': `rgb(${r},${g},${b})`} as React.CSSProperties}
                    onPointerDown={alphaDrag}
                >
                    <span className="cp-knob" style={{left: `${hsv.a * 100}%`}} />
                </div>
            ) : null}
            <div className="cp-foot">
                <span className="cp-preview"><span style={{background: toStr(hsv)}} /></span>
                <input
                    className="cp-hex"
                    value={hexText ?? hexOf(hsv)}
                    spellCheck={false}
                    onFocus={e => e.currentTarget.select()}
                    onChange={e => setHexText(e.target.value)}
                    onBlur={e => {
                        setHexText(null);
                        const clean = e.target.value.trim().replace(/^#/, '');
                        if (!/^[0-9a-f]{6}$/i.test(clean) && !/^[0-9a-f]{3}$/i.test(clean)) {
                            return;
                        }
                        const next = {...parse(`#${clean}`, hsv), a: hsv.a};
                        // 点进来又点走、没改颜色，不能拿 hex 把色相饱和度重算一遍。
                        if (hexOf(next) !== hexOf(hsv)) {
                            set(next);
                        }
                    }}
                    onKeyDown={e => {
                        e.stopPropagation();
                        if (e.key === 'Enter') {
                            (e.target as HTMLInputElement).blur();
                        }
                    }}
                />
                {alpha ? (
                    <input
                        className="cp-a"
                        type="number"
                        min={0}
                        onFocus={e => e.currentTarget.select()}
                        max={100}
                        value={Math.round(hsv.a * 100)}
                        onChange={e => set({...hsv, a: clamp01((Number(e.target.value) || 0) / 100)})}
                    />
                ) : null}
                {hasEyeDropper() ? (
                    <button type="button" className="cp-eye" title={t('从屏幕上取色')} onClick={pickFromScreen}>
                        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                            <path
                                d="M10.6 2.2a2 2 0 0 1 2.9 2.9l-1.2 1.2 1 1-1.4 1.4-1-1L5.4 13.2H2.8v-2.6l5.5-5.5-1-1L8.7 2.7l1 1 .9-.9Z"
                                fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"
                            />
                        </svg>
                    </button>
                ) : null}
            </div>
            <div className="cp-channels">
                <button
                    type="button"
                    className="cp-mode"
                    title={t('切换 HSB / RGB / HSL')}
                    onClick={() => setMode(MODES[(MODES.indexOf(mode) + 1) % MODES.length])}
                >{mode.toUpperCase()}</button>
                {(() => {
                    const shown: number[] = mode === 'rgb' ? hsvToRgb(hsv.h, hsv.s, hsv.v) :
                        mode === 'hsb' ? [hsv.h, hsv.s * 100, hsv.v * 100] :
                            [hsv.h, hsv.sl * 100, lightOf(hsv.s, hsv.v) * 100];
                    return shown.map((value, i) => (
                        <input
                            key={`${mode}${i}`}
                            className="cp-channel"
                            type="number"
                            onFocus={e => e.currentTarget.select()}
                            min={0}
                            max={CHANNEL_MAX[mode][i]}
                            aria-label={mode.charAt(i).toUpperCase()}
                            title={mode.charAt(i).toUpperCase()}
                            value={Math.round(value)}
                            onChange={e => {
                                const max = CHANNEL_MAX[mode][i];
                                // 只换敲的那一格，另外两格原样带着（不取整、不反推）。
                                const next = shown.slice();
                                next[i] = Math.min(max, Math.max(0, Number(e.target.value) || 0));
                                if (mode === 'rgb') {
                                    set(fromRgb(hsv, next[0], next[1], next[2], hsv.a));
                                } else if (mode === 'hsb') {
                                    if (i === 0) {
                                        set({...hsv, h: next[0]});
                                    } else {
                                        setSV(next[1] / 100, next[2] / 100);
                                    }
                                } else {
                                    set(fromHsl(hsv, next[0], next[1] / 100, next[2] / 100));
                                }
                            }}
                            onKeyDown={e => e.stopPropagation()}
                        />
                    ));
                })()}
            </div>
            {swatches && swatches.length ? (
                <div className="cp-swatches">
                    {swatches.map((s, i) => (
                        <button
                            type="button"
                            key={`${s}-${i}`}
                            className="cp-swatch"
                            title={s}
                            style={{background: s}}
                            onClick={() => set(parse(s, hsv))}
                        />
                    ))}
                </div>
            ) : null}
        </div>,
        document.body
    );
};

/** 一个色块，点开拾色器。 */
export const ColourSwatch: React.FC<{
    value: string;
    onChange: (value: string) => void;
    alpha?: boolean;
    swatches?: string[];
    title?: string;
    disabled?: boolean;
    className?: string;
    /** 色块旁边要不要写出 hex。 */
    showHex?: boolean;
}> = ({value, onChange, alpha = false, swatches, title, disabled, className, showHex}) => {
    const chip = useRef<HTMLButtonElement>(null);
    const [anchor, setAnchor] = useState<DOMRect | null>(null);
    return (
        <span className={`cp-field${className ? ` ${className}` : ''}`}>
            <button
                ref={chip}
                type="button"
                className="cp-chip"
                title={title ?? value}
                disabled={disabled}
                aria-label={title ?? t('选颜色')}
                onClick={() => setAnchor(anchor ? null : chip.current?.getBoundingClientRect() ?? null)}
            >
                <span className="cp-chip-fill" style={{background: value}} />
            </button>
            {showHex ? <span className="cp-field-hex">{value.toUpperCase()}</span> : null}
            {anchor ? (
                <ColourPicker
                    value={value}
                    onChange={onChange}
                    anchor={anchor}
                    alpha={alpha}
                    swatches={swatches}
                    onClose={() => setAnchor(null)}
                />
            ) : null}
        </span>
    );
};
