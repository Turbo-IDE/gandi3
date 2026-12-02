import {insetOf} from './visibleArea';

/**
 * 把一块积木送到眼前。
 *
 * 「跳到定义」「搜索结果」「调试面板点一行」「在别的角色里编辑全局积木」—— 这些
 * 最后都落到同一件事上：让某一块积木出现在看得见的地方。从前它们各写各的：
 *
 * - 跳到定义把积木放在面板的**左上角**再留 32px。可内置积木栏是半透明盖在工作区
 *   左边的（最窄也有 69px），于是跳过去的那一块正好躲在积木栏底下 —— 用户说的
 *   「放到最左边的话会被内置积木栏挡住」。
 * - 另外两处用积木库的 `centerOnBlock`，它按**整块面板**算中心，也不管积木栏；
 *   而且居中的是积木的正中，一长串定义跳过去只看得见中间那几行，最上面那顶帽子
 *   反而在屏幕外。
 *
 * 所以统一到这里，规则只有两条：
 *
 * 1. 落在**看得见的**那一块的正中 —— 积木栏、面板边刨掉之后剩下的那块。
 * 2. 比视野还大的一串，从它的**头**开始对齐，而不是把正中塞到屏幕中间。
 *
 * 再加一点：滑过去而不是瞬移。跳转最容易丢的是「我从哪儿来的」，一小段位移把这
 * 件事说清楚；已经看得见的就干脆不动。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 滑行时长；实际会乘上主题的动效折扣。 */
const GLIDE_MS = 280;

/** 已经看得见时，离看得见那块边还得留这么多才算「不用动」。 */
const SNUG = 24;

const gliding = new WeakMap<object, () => void>();

/** 这台机器上动效要打几折；系统说要减少动态效果就是 0。见 DockRoot 的 motionScale。 */
const motionScale = (el: Element | null): number => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return 0;
    }
    if (!el) {
        return 1;
    }
    const n = parseFloat(getComputedStyle(el).getPropertyValue('--g-motion'));
    return Number.isFinite(n) ? n : 1;
};

/** 停掉这个工作区上没滑完的那一次。 */
export const stopGlide = (ws: Any): void => {
    const stop = ws && gliding.get(ws);
    if (stop) {
        stop();
    }
};

interface Plan {
    /** 目标滚动位置，和 `scrollbar.set` 同一套（viewLeft - contentLeft）。 */
    x: number;
    y: number;
    /** 现在的滚动位置。 */
    fromX: number;
    fromY: number;
    /** 这块积木现在是不是已经完整落在看得见的那一块里。 */
    visible: boolean;
}

/** 算一下要滚到哪儿。量不出来（工作区还没渲染）就是 null。 */
const planFor = (ws: Any, block: Any): Plan | null => {
    const m = ws?.getMetrics?.();
    const xy = block?.getRelativeToSurfaceXY?.();
    if (!m || !xy || !ws.scrollbar) {
        return null;
    }
    const scale = ws.scale ?? 1;
    const inset = insetOf(ws);
    // 积木栏盖住的那一条刨掉，剩下的才是能看见的。太窄就当没盖（不该发生）。
    const visW = m.viewWidth - inset.left - inset.right;
    const visH = m.viewHeight - inset.top - inset.bottom;
    const wide = visW > 40;
    const tall = visH > 40;
    const useW = wide ? visW : m.viewWidth;
    const useH = tall ? visH : m.viewHeight;
    const left = wide ? inset.left : 0;
    const top = tall ? inset.top : 0;

    const w = (Number(block.width) || 0) * scale;
    const h = (Number(block.height) || 0) * scale;
    const x = xy.x * scale;
    const y = xy.y * scale;

    /*
     * 比视野还大的一串，只把它开头那一屏摆正中 —— 也就是从头对齐。一长串自制积木
     * 的定义按正中居中的话，看到的是中间某几行，最上面那顶帽子在屏幕外。
     */
    const showW = Math.min(w, useW);
    const showH = Math.min(h, useH);
    const wantLeft = x + (showW / 2) - left - (useW / 2);
    const wantTop = y + (showH / 2) - top - (useH / 2);

    const visLeft = m.viewLeft + left;
    const visTop = m.viewTop + top;
    const visible = x >= visLeft + SNUG && y >= visTop + SNUG &&
        x + w <= visLeft + useW - SNUG && y + h <= visTop + useH - SNUG;

    return {
        x: wantLeft - m.contentLeft,
        y: wantTop - m.contentTop,
        fromX: m.viewLeft - m.contentLeft,
        fromY: m.viewTop - m.contentTop,
        visible
    };
};

const easeOut = (p: number): number => 1 - Math.pow(1 - p, 3);

export interface RevealOptions {
    /** 已经完整看得见就别动它 —— 明明在眼前还跳一下，反而找不着北。 */
    keepIfVisible?: boolean;
    /** 不滑，直接落位。切完角色要连对好几次位置时用。 */
    instant?: boolean;
}

/**
 * 把这块积木滑到看得见的正中。
 * @param ws 积木所在的工作区。
 * @param block 那块积木（长串的话传它的根块，跳过去才看得出是哪一段脚本）。
 * @param opts 见 RevealOptions。
 * @return 动了没有。
 */
export const revealBlock = (ws: Any, block: Any, opts: RevealOptions = {}): boolean => {
    if (!ws || !block) {
        return false;
    }
    // 跳转滚动画布前收起当前打开的积木输入框 / 下拉，避免输入框留在旧坐标造成偏移（#765）。
    const Blockly = (window as Any).Blockly;
    try {
        Blockly?.WidgetDiv?.hide?.();
        Blockly?.DropDownDiv?.hideWithoutAnimation?.();
    } catch {
        // 没有打开中的浮层无所谓。
    }
    stopGlide(ws);
    const plan = planFor(ws, block);
    if (!plan) {
        return false;
    }
    if (opts.keepIfVisible && plan.visible) {
        return false;
    }
    const dx = plan.x - plan.fromX;
    const dy = plan.y - plan.fromY;
    const land = (): void => {
        try {
            ws.scrollbar.set(plan.x, plan.y);
        } catch {
            // 滚不过去就留在原地。
        }
    };
    const host: Element | null = ws.getInjectionDiv?.() ?? null;
    const ms = GLIDE_MS * motionScale(host);
    // 只差几个像素、或者动效关着，就直接落位：滑不出所以然来。
    if (opts.instant || ms < 24 || (Math.abs(dx) < 8 && Math.abs(dy) < 8)) {
        land();
        return true;
    }

    let frame = 0;
    const start = performance.now();
    const stop = (): void => {
        if (frame) {
            cancelAnimationFrame(frame);
            frame = 0;
        }
        gliding.delete(ws);
        host?.removeEventListener('wheel', stop);
        host?.removeEventListener('pointerdown', stop);
    };
    const step = (now: number): void => {
        const p = Math.min(1, (now - start) / ms);
        const k = easeOut(p);
        try {
            ws.scrollbar.set(plan.fromX + (dx * k), plan.fromY + (dy * k));
        } catch {
            stop();
            return;
        }
        if (p < 1) {
            frame = requestAnimationFrame(step);
        } else {
            stop();
        }
    };
    gliding.set(ws, stop);
    // 滑到一半用户自己动了手，就当他不想看了。
    host?.addEventListener('wheel', stop, {passive: true, once: true});
    host?.addEventListener('pointerdown', stop, {once: true});
    frame = requestAnimationFrame(step);
    return true;
};

/** 两个屏幕矩形有没有重叠。 */
const overlaps = (a: DOMRect, b: DOMRect): boolean =>
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/**
 * 居中之后看一眼：那块积木是不是正好落在某个浮窗（舞台、调试…）底下。
 *
 * 浮窗多半停在工作区中间偏右，居中恰好把积木送到它背后，高亮再亮也看不见。压着
 * 的话把积木挪到视口左上角那一带，那儿几乎不会有窗 —— 边距要从**看得见的**那条
 * 边算起，不然又躲进内置积木栏底下去了。
 * @param ws 工作区。
 * @param block 那块积木。
 */
export const uncover = (ws: Any, block: Any): void => {
    try {
        const root: SVGGElement | null = block?.getSvgRoot?.() ?? null;
        const host: HTMLElement | null = ws?.getInjectionDiv?.() ?? null;
        if (!root || !host) {
            return;
        }
        const me = root.getBoundingClientRect();
        const floats = [...document.querySelectorAll('.dock-float')]
            .map(el => el.getBoundingClientRect())
            .filter(r => r.width > 0 && r.height > 0 && overlaps(r, host.getBoundingClientRect()));
        if (!floats.some(r => overlaps(r, me))) {
            return;
        }
        const m = ws.getMetrics?.();
        const xy = block.getRelativeToSurfaceXY?.();
        if (!m || !xy || !ws.scrollbar) {
            return;
        }
        stopGlide(ws);
        const scale = ws.scale ?? 1;
        const inset = insetOf(ws);
        // 上面留得多一点：它接着的上一块也露出来，才看得出这是哪一段脚本。
        ws.scrollbar.set(
            (xy.x * scale) - m.contentLeft - 60 - inset.left,
            (xy.y * scale) - m.contentTop - 100 - inset.top
        );
    } catch {
        // 挪不动就留在原地。
    }
};
