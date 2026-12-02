import React, {useEffect, useRef, useState, useLayoutEffect} from 'react';
import {useDock} from '@/dock/DockContext';
import {onOpenHistory} from '@/history/open';
import {setSetting, useSettings} from '@/settings';
import {onSaveNoticeNavigation} from '@/codemode/saveNotice';
import {setViewMode} from '@/codemode/viewMode';
import {findNode, isGroup, panelsIn} from '@/dock/model';
import {panelId} from '@/panels/registry';
import {navIcons} from './navIcons';
import PluginEntries from '@/plugins/PluginEntries';
import {ExtensionDrawerItems} from '@/engine/DrawerExtras';
import {useEngine} from '@/engine/registry';
import {engine} from '@/vm/engine';
import {useRunState} from '@/vm/useRunState';
import {BAR_ITEMS, isPanelEntry, itemOf, type BarItem} from './barEntries';
import {
    movePinned, moveTo, resetBarPrefs, setTier, tierOf, useBarPrefs,
    type BarEntry, type BarTier
} from './barPrefs';
import './plugin-bar.css';
import {t as i18nT} from '@/i18n';
import {useStripOverflow} from './AppBar';
import {EFFECTS_PAGE, openRigPage} from '@/engine/rigSession';
import {onRevealInDataPanel} from '@/datapanel/bus';
import {requestReveal} from '@/datapanel/store';

/**
 * 顶栏上那排开关，以及展开之后的抽屉。
 *
 * 亮着 = 屏幕上有这个东西。3.0 的窗口能同时开好几个，所以是一排开关而不是单选
 * （2.0 一次只能开一个全屏 modal，那才是「当前在哪个模式」）。
 *
 * 顶栏上只摆置顶的那几个，其余的鼠标碰一下就展开 —— 可注册的面板有十几个，全铺
 * 出来是一条谁也认不清的长带子。哪些置顶、哪些收起在设置里改，见 barPrefs。
 */

/** 抽屉最多铺几排，再多就滚动。 */
const DRAWER_ROWS = 3;
/** 一排几个。跟 CSS 里的 grid 列数对着，改一处要改两处。 */
const DRAWER_COLS = 7;

const PluginBar: React.FC<{
    onExtensions: () => void;
    /** 扩展库在不在屏幕上 —— 这一格跟旁边那些一样是开关，得能亮。 */
    extensionsOpen?: boolean;
}> = ({onExtensions, extensionsOpen}) => {
    const dock = useDock();
    const run = useRunState();
    useEffect(() => onSaveNoticeNavigation(doc => {
        // The save-notice bridge queues the live segment jump after this pinned view is ready.
        // Still works when every workspace is closed, without retargeting another window.
        setSetting('experimentalCodeMode', true);
        const id = `blocks#${doc.pageId}@${doc.targetId}`;
        setViewMode(id, 'code');
        dock.open(id);
        dock.activate(id);
    }), [dock]);
    // 文件菜单里的「版本历史」：只开不关，已经开着就切到它
    useEffect(() => onOpenHistory(() => {
        const id = panelId('history');
        if (panelsIn(dock.layout).includes(id)) {
            dock.activate(id);
        } else if (panelsIn(dock.layout).includes(panelId('sprites'))) {
            dock.openBeside(id, panelId('sprites'), {adjacent: true});
        } else {
            dock.open(id);
        }
    }), [dock]);
    /*
     * 打开数据面板 / 输入面板：上次放过的地方优先，否则挨着资源（没开着就工作区那一组）。
     * 两个都是两栏的面板，要五六百像素宽，只有那一组够宽。
     */
    const openDataPanel = (kind: 'datapanel' | 'input' = 'datapanel'): void => {
        const id = panelId(kind);
        if (panelsIn(dock.layout).includes(id)) {
            dock.activate(id);
            return;
        }
        const library = panelId('library');
        const beside = panelsIn(dock.layout).includes(library) ? library : 'blocks';
        dock.openBeside(id, beside, {adjacent: beside === library});
    };
    // 调试信息（F3）里「在数据面板中查看」：开面板、选中那一项（选中由面板自己做）
    useEffect(() => onRevealInDataPanel(source => {
        requestReveal(source);
        openDataPanel();
    }), [dock]); // eslint-disable-line react-hooks/exhaustive-deps
    // 积木栏「输入」分类里那颗「管理动作…」
    useEffect(() => {
        const runtime = engine.vm.runtime;
        const open = (): void => openDataPanel('input');
        runtime.on('GANDI_INPUT_OPEN', open);
        return () => { runtime.off('GANDI_INPUT_OPEN', open); };
    }, [dock]); // eslint-disable-line react-hooks/exhaustive-deps
    const prefs = useBarPrefs();
    // 装上 / 卸掉引擎扩展时重画：装配页里有几页跟着它变（页签本身是内置的，一直在）
    useEngine();
    const shownItem = (entry: BarEntry): BarItem | undefined => itemOf(entry);
    const open = new Set(panelsIn(dock.layout));
    /*
     * 内置积木栏时独立的积木栏面板没有意义：开着就关掉，入口也不画；
     * 切回独立模式再把面板打开。
     */
    const {toolboxMode, hoverExpand} = useSettings();
    const modeWas = useRef(toolboxMode);
    useEffect(() => {
        const id = panelId('toolbox');
        if (toolboxMode === 'embedded') {
            if (open.has(id)) {
                dock.close(id);
            }
        } else if (modeWas.current === 'embedded') {
            dock.open(id);
        }
        modeWas.current = toolboxMode;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [toolboxMode, dock.layout]);
    const [drawer, setDrawer] = useState(false);
    /** 正拿着哪一格在拖（自定义模式）。声明在前面：抽屉的 Esc 处理要看它。 */
    const [dragging, setDragging] = useState<BarEntry | null>(null);
    /*
     * 编辑模式：点格子不再开面板，而是改它在哪一层。
     *
     * 做成一个模式而不是「每格右上角挂一个小叉」：十几个格子各带一颗小按钮，平时全
     * 是噪音，而调整入口是偶尔为之的事。进了模式再显示那些操作，平时抽屉干干净净。
     */
    const [editing, setEditing] = useState(false);
    const host = useRef<HTMLDivElement>(null);
    /** 顶栏放不下时，那一排末尾有几颗挪进抽屉（见 ui/AppBar）。 */
    const overflow = useStripOverflow();
    /*
     * 离开之后再等一会儿才收。
     *
     * 顶栏和抽屉之间有几像素的缝，鼠标从一个挪到另一个的路上会短暂地哪个都不在 ——
     * 立刻收的话抽屉在指针底下一闪就没了，够不着。
     */
    const closing = useRef(0);
    /*
     * 抽屉是鼠标碰开的、还没被点过。
     *
     * 这时候点那颗按钮是「我要它开着」：鼠标一移上去它已经展开了，紧跟着的那一下点击
     * 要是照旧取反，抽屉反而当着人的面收起来，鼠标不挪开就再也不出来。
     */
    const hoverOpened = useRef(false);
    useEffect(() => {
        if (!drawer) {
            hoverOpened.current = false;
        }
    }, [drawer]);

    /*
     * 鼠标碰到「全部功能」就展开 —— 这一下归设置里的「靠近自动展开」管。
     *
     * 关掉之后这颗按钮只认点击（下面 onClick 那条），跟编辑器里别的折叠一个样：
     * 路过不展开，要开就按一下。
     */
    const hold = (): void => {
        if (!hoverExpand) {
            return;
        }
        window.clearTimeout(closing.current);
        if (!drawer) {
            hoverOpened.current = true;
        }
        setDrawer(true);
    };
    /*
     * 顶栏其它地方只「保持」，不「展开」。
     *
     * 上一版鼠标滑过顶栏任何一格都会展开抽屉：往舞台、往面板挪个鼠标路过顶栏，
     * 抽屉就弹出来盖住下面的东西。展开只认「全部功能」那一格（悬停或点击）；
     * 顶栏别处的悬停只负责一件事 —— 抽屉已经开着时别把它收掉。
     */
    const keep = (): void => {
        window.clearTimeout(closing.current);
    };
    const release = (): void => {
        window.clearTimeout(closing.current);
        /*
         * 正在自定义时不因为鼠标挪开就收。
         *
         * 调格子要在抽屉和顶栏之间来回看效果，鼠标一离开就没了的话根本调不了 ——
         * 那时候只认「完成」和 Esc。
         */
        if (editing) {
            return;
        }
        closing.current = window.setTimeout(() => setDrawer(false), 220);
    };
    useEffect(() => () => window.clearTimeout(closing.current), []);

    /*
     * 抽屉对着「全部功能」那一条的正中长出来；窄屏上那一条不在窗口中间时会伸出屏幕，
     * 这时候往里挪（--pb-shift），两边各留 8px。
     */
    const drawerRef = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const el = drawerRef.current;
        const box = host.current;
        if (!el || !box || !drawer) {
            return undefined;
        }
        const place = (): void => {
            const r = box.getBoundingClientRect();
            const half = el.offsetWidth / 2;
            const centre = r.left + (r.width / 2);
            const lo = 8 + half;
            const hi = window.innerWidth - 8 - half;
            const want = hi < lo ? window.innerWidth / 2 : Math.min(hi, Math.max(lo, centre));
            el.style.setProperty('--pb-shift', `${Math.round(want - centre)}px`);
        };
        place();
        window.addEventListener('resize', place);
        return () => window.removeEventListener('resize', place);
    }, [drawer, editing, overflow]);

    /*
     * 点外面收起。
     *
     * 鼠标靠「移开就收」，触屏没有移开这回事 —— 点开之后只能再点一下那颗按钮，点到
     * 工作区上抽屉还盖着。所以按下落在顶栏这一片之外就收（捕获阶段：Blockly 会拦
     * 冒泡）。自定义时照旧只认「完成」和 Esc。
     */
    useEffect(() => {
        if (!drawer || editing) {
            return undefined;
        }
        const onDown = (e: PointerEvent): void => {
            const target = e.target as Element | null;
            if (host.current?.contains(target) || target?.closest?.('[data-context-menu]')) {
                return;
            }
            setDrawer(false);
        };
        window.addEventListener('pointerdown', onDown, true);
        return () => window.removeEventListener('pointerdown', onDown, true);
    }, [drawer, editing]);

    /*
     * 抽屉一收就退出自定义。
     *
     * 不退的话下次展开还停在编辑态 —— 那时候点一格是换层不是开面板，而人已经忘了
     * 上次进过这个模式，点下去的结果完全不是他要的。
     */
    useEffect(() => {
        if (!drawer && editing) {
            setEditing(false);
        }
    }, [drawer, editing]);

    // Esc 收起来 —— 展开之后它盖住了下面的东西，得有一条不用挪鼠标的退路。
    useEffect(() => {
        if (!drawer) {
            return;
        }
        const onKey = (e: KeyboardEvent): void => {
            if (e.key !== 'Escape') {
                return;
            }
            // 正拖着一格时 Esc 归拖动管（取消、飞回原处），这里不动。
            if (dragging) {
                return;
            }
            // 正在自定义时，Esc 先退出自定义 —— 一下退两层容易误操作。
            if (editing) {
                setEditing(false);
                return;
            }
            setDrawer(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [drawer, editing, dragging]);

    const isOn = (entry: BarEntry): boolean =>
        (entry === 'extensions'
            ? !!extensionsOpen
            : open.has(panelId(entry)));

    /*
     * 开关：开着就关掉，关着就打开。
     *
     * dock 已经有这两个动作，直接对上。
     */
    const toggle = (entry: BarEntry): void => {
        if (entry === 'extensions') {
            onExtensions();
            return;
        }
        if (!isPanelEntry(entry)) {
            return;
        }
        const id = panelId(entry);
        if (open.has(id)) {
            dock.close(id);
            return;
        }
        /*
         * 终端默认以悬浮窗打开。
         *
         * 它是个控制台，半透明浮在工作区上、想拖到哪就到哪最顺手，不该占一整栏。
         * 位置放在偏右下，别一开就盖住中间的工作区。
         */
        if (entry === 'terminal') {
            const w = 600;
            const h = 380;
            dock.openAt(id, {
                x: Math.max(24, window.innerWidth - w - 80),
                y: Math.max(80, window.innerHeight - h - 120),
                width: w,
                height: h
            });
            return;
        }
        /*
         * 调试工作台也是悬浮窗。
         *
         * 它是边跑边看的东西：录一段、看结论、跳到积木、停下来看变量，整个过程都要
         * 同时盯着工作区和舞台，塞进某一栏里挤得两边都看不全；浮着可以拖到舞台旁边，
         * 不用了收起来也不动布局。偏右下，别一开就盖住工作区中间。
         */
        if (entry === 'debugger' || entry === 'lint') {
            // 「问题」和它是同一类东西：边看结论边跳到积木，也浮着；窄一点。
            const w = entry === 'lint' ? 520 : 620;
            const h = 560;
            dock.openAt(id, {
                x: Math.max(24, window.innerWidth - w - 48),
                y: Math.max(80, window.innerHeight - h - 60),
                width: w,
                height: h
            });
            return;
        }
        /*
         * 应用类的挨着已经开着的同类放，叠成标签页。
         *
         * 每个都单开一栏的话，开满六个就是六条谁也看不清的窄缝。编辑器自己那几个
         * 区不这么办 —— 它们本来就该各占一块。
         */
        /*
         * 装配和造型、声音一样是角色的一页，开在工作区那一组里当标签。
         *
         * 紧挨着「造型」放：碰撞箱配的就是造型，这两页来回切的频率最高。造型那一页没开着
         * （比如刚打开作品）时退回工作区旁边。
         */
        // 粒子编辑器搬进了装配（「粒子效果」页）：这颗钮打开装配、翻到那一页
        if (entry === 'particles') {
            openRigPage(EFFECTS_PAGE);
            return;
        }
        /*
         * 数据面板默认和资源、工作区一组当页签：两栏的表要五六百像素宽，只有那一组够宽。
         * 资源开着就挨着它，没开就排在工作区那一组末尾。
         */
        if (entry === 'datapanel' || entry === 'input') {
            const group = findNode(dock.layout.root, n => isGroup(n) && n.panels.includes(id));
            if (group && isGroup(group) && group.active === id) {
                dock.close(id);
            } else {
                openDataPanel(entry);
            }
            return;
        }
        if (entry === 'rig' || entry === 'tilemap') {
            const group = findNode(dock.layout.root, n => isGroup(n) && n.panels.includes(id));
            if (group && isGroup(group) && group.active === id) {
                dock.close(id);
            } else {
                const costumes = panelId('costumes');
                const beside = open.has(costumes) ? costumes : 'blocks';
                dock.openBeside(id, beside, {adjacent: beside === costumes});
            }
            return;
        }
        // 版本历史是一条竖着的时间线，停在角色那一栏当标签：一边看列表一边预览，舞台和工作区都不被挡
        if (entry === 'history') {
            const group = findNode(dock.layout.root, n => isGroup(n) && n.panels.includes(id));
            if (group && isGroup(group) && group.active === id) {
                dock.close(id);
            } else if (open.has(panelId('sprites'))) {
                dock.openBeside(id, panelId('sprites'), {adjacent: true});
            } else {
                dock.open(id);
            }
            return;
        }
        const apps = BAR_ITEMS.filter(x => x.group === '应用' && isPanelEntry(x.entry));
        const mine = apps.find(x => x.entry === entry);
        const sibling = apps
            .map(other => panelId(other.entry as Exclude<BarEntry, 'extensions'>))
            .find(other => other !== id && open.has(other));
        if (mine && sibling) {
            dock.openBeside(id, sibling);
        } else if (dock.locked && itemOf(entry)?.group !== '编辑器') {
            /*
             * 锁定的布局改不了分栏大小：新开一栏塞在舞台旁边，要用就得先解锁、拉宽、再锁上。
             * 并成已有那一组（角色栏所在）的一页，不新开栏；上次放在单独一栏的也不照原样还原。
             * 编辑器自己的那几个区（资源、舞台这些）不在此列：它们收起再开要回原来那一格。
             */
            const host = open.has(panelId('sprites')) ? panelId('sprites') : 'blocks';
            dock.openBeside(id, host, {fresh: true});
        } else {
            dock.open(id);
        }
    };

    const TIER_NAME: Record<string, string> = {
        pinned: i18nT('在顶栏'), drawer: i18nT('在抽屉'), hidden: i18nT('已收起')
    };

    /*
     * 正在拖的是谁，以及它会落在哪。
     *
     * 自己接 pointer 事件，不用 HTML5 原生拖放。原生那套在触屏上根本不触发（手机也
     * 要能调），而且拖影是浏览器画的、样式管不着。pointer 事件一套代码覆盖鼠标、触
     * 屏、手写笔，落点自己按坐标算，反馈也就能画成想要的样子。
     */
    /** 顶栏里的插入位置，null 表示不落在顶栏。 */
    const [dropAt, setDropAt] = useState<number | null>(null);
    /** 拖到哪个分区上了：换层用。 */
    const [dropZone, setDropZone] = useState<BarTier | null>(null);
    /*
     * 跟着指针走的那个影子的位置。
     *
     * 自己接 pointer 事件就没有浏览器画的拖影了，得自己画一个 —— 不然按下去之后指针
     * 上什么都没有，只有远处某个格子淡了一下，看不出「我正拿着东西」。
     */
    const [ghost, setGhost] = useState<{x: number; y: number} | null>(null);
    /*
     * 无缝的拖动：拿起来的那一格**不留在原地**。
     *
     * 真拖起来（走够几像素）之后，被拖的那个从所有名单里摘掉，落点处放一个同样大
     * 小的空位（.pb-slot），旁边的格子用 FLIP 滑开让位；指针不在任何区上时空位回到
     * 起点 —— 这就是「取消才回去」。松手时影子飞到空位上再落成真的按钮。
     */
    const [moved, setMoved] = useState(false);
    /** 起点：哪一层、第几个（自己摘掉之后的序号）。 */
    const origin = useRef<{zone: BarTier; index: number} | null>(null);
    /** 影子正飞向的落点（视口坐标，空位中心）；有值时影子带过渡。 */
    const [landing, setLanding] = useState<{x: number; y: number} | null>(null);

    const endDrag = (): void => {
        setDragging(null);
        setMoved(false);
        setDropAt(null);
        setDropZone(null);
        setGhost(null);
        setLanding(null);
        origin.current = null;
        grabRef.current = null;
    };

    /*
     * FLIP：每次渲染后，谁挪了位置就从旧位置滑到新位置。
     *
     * 空位插进来、拿走，旁边的格子在布局上是瞬间跳的；记下上一帧每个按钮的矩形，
     * 用 WAAPI 从旧位置补一段位移过渡，看起来就是滑开让位。只在拖动期间做。
     */
    const flipRects = useRef(new Map<string, {left: number; top: number}>());
    useLayoutEffect(() => {
        const root = host.current;
        if (!root) {
            return;
        }
        const now = new Map<string, {left: number; top: number}>();
        root.querySelectorAll<HTMLElement>('[data-entry]').forEach(el => {
            const key = `${el.dataset.where}:${el.dataset.entry}`;
            const rect = el.getBoundingClientRect();
            /*
             * 量的是**布局位置**，不是画面上此刻的位置。
             *
             * 上一段位移动画可能还没跑完，getBoundingClientRect 给的是动画中途的坐标；
             * 拿它当下一帧的基准，误差会一帧一帧滚雪球（拖动时每次 pointermove 都重渲
             * 染一次），格子越飞越远。所以把当前 transform 里的位移扣掉，得到真正的布局
             * 位置，前后两帧的布局位置才是要补的距离；新动画从「此刻画面上的位置」起步
             * （布局差 + 当前位移），不跳。
             *
             * 比例：矩形坐标和 transform 的像素不一定是同一个单位（浏览器整页缩放、
             * 祖先上的 CSS zoom 都会错开），用 矩形宽 / offsetWidth 自校准。
             */
            const scale = el.offsetWidth > 0 ? rect.width / el.offsetWidth : 1;
            const t = getComputedStyle(el).transform;
            const m = t && t !== 'none' ? new DOMMatrixReadOnly(t) : null;
            const offX = m ? m.e : 0;
            const offY = m ? m.f : 0;
            const truth = {left: rect.left - offX * scale, top: rect.top - offY * scale};
            now.set(key, truth);
            const prev = flipRects.current.get(key);
            if (prev && dragging && typeof el.animate === 'function') {
                const dx = (prev.left - truth.left) / scale;
                const dy = (prev.top - truth.top) / scale;
                if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
                    el.getAnimations().forEach(anim => anim.cancel());
                    el.animate(
                        [{transform: `translate(${dx + offX}px, ${dy + offY}px)`}, {transform: 'none'}],
                        {duration: 180, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)'}
                    );
                }
            }
        });
        flipRects.current = now;
    });

    /*
     * 拖到哪儿了：按指针坐标现场算，不靠 dragover 冒泡。
     *
     * 先看在不在顶栏那一片，是的话再按落在哪一格的左右半边定插入位置 —— 只按「在第
     * 几格上」的话，往最右边拖永远插不到末尾。不在顶栏就看压在哪个分区上。
     */
    /*
     * 三套坐标：指针（clientX，视口像素）、getBoundingClientRect、fixed 定位的
     * left/top（CSS 像素）。祖先上有 CSS zoom 或者浏览器整页缩放时，三者两两都差一个
     * 比例，影子跟着指针走会越走越偏，落在格子上的判断也偏。这里量出两个比例自校准：
     *   zoom  = 祖先上 zoom 的乘积（视口像素 / CSS 像素）
     *   ratio = 宿主矩形宽 / offsetWidth（矩形像素 / CSS 像素）
     */
    const metrics = (): {zoom: number; ratio: number} => {
        const el = host.current;
        let zoom = 1;
        for (let n: HTMLElement | null = el; n; n = n.parentElement) {
            const z = parseFloat(getComputedStyle(n).zoom || '1');
            if (z && z !== 1) {
                zoom *= z;
            }
        }
        const ratio = el && el.offsetWidth > 0 ? el.getBoundingClientRect().width / el.offsetWidth : 1;
        return {zoom, ratio};
    };
    /** 指针坐标换到 getBoundingClientRect 的坐标里。 */
    const toRectSpace = (x: number, y: number): {x: number; y: number} => {
        const {zoom, ratio} = metrics();
        return {x: x * ratio / zoom, y: y * ratio / zoom};
    };
    /** 指针坐标换到 fixed 定位用的 CSS 像素。 */
    const toCss = (x: number, y: number): {x: number; y: number} => {
        const {zoom} = metrics();
        return {x: x / zoom, y: y / zoom};
    };
    /*
     * 影子就是被拖的那一格本身。
     *
     * 拿起时把那个按钮原样克隆一份（样子、徽标、字都在），装进一个 fixed 定位的盒子
     * 跟着指针走；指针按在格子的哪一点，就一直压在那一点（grab），所以拿起来的一瞬
     * 什么都没动 —— 这才是无缝。以前是另画一个带图标和字的药丸，一拿起来就变了个
     * 东西，还从指针右下方冒出来。
     */
    const grabRef = useRef<{
        where: 'bar' | 'drawer';
        grab: {x: number; y: number};
        width: number;
        height: number;
        clone: HTMLElement;
    } | null>(null);
    const ghostBox = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const box = ghostBox.current;
        const info = grabRef.current;
        if (!box || !info || !ghost) {
            return;
        }
        if (box.firstChild !== info.clone) {
            box.replaceChildren(info.clone);
        }
    }, [ghost]);

    /**
     * 指针落在这一堆格子的第几个空当上。
     *
     * 数的是「排在指针前面的有几个」，而不是「第一个排在指针后面的是谁」。格子是
     * 网格、会换行，前一种数法对每一种落点都成立：
     *
     * - 整行都在指针上方的，一律算在前面；
     * - 和指针同一行的，看指针在它左半边还是右半边；
     * - 落在两行之间的空隙里，上面那些行数完、下面那些一个都不数，就是下一行的开头；
     * - 落在最后一格右边的空地上，全都数上，就是末尾。
     *
     * 原来是「从头找第一个该排在指针后面的，找不到就算末尾」。同一行里没问题，多行
     * 就不对了：指针落在行与行之间，或者落在某一行末尾的空地上，都会一路找不到、
     * 直接算成整个区的末尾 —— 明明放在中间，松手却飞到最后一个去了。
     *
     * @param slots 这一堆格子，按显示顺序。
     * @param x 指针在 rect 坐标里的横坐标。
     * @param y 纵坐标。
     * @return 插到第几个之前。
     */
    const slotIndexAt = (slots: Element[], x: number, y: number): number => {
        let at = 0;
        for (let i = 0; i < slots.length; i++) {
            const s = slots[i].getBoundingClientRect();
            const sameRow = y >= s.top && y <= s.bottom;
            const rowAbove = s.bottom < y;
            if (rowAbove || (sameRow && x >= s.left + (s.width / 2))) {
                at = i + 1;
            }
        }
        return at;
    };

    const aimAt = (clientX: number, clientY: number): void => {
        const {x, y} = toRectSpace(clientX, clientY);
        const barEl = host.current?.querySelector('.pb');
        if (barEl) {
            const r = barEl.getBoundingClientRect();
            if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
                const slots = [...barEl.querySelectorAll<HTMLElement>('.pb-item')]
                    .filter(el => !el.classList.contains('pb-more') && el.dataset.entry !== 'extensions');
                setDropAt(slotIndexAt(slots, x, y));
                setDropZone(null);
                return;
            }
        }
        setDropAt(null);
        const zones = host.current?.querySelectorAll('.pb-zone') ?? [];
        for (const el of zones) {
            const r = el.getBoundingClientRect();
            if (x < r.left || x > r.right || y < r.top || y > r.bottom) {
                continue;
            }
            setDropZone((el as HTMLElement).dataset.zone as BarTier);
            setDropAt(slotIndexAt([...el.querySelectorAll('.pb-item')], x, y));
            return;
        }
        setDropZone(null);
    };

    /*
     * 松手：按当前落点安置。
     *
     * 用 ref 存最新的落点 —— 松手那一刻要读的是「刚才算到哪」，而 state 在这个闭包
     * 里可能还是上一轮的值。
     */
    const aim = useRef<{at: number | null; zone: BarTier | null}>({at: null, zone: null});
    aim.current = {at: dropAt, zone: dropZone};

    const startDrag = (entry: BarEntry, e: React.PointerEvent, where: 'bar' | 'drawer'): void => {
        e.preventDefault();
        setDragging(entry);
        const el = e.currentTarget as HTMLElement;
        {
            const {zoom, ratio} = metrics();
            const r = el.getBoundingClientRect();
            const clone = el.cloneNode(true) as HTMLElement;
            clone.classList.add('pb-ghost-item');
            clone.removeAttribute('data-entry');
            clone.removeAttribute('title');
            grabRef.current = {
                where,
                grab: {x: e.clientX / zoom - r.left / ratio, y: e.clientY / zoom - r.top / ratio},
                width: r.width / ratio,
                height: r.height / ratio,
                clone
            };
        }
        el.setPointerCapture(e.pointerId);
        // 起点：按下就动的话手一抖就换了位置，走够几像素才算真在拖。
        const from = {x: e.clientX, y: e.clientY};
        const tier = tierOf(entry);
        origin.current = {zone: tier, index: Math.max(0, prefs[tier].indexOf(entry))};
        let dragged = false;
        const move = (ev: PointerEvent): void => {
            if (!dragged &&
                Math.abs(ev.clientX - from.x) + Math.abs(ev.clientY - from.y) < 5) {
                return;
            }
            dragged = true;
            setMoved(true);
            const at = toCss(ev.clientX, ev.clientY);
            const grab = grabRef.current?.grab ?? {x: 0, y: 0};
            setGhost({x: at.x - grab.x, y: at.y - grab.y});
            aimAt(ev.clientX, ev.clientY);
        };
        const finish = (apply: boolean): void => {
            el.releasePointerCapture?.(e.pointerId);
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', cancel);
            window.removeEventListener('keydown', key);
            // 没挪动过就当没拖过 —— 编辑模式下点一下本来就不做事。
            if (!dragged) {
                endDrag();
                return;
            }
            const {at, zone} = aim.current;
            const settle = (): void => {
                if (apply) {
                    if (zone && at !== null) {
                        moveTo(entry, zone, at);
                    } else if (at !== null) {
                        movePinned(entry, stripIndexToPinned(entry, at));
                    } else if (zone) {
                        setTier(entry, zone);
                    }
                }
                endDrag();
            };
            // 影子飞到空位上再落成真的：空位在哪，是刚才那一帧画好的。
            const slot = host.current?.querySelector('.pb-slot');
            if (!slot) {
                settle();
                return;
            }
            const r = slot.getBoundingClientRect();
            const {ratio} = metrics();
            setLanding({x: r.left / ratio, y: r.top / ratio});
            window.setTimeout(settle, 170);
        };
        const up = (): void => finish(true);
        // 浏览器把这次触摸收走了（比如当成滚动）：当取消处理，别卡在拖动态里。
        const cancel = (): void => {
            setDropAt(null);
            setDropZone(null);
            aim.current = {at: null, zone: null};
            finish(false);
        };
        // Esc 取消：空位本来就在起点，影子飞回去，什么都不改。
        const key = (ev: KeyboardEvent): void => {
            if (ev.key === 'Escape') {
                setDropAt(null);
                setDropZone(null);
                aim.current = {at: null, zone: null};
                finish(false);
            }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
        window.addEventListener('keydown', key);
    };

    /*
     * 顶栏那一排的空位序号换算成名单里的序号。
     *
     * 扩展库单独画在分隔线后面，不参与那一排的排序，所以那一排的序号是在「去掉扩展
     * 库、去掉正拖着的」之后数的；名单（place 会先把正拖着的摘掉）里要跳过扩展库。
     */
    const stripIndexToPinned = (entry: BarEntry, at: number): number => {
        const list = prefs.pinned.filter(x => x !== entry);
        const before = list.filter(x => x !== 'extensions')[at];
        if (before !== undefined) {
            return list.indexOf(before);
        }
        const ext = list.indexOf('extensions');
        return ext >= 0 ? ext : list.length;
    };

    /** 正被拖着（真挪动了）的那个：各处名单里都不画它。 */
    const holding: BarEntry | null = moved ? dragging : null;

    /**
     * 某一区里空位该在第几个；不该有空位就是 null。
     * 指针在哪一区就在那一区（顶栏是 zone 为 null），哪儿都不在就回起点。
     */
    const slotIn = (zone: BarTier | 'bar', count: number): number | null => {
        if (!holding) {
            return null;
        }
        const over = zone === 'bar' ? (dropZone === null && dropAt !== null) : dropZone === zone;
        if (over) {
            return Math.max(0, Math.min(count, dropAt ?? count));
        }
        const nowhere = dropAt === null && dropZone === null;
        const home = origin.current;
        if (nowhere && home && (zone === 'bar' ? home.zone === 'pinned' : home.zone === zone)) {
            return Math.max(0, Math.min(count, home.index));
        }
        return null;
    };

    const withSlot = (
        items: BarItem[], zone: BarTier | 'bar', where: 'bar' | 'drawer'
    ): React.ReactNode[] => {
        const at = slotIn(zone, items.length);
        const out: React.ReactNode[] = [];
        items.forEach((item, i) => {
            if (at === i) {
                out.push(<span key={`slot-${i}`} className={`pb-slot${where === 'drawer' ? ' is-grid' : ''}`} />);
            }
            out.push(button(item, where));
        });
        if (at === items.length) {
            out.push(<span key="slot-end" className={`pb-slot${where === 'drawer' ? ' is-grid' : ''}`} />);
        }
        return out;
    };

    const button = (item: BarItem, where: 'bar' | 'drawer'): React.ReactNode => {
        if (toolboxMode === 'embedded' && item.entry === 'toolbox') {
            return null;
        }
        const on = isOn(item.entry);
        const tier = tierOf(item.entry);
        // 编辑时顶栏那一排也能拖（用来排序），所以两处都要挂拖拽。
        const edit = editing;
        const held = dragging === item.entry;
        // 舞台收起来的时候，作品在跑也看得见：这一格用「运行中」的颜色，右键它就是停止 / 运行
        const quick = item.entry === 'stage' && !edit;
        const running = quick && run.running && !on;
        return (
            <button
                key={item.entry}
                type="button"
                className={
                    `pb-item${on && !edit ? ' is-on' : ''}` +
                    `${edit ? ` is-edit is-${tier}` : ''}` +
                    `${held ? ' is-held' : ''}` +
                    `${running ? ' is-running' : ''}`
                }
                title={edit
                    ? i18nT('{label}：{p}，拖动可更改位置', {label: i18nT(item.label), p: TIER_NAME[tier]})
                    : quick
                        ? (run.running
                            ? i18nT('{label}：右键停止作品', {label: i18nT(item.label)})
                            : i18nT('{label}：右键运行作品', {label: i18nT(item.label)}))
                        : (where === 'bar' ? i18nT(item.label) : undefined)}
                aria-label={i18nT(item.label)}
                aria-pressed={edit ? undefined : on}
                data-entry={item.entry}
                data-where={where}
                onPointerDown={e => {
                    if (edit && e.button === 0) {
                        startDrag(item.entry, e, where);
                    }
                }}
                onContextMenu={quick ? e => {
                    // 舞台图标右键：在跑就停，没跑就运行。舞台开着时也一样好用
                    e.preventDefault();
                    if (run.running) {
                        engine.stopAll();
                    } else {
                        engine.greenFlag();
                    }
                } : undefined}
                onClick={() => {
                    // 编辑时点一下不做事 —— 这时候的动作是拖，不是开面板。
                    if (edit) {
                        return;
                    }
                    toggle(item.entry);
                    // 抽屉里点完就收：点它就是要用那个面板，抽屉还杵着挡视线。
                    if (where === 'drawer') {
                        setDrawer(false);
                    }
                }}
            >
                {navIcons[item.icon]}
                {/* 名字来自 barEntries 里那张顶层表（tm 标记过），在这里翻。 */}
                {where === 'drawer' ? <span className="pb-name">{i18nT(item.label)}</span> : null}
                {/*
                  * 编辑时每格右上角一枚小牌子，写着它现在在哪一层。
                  *
                  * 光靠颜色深浅分不出三层 —— 尤其「在抽屉」和「已收起」，它们在抽屉里
                  * 长得一样，区别只在关掉编辑模式之后还看不看得见。
                  */}
                {edit && where === 'drawer'
                    ? <span className="pb-tier">{TIER_NAME[tier]}</span> : null}
            </button>
        );
    };

    /** 置顶那一排，按用户排的顺序。 */
    const pinned = prefs.pinned
        .map(shownItem)
        .filter((x): x is BarItem => !!x)
        .filter(x => !(toolboxMode === 'embedded' && x.entry === 'toolbox'));
    /*
     * 顶栏放不下时，那一排（不含扩展库）末尾的几颗挪进抽屉，排在抽屉最前面。
     * 只是换个地方画，名单不动：窗口一宽它们自己回来。
     */
    const strip = pinned.filter(x => x.entry !== 'extensions');
    const inBar = Math.max(0, strip.length - overflow);
    const spilled = strip.slice(inBar);
    /*
     * 平时（非编辑）抽屉里只画抽屉层。
     *
     * 置顶的那些就在正上方那一排里，隔着几十像素再画一遍是重复；收起来的更不该画 ——
     * 那正是「我不想看见」的东西。抽屉的意思就是「顶栏放不下的都在这儿」。
     *
     * 顺序按用户在编辑模式里排的来，也不再按用途分组：他既然特意把常用的挪到前面，
     * 展开时就该是那个样子；而一共就十来个，分不分组都一眼扫得完。
     */
    const drawerItems = [...spilled, ...prefs.drawer
        .map(shownItem)
        .filter((x): x is BarItem => !!x)];

    return (
        <div
            className="pb-host"
            ref={host}
            // 悬停那一套只给鼠标：手指按下也会发 enter / 抬起发 leave，照单全收的话
            // 一点开就被 leave 收掉。
            onPointerEnter={e => e.pointerType === 'mouse' && keep()}
            onPointerLeave={e => e.pointerType === 'mouse' && release()}
        >
            {/*
              * 顶栏本身也是一个放置区：拖进来 = 置顶，在里面拖 = 排序。
              *
              * 插入位置按指针落在哪一格的左右半边算 —— 只按「在第几格上」的话，往
              * 最右边拖永远插不到末尾。
              *
              * `dropZone === null` 才是「落在顶栏这条上」：抽屉里那三个区也会给
              * dropAt，只看它的话在抽屉里拖动时顶栏会跟着冒出插入线来。
              */}
            <div
                className={`pb${editing ? ' is-edit' : ''}` +
                    `${dragging && !dropZone && dropAt !== null ? ' is-drop' : ''}`}
            >
                {withSlot(strip.slice(0, inBar).filter(x => x.entry !== holding), 'bar', 'bar')}
                {/*
                  * 扩展库单独一组。
                  *
                  * 前面那一排每一颗都是开关一个面板 / 窗口，扩展库点了是整页盖上来 ——
                  * 不是一种行为，混在一排里看着像第七个面板。所以隔一条线自己站着，也
                  * 不参与那一排的拖动排序（名单里它永远在末尾，见 stripIndexToPinned）。
                  */}
                {(() => {
                    const ext = pinned.find(x => x.entry === 'extensions');
                    return ext && ext.entry !== holding
                        ? <><span className="pb-divider" />{button(ext, 'bar')}</>
                        : null;
                })()}
                <span className="pb-divider" />
                {/*
                  * 展开那颗自己也是一个开关的样子，但它不开面板 —— 点它等于把抽屉
                  * 钉住，鼠标挪开也不收。触屏上没有 hover，全靠这一下。
                  */}
                <button
                    type="button"
                    className={`pb-item pb-more${drawer ? ' is-on' : ''}`}
                    title={i18nT('全部功能')}
                    aria-label={i18nT('全部功能')}
                    aria-expanded={drawer}
                    onPointerEnter={e => e.pointerType === 'mouse' && hold()}
                    onClick={() => {
                        window.clearTimeout(closing.current);
                        if (drawer && hoverOpened.current) {
                            // 悬停已经把它打开了：这一下是确认，不是关
                            hoverOpened.current = false;
                            return;
                        }
                        setDrawer(v => !v);
                    }}
                >{navIcons.grid}</button>
                <PluginEntries />
            </div>

            {/*
              * 抽屉。
              *
              * 一直挂在树上、靠类名开合，不是条件渲染 —— 要有大小过渡就得让浏览器
              * 看得见「从多小变到多大」，每次现建的元素没有起点可过渡。
              */}
            <div
                ref={drawerRef}
                className={`pb-drawer${drawer ? ' is-open' : ''}` +
                    `${editing ? ' is-editing' : ''}`}
                role="dialog"
                aria-label={i18nT('全部功能')}
                aria-hidden={!drawer}
                style={{
                    // 三排封顶，再多就滚 —— 数目写在 CSS 变量里，格子高度那边算。
                    ['--pb-rows' as string]: String(DRAWER_ROWS),
                    ['--pb-cols' as string]: String(DRAWER_COLS)
                }}
            >
                <div className="pb-drawer-scroll">
                    {editing ? (
                        /*
                         * 编辑时按「在哪一层」分区，不按用途分组。
                         *
                         * 拖动要有个明确的落点：拖到哪一区就是哪一层。按用途分的话
                         * （编辑器 / 应用 / 其它）跟层级是两个维度，拖过去不知道会
                         * 落成什么。
                         */
                        (['pinned', 'drawer', 'hidden'] as BarTier[]).map(zone => {
                            /*
                             * 三个区都按用户排的顺序画。
                             *
                             * 抽屉那一层原本是「不在另两个名单里」推导出来的，没有自
                             * 己的顺序、只能按名册的固定次序 —— 可抽屉里一样有常用不
                             * 常用之分。现在三个名单各自有序，三区都能拖着排。
                             */
                            const items = prefs[zone]
                                .map(shownItem)
                                .filter((x): x is BarItem => !!x)
                                .filter(x => x.entry !== holding);
                            const NOTE: Record<string, [string, string]> = {
                                pinned: [i18nT('在顶栏'), i18nT('不用展开就能点，左右拖可以排顺序')],
                                drawer: [i18nT('在抽屉里'), i18nT('展开后可见')],
                                hidden: [i18nT('已收起'), i18nT('需要时可在此找回')]
                            };
                            const [title, note] = NOTE[zone];
                            return (
                                <div
                                    key={zone}
                                    data-zone={zone}
                                    className={`pb-zone${dropZone === zone ? ' is-over' : ''}`}
                                >
                                    <div className="pb-group">
                                        {title}
                                        <span className="pb-group-note">{note}</span>
                                    </div>
                                    <div className="pb-grid">
                                        {withSlot(items, zone, 'drawer')}
                                        {items.length === 0 && slotIn(zone, 0) === null
                                            ? <span className="pb-empty">{i18nT('拖到这里')}</span>
                                            : null}
                                    </div>
                                </div>
                            );
                        })
                    ) : (
                        <>
                        <div className="pb-grid">
                            {drawerItems.map(item => button(item, 'drawer'))}
                            {drawerItems.length === 0 ? (
                                <span className="pb-empty">
                                    {i18nT('全部位于顶栏。点击「自定义」可将部分移到此处。')}
                                </span>
                            ) : null}
                        </div>
                        <ExtensionDrawerItems onPick={() => setDrawer(false)} />
                        </>
                    )}
                </div>

                {/*
                  * 底下那条：进出编辑模式，以及恢复默认。
                  *
                  * 放在抽屉里而不是设置对话框里 —— 要调的正是眼前这些格子，在别处开一
                  * 个窗口调、再回来看效果，中间隔了两次开合。
                  */}
                <div className="pb-foot">
                    {editing ? (
                        <span className="pb-hint">{i18nT('拖动图标：放到顶栏、抽屉或收起')}</span>
                    ) : null}
                    {editing ? (
                        <button
                            type="button"
                            className="pb-foot-btn"
                            onClick={() => resetBarPrefs()}
                        >{i18nT('恢复默认')}</button>
                    ) : null}
                    <button
                        type="button"
                        className={`pb-foot-btn${editing ? ' is-on' : ''}`}
                        onClick={() => setEditing(v => !v)}
                    >{editing ? i18nT('完成') : i18nT('自定义')}</button>
                </div>
            </div>

            {/*
              * 跟着指针的影子。
              *
              * 直接挂在这一层而不是 portal 到 body：抽屉的 z-index 已经够高，而 portal
              * 出去要另算坐标系。pointer-events: none 是必须的 —— 影子压在指针底下，
              * 不穿透的话 aimAt 永远算到它自己身上。
              */}
            {dragging && ghost && grabRef.current ? (
                <div
                    ref={ghostBox}
                    className={`pb-ghost${grabRef.current.where === 'drawer' ? ' pb-grid is-grid' : ''}${landing ? ' is-landing' : ''}`}
                    style={landing
                        ? {left: landing.x, top: landing.y, width: grabRef.current.width, height: grabRef.current.height}
                        : {left: ghost.x, top: ghost.y, width: grabRef.current.width, height: grabRef.current.height}}
                    aria-hidden="true"
                />
            ) : null}
        </div>
    );
};

export default PluginBar;
