/**
 * 工作区上的调试视觉：积木热度发光、断点标记、当前暂停块的脉冲、跳到某块。
 *
 * 不改积木库。发光靠在积木自己的 svg 根上写 `filter: drop-shadow(...)`（带过渡，颜色
 * 和强度都可调）；断点标记画在注入容器上面的一层 div 里，位置每帧按积木矩形算；
 * 当前块用一个 class 配 CSS 动画做呼吸。工作区靠 dragBridge 里登记过的那几个找。
 */
import {forEachWorkspace} from '@/blocks/dragBridge';
import {revealBlock} from '@/blocks/reveal';
import {engine} from '@/vm/engine';
import {t as i18nT} from '@/i18n';
import {originalCodeTargetId, requestCodeNavigation} from '@/codemode/navigation';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface GlowSettings {
    /** 热度颜色（最热那一端） */
    heat: string;
    /** 当前暂停块的颜色 */
    current: string;
    /** 断点标记颜色 */
    breakpoint: string;
    /** 发光强度 0.2..2 */
    intensity: number;
    /** 是否显示热度 */
    showHeat: boolean;
    /** 是否在积木旁标出每条线程此刻运行到哪 */
    showRunning: boolean;
}

const KEY = 'gandi3.debug.glow';
const DEFAULTS: GlowSettings = {heat: '#ff5b3d', current: '#ffd166', breakpoint: '#ff4d6d', intensity: 1, showHeat: true, showRunning: true};

let settings: GlowSettings = (() => {
    try {
        const raw = localStorage.getItem(KEY);
        return raw ? {...DEFAULTS, ...JSON.parse(raw)} : {...DEFAULTS};
    } catch {
        return {...DEFAULTS};
    }
})();

const listeners = new Set<() => void>();
export const onGlowSettings = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};
export const glowSettings = (): GlowSettings => settings;
export const setGlowSettings = (patch: Partial<GlowSettings>): void => {
    settings = {...settings, ...patch};
    applied.clear();
    try {
        localStorage.setItem(KEY, JSON.stringify(settings));
    } catch {
        // 记不住也无妨
    }
    repaintHeat();
    repaintCurrent();
    syncMarks();
    for (const fn of [...listeners]) {
        fn();
    }
};

/* ---- 调试视图共用解释模式 ---------------------------------------------- */

// 两个代码窗口和调试面板不能各自恢复编译器：真实断点还在时恢复会让它们失效。
let breakpointModeUsers = 0;
let restoreBreakpointCompiled = false;
let offBreakpointMode: (() => void) | null = null;

export const syncBreakpointMode = (): void => {
    const dbg = engine.vm.runtime.debugger;
    if (!dbg) return;
    const need = dbg.breakpoints.size > 0 || dbg.dataBreakpoints.size > 0 || dbg.eventBreakpoints.size > 0 ||
        dbg.breakOnError || dbg.stepRequest || dbg.pausedAt;
    if (need && engine.isCompiled()) {
        restoreBreakpointCompiled = true;
        engine.setCompiled(false);
    } else if (!need && restoreBreakpointCompiled) {
        restoreBreakpointCompiled = false;
        engine.setCompiled(true);
    }
};

/** 最后一个视图退出会卸监听，但仍有真实断点时保持解释模式；下次挂载/清空断点再恢复。 */
export const acquireBreakpointMode = (): (() => void) => {
    if (++breakpointModeUsers === 1) {
        const rt = engine.vm.runtime;
        const events = ['DEBUGGER_BREAKPOINTS_CHANGED', 'DEBUGGER_PAUSED', 'DEBUGGER_RESUMED', 'DEBUGGER_STEPPING'];
        for (const name of events) rt.on(name, syncBreakpointMode);
        offBreakpointMode = () => { for (const name of events) rt.off(name, syncBreakpointMode); };
    }
    syncBreakpointMode();
    let disposed = false;
    return () => {
        if (disposed) return;
        disposed = true;
        if (--breakpointModeUsers === 0) {
            syncBreakpointMode();
            offBreakpointMode?.();
            offBreakpointMode = null;
        }
    };
};

/* ---- 找积木 ------------------------------------------------------------ */

const blockSvg = (blockId: string): {svg: SVGGElement; ws: Any} | null => {
    let found: {svg: SVGGElement; ws: Any} | null = null;
    forEachWorkspace(ws => {
        if (found || !ws || ws.isFlyout) {
            return;
        }
        const block = ws.getBlockById && ws.getBlockById(blockId);
        if (block && block.getSvgRoot) {
            const svg = block.getSvgRoot();
            if (svg && document.contains(svg)) {
                found = {svg, ws};
            }
        }
    });
    return found;
};

/**
 * 找要跳过去的那块。不能用 {@link blockSvg}：滚出视口的脚本 SVG 会被裁剪摘出文档，
 * 而要跳的多半正是这种积木 —— 那样会一直找不到，角色切过去了镜头却不动。
 * 这里改看工作区还在不在文档里，防的是已经销毁的工作区。
 */
const jumpHit = (blockId: string): {svg: SVGGElement; ws: Any} | null => {
    let found: {svg: SVGGElement; ws: Any} | null = null;
    forEachWorkspace(ws => {
        if (found || !ws || ws.isFlyout || !document.contains(ws.getInjectionDiv?.() ?? null)) {
            return;
        }
        const svg = ws.getBlockById?.(blockId)?.getSvgRoot?.();
        if (svg) {
            found = {svg, ws};
        }
    });
    return found;
};

/**
 * 真正上 filter 的元素：积木自己的那条外形 path。
 * 挂在 g 根上的话阴影会连里面嵌着的子积木一起罩住，整段脚本糊成一团光。
 */
const glowTarget = (svg: SVGGElement): SVGElement => (svg.querySelector(':scope > path.blocklyPath, :scope > path.blocklyBlockBackground') as SVGElement | null) || svg;

/* ---- 热度 -------------------------------------------------------------- */

let heat = new Map<string, number>();
let heatMax = 0;
const painted = new Set<string>();
/** 上次给每块写的热度，没怎么变就不再碰样式：改一次 filter 整张工作区都要重画 */
const applied = new Map<string, {k: number; halo: boolean}>();
/** 只给最热的这几块加柔光（filter 贵），其余只描边 */
const HALO_MAX = 12;

const hex2rgb = (hex: string): [number, number, number] => {
    const m = hex.replace('#', '');
    const n = parseInt(m.length === 3 ? m.split('').map(c => c + c).join('') : m, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

const repaintHeat = (): void => {
    const [r, g, b] = hex2rgb(settings.heat);
    const next = new Set<string>();
    if (settings.showHeat && heatMax > 0) {
        const ranked = [...heat.entries()].sort((a, b) => b[1] - a[1]);
        ranked.forEach(([id, ms], rank) => {
            const k = Math.min(1, ms / heatMax);
            // 凉的不画：一块块都带光，整段脚本就糊成一团
            if (k < 0.15) {
                return;
            }
            const halo = rank < HALO_MAX;
            const was = applied.get(id);
            if (was && was.halo === halo && Math.abs(was.k - k) < 0.05) {
                next.add(id);
                return;
            }
            const hit = blockSvg(id);
            if (!hit) {
                return;
            }
            /*
             * 主要靠描边：一圈跟着积木外形走的彩边，粗细随热度，C 形积木也不会把
             * 里面糊成一团；再配一层很薄的柔光当底。强度只是缩放这两样。
             */
            const stroke = (1.2 + (k * 2.3)) * settings.intensity;
            const haloPx = (2 + (k * 5)) * settings.intensity;
            const alpha = Math.min(0.9, (0.25 + (k * 0.45)) * settings.intensity);
            const el = glowTarget(hit.svg);
            el.style.transition = 'stroke-width 360ms ease';
            el.style.stroke = `rgba(${r},${g},${b},${Math.min(1, alpha + 0.3).toFixed(2)})`;
            el.style.strokeWidth = `${stroke.toFixed(1)}px`;
            el.style.filter = halo ? `drop-shadow(0 0 ${haloPx.toFixed(1)}px rgba(${r},${g},${b},${alpha.toFixed(2)}))` : '';
            hit.svg.dataset.gdbgHeat = k.toFixed(2);
            applied.set(id, {k, halo});
            next.add(id);
        });
    }
    for (const id of painted) {
        if (!next.has(id)) {
            const hit = blockSvg(id);
            if (hit) {
                const el = glowTarget(hit.svg);
                el.style.filter = '';
                el.style.stroke = '';
                el.style.strokeWidth = '';
                el.style.transition = '';
                delete hit.svg.dataset.gdbgHeat;
            }
        }
    }
    painted.clear();
    for (const id of next) {
        painted.add(id);
    }
    for (const id of [...applied.keys()]) {
        if (!next.has(id)) {
            applied.delete(id);
        }
    }
};

/**
 * 更新热度：blockId → 每帧毫秒。
 * @param map 热度
 */
export const setHeat = (map: Map<string, number>): void => {
    heat = map;
    heatMax = 0;
    for (const v of map.values()) {
        heatMax = Math.max(heatMax, v);
    }
    repaintHeat();
};

export const clearHeat = (): void => setHeat(new Map());

/* ---- 当前块 ------------------------------------------------------------ */

let currentId: string | null = null;
let currentSvg: SVGElement | null = null;

const repaintCurrent = (): void => {
    if (currentSvg) {
        currentSvg.classList.remove('gdbg-current');
        currentSvg.style.removeProperty('--gdbg-current');
        currentSvg = null;
    }
    if (!currentId) {
        return;
    }
    const hit = blockSvg(currentId);
    if (!hit) {
        return;
    }
    const el = glowTarget(hit.svg);
    el.classList.add('gdbg-current');
    el.style.setProperty('--gdbg-current', settings.current);
    currentSvg = el;
};

/**
 * 标出正停在哪块。
 * @param blockId 块 id；null 清掉
 */
export const setCurrent = (blockId: string | null): void => {
    currentId = blockId;
    repaintCurrent();
};

/* ---- 断点标记 ---------------------------------------------------------- */

/*
 * 标记直接画进积木自己的 svg 组里：拖、滚、缩放全跟着走，没有任何延迟和偏差。
 * Blockly 重画积木时只改自己那几条 path，不会清掉我们塞进去的这个 g；积木没了它
 * 跟着没。切角色 / 重建工作区会丢，所以每半秒核对一遍。
 */
const SVG_NS = 'http://www.w3.org/2000/svg';
let breakpointIds = new Set<string>();
const marks = new Map<string, SVGGElement>();
let markTimer = 0;

/*
 * 外层 g 只放 translate（属性），弹出动画放在里层 g 上、用 WAAPI 只放一次。
 * 之前用 CSS animation 直接动外层的 transform：一来 CSS transform 会盖掉 transform
 * 属性，动画期间标记跑到积木左上角；二来 Blockly 一开始拖就把积木的 svg 组挪到拖动
 * 面上，元素重新插入会让 CSS 动画重放 —— 用户看到的「一拖就变位置」就是它。
 */
const buildMark = (): SVGGElement => {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'gdbg-bpmark');
    const inner = document.createElementNS(SVG_NS, 'g');
    inner.setAttribute('class', 'gdbg-bpmark-in');
    const ring = document.createElementNS(SVG_NS, 'circle');
    ring.setAttribute('r', '7.5');
    ring.setAttribute('class', 'gdbg-bpmark-ring');
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('r', '5.2');
    dot.setAttribute('class', 'gdbg-bpmark-dot');
    const shine = document.createElementNS(SVG_NS, 'circle');
    shine.setAttribute('r', '1.8');
    shine.setAttribute('cx', '-1.6');
    shine.setAttribute('cy', '-1.6');
    shine.setAttribute('class', 'gdbg-bpmark-shine');
    inner.append(ring, dot, shine);
    g.appendChild(inner);
    if (typeof inner.animate === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        inner.animate([{transform: 'scale(0)'}, {transform: 'scale(1)'}], {duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)'});
    }
    return g;
};

const removeMark = (g: SVGGElement): void => {
    const inner = g.firstElementChild as SVGGElement | null;
    if (inner && typeof inner.animate === 'function') {
        inner.animate([{transform: 'scale(1)'}, {transform: 'scale(0)'}], {duration: 160, easing: 'ease', fill: 'forwards'}).onfinish = () => g.remove();
        window.setTimeout(() => g.remove(), 300);
    } else {
        g.remove();
    }
};

const placeMark = (g: SVGGElement, block: Any): void => {
    // 第一行的正中，贴着左边缘；帽子积木上面还有一顶帽，往下挪一顶的高度
    const hat = block.startHat_ ? 16 : 0;
    g.setAttribute('transform', `translate(0, ${24 + hat})`);
    g.style.setProperty('--gdbg-bp', settings.breakpoint);
};

const syncMarks = (): void => {
    // 该有的补上、位置对一遍
    forEachWorkspace(ws => {
        if (!ws || ws.isFlyout) {
            return;
        }
        for (const id of breakpointIds) {
            const block = ws.getBlockById && ws.getBlockById(id);
            const root: SVGGElement | null = block && block.getSvgRoot ? block.getSvgRoot() : null;
            if (!root) {
                continue;
            }
            let g = marks.get(id);
            if (!g || g.parentNode !== root) {
                if (g) {
                    g.remove();
                }
                g = buildMark();
                root.appendChild(g);
                marks.set(id, g);
            }
            placeMark(g, block);
        }
    });
    // 不该有的收掉
    for (const [id, g] of marks) {
        if (!breakpointIds.has(id) || !document.contains(g)) {
            if (breakpointIds.has(id)) {
                marks.delete(id);
                continue;
            }
            removeMark(g);
            marks.delete(id);
        }
    }
    if (breakpointIds.size > 0 || marks.size > 0) {
        if (!markTimer) {
            markTimer = window.setInterval(syncMarks, 500);
        }
    } else if (markTimer) {
        window.clearInterval(markTimer);
        markTimer = 0;
    }
};

/**
 * 断点标记：给一组块 id。
 * @param ids 块 id
 */
export const setBreakpointMarks = (ids: Iterable<string>): void => {
    breakpointIds = new Set(ids);
    syncMarks();
};

/* ---- 运行到哪了：每条线程当前那块旁边一个小箭头 ---------------------- */

/*
 * 和断点标记一样画进积木自己的 svg 组里。线程在两帧之间停在哪块（等待、循环末尾、
 * 让出的地方），箭头就指哪块；暂停时指的就是停下的那块，颜色换成「当前块」色。
 */
const runMarks = new Map<string, SVGGElement>();

const buildRunMark = (): SVGGElement => {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'gdbg-runmark');
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', 'M-19,-6.5 L-8,0 L-19,6.5 Z');
    g.appendChild(p);
    return g;
};

/**
 * 标出正在运行的块。
 * @param ids 各线程当前块
 * @param currentId 暂停停下的那块（箭头换色）
 */
export const setRunning = (ids: Iterable<string>, currentId: string | null): void => {
    const want = new Set(ids);
    if (currentId) {
        want.add(currentId);
    }
    forEachWorkspace(ws => {
        if (!ws || ws.isFlyout) {
            return;
        }
        for (const id of want) {
            const block = ws.getBlockById && ws.getBlockById(id);
            const root: SVGGElement | null = block && block.getSvgRoot ? block.getSvgRoot() : null;
            if (!root) {
                continue;
            }
            let g = runMarks.get(id);
            if (!g || g.parentNode !== root) {
                if (g) {
                    g.remove();
                }
                g = buildRunMark();
                root.appendChild(g);
                runMarks.set(id, g);
                // 从左边滑进来，别突然冒出来。动的是里面的 path，外层 g 的 transform 属性是定位用的
                const p = g.firstElementChild as SVGPathElement | null;
                if (p && typeof p.animate === 'function') {
                    p.animate([{opacity: 0, transform: 'translateX(-8px)'}, {opacity: 1, transform: 'none'}], {duration: 160, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)'});
                }
            } else if (g.dataset.leaving) {
                // 正在淡出又被点名了：留下
                delete g.dataset.leaving;
                const p = g.firstElementChild as SVGPathElement | null;
                if (p) {
                    p.getAnimations().forEach(a => a.cancel());
                }
            }
            const hat = block.startHat_ ? 16 : 0;
            g.setAttribute('transform', `translate(0, ${24 + hat})`);
            g.classList.toggle('is-current', id === currentId);
            g.style.setProperty('--gdbg-run', id === currentId ? settings.current : '');
            // 整块发蓝光：class 配 !important，压得住热度写在行内的描边，撤掉后热度还在
            glowTarget(root).classList.add('gdbg-running');
        }
    });
    for (const [id, g] of runMarks) {
        if (!want.has(id) || !document.contains(g)) {
            const root = g.parentNode as SVGGElement | null;
            if (root) {
                glowTarget(root).classList.remove('gdbg-running');
            }
            runMarks.delete(id);
            const p = g.firstElementChild as SVGPathElement | null;
            if (document.contains(g) && p && typeof p.animate === 'function' && !g.dataset.leaving) {
                g.dataset.leaving = '1';
                p.animate([{opacity: 1}, {opacity: 0, transform: 'translateX(4px)'}], {duration: 140, easing: 'ease', fill: 'forwards'}).onfinish = () => {
                    if (g.dataset.leaving) {
                        g.remove();
                    }
                };
            } else {
                g.remove();
            }
        }
    }
};

export const clearRunning = (): void => setRunning([], null);

/* ---- Shift + 点击 / 右键菜单 切断点 ------------------------------------ */

/*
 * 用 Shift 不用 Alt：内置插件「选择特定积木」拿 Alt 拖动做复制、Ctrl 做框选，
 * Blockly 自己又把 Ctrl 点击当成「不是点积木」。Shift 谁都没用。
 */
let shortcutsInstalled = false;
export const installBlockShortcuts = (
    onToggle: (blockId: string, targetId: string | null) => void,
    has: (blockId: string) => boolean
): void => {
    if (shortcutsInstalled) {
        return;
    }
    shortcutsInstalled = true;
    installContextMenu(onToggle, has);
    document.addEventListener('pointerdown', e => {
        if (!e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.button !== 0) {
            return;
        }
        let el = e.target as Element | null;
        while (el && el !== document.body) {
            const id = (el as HTMLElement).dataset && (el as HTMLElement).dataset.id;
            if (id && el.classList.contains('blocklyDraggable') && !el.closest('.blocklyFlyout')) {
                e.preventDefault();
                e.stopPropagation();
                const inj = el.closest('.injectionDiv');
                let targetId: string | null = null;
                forEachWorkspace((ws, tid) => {
                    if (ws && ws.getInjectionDiv && ws.getInjectionDiv() === inj) {
                        targetId = tid;
                    }
                });
                onToggle(id, targetId);
                return;
            }
            el = el.parentElement;
        }
    }, true);
};

/**
 * 积木右键菜单里加一项。走 menus.ts 同一条路：包 showContextMenu_ 记下是哪块，再包
 * ContextMenu.show 往选项里塞（customContextMenu 是块成员，自定义积木已经有一个，
 * 混进去会报错）。
 */
const installContextMenu = (onToggle: (blockId: string, targetId: string | null) => void, has: (blockId: string) => boolean): void => {
    const B = (window as Any).Blockly;
    if (!B || !B.ContextMenu || !B.BlockSvg) {
        window.setTimeout(() => installContextMenu(onToggle, has), 1000);
        return;
    }
    let forBlock: Any = null;
    const realShow = B.ContextMenu.show;
    B.ContextMenu.show = function (this: Any, e: Any, options: Any[], rtl: boolean): Any {
        if (forBlock && !forBlock.isInFlyout && !forBlock.isShadow()) {
            const block = forBlock;
            let targetId: string | null = null;
            forEachWorkspace((ws, tid) => {
                if (ws === block.workspace) {
                    targetId = tid;
                }
            });
            options.push({
                enabled: true,
                text: has(block.id) ? i18nT('取消断点') : i18nT('设断点'),
                callback: () => onToggle(block.id, targetId)
            });
        }
        forBlock = null;
        return realShow.call(this, e, options, rtl);
    };
    const showMenu = B.BlockSvg.prototype.showContextMenu_;
    B.BlockSvg.prototype.showContextMenu_ = function (this: Any, e: Any): void {
        forBlock = this;
        try {
            showMenu.call(this, e);
        } finally {
            forBlock = null;
        }
    };
};

/* ---- 跳到某块 ---------------------------------------------------------- */

/** 跳过去之后补对位置的定时器；用户一碰工作区（按下 / 滚轮）就全取消，别跟人抢 */
let jumpTimers: number[] = [];
const cancelJumpTimers = (): void => {
    for (const t of jumpTimers) {
        window.clearTimeout(t);
    }
    jumpTimers = [];
};
document.addEventListener('pointerdown', cancelJumpTimers, true);
document.addEventListener('wheel', cancelJumpTimers, {capture: true, passive: true});

/**
 * 跳到一块：切到它的角色，滚到它，闪一下。
 * @param blockId 块 id
 * @param targetId 所属角色
 */
export const jumpToBlock = (blockId: string, targetId?: string | null): void => {
    const codeTarget = originalCodeTargetId(targetId);
    if (codeTarget && requestCodeNavigation({targetId: codeTarget, blockId}).kind !== 'unavailable') {
        cancelJumpTimers();
        return;
    }
    if (targetId && engine.vm.editingTarget && engine.vm.editingTarget.id !== targetId) {
        engine.setEditingTarget(targetId);
    }
    let tries = 0;
    const attempt = (): void => {
        const hit = jumpHit(blockId);
        if (!hit) {
            if (tries++ < 20) {
                window.setTimeout(attempt, 80);
            }
            return;
        }
        let done = false;
        const centre = (): void => {
            const h = jumpHit(blockId);
            if (!h) {
                return;
            }
            /*
             * 落在看得见的那一块的正中；见 blocks/reveal。
             *
             * 后面还要再对两次位置（切角色时编辑器会还原上次的滚动位置，晚于我们
             * 这一下），所以第一次之后就别再滑了 —— 滑到一半被下一次打断，看着像
             * 抽了一下。
             */
            revealBlock(h.ws, h.ws.getBlockById?.(blockId), {instant: done});
            done = true;
        };
        centre();
        // 切角色之后编辑器会把那个角色上次的滚动位置还原回来，晚于我们这一下；多对两次
        cancelJumpTimers();
        for (const ms of [120, 360]) {
            jumpTimers.push(window.setTimeout(centre, ms));
        }
        const el = glowTarget(hit.svg);
        el.classList.add('gdbg-flash');
        window.setTimeout(() => el.classList.remove('gdbg-flash'), 1400);
    };
    attempt();
};
