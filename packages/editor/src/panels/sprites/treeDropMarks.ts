/*
 * 角色栏拖放的落点高亮：直接改 DOM 的 class，不走 React state。
 *
 * 以前落点是一个 useState 字符串，指针每换一行整个角色栏（几千行）重渲染一次，拖得越快越卡，
 * 而且 onDragLeave 先清空、dragover 再设，行与行之间会闪。现在高亮只是给那一行加减 class：
 * dragover 期间 React 一次渲染都不发生。
 *
 * 一次拖动里最多一处落点（`mark` 是它的身份串，同一个串不重复写 DOM）：
 *   - 主行：`.is-drop`，插入线（`|before` / `|after` 结尾）是 `.is-insert-before/after`，
 *     列表本身（`group:`）是 `.is-drop-root`；
 *   - 展开块 `.sx-branch`：落在展开区里没人认领的地方时整块描边（`block`）；
 *   - 浮标：能塞进行尾的挂一个 `.sx-drop-tag`，塞不进的贴在列表底边 `.sx-drop-float`。
 */

/** 悬停在折叠的角色 / 文件夹上多久自动展开。 */
export const EXPAND_DELAY = 600;
/** 离列表上 / 下边缘多近开始自动滚动（px）。 */
const EDGE = 24;
/** 贴边时每帧最多滚多少（px）。 */
const MAX_STEP = 14;

/** 行尾塞得下浮标：角色行、舞台行、文件夹行。 */
export const hintsInline = (mark: string): boolean =>
    mark.startsWith('sprite:') || mark.startsWith('folder:');

/** 身份串后面的 +block / +copy 只用来区分状态，找元素时去掉。 */
const baseOf = (mark: string): string => mark.replace(/\+(block|copy)/g, '');

const esc = (s: string): string => s.replace(/["\\]/g, '\\$&');

export interface MarkOptions {
    /** 落点那一行；不给就按 `data-drop` 找，找不到用 fallback。 */
    el?: Element | null;
    fallback?: Element | null;
    /** 整块展开区描边。 */
    block?: Element | null;
    hint?: string;
    /** 插入线按哪一层缩进（不给就是落点那一行自己的层）：线的左端说的是「插到哪一层」。 */
    depth?: number;
}

/** 插入线的缩进层级，样式表里读它（新版角色栏）。 */
const LINE_DEPTH = '--sp2-ins';
/** 拖动经过列表期间挂在列表上：只在拖动中才参与命中的落点（子树末尾的缝）靠它打开。 */
const DRAGGING = 'is-dragging';

export interface DropMarks {
    /** 把列表元素交给它（浮标贴在这里面，自动滚动也滚它）。 */
    attach: (list: HTMLElement | null) => void;
    set: (mark: string, o?: MarkOptions) => void;
    /** 不指定行、只贴一句浮标（比如没权限）。 */
    float: (mark: string, hint: string) => void;
    clear: () => void;
    current: () => string | null;
    /** 这一次 dragover 没人认领就清掉：`sweep(() => { …allow… })`。 */
    sweep: (run: () => void) => void;
    /** 悬停在 `mark` 那一行 600ms 之后执行 fn（离开、换行、落下都会取消）。 */
    arm: (mark: string, fn: () => void) => void;
    /** 每次 dragover（捕获阶段）：算贴边滚动。 */
    scrollTick: (e: {clientY: number}) => void;
    /** 一次拖动结束：停掉滚动。 */
    stop: () => void;
}

export const createDropMarks = (): DropMarks => {
    let list: HTMLElement | null = null;
    let mark: string | null = null;
    let applied: {el: Element; cls: string}[] = [];
    let tagEl: HTMLElement | null = null;
    let floatEl: HTMLElement | null = null;
    let swept = false;
    let timer = 0;
    let timerMark: string | null = null;
    // 自动滚动
    let vy = 0;
    let raf = 0;
    let lastTick = 0;

    const cancelTimer = (): void => {
        if (timer) {
            window.clearTimeout(timer);
        }
        timer = 0;
        timerMark = null;
    };

    const stepScroll = (): void => {
        raf = 0;
        if (!list || vy === 0 || performance.now() - lastTick > 160) {
            vy = 0;
            return;
        }
        list.scrollTop += vy;
        raf = requestAnimationFrame(stepScroll);
    };

    const stop = (): void => {
        list?.classList.remove(DRAGGING);
        vy = 0;
        if (raf) {
            cancelAnimationFrame(raf);
            raf = 0;
        }
    };

    const clearDom = (): void => {
        for (const a of applied) {
            a.el.classList.remove(a.cls);
            (a.el as HTMLElement).style?.removeProperty(LINE_DEPTH);
        }
        applied = [];
        tagEl?.remove();
        tagEl = null;
        floatEl?.remove();
        floatEl = null;
    };

    const clear = (): void => {
        cancelTimer();
        if (mark === null && applied.length === 0 && !floatEl) {
            return;
        }
        clearDom();
        mark = null;
    };

    const showFloat = (hint: string | undefined): void => {
        if (!hint || !list) {
            return;
        }
        floatEl = document.createElement('div');
        floatEl.className = 'sx-drop-float';
        floatEl.textContent = hint;
        list.appendChild(floatEl);
    };

    const put = (el: Element, cls: string): void => {
        el.classList.add(cls);
        applied.push({el, cls});
    };

    const intact = (): boolean => applied.every(a => a.el.isConnected && a.el.classList.contains(a.cls));

    return {
        attach: el => {
            list = el;
            if (!el) {
                stop();
                clear();
            }
        },
        current: () => mark,
        clear,
        stop,
        sweep: run => {
            swept = true;
            run();
            if (swept) {
                clear();
            }
        },
        set: (next, o = {}) => {
            swept = false;
            if (next === mark && intact()) {
                return;
            }
            // 换了落点才取消悬停计时；同一处重复 dragover 不能把计时重置。
            if (next !== mark) {
                cancelTimer();
            }
            clearDom();
            mark = next;
            const base = baseOf(next);
            const hint = o.hint;
            let main: Element | null | undefined = o.el;
            if (!main && list) {
                main = list.querySelector(`[data-drop="${esc(base)}"]`) ?? o.fallback;
            }
            main = main ?? o.fallback;
            if (main) {
                const isList = main === list;
                const cls = base.endsWith('|before') ? 'is-insert-before'
                    : base.endsWith('|after') ? 'is-insert-after'
                        : isList ? 'is-drop-root' : 'is-drop';
                put(main, cls);
                if (o.depth !== undefined && cls !== 'is-drop' && cls !== 'is-drop-root') {
                    (main as HTMLElement).style?.setProperty(LINE_DEPTH, String(o.depth));
                }
                if (hint && hintsInline(base) && !isList) {
                    tagEl = document.createElement('span');
                    tagEl.className = 'sx-drop-tag';
                    tagEl.textContent = hint;
                    // 放在名字后面、备注前面：和原先 React 画的位置一致。
                    const note = main.querySelector(':scope > .sx-note');
                    main.insertBefore(tagEl, note);
                } else if (hint) {
                    showFloat(hint);
                }
            } else if (hint) {
                showFloat(hint);
            }
            if (o.block) {
                put(o.block, 'is-drop-block');
            }
        },
        float: (next, hint) => {
            swept = false;
            if (next === mark && floatEl) {
                return;
            }
            cancelTimer();
            clearDom();
            mark = next;
            showFloat(hint);
        },
        arm: (target, fn) => {
            if (mark === null || baseOf(mark) !== target || timerMark === target) {
                return;
            }
            cancelTimer();
            timerMark = target;
            timer = window.setTimeout(() => {
                timer = 0;
                // 还在同一处才展开：离开时 clear / set 已经取消过，这里只是兜底。
                if (mark !== null && baseOf(mark) === target) {
                    fn();
                }
            }, EXPAND_DELAY);
        },
        scrollTick: e => {
            if (!list) {
                return;
            }
            list.classList.add(DRAGGING);
            const box = list.getBoundingClientRect();
            const top = e.clientY - box.top;
            const bottom = box.bottom - e.clientY;
            vy = 0;
            if (top >= 0 && top < EDGE) {
                vy = -Math.ceil(((EDGE - top) / EDGE) * MAX_STEP);
            } else if (bottom >= 0 && bottom < EDGE) {
                vy = Math.ceil(((EDGE - bottom) / EDGE) * MAX_STEP);
            }
            lastTick = performance.now();
            if (vy !== 0 && !raf) {
                raf = requestAnimationFrame(stepScroll);
            }
        }
    };
};
