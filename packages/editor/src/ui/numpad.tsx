/**
 * 触屏上的数字小键盘（反馈 #537）。
 *
 * 手机、平板上点一下数字框（角色的 x / y / 大小 / 方向、造型画板的旋转和尺寸、各处设置里的
 * 数），弹出来的是系统键盘：它占掉半个屏幕，安卓上还会把整页的视口压扁，编辑器跟着重排，
 * 看起来就像网页被缩放了。原版 Scratch 在积木的数字参数上给的是自带的小键盘（积木那份在
 * gandi-blocks 的 FieldNumber 里），这里把同一件事做到编辑器自己的数字框上。
 *
 * 做法是统一装一次，不改各处的输入框：
 *
 * - 只在主指针是手指（`pointer: coarse`）、这一下又真是手指按的时候接管；接着鼠标的电脑、
 *   带触屏的笔记本一律不变。
 * - 手指按下时就给那个框临时加上 `readonly` 和 `inputmode="none"`：系统键盘弹不弹是在获得
 *   焦点那一刻定的，等到 focus 再改就晚了。框照旧拿到焦点，组件自己的 onFocus / onBlur /
 *   Enter 逻辑一行不用改。
 * - 小键盘的键在 pointerdown 就 preventDefault，焦点一直留在框里；按键通过原生 setter 写值、
 *   再派一个 input 事件，React 的受控输入认得到。「确定」派一下 Enter 再失焦，跟在键盘上
 *   打完回车一样；点到外面也是失焦，跟桌面上一样算数。
 * - 想打字（比如粘贴一长串）：连点两下数字框，或者按小键盘上的键盘键，换回系统键盘，
 *   这一次聚焦期间不再弹小键盘。
 *
 * 哪些框算数字框：`type="number"`、`inputmode="decimal" | "numeric"`，或者写了 `data-numpad`
 * 的；写 `data-numpad="off"` 的不接管。积木里的数字参数不走这里，Blockly 自己有一份。
 */
import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {t} from '@/i18n';
import './numpad.css';

const NUMERIC = 'input[type="number"], input[inputmode="decimal"], input[inputmode="numeric"], input[data-numpad]';
/** 按在这些包着数字框的控件上（数字框的标签、可横拖的外框）也算按在框上。 */
const HOSTS = '.p2-number, .sx-num, label';

/** 两下点在同一个框上、间隔不超过这么久，算连点。 */
const DOUBLE_TAP = 350;

/** 临时改过的属性记在框自己身上，收起时原样还回去。 */
type Saved = {readOnly: boolean; inputMode: string | null};
const saved = new WeakMap<HTMLInputElement, Saved>();

const coarse = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

const isNumeric = (el: Element | null): el is HTMLInputElement =>
    el instanceof HTMLInputElement && !el.disabled &&
    el.dataset.numpad !== 'off' && (saved.has(el) || el.matches(NUMERIC)) &&
    // 本来就只读的框（显示用）不接管；我们自己加的只读不算。
    (saved.has(el) || !el.readOnly);

const inputUnder = (target: EventTarget | null): HTMLInputElement | null => {
    const el = target instanceof Element ? target : null;
    if (!el || el.closest('.g-numpad')) return null;
    if (isNumeric(el)) return el;
    const host = el.closest(HOSTS);
    const inner = host?.querySelector('input');
    return inner && isNumeric(inner) ? inner : null;
};

const quiet = (input: HTMLInputElement): void => {
    if (saved.has(input)) return;
    saved.set(input, {readOnly: input.readOnly, inputMode: input.getAttribute('inputmode')});
    input.readOnly = true;
    input.setAttribute('inputmode', 'none');
};

const restore = (input: HTMLInputElement): void => {
    const was = saved.get(input);
    if (!was) return;
    saved.delete(input);
    input.readOnly = was.readOnly;
    if (was.inputMode === null) input.removeAttribute('inputmode');
    else input.setAttribute('inputmode', was.inputMode);
};

const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

/** 像手打的一样把字写进框：受控输入要原生 setter + input 事件才收得到。 */
const write = (input: HTMLInputElement, text: string): void => {
    // type=number 的框写不进「-」「1.」这种半截数，写进去会被浏览器清空；等成型了再写。
    if (input.type === 'number' && text !== '' && !/^-?\d+(\.\d+)?$/.test(text)) return;
    valueSetter?.call(input, text);
    input.dispatchEvent(new Event('input', {bubbles: true}));
};

type Session = {input: HTMLInputElement; text: string; fresh: boolean};

let show: ((s: Session | null) => void) | null = null;
let current: Session | null = null;
const setSession = (s: Session | null): void => {
    current = s;
    show?.(s);
};

/** 这一次聚焦改用系统键盘的框；失焦时清掉。 */
let typing: HTMLInputElement | null = null;
/** 正在为换系统键盘做的那一次失焦再聚焦，focusout 别把它当成离开。 */
let switching = false;

const toKeyboard = (input: HTMLInputElement): void => {
    typing = input;
    switching = true;
    setSession(null);
    restore(input);
    // 键盘只在用户手势里获得焦点时才弹：失焦再聚焦一次，就在这次点按的事件里。
    input.blur();
    input.focus();
    switching = false;
    // 跟桌面上点进数字框一样整串选中：直接打就是替换，点一下再放光标。
    input.select();
};

const stepOf = (input: HTMLInputElement): number => {
    const step = Number(input.step);
    return Number.isFinite(step) && step > 0 ? step : 1;
};

const tidy = (n: number): string => String(Math.round(n * 1e6) / 1e6);

/** 一个键按下去，框里的字变成什么。`fresh`：刚弹出来还没按过，第一个数字替掉原来的整串。 */
const press = (s: Session, key: string): string => {
    const {text, fresh} = s;
    if (key === 'back') return fresh ? '' : text.slice(0, -1);
    if (key === 'sign') return text.startsWith('-') ? text.slice(1) : `-${text}`;
    if (key === 'minus' || key === 'plus') {
        const base = Number(text);
        const by = stepOf(s.input) * (key === 'plus' ? 1 : -1);
        return tidy((Number.isFinite(base) ? base : 0) + by);
    }
    if (key === '.') {
        if (fresh || text === '' || text === '-') return `${text === '-' && !fresh ? '-' : ''}0.`;
        return text.includes('.') ? text : `${text}.`;
    }
    // 数字
    if (fresh) return key;
    if (text === '0') return key;
    if (text === '-0') return `-${key}`;
    return text + key;
};

const KEYS: {key: string; label?: string; kind?: 'op' | 'ok'; title?: string}[] = [
    {key: '7'}, {key: '8'}, {key: '9'}, {key: 'back', kind: 'op'},
    {key: '4'}, {key: '5'}, {key: '6'}, {key: 'minus', label: '−', kind: 'op'},
    {key: '1'}, {key: '2'}, {key: '3'}, {key: 'plus', label: '+', kind: 'op'},
    {key: 'sign', label: '±', kind: 'op'}, {key: '0'}, {key: '.'}, {key: 'keyboard', kind: 'op'}
];

const BackIcon = (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 5H9l-6 7 6 7h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1Z" /><path d="m17 9-6 6M11 9l6 6" />
    </svg>
);
const KeyboardIcon = (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M10 13h4M7 16h10" />
    </svg>
);

const WIDTH = 236;
const GAP = 8;

/** 贴着数字框放：下面放得下放下面，否则放上面；跟方向转盘撞上就挪到转盘旁边。 */
const placeFor = (input: HTMLInputElement, height: number): {left: number; top: number} => {
    const box = input.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = Math.min(Math.max(GAP, box.left + (box.width / 2) - (WIDTH / 2)), vw - WIDTH - GAP);
    let top = box.bottom + GAP + height <= vh - GAP ? box.bottom + GAP : Math.max(GAP, box.top - GAP - height);
    const dial = document.querySelector('.sx-dial')?.getBoundingClientRect();
    if (dial && left < dial.right && left + WIDTH > dial.left && top < dial.bottom && top + height > dial.top) {
        if (dial.right + GAP + WIDTH <= vw - GAP) left = dial.right + GAP;
        else if (dial.left - GAP - WIDTH >= GAP) left = dial.left - GAP - WIDTH;
        top = Math.min(Math.max(GAP, dial.top), vh - height - GAP);
    }
    return {left, top};
};

const Numpad: React.FC = () => {
    const [session, setLocal] = useState<Session | null>(null);
    const [place, setPlace] = useState<{left: number; top: number} | null>(null);
    const root = useRef<HTMLDivElement>(null);

    useEffect(() => {
        show = setLocal;
        return () => {
            show = null;
        };
    }, []);

    useLayoutEffect(() => {
        if (!session) {
            setPlace(null);
            return undefined;
        }
        const update = (): void => {
            const height = root.current?.offsetHeight ?? 300;
            setPlace(placeFor(session.input, height));
        };
        update();
        // 转盘是同一次聚焦里稍后才挂上的，下一帧再摆一次。
        const raf = requestAnimationFrame(update);
        window.addEventListener('resize', update);
        window.addEventListener('scroll', update, true);
        /*
         * 框所在的面板被关掉、整个卸下时，浏览器不一定给一次 focusout，小键盘就会孤零零地
         * 留在屏幕上。隔一会儿看一眼：框不在文档里、或者焦点早就不在它身上，就收起。
         */
        const {input} = session;
        const watch = window.setInterval(() => {
            if (!input.isConnected || document.activeElement !== input) {
                setSession(null);
                restore(input);
            }
        }, 400);
        return () => {
            window.clearInterval(watch);
            cancelAnimationFrame(raf);
            window.removeEventListener('resize', update);
            window.removeEventListener('scroll', update, true);
        };
    }, [session?.input]);

    if (!session) return null;

    const tap = (key: string): void => {
        const s = current;
        if (!s) return;
        if (key === 'keyboard') {
            toKeyboard(s.input);
            return;
        }
        if (key === 'ok') {
            const {input} = s;
            input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', code: 'Enter', bubbles: true, cancelable: true}));
            input.blur();
            return;
        }
        const text = press(s, key);
        write(s.input, text);
        setSession({...s, text, fresh: false});
    };

    return (
        <div
            ref={root}
            className="g-numpad"
            role="dialog"
            aria-label={t('数字键盘')}
            style={place ? {left: place.left, top: place.top} : {visibility: 'hidden'}}
            // 整块都不许抢走焦点：焦点一走，框就失焦提交、键盘就收了。
            onPointerDown={e => e.preventDefault()}
            onMouseDown={e => e.preventDefault()}
        >
            <div className={`g-numpad-display${session.fresh ? ' is-fresh' : ''}`} aria-live="polite">
                {session.text}
            </div>
            <div className="g-numpad-keys">
                {KEYS.map(k => (
                    <button
                        key={k.key}
                        type="button"
                        tabIndex={-1}
                        className={`g-numpad-key${k.kind ? ` is-${k.kind}` : ''}`}
                        title={k.key === 'back' ? t('退格') : k.key === 'keyboard' ? t('改用系统键盘')
                            : k.key === 'minus' ? t('减 {n}', {n: stepOf(session.input)})
                                : k.key === 'plus' ? t('加 {n}', {n: stepOf(session.input)})
                                    : k.key === 'sign' ? t('正负号') : undefined}
                        aria-label={k.key === 'back' ? t('退格') : k.key === 'keyboard' ? t('改用系统键盘') : undefined}
                        onClick={() => tap(k.key)}
                    >
                        {k.key === 'back' ? BackIcon : k.key === 'keyboard' ? KeyboardIcon : (k.label ?? k.key)}
                    </button>
                ))}
                <button type="button" tabIndex={-1} className="g-numpad-key is-ok" onClick={() => tap('ok')}>
                    {t('确定')}
                </button>
            </div>
        </div>
    );
};

let installed = false;

export const installNumpad = (): void => {
    if (installed || typeof document === 'undefined') return;
    installed = true;

    const host = document.createElement('div');
    host.className = 'g-numpad-host';
    document.body.appendChild(host);
    createRoot(host).render(<Numpad />);

    /** 按下时临时改过、但还没等到聚焦的框，过一会儿没聚焦就还原。 */
    let armed: {input: HTMLInputElement; timer: number} | null = null;
    let lastTap: {input: HTMLInputElement; at: number} | null = null;
    let wantKeyboard: HTMLInputElement | null = null;

    const disarm = (): void => {
        if (!armed) return;
        window.clearTimeout(armed.timer);
        const {input} = armed;
        armed = null;
        if (document.activeElement !== input) restore(input);
    };

    window.addEventListener('pointerdown', e => {
        if (e.pointerType !== 'touch' || !e.isPrimary || !coarse()) return;
        const input = inputUnder(e.target);
        if (!input || input === typing) return;
        const now = performance.now();
        // 连点两下：这一次改用系统键盘（抬手时再换，焦点要在手势里拿）。
        if (current?.input === input && lastTap?.input === input && now - lastTap.at < DOUBLE_TAP) {
            wantKeyboard = input;
            lastTap = null;
            return;
        }
        lastTap = {input, at: now};
        if (document.activeElement === input) return;
        disarm();
        quiet(input);
        armed = {input, timer: window.setTimeout(disarm, 1500)};
    }, true);

    window.addEventListener('pointerup', () => {
        const input = wantKeyboard;
        wantKeyboard = null;
        if (input && current?.input === input) toKeyboard(input);
    }, true);

    document.addEventListener('focusin', e => {
        const input = e.target;
        if (!(input instanceof HTMLInputElement) || input === typing) return;
        // 只接手指点进来的：armed 说明刚才那一下是手指按在这个框上。
        if (!armed || armed.input !== input) return;
        window.clearTimeout(armed.timer);
        armed = null;
        setSession({input, text: input.value, fresh: true});
        try {
            input.select();
        } catch {
            /* 选不了就算了，小键盘第一下照样整串替换。 */
        }
    }, true);

    document.addEventListener('focusout', e => {
        const input = e.target;
        if (!(input instanceof HTMLInputElement) || switching) return;
        if (input === typing) {
            typing = null;
            return;
        }
        if (current?.input === input) {
            setSession(null);
            restore(input);
        }
    }, true);
};
