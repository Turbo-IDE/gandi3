import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {LuChevronDown, LuEye, LuEyeOff, LuMinus} from 'react-icons/lu';
import {ColourPicker} from '@/ui/ColourPicker';
import {t as i18nT, tm} from '@/i18n';

/**
 * 属性面板里那些小控件。
 *
 * 都做成受控的，但输入框有一层自己的状态：一个数字框在输入过程中会经过
 * 「1」「1.」「1.5」这些中间状态，每次按键就把值写回文档的话，「1.」会被解
 * 析成 1 然后把小数点吃掉，人就打不出小数了。所以输入时留在本地，回车或失
 * 焦时才提交。
 */

export const Field: React.FC<{
    label?: React.ReactNode;
    children: React.ReactNode;
    title?: string;
}> = ({label, children, title}) => (
    <div className="p2-field" title={title}>
        {label === undefined ? null : <span className="p2-field-label">{label}</span>}
        {children}
    </div>
);

/* 分区的折叠状态与排序 ------------------------------------------------- */

/*
 * 哪些分区是收起的、分区按什么顺序排，都存在 localStorage 里。
 *
 * 这是「这个人在这台机器上怎么用这个面板」的偏好，不是作品的内容，所以不能写
 * 进造型或 VM —— 否则换个人打开同一个作品，面板会按别人的习惯排，而且这种改动
 * 还会把作品标成「已修改」。
 */
const OPEN_KEY = 'paint2.panels.open';
const ORDER_KEY = 'paint2.panels.order';

const readPref = <T, >(key: string, fallback: T): T => {
    try {
        const raw = window.localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw) as T;
    } catch {
        // 隐私模式 / 存储被禁用 / 存进去的是坏 JSON，记不住而已，不该把面板炸掉。
        return fallback;
    }
};

const writePref = (key: string, value: unknown): void => {
    try {
        window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // 同上：写不进去就算了。
    }
};

/*
 * 没拖过时的默认顺序。
 *
 * 不能靠「谁先挂载谁排前面」来定：分区是按选中什么条件渲染的，什么都没选时只有
 * 「导出」在场，它就会抢到第一位，等选中了图形，「位置」「尺寸」反而排到它后
 * 面 —— 这跟 Design.tsx 里写的顺序对不上。所以这里照抄一遍 JSX 的顺序当种子。
 * 漏写的分区不会消失，只是排到末尾（这也正是新加分区的待遇）。
 */
const DEFAULT_ORDER = [
    tm('位置'), tm('节点'), tm('尺寸'), tm('路径'), tm('外观'), tm('画布'), tm('位图'), tm('文字'),
    tm('填充'), tm('色板'), tm('样式'), tm('调色'), tm('描边'), tm('导出'), tm('效果')
];

const rawOrder = readPref<unknown>(ORDER_KEY, null);
/*
 * 主顺序表里留着「现在没渲染出来」的分区。
 *
 * 「文字」「位图」这些只在选中对应对象时才出现，如果每次都把没挂载的 id 清掉，
 * 换一次选中就会把它们的位置忘光。所以这张表只增不减，渲染时再跟当前挂载的分区
 * 求交集 —— 表里有不认识的 id 自然就被忽略了。
 */
let panelOrder: string[] = Array.isArray(rawOrder)
    ? rawOrder.filter((id): id is string => typeof id === 'string')
    : DEFAULT_ORDER.slice();

const rawOpen = readPref<unknown>(OPEN_KEY, {});
const panelOpen: Record<string, boolean> = rawOpen && typeof rawOpen === 'object'
    ? {...rawOpen as Record<string, boolean>}
    : {};

/** 当前挂载着的分区，id → 它的根元素。拖动时要靠它量各块的位置。 */
const panelNodes = new Map<string, HTMLElement>();

const listeners = new Set<() => void>();
const emit = (): void => listeners.forEach(fn => fn());

/** 订阅面板状态：折叠、顺序、拖动落点变了都得重画。 */
const usePanelStore = (): void => {
    const [, bump] = useState(0);
    useEffect(() => {
        const fn = (): void => bump(n => n + 1);
        listeners.add(fn);
        return () => {
            listeners.delete(fn);
        };
    }, []);
};

/** 正在拖的分区，以及指示线该画在谁的哪一边。 */
let dragId: string | null = null;
let dropId: string | null = null;
let dropSide: 'before' | 'after' = 'before';

/*
 * 换完顺序后做一次 FLIP：先记下每块拖动前在屏幕上的位置，等 React 按新顺序重排
 * 完，再把它们瞬移回旧位置然后过渡到 0。不这么做的话松手那一刻是硬跳的。
 */
let flipFrom: Map<string, DOMRect> | null = null;

/*
 * 顺序靠 flex 的 order 实现，不动 DOM。
 *
 * 面板里各分区是按选中什么条件渲染的，真去搬 JSX 就得把那一大堆条件重新组织一
 * 遍；order 只改视觉顺序，条件渲染原样不动。基数 100 是留给分区之外的东西的
 * （对象类型标题那种固定块 order 是 0，永远压在最上面）。
 */
const ORDER_BASE = 100;

const orderOf = (id: string): number => {
    const at = panelOrder.indexOf(id);
    // 还没注册进来的（第一帧）排到末尾，跟「新分区排末尾」是同一条规矩。
    return ORDER_BASE + (at < 0 ? panelOrder.length : at);
};

const registerPanel = (id: string, el: HTMLElement): void => {
    panelNodes.set(id, el);
    if (panelOrder.indexOf(id) < 0) {
        panelOrder = [...panelOrder, id];
        writePref(ORDER_KEY, panelOrder);
        emit();
    }
};

/** 拖到 y 这个高度时，落点应该在谁前面/后面。 */
const aimDrag = (clientY: number): void => {
    const rows = [...panelNodes.entries()]
        // 拖着的那块正跟着手走，不能拿它自己当参照。
        .filter(([id]) => id !== dragId)
        .map(([id, el]) => ({id, rect: el.getBoundingClientRect()}))
        .sort((a, b) => a.rect.top - b.rect.top);
    if (rows.length === 0) return;

    const hit = rows.find(r => clientY < r.rect.top + r.rect.height / 2);
    const nextId = hit ? hit.id : rows[rows.length - 1].id;
    const nextSide = hit ? 'before' : 'after';
    if (nextId !== dropId || nextSide !== dropSide) {
        dropId = nextId;
        dropSide = nextSide;
        emit();
    }
};

const endDrag = (commit: boolean): void => {
    const moved = dragId;
    const target = dropId;
    const side = dropSide;
    const el = moved === null ? null : panelNodes.get(moved) ?? null;

    if (commit && moved !== null && target !== null && moved !== target) {
        flipFrom = new Map();
        // 量位置要赶在改顺序之前，而且此时被拖的那块还带着跟手的位移。
        panelNodes.forEach((node, id) => flipFrom?.set(id, node.getBoundingClientRect()));
        const next = panelOrder.filter(id => id !== moved);
        const at = next.indexOf(target);
        next.splice(at < 0 ? next.length : at + (side === 'after' ? 1 : 0), 0, moved);
        panelOrder = next;
        writePref(ORDER_KEY, panelOrder);
    }

    dragId = null;
    dropId = null;
    dropSide = 'before';
    if (el) el.style.transform = '';
    emit();
};

/** 重排之后把这一块从旧位置滑到新位置。 */
const flipPanel = (id: string, el: HTMLElement | null): void => {
    if (!flipFrom || !el) return;
    const from = flipFrom.get(id);
    if (!from) return;
    flipFrom.delete(id);
    if (flipFrom.size === 0) flipFrom = null;

    const dy = from.top - el.getBoundingClientRect().top;
    if (Math.abs(dy) < 1) return;
    el.style.transition = 'none';
    el.style.transform = `translateY(${dy}px)`;
    // 读一次布局，逼浏览器把上面这帧当成起点，否则两次赋值会被合并掉。
    void el.offsetHeight;
    el.style.transition = 'transform 200ms cubic-bezier(0.2, 0.7, 0.3, 1)';
    el.style.transform = '';
    // 过渡完把 transition 摘掉，不然下次跟手拖动会被它拖慢。
    window.setTimeout(() => {
        el.style.transition = '';
    }, 220);
};

export const Group: React.FC<{
    title: string;
    right?: React.ReactNode;
    children?: React.ReactNode;
    /** 留着不删只为省掉一堆调用点的改动：现在每个分区都能折叠，这个开关不起作用。 */
    collapsible?: boolean;
    /** 从没被折叠过的分区，第一次打开时是展开还是收起。 */
    open?: boolean;
    /** 存偏好用的稳定 id。默认用标题（tm 标的中文原文，不随语言变）。 */
    id?: string;
}> = ({title, right, children, open: initial = true, id}) => {
    const key = id ?? title;
    usePanelStore();
    const box = useRef<HTMLDivElement>(null);

    /*
     * 每个分区都能折叠。用户抱怨的就是「设置描边得翻半天」：常用的挪上去、不用
     * 的收起来，这两件事得凑齐才有用，只让一半分区能收是没意义的。
     */
    const [open, setOpen] = useState(() => panelOpen[key] ?? initial);
    const toggle = (): void => {
        setOpen(was => {
            panelOpen[key] = !was;
            writePref(OPEN_KEY, panelOpen);
            return !was;
        });
    };

    useEffect(() => {
        const el = box.current;
        if (!el) return undefined;
        registerPanel(key, el);
        return () => {
            panelNodes.delete(key);
        };
    }, [key]);

    useLayoutEffect(() => flipPanel(key, box.current));

    /*
     * 只有手柄能拖，标题照旧是折叠开关。
     *
     * 整条标题栏都能拖的话，「点一下想收起来」和「按住想挪走」就得靠位移阈值去
     * 猜，猜错一次就是莫名其妙折叠或者莫名其妙换位。
     */
    const grab = (ev: React.PointerEvent<HTMLElement>): void => {
        // 触屏的 pointerdown 常报 button: -1，严格要 0 会让手指完全按不动。
        if (ev.button > 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        const handle = ev.currentTarget;
        const startY = ev.clientY;
        const el = box.current;
        let moved = false;
        try {
            // 捕获只是为了拖出面板外也不断线；listener 挂在 window 上，捕获失败照样能拖。
            handle.setPointerCapture(ev.pointerId);
        } catch {
            /* 有的输入源不给捕获。 */
        }

        const move = (e: PointerEvent): void => {
            const dy = e.clientY - startY;
            if (!moved) {
                if (Math.abs(dy) < 3) return;
                moved = true;
                dragId = key;
                emit();
            }
            if (el) el.style.transform = `translateY(${dy}px)`;
            aimDrag(e.clientY);
        };
        const stop = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', stop);
            window.removeEventListener('pointercancel', stop);
            if (moved) endDrag(true);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', stop);
        window.addEventListener('pointercancel', stop);
    };

    const marks = [
        open ? '' : ' is-collapsed',
        dragId === key ? ' is-dragging' : '',
        dragId !== null && dragId !== key && dropId === key ? ` is-drop-${dropSide}` : ''
    ].join('');

    return (
        <div className={`p2-group${marks}`} ref={box} style={{order: orderOf(key)}}>
            <div className="p2-group-head">
                <span
                    className="p2-group-grip"
                    role="button"
                    tabIndex={-1}
                    aria-label={i18nT('拖动排序：{title}', {title: i18nT(title)})}
                    title={i18nT('上下拖动可调整分区顺序')}
                    onPointerDown={grab}
                >
                    <svg width="8" height="14" viewBox="0 0 8 14" aria-hidden="true">
                        {[3, 7, 11].map(y => (
                            <React.Fragment key={y}>
                                <circle cx="2.4" cy={y} r="1" fill="currentColor" />
                                <circle cx="5.8" cy={y} r="1" fill="currentColor" />
                            </React.Fragment>
                        ))}
                    </svg>
                </span>
                <button
                    type="button"
                    className={`p2-group-toggle${open ? ' is-open' : ''}`}
                    onClick={toggle}
                    aria-expanded={open}
                >
                    <span className="p2-caret">
                        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                            <path
                                d="M3.5 2l3 3-3 3"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.4"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                            />
                        </svg>
                    </span>
                    <span className="p2-group-title">{i18nT(title)}</span>
                </button>
                <span className="p2-group-right">{right}</span>
            </div>
            {open ? <div className="p2-group-body">{children}</div> : null}
        </div>
    );
};

/**
 * 一个数字框,整框都能左右拖着改值(Blender 那套:拖 = 调值,点一下 = 进编辑)。
 *
 * 拖着改是这类面板里最常用的动作 —— 试圆角多大合适,拖比反复输入快得多,还能边
 * 拖边看。以前只有带内嵌标签的框能拖,大多数用外层 Field 标签的框(比如「圆角」)
 * 就拖不动;现在整框都能拖。拖过 3px 才算拖,没拖动就聚焦输入框让你打字。Shift
 * 精调、Alt 粗调,跟画布上的修饰键一个意思。
 */
export const NumberField: React.FC<{
    value: number | null;
    onChange: (value: number) => void;
    label?: React.ReactNode;
    min?: number;
    max?: number;
    step?: number;
    /** 拖一像素改多少。 */
    scale?: number;
    suffix?: string;
    title?: string;
    disabled?: boolean;
    /**
     * 有范围的数（给了 min 和 max）在框底画一道细线，说现在在范围里的哪儿。
     * 不传就是原样；没有 min / max 时传了也不画。
     */
    track?: boolean;
}> = ({value, onChange, label, min, max, step = 1, scale = 1, suffix, title, disabled, track}) => {
    const [text, setText] = useState<string | null>(null);
    const shown = text ?? (value === null ? '' : String(round(value)));
    const tracked = Boolean(track) && min !== undefined && max !== undefined && max > min && value !== null;
    const trackAt = tracked ? Math.max(0, Math.min(1, ((value as number) - (min as number)) / ((max as number) - (min as number)))) : 0;
    const input = useRef<HTMLInputElement>(null);
    const drag = useRef<{from: number; base: number; moved: boolean} | null>(null);
    const editing = useRef(false);
    const [scrubbing, setScrubbing] = useState(false);
    // 编辑态也挂到 DOM 上（data-editing）：装配面板的快捷键按它判断「正在打字」
    const [typingIn, setTypingIn] = useState(false);

    const clamp = (n: number): number => {
        let out = n;
        if (min !== undefined) {
            out = Math.max(min, out);
        }
        if (max !== undefined) {
            out = Math.min(max, out);
        }
        return out;
    };

    const commit = (raw: string): void => {
        setText(null);
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
            onChange(clamp(parsed));
        }
    };

    return (
        <div
            className={`p2-number${disabled ? ' is-off' : ''}${scrubbing ? ' is-scrub' : ''}${tracked ? ' has-track' : ''}`}
            style={tracked ? {['--p2-track' as string]: `${(trackAt * 100).toFixed(1)}%`} : undefined}
            title={title}
            data-editing={typingIn ? 'true' : undefined}
            onPointerDown={e => {
                if (disabled || value === null) {
                    return;
                }
                // 已经在编辑、又点在输入框上,让它正常选字。
                if (editing.current && e.target === input.current) {
                    return;
                }
                e.preventDefault();
                drag.current = {from: e.clientX, base: value, moved: false};
                (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
            }}
            onPointerMove={e => {
                const d = drag.current;
                if (!d) {
                    return;
                }
                const dx = e.clientX - d.from;
                if (!d.moved && Math.abs(dx) < 3) {
                    return;
                }
                if (!d.moved) {
                    d.moved = true;
                    setScrubbing(true);
                }
                const speed = e.shiftKey ? 0.1 : e.altKey ? 10 : 1;
                onChange(clamp(d.base + (dx * scale * speed)));
            }}
            onPointerUp={e => {
                const d = drag.current;
                drag.current = null;
                (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
                if (d && d.moved) {
                    setScrubbing(false);
                } else if (d) {
                    // 没拖动 = 一次点击,进编辑。
                    editing.current = true;
                    input.current?.focus();
                    input.current?.select();
                }
            }}
        >
            {label === undefined ? null : (
                <span className="p2-number-label">{label}</span>
            )}
            <input
                ref={input}
                type="text"
                inputMode="decimal"
                disabled={disabled}
                value={shown}
                onFocus={() => {
                    editing.current = true;
                    setTypingIn(true);
                }}
                onChange={e => setText(e.target.value)}
                onBlur={e => {
                    editing.current = false;
                    setTypingIn(false);
                    commit(e.target.value);
                }}
                onKeyDown={e => {
                    if (e.key === 'Enter') {
                        commit((e.target as HTMLInputElement).value);
                        (e.target as HTMLInputElement).blur();
                        return;
                    }
                    if (e.key === 'Escape') {
                        setText(null);
                        (e.target as HTMLInputElement).blur();
                        return;
                    }
                    // 上下键调值，是这类面板的标配。
                    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && value !== null) {
                        e.preventDefault();
                        const by = (e.key === 'ArrowUp' ? 1 : -1) *
                            (e.shiftKey ? step * 10 : step);
                        onChange(clamp(value + by));
                    }
                    e.stopPropagation();
                }}
            />
            {suffix ? <span className="p2-number-suffix">{suffix}</span> : null}
        </div>
    );
};

const round = (n: number): number => Math.round(n * 100) / 100;

/**
 * 有明确上下限的数旁边那根滑杆，和数字框放在同一行（SliderField）。
 *
 * 数字框横拖要先知道「能拖」，而且看不出离两头还有多远；滑杆一眼看出范围，点哪儿到哪儿。
 * 不用原生 range：浏览器默认的又胖又不是这套样子。按住拖动的这一段只记一步撤销 ——
 * useEditor 的 held 在窗口捕获阶段认 pointerdown，同一次按住里的改动并进同一步。
 * 值不一致（多选）时只画轨道，不画把手。
 */
const KNOB_INSET = 6;

export const Slider: React.FC<{
    value: number | null;
    min: number;
    max: number;
    step?: number;
    onChange: (value: number) => void;
    disabled?: boolean;
    title?: string;
}> = ({value, min, max, step = 1, onChange, disabled, title}) => {
    const box = useRef<HTMLDivElement>(null);
    const [dragging, setDragging] = useState(false);
    const span = max - min;
    const at = value === null || !(span > 0) ? null : Math.max(0, Math.min(1, (value - min) / span));
    // 跨过 0 的量程（色相 -180–180）从 0 那里往两边亮，不从最左边亮起。
    const zero = min < 0 && max > 0 ? -min / span : 0;
    const lo = Math.min(zero, at ?? zero);
    const hi = Math.max(zero, at ?? zero);
    const snap = (n: number): number => {
        const stepped = step > 0 ? min + (Math.round((n - min) / step) * step) : n;
        return round(Math.max(min, Math.min(max, stepped)));
    };
    const pick = (clientX: number): void => {
        const rect = box.current?.getBoundingClientRect();
        // 轨道两头各缩进半个把手（CSS 里的 6px），把手中心落在指针下。
        const width = rect ? rect.width - (2 * KNOB_INSET) : 0;
        if (!rect || width <= 0 || !(span > 0)) return;
        const next = snap(min + (Math.max(0, Math.min(1, (clientX - rect.left - KNOB_INSET) / width)) * span));
        if (next !== value) onChange(next);
    };
    return (
        <div
            ref={box}
            className={`p2-slider${disabled ? ' is-off' : ''}${dragging ? ' is-drag' : ''}`}
            role="slider"
            tabIndex={disabled ? -1 : 0}
            title={title}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={value ?? undefined}
            aria-disabled={disabled || undefined}
            style={{
                ['--p2-slider-lo' as string]: `${(lo * 100).toFixed(2)}%`,
                ['--p2-slider-hi' as string]: `${(hi * 100).toFixed(2)}%`,
                ['--p2-slider-at' as string]: (at ?? 0).toFixed(4)
            }}
            onPointerDown={e => {
                // 不 preventDefault：让浏览器照常把焦点给它（方向键接着能调），鼠标点的不画焦点环。
                if (disabled || e.button !== 0) return;
                (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                setDragging(true);
                pick(e.clientX);
            }}
            onPointerMove={e => {
                if (dragging) pick(e.clientX);
            }}
            onPointerUp={e => {
                (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
                setDragging(false);
            }}
            onPointerCancel={() => setDragging(false)}
            onKeyDown={e => {
                if (disabled) return;
                const by = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 :
                    e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
                if (!by && e.key !== 'Home' && e.key !== 'End') return;
                e.preventDefault();
                e.stopPropagation();
                const base = value ?? min;
                onChange(e.key === 'Home' ? min : e.key === 'End' ? max :
                    snap(base + (by * (e.shiftKey ? step * 10 : step))));
            }}
        >
            <span className="p2-slider-rail" />
            {at === null ? null : <span className="p2-slider-knob" />}
        </div>
    );
};

/**
 * 标签 + 滑杆 + 数字框，一行。数字框收窄成固定宽度，滑杆吃剩下的地方；数字框照旧能打字、
 * 能横拖。`sliderMax` 只管滑杆的量程，数字框可以比它填得更大（圆角就是这样：滑杆到
 * 短边的一半为止，再大的数照样能打进去）。
 */
export const SliderField: React.FC<{
    label: React.ReactNode;
    value: number | null;
    min: number;
    max: number;
    /** 滑杆的上限，默认就是 max。 */
    sliderMax?: number;
    step?: number;
    scale?: number;
    suffix?: string;
    title?: string;
    disabled?: boolean;
    onChange: (value: number) => void;
    /** 跟在数字框后面的东西（比如「应用」按钮）。 */
    children?: React.ReactNode;
}> = ({label, value, min, max, sliderMax, step, scale, suffix, title, disabled, onChange, children}) => (
    <div className="p2-field has-slider" title={title}>
        <span className="p2-field-label">{label}</span>
        <Slider
            value={value === null ? null : Math.min(value, sliderMax ?? max)}
            min={min}
            max={sliderMax ?? max}
            step={step}
            disabled={disabled}
            onChange={onChange}
        />
        <NumberField
            value={value}
            min={min}
            max={Number.isFinite(max) ? max : undefined}
            step={step}
            scale={scale}
            suffix={suffix}
            disabled={disabled}
            onChange={onChange}
        />
        {children}
    </div>
);

/**
 * 颜色格。
 *
 * 点色块开系统取色器，右边可以直接打十六进制 —— 设计稿上的颜色多半是抄一串
 * 十六进制过来，能粘贴比只能点选重要得多。
 */
export const ColourField: React.FC<{
    value: string;
    onChange: (value: string) => void;
    /** 一并显示和编辑透明度。 */
    alpha?: number;
    onAlpha?: (alpha: number) => void;
    /**
     * 拾色器里颜色和透明度一起变时，**一次**回调。
     *
     * 传了 onAlpha 的地方（填充行、效果行）颜色和透明度是分开存的。以前拾色器一
     * 动就先 onChange(颜色) 再 onAlpha(透明度)，两次回调都从同一个旧的 fill 闭包
     * 算新值 —— 第二次把第一次改的颜色又用旧颜色盖了回去，用户看到的是「调色板
     * 改了颜色没生效」。有 onPick 就只调它，由调用方一次写完两样。
     */
    onPick?: (hex: string, alpha: number) => void;
    disabled?: boolean;
    /** 多选时几个图形颜色不一样：色块画斜纹、色值留空，改了就是全部设成新值。 */
    mixed?: boolean;
}> = ({value, onChange, alpha, onAlpha, onPick, disabled, mixed}) => {
    const {hex, opacity} = splitColour(value);
    const [text, setText] = useState<string | null>(null);
    const [picking, setPicking] = useState<DOMRect | null>(null);
    const chip = useRef<HTMLButtonElement>(null);

    return (
        <div className={`p2-colour${disabled ? ' is-off' : ''}`}>
            {/*
              * 颜色铺在里层，棋盘格留在外层 —— 半透明的颜色要能看出来是半
              * 透明的，直接给外层上色会把格子盖掉。点开自己实现的 HSV 拾色器。
              */}
            <button
                ref={chip}
                type="button"
                className="p2-colour-chip"
                disabled={disabled}
                onClick={() => setPicking(
                    picking ? null : chip.current?.getBoundingClientRect() ?? null
                )}
            >
                <span
                    className="p2-colour-chip-fill"
                    style={{background: mixed
                        ? 'repeating-linear-gradient(135deg, #8a8f99 0 3px, #d5d8de 3px 6px)'
                        : value}}
                />
            </button>
            {picking ? (
                <ColourPicker
                    /*
                     * 取色器里总是能调透明度。
                     *
                     * 以前外面有那个 % 框时就把它藏了，因为看着重复；可那个 % 框在窄
                     * 面板里会被挤成一条缝，于是两处都没了 —— 颜色明明带着透明通道，
                     * 却无处可改。透明度本就是颜色的一部分，在取色器里调最自然，外面
                     * 那个框只是个快捷方式。
                     */
                    // 不透明度可能存在外面（fill.opacity），得先合回颜色里，
                    // 不然取色器一打开就显示成不透明的。
                    value={onAlpha ? joinColour(hex, alpha ?? opacity) : value}
                    onChange={next => {
                        // onAlpha 存在时，不透明度归它管（有些地方存在 fill.opacity
                        // 而不是颜色里），否则两边各写各的会打架。
                        if (!onAlpha) {
                            onChange(next);
                            return;
                        }
                        const split = splitColour(next);
                        if (onPick) {
                            onPick(split.hex, split.opacity);
                            return;
                        }
                        onChange(joinColour(split.hex, 1));
                        onAlpha(split.opacity);
                    }}
                    anchor={picking}
                    onClose={() => setPicking(null)}
                />
            ) : null}
            <input
                className="p2-colour-hex"
                disabled={disabled}
                value={text ?? (mixed ? '' : hex.replace('#', '').toUpperCase())}
                onChange={e => setText(e.target.value)}
                onBlur={e => {
                    setText(null);
                    const clean = normaliseHex(e.target.value);
                    if (clean) {
                        onChange(joinColour(clean, opacity));
                    }
                }}
                onKeyDown={e => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                        (e.target as HTMLInputElement).blur();
                    }
                }}
            />
            {onAlpha ? (
                <NumberField
                    value={mixed ? null : Math.round((alpha ?? opacity) * 100)}
                    min={0}
                    max={100}
                    scale={0.5}
                    suffix="%"
                    onChange={n => onAlpha(n / 100)}
                />
            ) : null}
        </div>
    );
};

export const splitColour = (colour: string): {hex: string; opacity: number} => {
    const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i
        .exec(colour);
    if (rgba) {
        const to = (n: string): string =>
            Math.max(0, Math.min(255, Math.round(Number(n)))).toString(16).padStart(2, '0');
        return {
            hex: `#${to(rgba[1])}${to(rgba[2])}${to(rgba[3])}`,
            opacity: rgba[4] === undefined ? 1 : Number(rgba[4])
        };
    }
    const eight = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(colour);
    if (eight) {
        return {hex: `#${eight[1]}`, opacity: parseInt(eight[2], 16) / 255};
    }
    const three = /^#([0-9a-f]{3})$/i.exec(colour);
    if (three) {
        return {
            hex: `#${three[1].split('').map(c => c + c).join('')}`,
            opacity: 1
        };
    }
    return {hex: /^#[0-9a-f]{6}$/i.test(colour) ? colour : '#000000', opacity: 1};
};

export const joinColour = (hex: string, opacity: number): string => {
    if (opacity >= 1) {
        return hex;
    }
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${Math.round(opacity * 1000) / 1000})`;
};

const normaliseHex = (raw: string): string | null => {
    const clean = raw.trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(clean)) {
        return `#${clean.split('').map(c => c + c).join('')}`;
    }
    if (/^[0-9a-f]{6}$/i.test(clean)) {
        return `#${clean}`;
    }
    return null;
};

/** 一排互斥的小按钮，比下拉快，占的地方也小。 */
export const Segmented = <T extends string>({value, options, onChange, title, disabled}: {
    /** null：多选时几个图形的值不一样，哪颗都不亮。 */
    value: T | null;
    options: {value: T; label: React.ReactNode; title?: string}[];
    onChange: (value: T) => void;
    title?: string;
    disabled?: boolean;
}): React.ReactElement => (
    <div className={`p2-seg${disabled ? ' is-off' : ''}`} title={title}>
        {options.map(option => (
            <button
                type="button"
                key={option.value}
                className={value === option.value ? 'is-on' : ''}
                title={option.title}
                aria-pressed={value === option.value}
                disabled={disabled}
                onClick={() => onChange(option.value)}
            >{option.label}</button>
        ))}
    </div>
);

/**
 * 自己实现的下拉,不用浏览器原生的 —— 原生 `<select>` 的选项菜单是操作系统画的,
 * 深色主题下白底白字直接看不见。这个用 portal 挂到 body 上(免得被面板的 overflow
 * 裁掉),深色毛玻璃菜单;空间不够就往上弹,选项多了菜单内部滚。
 */
export const Select = <T extends string>({value, options, onChange, className, disabled}: {
    value: T;
    options: {value: T; label: string}[];
    onChange: (value: T) => void;
    /** 触发按钮的类名,默认 p2-select。 */
    className?: string;
    disabled?: boolean;
}): React.ReactElement => {
    const [open, setOpen] = useState(false);
    const btn = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<React.CSSProperties>({});
    const current = options.find(o => o.value === value);

    const place = (): void => {
        const r = btn.current?.getBoundingClientRect();
        if (!r) {
            return;
        }
        const below = window.innerHeight - r.bottom;
        const above = r.top;
        const drop = below >= 200 || below >= above;
        const room = Math.max(120, (drop ? below : above) - 12);
        setPos(drop
            ? {left: r.left, top: r.bottom + 4, minWidth: r.width, maxHeight: room}
            : {left: r.left, bottom: window.innerHeight - r.top + 4, minWidth: r.width, maxHeight: room});
    };

    useEffect(() => {
        if (!open) {
            return undefined;
        }
        const onDown = (e: PointerEvent): void => {
            const t = e.target as Node;
            if (btn.current?.contains(t) || menu.current?.contains(t)) {
                return;
            }
            setOpen(false);
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                setOpen(false);
            }
        };
        const reflow = (): void => setOpen(false);
        /*
         * 面板滚动时关掉,免得菜单飘在错位置 —— 但菜单自己滚不算。
         *
         * 选项多的时候菜单内部是能滚的,而滚动事件一路 capture 到 window 上和面板滚
         * 动长得一模一样,照单全收的结果是:鼠标停在菜单上滑一下滚轮,菜单就没了。
         */
        const onScroll = (e: Event): void => {
            if (menu.current?.contains(e.target as Node)) {
                return;
            }
            setOpen(false);
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('resize', reflow);
        window.addEventListener('scroll', onScroll, true);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('resize', reflow);
            window.removeEventListener('scroll', onScroll, true);
        };
    }, [open]);

    /*
     * 菜单短到不用滚的时候,滚轮别漏到底下的面板去。
     *
     * 漏过去面板就滚,面板一滚菜单就关 —— 用户看见的是「鼠标在菜单上滑滚轮,菜单没
     * 了」。菜单自己能滚时照常滚,滚到头也不往下传（CSS 里的 overscroll-behavior）。
     * 只能用原生监听:React 的 onWheel 是被动的,里面 preventDefault 不算数。
     */
    useEffect(() => {
        const el = menu.current;
        if (!open || !el) {
            return undefined;
        }
        const onWheel = (e: WheelEvent): void => {
            if (el.scrollHeight <= el.clientHeight) {
                e.preventDefault();
            }
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
    }, [open]);

    return (
        <>
            <button
                ref={btn}
                type="button"
                className={`${className ?? 'p2-select'}${open ? ' is-open' : ''}${disabled ? ' is-off' : ''}`}
                disabled={disabled}
                onClick={() => {
                    if (!open) {
                        place();
                    }
                    setOpen(o => !o);
                }}
            >
                <span className="p2-select-value">{current?.label ?? ''}</span>
                <LuChevronDown className="p2-select-chev" size={14} />
            </button>
            {open ? createPortal(
                <div ref={menu} className="p2-select-menu" style={pos}>
                    {options.map(o => (
                        <button
                            type="button"
                            key={o.value}
                            className={`p2-select-opt${o.value === value ? ' is-on' : ''}`}
                            onClick={() => {
                                onChange(o.value);
                                setOpen(false);
                            }}
                        >{o.label}</button>
                    ))}
                </div>,
                document.body
            ) : null}
        </>
    );
};

export const IconButton: React.FC<{
    title: string;
    onClick: () => void;
    children: React.ReactNode;
    on?: boolean;
    disabled?: boolean;
}> = ({title, onClick, children, on, disabled}) => (
    <button
        type="button"
        className={`p2-icon${on ? ' is-on' : ''}`}
        title={title}
        disabled={disabled}
        onClick={onClick}
    >{children}</button>
);

/** 一条一条的属性行里，右边那个眼睛和减号。 */
export const RowActions: React.FC<{
    on: boolean;
    onToggle: () => void;
    onRemove: () => void;
}> = ({on, onToggle, onRemove}) => (
    <span className="p2-row-actions">
        <IconButton title={on ? i18nT('隐藏') : i18nT('显示')} on={!on} onClick={onToggle}>
            {on ? <LuEye size={14} /> : <LuEyeOff size={14} />}
        </IconButton>
        <IconButton title={i18nT('移除')} onClick={onRemove}>
            <LuMinus size={14} />
        </IconButton>
    </span>
);

/** 面板里用得到的图标，画出来的。 */
export const icons = {
    italic: (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path
                d="M5 2.5h4M3 9.5h4M7 2.5L5 9.5"
                fill="none"
                stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"
            />
        </svg>
    ),
    plus: (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path
                d="M6 2.5v7M2.5 6h7"
                stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"
            />
        </svg>
    ),
    alignLeft: bars([[0, 0, 1, 10], [2.5, 2, 7, 2.4], [2.5, 6, 4.5, 2.4]]),
    alignCentreX: bars([[5, 0, 1, 10], [1.5, 2, 8, 2.4], [3, 6, 5, 2.4]]),
    alignRight: bars([[10, 0, 1, 10], [2, 2, 7, 2.4], [4.5, 6, 4.5, 2.4]]),
    alignTop: bars([[0, 0, 10, 1], [2, 2.5, 2.4, 7], [6, 2.5, 2.4, 4.5]]),
    alignCentreY: bars([[0, 5, 10, 1], [2, 1.5, 2.4, 8], [6, 3, 2.4, 5]]),
    alignBottom: bars([[0, 10, 10, 1], [2, 2, 2.4, 7], [6, 4.5, 2.4, 4.5]]),
    flipH: (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M6 1v10" stroke="currentColor" strokeWidth="1.1" strokeDasharray="2 1.6" />
            <path d="M4.4 3L1.6 6l2.8 3zM7.6 3l2.8 3-2.8 3z" fill="currentColor" />
        </svg>
    ),
    flipV: (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M1 6h10" stroke="currentColor" strokeWidth="1.1" strokeDasharray="2 1.6" />
            <path d="M3 4.4L6 1.6l3 2.8zM3 7.6L6 10.4l3-2.8z" fill="currentColor" />
        </svg>
    )
};

function bars(rects: [number, number, number, number][]): React.ReactElement {
    return (
        <svg width="12" height="12" viewBox="0 0 11 11" aria-hidden="true">
            {rects.map((r, i) => (
                <rect
                    key={i}
                    x={r[0]} y={r[1]} width={r[2]} height={r[3]}
                    rx={i === 0 ? 0.5 : 0.8}
                    fill="currentColor"
                    opacity={i === 0 ? 1 : 0.65}
                />
            ))}
        </svg>
    );
}

/*
 * 面板容器的 ref。
 *
 * 这里原来挂了一个 keydown 的 stopPropagation，想的是别让面板里打的字漏给画
 * 布的快捷键。那是错的：React 18 把事件监听装在根容器上，事件从 input 冒到这
 * 个 div 就被拦下来，根本到不了根容器 —— 于是数字框自己的 onKeyDown 一次都
 * 没跑过，回车和上下键在整个面板里都是死的。
 *
 * 画布那边的全局监听本来就会在焦点落在输入框里时让开，不需要这一层。
 */
export const useStopKeys = (): React.RefObject<HTMLDivElement> => useRef<HTMLDivElement>(null);

/* 确认框 ----------------------------------------------------------------- */

/*
 * 问过一次就别再问的那些确认。
 *
 * 和面板折叠、画布底色一样，是「这个人在这台机器上怎么用」的偏好，不进作品。
 * 按问题分别记，不做一个总开关 —— 关掉「转曲前问一句」不该顺手把以后别的确认
 * 也一起关掉，那种开关用户按下去之后就再也找不回来了。
 */
const DONT_ASK_KEY = 'paint2.dontAsk';

/** 这件事还要不要先问一句。 */
export const shouldAsk = (key: string): boolean =>
    readPref<Record<string, boolean>>(DONT_ASK_KEY, {})[key] !== true;

/** 勾了「不再提示」。 */
export const stopAsking = (key: string): void => {
    writePref(DONT_ASK_KEY, {
        ...readPref<Record<string, boolean>>(DONT_ASK_KEY, {}),
        [key]: true
    });
};

/**
 * 「真的要这么做吗」。
 *
 * 和 `ui/ChoiceDialog` 是两回事：那个是「已经改完了，你要哪一种结果」，所以
 * 没有取消；这个是**动手之前**拦一下，所以取消必须在，而且要能记住「别再问」。
 *
 * 骨架借 `name-dialog.css`，外观和改名、共用资源那两个框一致 —— 同一个编辑器
 * 里冒出三种长相不同的对话框，用户要先认一遍这是什么东西。
 */
export const ConfirmDialog: React.FC<{
    title: string;
    body: React.ReactNode;
    confirmLabel: string;
    cancelLabel?: string;
    /** 给了才画「不再提示」。勾上并确认后，这个 key 就不再问了。 */
    rememberKey?: string;
    onConfirm: (remember: boolean) => void;
    onCancel: () => void;
}> = ({title, body, confirmLabel, cancelLabel = i18nT('取消'), rememberKey, onConfirm, onCancel}) => {
    const primary = useRef<HTMLButtonElement>(null);
    const [remember, setRemember] = useState(false);
    /** 只回答一次：连按两下回车不能算两次。 */
    const answered = useRef(false);

    const finish = (yes: boolean): void => {
        if (answered.current) {
            return;
        }
        answered.current = true;
        if (yes) {
            if (remember && rememberKey) {
                stopAsking(rememberKey);
            }
            onConfirm(remember);
        } else {
            onCancel();
        }
    };

    useEffect(() => {
        primary.current?.focus();
    }, []);

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                finish(false);
            } else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
                // 焦点在按钮上时让浏览器自己触发 click，免得一次回车算两次。
                e.preventDefault();
                e.stopPropagation();
                finish(true);
            }
        };
        // 捕获阶段：要抢在画布和 dock 的全局键之前。
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [remember, rememberKey]);

    return createPortal(
        <div className="name-dialog-backdrop" role="presentation">
            <div
                className="name-dialog"
                role="alertdialog"
                aria-modal="true"
                aria-label={title}
                style={{width: 'min(360px, 90vw)'}}
                onMouseDown={e => e.stopPropagation()}
            >
                <div className="name-dialog-head">{title}</div>
                <div className="name-dialog-label" style={{lineHeight: '18px'}}>{body}</div>
                <div className="name-dialog-foot p2-confirm-foot">
                    {rememberKey ? (
                        <label className="p2-confirm-remember">
                            <input
                                type="checkbox"
                                checked={remember}
                                onChange={e => setRemember(e.currentTarget.checked)}
                            />
                            {i18nT('不再提示')}
                        </label>
                    ) : <span />}
                    <span className="p2-confirm-buttons">
                        <button type="button" className="is-ghost" onClick={() => finish(false)}>
                            {cancelLabel}
                        </button>
                        <button
                            type="button"
                            ref={primary}
                            className="is-primary"
                            onClick={() => finish(true)}
                        >{confirmLabel}</button>
                    </span>
                </div>
            </div>
        </div>,
        document.body
    );
};
