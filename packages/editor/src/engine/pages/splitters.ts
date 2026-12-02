import {useEffect, type RefObject} from 'react';
import {uiPx} from '@/ui/uiScale';
import './splitters.css';

/**
 * 装配编辑器整页接管的几页（动画、光与粒子、碰撞）栏宽 / 底栏高度可以拖。
 *
 * 做法：在页根（一张 CSS 网格）里放几根把手，每根管一个 CSS 变量（`--rig-left` 这种），网格的列宽 / 行高写成
 * `var(--rig-left, 默认值)`。没拖过就不写变量，各页按页宽分档的默认值照旧；拖过的值存在本机，按页记。
 * 把手自己是网格的子元素，用 grid-area 贴在那一栏的边上（各页的 CSS 写位置），不用 JS 算坐标。
 * 双击把手恢复这一根的默认值。存的是去掉界面缩放（--g-ui）之后的数，换了界面大小比例不变。
 */

export interface SplitSpec {
    /** 存档里的名字，也是把手的类名后缀：`rig-split is-left`。 */
    id: string;
    cssVar: string;
    /** x：拖左右改宽；y：拖上下改高。 */
    axis: 'x' | 'y';
    /** 往右 / 往下拖是变大（1）还是变小（-1）：左栏 1，右栏 -1，底栏 -1。 */
    sign: 1 | -1;
    /** 现在多大（按下那一刻量）。 */
    measure: (root: HTMLElement) => number;
    min: number;
    /** 最大：通常是「页的宽 / 高减去中间至少要留的」。 */
    max: (root: HTMLElement) => number;
}

const KEY = 'gandi3.rig.panes';

type Store = Record<string, Record<string, number>>;

const load = (): Store => {
    try {
        const raw = localStorage.getItem(KEY);
        const v = raw ? JSON.parse(raw) : null;
        return v && typeof v === 'object' ? v : {};
    } catch {
        return {};
    }
};

const save = (s: Store): void => {
    try {
        localStorage.setItem(KEY, JSON.stringify(s));
    } catch {
        // 存不下就只在这一次有效
    }
};

/** 把一页存过的栏宽写回页根（页每次重挂都要调一次）。 */
const applySaved = (root: HTMLElement, page: string, specs: SplitSpec[]): void => {
    const saved = load()[page] ?? {};
    for (const s of specs) {
        const v = saved[s.id];
        if (typeof v === 'number' && Number.isFinite(v)) {
            root.style.setProperty(s.cssVar, `${Math.round(v * uiPx(1))}px`);
        } else {
            root.style.removeProperty(s.cssVar);
        }
    }
};

/** 清掉一页拖过的所有栏宽（「恢复默认布局」）。 */
export const resetPanes = (root: HTMLElement | null, page: string, specs: SplitSpec[]): void => {
    const all = load();
    delete all[page];
    save(all);
    if (root) {
        applySaved(root, page, specs);
    }
};

export const hasSavedPanes = (page: string): boolean => Object.keys(load()[page] ?? {}).length > 0;

/**
 * 给页根装把手。返回拆掉的函数。React 页用下面的 `useSplitters`，碰撞页（手写 DOM）直接调这个。
 * 页根重渲染时 React 不会动这些把手（它们不在 React 的子节点里，但页根的子节点表 React 只按自己的认）——
 * 所以把手插在最后，且页根不能用 key 换掉；换了就再装一次。
 */
export const installSplitters = (root: HTMLElement, page: string, specs: SplitSpec[]): (() => void) => {
    applySaved(root, page, specs);
    const handles: HTMLElement[] = [];
    for (const s of specs) {
        const h = document.createElement('div');
        h.className = `rig-split is-${s.id} is-${s.axis}`;
        h.setAttribute('role', 'separator');
        h.setAttribute('aria-orientation', s.axis === 'x' ? 'vertical' : 'horizontal');
        h.addEventListener('pointerdown', e => {
            if (e.button !== 0) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            const start = s.axis === 'x' ? e.clientX : e.clientY;
            const base = s.measure(root);
            const hi = Math.max(s.min, s.max(root));
            let now = base;
            h.setPointerCapture(e.pointerId);
            h.classList.add('is-dragging');
            root.classList.add('is-splitting', s.axis === 'x' ? 'is-splitting-x' : 'is-splitting-y');
            const move = (ev: PointerEvent): void => {
                const d = ((s.axis === 'x' ? ev.clientX : ev.clientY) - start) * s.sign;
                now = Math.round(Math.min(hi, Math.max(s.min, base + d)));
                root.style.setProperty(s.cssVar, `${now}px`);
            };
            const up = (): void => {
                h.removeEventListener('pointermove', move);
                h.removeEventListener('pointerup', up);
                h.removeEventListener('pointercancel', up);
                h.classList.remove('is-dragging');
                root.classList.remove('is-splitting', 'is-splitting-x', 'is-splitting-y');
                if (now !== base) {
                    const all = load();
                    all[page] = {...(all[page] ?? {}), [s.id]: now / uiPx(1)};
                    save(all);
                }
            };
            h.addEventListener('pointermove', move);
            h.addEventListener('pointerup', up);
            h.addEventListener('pointercancel', up);
        });
        h.addEventListener('dblclick', () => {
            const all = load();
            if (all[page]) {
                delete all[page][s.id];
                save(all);
            }
            root.style.removeProperty(s.cssVar);
        });
        root.append(h);
        handles.push(h);
    }
    return () => {
        for (const h of handles) {
            h.remove();
        }
    };
};

export const useSplitters = (ref: RefObject<HTMLElement>, page: string, specs: SplitSpec[], deps: unknown[] = []): void => {
    useEffect(() => {
        const root = ref.current;
        if (!root) {
            return undefined;
        }
        return installSplitters(root, page, specs);
        // specs 是每页的常量表；deps 由页给（页根换了元素时重装）
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ref, page, ...deps]);
};

/** 量一栏现在的宽 / 高：按类名找页根下的那一栏。 */
const sizeOf = (root: HTMLElement, sel: string, axis: 'x' | 'y'): number => {
    const el = root.querySelector<HTMLElement>(`:scope > ${sel}`);
    if (!el) {
        return 0;
    }
    const r = el.getBoundingClientRect();
    return axis === 'x' ? r.width : r.height;
};

/** 光与粒子页、动画页（同一套 .fx 网格）：左栏、右栏，有底栏时还有底栏。 */
export const FX_SPLITS: SplitSpec[] = [
    {id: 'left', cssVar: '--rig-left', axis: 'x', sign: 1, min: 160,
        measure: r => sizeOf(r, '.fx-left', 'x'),
        max: r => r.clientWidth - sizeOf(r, '.fx-right', 'x') - 320},
    {id: 'right', cssVar: '--rig-right', axis: 'x', sign: -1, min: 200,
        measure: r => sizeOf(r, '.fx-right', 'x'),
        max: r => r.clientWidth - sizeOf(r, '.fx-left', 'x') - 320}
];

export const ANIM_SPLITS: SplitSpec[] = [
    ...FX_SPLITS,
    {id: 'bottom', cssVar: '--rig-bottom', axis: 'y', sign: -1, min: 96,
        measure: r => sizeOf(r, '.anim-bottom', 'y'),
        max: r => r.clientHeight - 42 - 140}
];

/** 粒子效果页：左栏（层与参数）、右栏（检视器，混合模式那排五个选项至少要 280）。 */
export const PARTICLE_SPLITS: SplitSpec[] = [
    {id: 'left', cssVar: '--rig-left', axis: 'x', sign: 1, min: 180,
        measure: r => sizeOf(r, '.ped-left', 'x'),
        max: r => r.clientWidth - sizeOf(r, '.ped-right', 'x') - 320},
    {id: 'right', cssVar: '--rig-right', axis: 'x', sign: -1, min: 280,
        measure: r => sizeOf(r, '.ped-right', 'x'),
        max: r => r.clientWidth - sizeOf(r, '.ped-left', 'x') - 320}
];

/** 碰撞页：造型树、右栏。 */
export const COLLISION_SPLITS: SplitSpec[] = [
    {id: 'left', cssVar: '--rig-left', axis: 'x', sign: 1, min: 150,
        measure: r => sizeOf(r, '.cbox-pg-left', 'x'),
        max: r => r.clientWidth - sizeOf(r, '.cbox-pg-right', 'x') - 380},
    {id: 'right', cssVar: '--rig-right', axis: 'x', sign: -1, min: 200,
        measure: r => sizeOf(r, '.cbox-pg-right', 'x'),
        max: r => r.clientWidth - sizeOf(r, '.cbox-pg-left', 'x') - 380}
];
