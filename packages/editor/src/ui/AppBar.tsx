import React, {createContext, useContext, useEffect, useLayoutEffect, useRef, useState} from 'react';
import './app-bar.css';
import {t as i18nT} from '@/i18n';
import {clientBridge} from '@/client/mode';

/**
 * 顶栏的外壳：三栏网格，外加「放不下时一级一级收」。
 *
 * 宽屏上什么都不收，中间那条开关对着窗口正中。窗口变窄（平板、桌面小窗）时按下面的
 * 顺序往下收，每一级只在上一级还放不下时才用：
 *
 * 1. `title`   作品名输入框变窄，积木数收起来；
 * 2. `compact` 主题名、「布局：×××」的文字收掉，只剩图标；
 * 3. 中间那条从末尾往「全部功能」抽屉里挪按钮，挪到只剩 {@link KEEP_IN_STRIP} 个；
 * 4. `more`    右区收成一颗「⋯」，点开是一张装着原来那些按钮的卡片；腾出来的地方
 *              先还给中间那条，还不够再接着往抽屉里挪，直到一个不剩；
 * 5. `tight`   左区再挤：品牌版本号、场景名收掉，作品名再窄一截。
 *
 * 宽度是量出来的，不是断点：左右两区里有协作头像、场景名这些长度会变的东西，
 * 写死几个像素阈值总有一种组合对不上。每次尺寸变（窗口、任一区的内容）都从第 0 级
 * 起逐级试：CSS 那几级直接改 `data-fit` 再量（同一个任务里改、量，不闪），中间那条
 * 挪几颗按宽度算（按钮是 React 画的，没法同步试）。
 *
 * 选哪一级：先在只改样子的前两级里找「能对着正中放下」的；找不到，就取第一个「能
 * 放下」的 —— 宁可中间那条偏一点，也不为了居中把按钮收走。
 */

/** 中间那条在右区收起之前至少留几颗。 */
const KEEP_IN_STRIP = 4;

interface Fit {
    /** CSS 用的几级，空格分开，写在 `.app-bar` 的 data-fit 上。 */
    flags: string;
    /** 中间那条有几颗挪进抽屉（从末尾数）。 */
    overflow: number;
}

const FitContext = createContext<Fit>({flags: '', overflow: 0});

/** 中间那条要把末尾几颗挪进抽屉。给 PluginBar 用。 */
export const useStripOverflow = (): number => useContext(FitContext).overflow;

const width = (el: Element | null): number => (el ? (el as HTMLElement).offsetWidth : 0);

/**
 * 按当前内容算出该用哪一级。会临时改 data-fit，返回前改回调用方要的那一级由调用方写。
 *
 * @param bar 顶栏
 * @param current 现在中间那条挪走了几颗
 * @returns 该用的一级
 */
const solve = (bar: HTMLElement, current: number): Fit => {
    const left = bar.querySelector('.app-bar-left');
    const right = bar.querySelector('.app-bar-right');
    const strip = bar.querySelector('.pb');
    const style = getComputedStyle(bar);
    const room = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const gap = parseFloat(style.columnGap) || 0;
    // 一颗按钮占多宽：按钮本身加上条里的间距。一颗都不剩时按默认的 34 + 2。
    const one = strip?.querySelector('.pb-item[data-entry]:not([data-entry="extensions"])') as HTMLElement | null;
    const step = one ? one.offsetWidth + (parseFloat(getComputedStyle(strip as Element).columnGap) || 0) : 36;
    const shown = strip ? strip.querySelectorAll('.pb-item[data-entry]:not([data-entry="extensions"])').length : 0;
    const total = shown + current;
    const full = width(strip) + (current * step);

    const levels: Fit[] = [];
    const push = (flags: string, overflow: number): void => {
        levels.push({flags, overflow});
    };
    push('', 0);
    push('title', 0);
    push('title compact', 0);
    const early = Math.max(0, total - KEEP_IN_STRIP);
    for (let k = 1; k <= early; k++) {
        push('title compact', k);
    }
    // 右区收起之后腾出了地方：从一颗不挪开始重新试，能放回来的都放回来。
    for (let k = 0; k <= total; k++) {
        push('title compact more', k);
    }
    push('title compact more tight', total);

    const cosmetic = 3;
    let pick: Fit | null = null;
    let plain: Fit | null = null;
    const was = bar.dataset.fit ?? '';
    for (let i = 0; i < levels.length; i++) {
        const level = levels[i];
        bar.dataset.fit = level.flags;
        const l = width(left);
        const r = width(right);
        const c = Math.max(0, full - (level.overflow * step));
        if (i < cosmetic && (Math.max(l, r) * 2) + c + (2 * gap) <= room) {
            pick = level;
            break;
        }
        if (!plain && l + c + r + (2 * gap) <= room) {
            plain = level;
            if (i >= cosmetic) {
                break;
            }
        }
    }
    bar.dataset.fit = was;
    return pick ?? plain ?? levels[levels.length - 1];
};

/**
 * 为始终置顶的桌面窗口控制条（最小化 / 最大化 / 关闭，由宿主挂在 body 最高层）在顶栏最右侧留出等宽占位，
 * 既让 solve() 准确计入宽度不压按钮，又保证弹窗/加载遮罩永远盖不住控制按钮。
 */
const WindowControlsSpacer: React.FC = () => (
    <div className="win-controls-spacer" aria-hidden="true" />
);

/** 顶栏本体。换掉原来的 `<div className="app-bar">`。 */
export const AppBar: React.FC<{children: React.ReactNode}> = ({children}) => {
    const ref = useRef<HTMLDivElement>(null);
    const [fit, setFit] = useState<Fit>({flags: '', overflow: 0});
    const fitRef = useRef(fit);
    fitRef.current = fit;
    const hasWindowControls = Boolean(clientBridge()?.windowControls);

    useLayoutEffect(() => {
        const bar = ref.current;
        if (!bar) {
            return undefined;
        }
        let frame = 0;
        const run = (): void => {
            frame = 0;
            // 插件栏正拖着一格时不重算：拖动中那条的宽度一直在变，算出来的收法会跟着抖。
            if (bar.querySelector('.pb-ghost')) {
                return;
            }
            const next = solve(bar, fitRef.current.overflow);
            bar.dataset.fit = next.flags;
            if (next.flags !== fitRef.current.flags || next.overflow !== fitRef.current.overflow) {
                fitRef.current = next;
                setFit(next);
            }
        };
        run();
        const later = (): void => {
            if (!frame) {
                frame = requestAnimationFrame(run);
            }
        };
        const observer = new ResizeObserver(later);
        observer.observe(bar);
        // 任一区的内容变了（协作头像、场景名、置顶了几颗）也要重算。
        const watch = (): void => {
            for (const sel of ['.app-bar-left', '.app-bar-right', '.pb']) {
                const el = bar.querySelector(sel);
                if (el) {
                    observer.observe(el);
                }
            }
        };
        watch();
        // 子树换了元素（比如 .pb 重挂）时重新挂观察。
        const mutations = new MutationObserver(() => {
            watch();
            later();
        });
        mutations.observe(bar, {childList: true, subtree: true, characterData: true});
        // 网络字体到了之后宽度会变。
        document.fonts?.addEventListener?.('loadingdone', later);
        return () => {
            observer.disconnect();
            mutations.disconnect();
            document.fonts?.removeEventListener?.('loadingdone', later);
            if (frame) {
                cancelAnimationFrame(frame);
            }
        };
    }, []);

    return (
        <FitContext.Provider value={fit}>
            <div
                className={`app-bar${hasWindowControls ? ' has-window-controls' : ''}`}
                ref={ref}
                data-fit={fit.flags}
                // 顶栏上不弹浏览器自带的右键菜单；输入框里仍要它的复制 / 粘贴。
                onContextMenu={e => {
                    const target = e.target as HTMLElement;
                    if (!target.closest('input, textarea, [contenteditable="true"]')) {
                        e.preventDefault();
                    }
                }}
            >{children}</div>
        </FitContext.Provider>
    );
};

/**
 * 右区。放得下时就是原来那一排；收起（`more`）时只剩一颗「⋯」，点开是一张卡片，
 * 里面还是同样那些按钮 —— 组件本身不知道自己被收起来了，菜单照旧从它们脚下弹。
 */
export const BarRight: React.FC<{children: React.ReactNode}> = ({children}) => {
    const collapsed = useContext(FitContext).flags.includes('more');
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!collapsed) {
            setOpen(false);
        }
    }, [collapsed]);

    useEffect(() => {
        if (!open) {
            return undefined;
        }
        const onDown = (e: Event): void => {
            const target = e.target as Element | null;
            // 卡片里的按钮弹出去的东西（右键菜单、协作面板）挂在 body 上，点它们不算点外面。
            if (root.current?.contains(target) || target?.closest?.('[data-context-menu], [role="dialog"], [role="menu"], .collab-popover, .collab-peer-menu')) {
                return;
            }
            setOpen(false);
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape' && !document.querySelector('.layout-menu, .theme-menu-pop, [data-context-menu]')) {
                setOpen(false);
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey);
        };
    }, [open]);

    return (
        <div className="app-bar-right" ref={root}>
            <button
                type="button"
                className={`app-icon-btn app-bar-more${open ? ' is-on' : ''}`}
                title={i18nT('更多')}
                aria-label={i18nT('更多')}
                aria-haspopup="true"
                aria-expanded={open}
                onClick={() => setOpen(o => !o)}
            >
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <circle cx="5.5" cy="12" r="1.8" />
                    <circle cx="12" cy="12" r="1.8" />
                    <circle cx="18.5" cy="12" r="1.8" />
                </svg>
            </button>
            <div
                className={`app-bar-items${open ? ' is-open' : ''}`}
                onClick={e => {
                    /*
                     * 点了一个「做完就完」的按钮（搜索、设置、锁）就收起卡片；点的是会弹
                     * 菜单的（布局、主题、协作）就留着，菜单要从它脚下长出来。菜单里选完
                     * 一项也收。
                     */
                    if (!collapsed) {
                        return;
                    }
                    const hit = (e.target as Element).closest('button');
                    if (!hit || hit.closest('.theme-menu-pop') || hit.getAttribute('aria-haspopup')) {
                        return;
                    }
                    setOpen(false);
                }}
            >{children}</div>
            {clientBridge()?.windowControls ? <WindowControlsSpacer /> : null}
        </div>
    );
};
