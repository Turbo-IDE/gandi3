import React, {useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {ENGINE_EXTENSIONS} from '@/extensions/catalogue';
import {install as installExtension} from '@/extensions/library';
import {LuChevronLeft, LuChevronRight, LuMaximize, LuMinus, LuPlus} from 'react-icons/lu';
import {engine} from '@/vm/engine';
import {useSettings} from '@/settings';
import {holdHoverUntilLeave} from '@/ui/uiFlags';
import {useCostumes} from '@/vm/useAssets';
import {AssetThumb} from '@/vm/assetThumbs';
import {costumeKey} from '@/vm/tree';
import Canvas from '@/paint2/ui/Canvas';
import Rulers from '@/paint2/ui/Rulers';
import Drawer from '@/paint2/ui/Drawer';
import {Select} from '@/paint2/ui/bits';
import {useCanvasTheme, useRulers} from '@/paint2/ui/canvasPrefs';
import {draw as drawDoc, paintTheme} from '@/paint2/render/render';
import {type Doc, docBounds, emptyDoc} from '@/paint2/model/doc';
import {vec} from '@/paint2/model/geom';
import {readSVG} from '@/paint2/io/svgIn';
import {type Viewport, fit, toDocument, toScreen, viewportOf, zoomBy, zoomOf, zoomTo} from '@/paint2/render/viewport';
import {collabActive, onCollabActive, registerSurface, surfaceMoved} from '@/collab/surfaces';
import {toast} from '@/ui/toast';
import * as reg from './registry';
import * as clipboard from './clipboard';
import {registerRigCommands, rigCombo, toolCommandId} from './keys';
import {EFFECTS_PAGE, RIG_PAGE_EVENT, lastRigPage, rememberRigPage, takeWantedRigPage} from './rigSession';
import {setRigView} from './rigView';
import {Tip} from './Tip';
import {readable} from '@/ui/keymap';
import {buildMenu} from './menus';
import {ErrorBoundary} from './ErrorBoundary';
import * as session from './rigSession';
import * as snapRig from './snapRig';
import type {Guide as SnapGuide} from '@/paint2/model/snap';
import {useSnapping} from '@/paint2/ui/canvasPrefs';
import ContextMenu, {type ContextMenuState} from '@/ui/ContextMenu';
import NameDialog from '@/ui/NameDialog';
import * as objects from './objects';
import {stats} from './stats';
import {anchorGlyph, bodyAt, hitAt, makeGizmo, type Body, type Hit} from './gizmo';
import {Mount, SectionView, itemStore, multiStore, objectStore} from './Section';
import {Slot} from './Slot';
import {Icon, icons} from './icons';
import CostumeTree from './CostumeTree';
import Outliner, {type OutlinerRow} from './Outliner';
import type {Anchor, Any, EditorChrome, GandiObject, LocalRect, Point, RigToolContext} from './types';
import '@/paint2/ui/paint2.css';
import '@/paint/paint.css';
import './rig.css';
import {t as i18nT} from '@/i18n';
import {StageGuides, pageHasGuides} from './OverlayBar';

/**
 * 装配编辑器：造型画板的骨架，换一套工具。
 *
 * 画布、标尺、缩放、抽屉、属性栏全部是造型编辑器（paint2 / paint）那一份代码：同一个
 * Canvas 画底图和网格，同一个 Drawer 收左栏，同一个属性栏样式。装配自己只做三件事：
 * 把扩展注册的工具画成手柄、把手柄拖动写回物体、让扩展在画布上画预览。
 *
 * 一个物体上能装任意多件东西：几盏灯、几个发射器、几十个碰撞体。每一件在左边树里一行、
 * 在画布上一组手柄、在右边属性栏一节；一份的那种（材质、刚体）是物体上的一节。
 *
 * 画面在这里是**只读底图**，要改画面走「改画面」跳回造型编辑器。
 */

/** 一件东西的地址：哪把工具的哪一件（一份的那种 id 是 ''）。 */
interface ItemRef {
    tool: string;
    id: string;
}
type Sel =
    | {kind: 'none'}
    | {kind: 'anchor'; id: string}
    | {kind: 'item'; tool: string; id: string}
    | {kind: 'multi'; anchors: string[]; items: ItemRef[]};

const sameRef = (a: ItemRef, b: ItemRef): boolean => a.tool === b.tool && a.id === b.id;
const inSelAnchor = (s: Sel, id: string): boolean =>
    (s.kind === 'anchor' && s.id === id) || (s.kind === 'multi' && s.anchors.includes(id));
const inSelItem = (s: Sel, ref: ItemRef): boolean =>
    (s.kind === 'item' && s.tool === ref.tool && s.id === ref.id) || (s.kind === 'multi' && s.items.some(x => sameRef(x, ref)));
const partsOf = (s: Sel): {anchors: string[]; items: ItemRef[]} => ({
    anchors: s.kind === 'anchor' ? [s.id] : s.kind === 'multi' ? s.anchors : [],
    items: s.kind === 'item' ? [{tool: s.tool, id: s.id}] : s.kind === 'multi' ? s.items : []
});
const selOf = (anchors: string[], items: ItemRef[]): Sel => {
    const a = [...new Set(anchors)];
    const t: ItemRef[] = [];
    for (const r of items) {
        if (!t.some(x => sameRef(x, r))) {
            t.push(r);
        }
    }
    if (a.length + t.length === 0) {
        return {kind: 'none'};
    }
    if (a.length === 1 && t.length === 0) {
        return {kind: 'anchor', id: a[0]};
    }
    if (t.length === 1 && a.length === 0) {
        return {kind: 'item', tool: t[0].tool, id: t[0].id};
    }
    return {kind: 'multi', anchors: a, items: t};
};
interface Band {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
}
type Wide = 'lg' | 'md' | 'sm' | 'xs';

const widthClass = (w: number): Wide =>
    (w >= 1180 ? 'lg' : w >= 900 ? 'md' : w >= 620 ? 'sm' : 'xs');

/* ---------- 造型 → Doc ---------- */

const docCache = new Map<string, Doc>();
const pendingDocs = new Map<string, Promise<Doc>>();

const loadDoc = (costume: Any): Promise<Doc> => {
    const key = String(costume?.assetId ?? costume?.md5 ?? '');
    if (!key) {
        return Promise.resolve(emptyDoc());
    }
    const hit = docCache.get(key);
    if (hit) {
        return Promise.resolve(hit);
    }
    let p = pendingDocs.get(key);
    if (!p) {
        const centre = vec(costume.rotationCenterX ?? 0, costume.rotationCenterY ?? 0);
        if (costume.dataFormat === 'svg') {
            p = readSVG(costume.asset?.decodeText?.() ?? '', centre);
        } else {
            p = new Promise<Doc>((resolve, reject) => {
                const image = new Image();
                image.onload = () => resolve({
                    rotationCentre: vec(
                        costume.rotationCenterX ?? image.naturalWidth / 2,
                        costume.rotationCenterY ?? image.naturalHeight / 2
                    ),
                    bitmapResolution: costume.bitmapResolution ?? 1,
                    children: [{
                        id: 'bitmap',
                        kind: 'raster',
                        transform: {a: 1, b: 0, c: 0, d: 1, e: 0, f: 0},
                        image,
                        width: image.naturalWidth,
                        height: image.naturalHeight,
                        source: {dataURI: image.src}
                    }]
                } as Doc);
                image.onerror = () => reject(new Error(i18nT('无法打开该位图')));
                image.src = costume.asset?.encodeDataURI?.() ?? '';
            });
        }
        p = p.then(doc => {
            docCache.set(key, doc);
            pendingDocs.delete(key);
            return doc;
        });
        pendingDocs.set(key, p);
    }
    return p;
};

const useCostumeDoc = (costume: Any): {doc: Doc; loading: boolean; problem: string | null} => {
    const key = String(costume?.assetId ?? costume?.md5 ?? '');
    const [state, setState] = useState<{key: string; doc: Doc; problem: string | null}>(() => ({key: '', doc: emptyDoc(), problem: null}));
    useEffect(() => {
        let live = true;
        if (!costume) {
            setState({key, doc: emptyDoc(), problem: null});
            return undefined;
        }
        loadDoc(costume)
            .then(doc => live && setState({key, doc, problem: null}))
            .catch((err: Error) => live && setState({key, doc: emptyDoc(), problem: err.message}));
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    return {doc: state.doc, loading: state.key !== key, problem: state.problem};
};

const useObjectsTick = (): number => {
    const ver = useRef(0);
    return useSyncExternalStore(
        fn => objects.onObjects(() => {
            ver.current++;
            fn();
        }),
        () => ver.current,
        () => ver.current
    );
};

/* 两侧收没收：装配自己记一份，不跟造型编辑器混 —— 那边收起图层不等于这边不想看物体 */
const PANELS_KEY = 'gandi3.engine.rigPanels';
const readPanels = (): {left: boolean; right: boolean} => {
    try {
        return {left: true, right: true, ...JSON.parse(localStorage.getItem(PANELS_KEY) ?? '{}')};
    } catch {
        return {left: true, right: true};
    }
};
let panelState = readPanels();
const panelListeners = new Set<() => void>();
const setPanel = (which: 'left' | 'right', open: boolean): void => {
    panelState = {...panelState, [which]: open};
    try {
        localStorage.setItem(PANELS_KEY, JSON.stringify(panelState));
    } catch {
        // 存不下就算了
    }
    panelListeners.forEach(fn => fn());
};
const useRigPanels = (): {left: boolean; right: boolean} => useSyncExternalStore(
    fn => {
        panelListeners.add(fn);
        return () => {
            panelListeners.delete(fn);
        };
    },
    () => panelState,
    () => panelState
);

const targetOf = (id: string): Any => engine.vm?.runtime?.getTargetById?.(id) ?? null;
const newId = (): string => Math.random().toString(36).slice(2, 8);

/* ---------- 主体 ---------- */

/**
 * `editor` 是扩展用 registerEditor 注册的那份：给了就按它的 chrome 裁掉不要的几块、只留它
 * 点名的工具、把它自己的手柄和右栏长上来。不给就是内置的「装配」。
 */
export const RigEditor: React.FC<{targetId: string; editor?: reg.Editor}> = ({targetId, editor}) => {
    /*
     * 外壳要哪几块：扩展注册的编辑器说了算，其次是这一页说了算。
     * 一页可以砍掉左栏 / 右栏 / 造型条，然后用它自己的 left / right / render 换上来。
     */
    const chromeOf = (pageChrome: EditorChrome | undefined): EditorChrome =>
        ({...(pageChrome ?? {}), ...((editor?.chrome || {}) as EditorChrome)});
    const engineVersion = reg.useEngine();
    const objectsTick = useObjectsTick();
    const target = targetOf(targetId);
    // 引擎数据层按造型「全名」（文件夹各级用 // 连上名字，见 vm/tree 的 costumeKey）认造型，
    // VM 里的 name 现在是纯名字，所以这里把 name 换成全名，下面一路都是全名
    const rawCostumes = useCostumes(targetId);
    const costumes = useMemo(() => rawCostumes.map(c => ({...c, name: costumeKey(c)})), [rawCostumes]);
    const panels = useRigPanels();
    const {hoverExpand} = useSettings();
    const {on: rulersOn} = useRulers();
    const {on: snapOn} = useSnapping();
    const {theme: canvasTheme} = useCanvasTheme();

    stats.rigRenders++;
    const all = useMemo(() => objects.listObjects(targetId), [targetId, objectsTick]);
    /*
     * 分页：一个引擎扩展一页（碰撞 / 光照 / 粒子）。扩展注册的编辑器（registerEditor）
     * 自己点名要哪些工具，那种情况不分页。
     */
    const pages = useMemo(() => (editor ? [] : reg.listRigPages()), [engineVersion, editor]);
    // 上次看的是哪一页：切走再切回来、从别处打开都停在那一页（见 rigSession 的 lastRigPage）
    const [pageId, setPageIdRaw] = useState<string>(() => lastRigPage());
    const setPageId = (id: string): void => {
        rememberRigPage(id);
        setPageIdRaw(id);
    };
    const page = pages.find(p => p.id === pageId) ?? pages[0] ?? null;
    // 停靠层的舞台浮窗要知道装配在看哪一页（粒子效果页有自己的预览，浮窗收起）
    useEffect(() => {
        setRigView(page?.id === EFFECTS_PAGE ? 'particles' : '');
    }, [page?.id]);
    useEffect(() => () => setRigView(''), []);
    useEffect(() => {
        if (pages.length && !pages.some(p => p.id === pageId)) {
            setPageIdRaw(pages[0].id);
        }
    }, [pages, pageId]);
    /*
     * 选着舞台时看的是「能开在舞台上的那一页」（没记过就兜底取第一张这样的页）：把它记下来。
     * 不记的话，换到角色时又落回第一页（碰撞）——人明明一直在看光照。
     */
    const onStage = Boolean(target?.isStage);
    useEffect(() => {
        if (!onStage) {
            return;
        }
        const stagePages = pages.filter(p => p.stage && p.render);
        const shown = stagePages.find(p => p.id === pageId) ?? stagePages[0];
        if (shown && shown.id !== pageId) {
            setPageId(shown.id);
        }
    }, [onStage, pages, pageId]);
    // 在页签条上点「+ 某扩展」：装之前记下要哪一个，它的页出现了就翻过去（不然装完还停在原来那一页）
    const wantAfterInstall = useRef<string | null>(null);
    useEffect(() => {
        const want = wantAfterInstall.current;
        const hit = want ? pages.find(p => p.plugins.includes(want)) : null;
        if (hit) {
            wantAfterInstall.current = null;
            setPageId(hit.id);
        }
    }, [pages]);
    // 别处点名要看某个扩展那一页（积木栏的按钮、场景设置里的「在装配编辑器里调」），见 hook.ts
    useEffect(() => {
        const opened = takeWantedRigPage();
        const early = opened ? pages.find(p => p.plugins.includes(opened) || p.id === opened) : null;
        if (early) {
            setPageId(early.id);
        }
        const onWant = (e: Event): void => {
            takeWantedRigPage();
            const plugin = (e as CustomEvent<string>).detail;
            const want = pages.find(p => p.plugins.includes(plugin) || p.id === plugin);
            if (want) {
                setPageId(want.id);
            }
        };
        window.addEventListener(RIG_PAGE_EVENT, onWant);
        return () => window.removeEventListener(RIG_PAGE_EVENT, onWant);
    }, [pages]);

    const chrome: EditorChrome = chromeOf(page?.chrome);

    const tools = useMemo(() => {
        const list = reg.listRigTools();
        if (editor?.tools) {
            return list.filter(t => editor.tools?.includes(t.id));
        }
        return page ? page.tools : list;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [engineVersion, editor, page]);

    /* ---- 选中什么、看哪一帧 ---- */
    const [selected, setSelected] = useState(() => Math.max(0, target?.currentCostume ?? 0));
    const shown = Math.min(selected, Math.max(0, costumes.length - 1));
    const costumeObj: Any = target?.getCostumes?.()[shown] ?? null;
    // 引擎数据按造型全名（文件夹//名字）记：造型在文件夹里时短名对不上，「只这张」的件会被当成别的造型上的
    const costume: string = costumeObj ? costumeKey(costumeObj) : '';
    const obj = useMemo(() => all.find(o => o.costumes.includes(costume)) ?? all[0] ?? null, [all, costume]);
    const frames = obj?.costumes ?? [];
    /** 最近拖过 / 点过的手柄：按 Delete 删它（多边形的顶点）。 */
    const activeHandle = useRef<{ref: ItemRef; handle: string} | null>(null);
    const [sel, setSelRaw] = useState<Sel>({kind: 'none'});
    const setSel = useCallback((next: Sel | ((prev: Sel) => Sel)): void => {
        activeHandle.current = null;
        setSelRaw(next);
    }, []);
    const [tool, setTool] = useState<string>('pick');
    const [preview, setPreview] = useState(chrome.canvas !== 'preview');

    useEffect(() => setSelected(Math.max(0, target?.currentCostume ?? 0)), [targetId]);
    useEffect(() => {
        if (obj) {
            objects.pickObject(targetId, obj.id, costume);
        }
    }, [targetId, obj?.id, costume]);

    const stepFrame = useCallback((delta: number): void => {
        if (frames.length < 2) {
            return;
        }
        const i = frames.indexOf(costume);
        const next = frames[(i + delta + frames.length) % frames.length];
        const at = costumes.findIndex(c => c.name === next);
        if (at >= 0) {
            setSelected(at);
        }
    }, [frames, costume, costumes]);


    /* ---- 底图 ---- */
    const {doc, loading, problem} = useCostumeDoc(costumeObj);
    const res = doc.bitmapResolution ?? 1;
    const centre = doc.rotationCentre;

    /* ---- 相机：和造型编辑器一样，第一次拿到尺寸时对准内容，之后归用户 ---- */
    const host = useRef<HTMLDivElement>(null);
    const [shell, setShell] = useState<HTMLDivElement | null>(null);
    const [size, setSize] = useState<Wide>('lg');
    const [view, setView] = useState<Viewport>(() => viewportOf());
    const touched = useRef(false);
    const fittedOnce = useRef(false);
    const [posed, setPosed] = useState(false);
    useEffect(() => {
        fittedOnce.current = false;
        touched.current = false;
        setPosed(false);
    }, [targetId]);
    const fitView = useCallback((width: number, height: number): void => {
        // 对准的是两块浮着的卡片和帧条之间那一块空地，不是整张画布；
        // 手柄都在画面外面一圈（光照半径、发射器方向），所以留的边也比造型编辑器宽
        const el = host.current;
        const w = (sel: string): number => el?.querySelector(sel)?.getBoundingClientRect().width ?? 0;
        let left = el?.querySelector('.p2-drawer.is-left.is-open') ? w('.p2-layers-card') + 24 : 0;
        let right = el?.closest('.rig-panel')?.classList.contains('is-dock-off') ? 0 : w('.p2-dock') + 24;
        // 窗口窄到两块卡片之间剩不下什么了：卡片本来就是浮着的，让画面从它们底下过
        if (width - left - right < 320) {
            left = 0;
            right = 0;
        }
        const strip = el?.closest('.rig-panel')?.querySelector('.rig-strip')?.getBoundingClientRect().height ?? 0;
        const room = {x: left, y: 60, width: Math.max(120, width - left - right), height: Math.max(120, height - 60 - strip - 12)};
        setView(fit(docBounds(doc), room, 100, 1.5));
    }, [doc]);
    const poseCamera = useCallback((width: number, height: number): boolean => {
        if (touched.current || fittedOnce.current || width < 2 || height < 2 || loading) {
            return false;
        }
        fitView(width, height);
        setPosed(true);
        if (docBounds(doc)) {
            fittedOnce.current = true;
        }
        return true;
    }, [loading, doc, fitView]);
    useLayoutEffect(() => {
        if (fittedOnce.current || touched.current || loading) {
            return;
        }
        const box = host.current?.querySelector('.p2-canvas')?.getBoundingClientRect();
        if (box) {
            poseCamera(box.width, box.height);
        }
    }, [poseCamera, loading]);
    const onView = useCallback((next: Viewport) => {
        touched.current = true;
        setView(next);
    }, []);

    /*
     * 切到「造型」页签再切回来，面板是重新挂的 —— 不记一份的话，缩放、选中、手上的工具
     * 全回到初始，正配到一半的人得重新找位置。一个角色记一份，换作品时清掉。
     */
    useEffect(() => {
        const was = session.getSession(targetId);
        if (!was) {
            return;
        }
        if (was.view) {
            touched.current = true;
            fittedOnce.current = true;
            setView(was.view as Viewport);
            setPosed(true);
        }
        if (was.tool) {
            setTool(was.tool);
        }
        if (was.sel) {
            setSelRaw(was.sel as Sel);
        }
        // 只在换角色时读一次
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [targetId]);
    useEffect(() => {
        session.setSession(targetId, {view, tool, sel});
    }, [targetId, view, tool, sel]);
    const liveBox = (): DOMRect =>
        host.current?.querySelector('.p2-canvas')?.getBoundingClientRect() ?? new DOMRect();
    /*
     * 画布在屏幕上的矩形，拖动期间锁一份。
     *
     * 每次 pointermove 都要它把光标换算成本地坐标，而读它会逼浏览器把刚改过的 SVG
     * 重排一遍 —— 六百个碰撞体时这一句就占掉半秒。拖动中画布不会动，按下时取一次就够。
     */
    const boxLock = useRef<DOMRect | null>(null);
    const canvasBox = (): DOMRect => boxLock.current ?? liveBox();
    const middle = (): Point => {
        const box = canvasBox();
        return vec(box.width / 2, box.height / 2);
    };

    useEffect(() => {
        if (!shell) {
            return undefined;
        }
        const observer = new ResizeObserver(entries => setSize(widthClass(entries[0].contentRect.width)));
        observer.observe(shell);
        return () => observer.disconnect();
    }, [shell]);
    // 帧条多高，属性栏底边就让多少；和 PaintPanel 一样
    useEffect(() => {
        if (!shell) {
            return undefined;
        }
        let watched: Element | null = null;
        const ro = new ResizeObserver(() => {
            const strip = shell.querySelector<HTMLElement>('.rig-strip');
            const h = strip ? strip.getBoundingClientRect().height : 0;
            shell.style.setProperty('--p2-tl-h', `${Math.round(h) + 12}px`);
            if (strip !== watched) {
                if (watched) {
                    ro.unobserve(watched);
                }
                watched = strip;
                if (strip) {
                    ro.observe(strip);
                }
            }
        });
        ro.observe(shell);
        return () => ro.disconnect();
    }, [shell]);

    /* ---- 坐标：物体本地（舞台单位，y 向下，原点在旋转中心）⇄ 屏幕 ---- */
    const zoom = zoomOf(view);
    const gscale = zoom * res;
    const origin = toScreen(view, centre);
    const toLocal = useCallback((e: {clientX: number; clientY: number}): Point => {
        const box = canvasBox();
        const d = toDocument(view, vec(e.clientX - box.left, e.clientY - box.top));
        return {x: (d.x - centre.x) / res, y: (d.y - centre.y) / res};
    }, [view, centre, res]);

    /*
     * 协作者的指针（REQ-PRE-1）：画面坐标是这个角色、这张造型的本地坐标（舞台单位），
     * 两个人看着同一个角色的同一张造型才互相看得见。拖动中的挂点 / 碰撞体实时同步：
     * 引擎数据的每一步都写进角色存储，协作按帧收集。
     */
    const rigGeo = useRef({view, centre, res});
    rigGeo.current = {view, centre, res};
    const [collabOn, setCollabOn] = useState(collabActive());
    const [surfaceRetry, setSurfaceRetry] = useState(0);
    useEffect(() => onCollabActive(() => setCollabOn(collabActive())), []);
    useEffect(() => {
        /*
         * 画布可能还没挂出来（装载中先画占位），这一刻找不到就在后面几帧再找：依赖里的那几个值
         * 之后不一定再变，只在 effect 那一刻找一次的话，这个画面就永远不登记了。
         */
        const el = host.current?.querySelector('.p2-canvas') as HTMLElement | null;
        if (collabOn && !el) {
            const again = window.setTimeout(() => setSurfaceRetry(n => n + 1), 200);
            return () => window.clearTimeout(again);
        }
        if (!collabOn || !el || !costume) {
            return undefined;
        }
        return registerSurface({
            key: `rig:${targetId}/${costume}`,
            host: el,
            toDoc: (cx, cy) => {
                const b = el.getBoundingClientRect();
                const g = rigGeo.current;
                const d = toDocument(g.view, vec(cx - b.left, cy - b.top));
                return {x: (d.x - g.centre.x) / g.res, y: (d.y - g.centre.y) / g.res};
            },
            toClient: p => {
                const b = el.getBoundingClientRect();
                const g = rigGeo.current;
                const s = toScreen(g.view, vec(p.x * g.res + g.centre.x, p.y * g.res + g.centre.y));
                return {x: b.left + s.x, y: b.top + s.y};
            },
            panTo: (x, y, scale) => {
                const b = el.getBoundingClientRect();
                const g = rigGeo.current;
                // 画面缩放是 文档→屏幕，本地坐标还要乘 res
                const k = Math.min(256, Math.max(0.02, scale / g.res));
                const dx = x * g.res + g.centre.x;
                const dy = y * g.res + g.centre.y;
                onView(viewportOf({a: k, b: 0, c: 0, d: k, e: b.width / 2 - dx * k, f: b.height / 2 - dy * k}));
            }
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [collabOn, targetId, costume, loading, surfaceRetry]);
    useEffect(() => {
        if (collabOn) {
            surfaceMoved();
        }
    }, [view, collabOn]);
    // 交给编辑器 draw / onDrag / render 的那份上下文
    const editorCtx = useCallback((): Any => ({
        object: obj, costume, frames, target, vm: engine.vm, selected: sel,
        setFrame: (f: string) => {
            const at = costumes.findIndex(c => c.name === f);
            if (at >= 0) {
                setSelected(at);
            }
        },
        select: (s: Sel) => setSel(s)
    }), [obj, costume, frames, target, sel, costumes, setSel]);

    /*
     * 宿主给工具补的三样。
     *
     * `bounds` 是当前造型的包围盒，换成本地坐标（原点在旋转中心、未乘 bitmapResolution）——
     * 碰撞体「放一个包住造型的方框」按它算。`rasterize` 把造型画成 1 本地单位 = 1 像素的一张图，
     * 给「按造型轮廓生成多边形」用；一张造型只画一次，换造型才重画。`refresh` 给异步算完的
     * 东西（轮廓预览）一个重画的机会。
     */
    const rasterCache = useRef<{key: string; data: ImageData} | null>(null);
    const [rigTick, bumpRig] = useReducer((n: number) => n + 1, 0);
    const localBounds = useMemo<LocalRect | null>(() => {
        const box = docBounds(doc);
        if (!box) {
            return null;
        }
        return {
            x0: (box.x - centre.x) / res,
            y0: (box.y - centre.y) / res,
            x1: (box.x + box.width - centre.x) / res,
            y1: (box.y + box.height - centre.y) / res
        };
    }, [doc, centre, res]);
    const rasterize = useCallback(async (): Promise<ImageData> => {
        const box = localBounds;
        if (!box) {
            throw new Error(i18nT('当前帧为空'));
        }
        const key = `${costume}|${box.x0},${box.y0},${box.x1},${box.y1}`;
        if (rasterCache.current?.key === key) {
            return rasterCache.current.data;
        }
        const W = Math.max(1, Math.min(4096, Math.ceil(box.x1 - box.x0)));
        const H = Math.max(1, Math.min(4096, Math.ceil(box.y1 - box.y0)));
        const off = document.createElement('canvas');
        off.width = W;
        off.height = H;
        const c2d = off.getContext('2d', {willReadFrequently: true});
        if (!c2d) {
            throw new Error(i18nT('无法绘制'));
        }
        // 文档坐标 → 本地是 (d − 旋转中心) / res；再把包围盒左上角挪到 (0, 0)
        const k = 1 / res;
        const view = viewportOf({a: k, b: 0, c: 0, d: k, e: -(centre.x * k + box.x0), f: -(centre.y * k + box.y0)});
        /*
         * 只画造型本身。旋转中心那个十字必须关掉：它画在本地原点上，位图造型的整张图（连透明
         * 的部分）都在包围盒里，十字就被当成了造型的像素 —— 一键套框的框被拉到旋转中心，
         * 旋转中心不在物体上时整个框就偏向那边，运行时的碰撞跟着偏。
         */
        drawDoc(c2d, {
            doc, view, theme: {...paintTheme(canvasTheme), background: 'rgba(0,0,0,0)'},
            width: W, height: H, ratio: 1, showGrid: false, showOrigin: false, stage: null
        });
        const data = c2d.getImageData(0, 0, W, H);
        rasterCache.current = {key, data};
        return data;
    }, [doc, costume, centre, res, canvasTheme, localBounds]);
    const toolHost = useMemo<reg.ToolHost>(() => ({
        bounds: localBounds,
        rasterize,
        refresh: () => bumpRig()
    }), [localBounds, rasterize]);

    /*
     * 一列的那些现在有两层：整套造型共用的（物体）＋ 这一张自己加的（造型），显示时相加。
     *
     * 所以「该写哪个对象」是**按件**定的，不是按节：改一件就写它所在的那一层。换的是
     * 「对象」而不是在读写处处判断 —— 版本号、撤销、通知、缓存全都按对象的地址走，
     * 换个对象这一整套自然跟着换。新建默认落在物体这一层（点文件夹就是在配整组）。
     */
    const scopeRef = useRef<{obj: GandiObject | null; costume: string; target: Any; targetId: string}>({
        obj: null, costume: '', target: null, targetId: ''
    });
    scopeRef.current = {obj, costume, target, targetId};
    /*
     * 引用不变：大纲、手柄层、上下文那几个 memo 都以它当依赖，它每帧换一个新函数的话，
     * 冻结拖动中那些不该变的东西就全白做了（实测 300 个碰撞体时掉 11 帧）。
     */
    /** 这一层的对象：不给 itemId 就是物体那一层（新建落这儿）。 */
    const objFor = useCallback((ns: string, itemId?: string): GandiObject | null => {
        const c = scopeRef.current;
        if (!c.obj || !c.costume || !c.target || itemId === undefined) {
            return c.obj;
        }
        // 沿链相加之后「共用」不止一层：要写回**它所在的那一级**，不能一律写当前物体
        const row = objects.rowOfItem(c.target, ns, itemId, c.costume);
        return row === null ? c.obj : objects.objectById(c.targetId, row);
    }, []);
    /** 这一张造型自己那一层（「只加到这一张」用）。 */
    const costumeObject = useCallback((): GandiObject | null => {
        const c = scopeRef.current;
        return c.costume ? objects.objectById(c.targetId, objects.costumeScope(c.costume)) : c.obj;
    }, []);

    /** 写一列的那些时用这个：这一节归这张造型还是归物体，由它决定。 */
    const io = useCallback(
        (ns: string, itemId?: string): GandiObject => (objFor(ns, itemId) ?? scopeRef.current.obj) as GandiObject,
        [objFor]);

    // pageApi 建得比它早（在两处早退之前），所以走一层盒子
    const toolHostRef = useRef<Any>({bounds: null, rasterize: () => null});
    toolHostRef.current = toolHost;

    /** 一把工具在这个物体上的全部上下文（一份的一个、一列的每件一个）。 */
    // 选了什么写成一串给注册表当缓存键：不给它，每次调用都要把这个物体上的每一件重造一遍
    const selKey = useMemo(() => JSON.stringify(sel), [sel]);
    const ctxsOf = useCallback((t: reg.RigTool, o: GandiObject): RigToolContext[] => {
        const on = (o === scopeRef.current.obj ? objFor(t.section) : o) ?? o;
        return reg.toolContexts(t, on, costume, itemId => inSelItem(sel, {tool: t.id, id: itemId}), toolHost, selKey);
    }, [objFor, costume, sel, toolHost, selKey]);
    const ctxOf = useCallback((ref: ItemRef, o: GandiObject): {tool: reg.RigTool; ctx: RigToolContext} | null => {
        const t = tools.find(x => x.id === ref.tool);
        if (!t) {
            return null;
        }
        const ctx = ctxsOf(t, o).find(c => (c.item?.id ?? '') === ref.id);
        return ctx ? {tool: t, ctx} : null;
    }, [tools, ctxsOf]);
    /** 一件东西现在在哪：挂点加偏移。 */
    /** 吸附要的那张表：工具 id → 它在这个物体上的全部件。 */
    const ctxMap = useCallback((o: GandiObject): Map<string, RigToolContext[]> => {
        const map = new Map<string, RigToolContext[]>();
        for (const t of tools) {
            map.set(t.id, ctxsOf(t, o));
        }
        return map;
    }, [tools, ctxsOf]);
    const posOf = (c: RigToolContext): Point => ({x: c.anchor.x + Number(c.data.dx || 0), y: c.anchor.y + Number(c.data.dy || 0)});
    const nameOf = (ref: ItemRef, o: GandiObject): string => {
        const t = tools.find(x => x.id === ref.tool);
        const it = o.items(t?.section ?? '').find(x => x.id === ref.id);
        return it?.name ?? t?.label ?? ref.tool;
    };

    /* ---- 手柄 ---- */
    /** 拖动时画的对齐线和读数：直接改 DOM，拖一下几十帧不值得走 React。 */
    const guideLayer = useRef<SVGGElement | null>(null);
    const readout = useRef<HTMLSpanElement | null>(null);
    const paintGuides = useCallback((guides: readonly SnapGuide[]): void => {
        const g = guideLayer.current;
        if (!g) {
            return;
        }
        g.innerHTML = guides.map(x => {
            const seg = snapRig.guideSegment(x);
            return `<line x1="${seg.x1}" y1="${seg.y1}" x2="${seg.x2}" y2="${seg.y2}" />`;
        }).join('');
    }, []);
    const showReadout = useCallback((text: string): void => {
        const el = readout.current;
        if (el) {
            el.textContent = text;
            el.style.display = text ? '' : 'none';
        }
    }, []);
    const hitsRef = useRef<Hit[]>([]);
    const bodiesRef = useRef<Body[]>([]);
    /** 每个作用域（一件东西）画出来占多大，本地坐标；聚焦和包围框按它算。 */
    const boundsRef = useRef<Map<string, LocalRect>>(new Map());
    /** 鼠标最后停在画布上的哪儿（本地坐标）：粘贴落在这儿。 */
    const hoverPt = useRef<Point | null>(null);
    const [band, setBand] = useState<Band | null>(null);
    const [dragging, setDragging] = useState(false);
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [renaming, setRenaming] = useState<{kind: 'item'; tool: string; id: string; name: string} | {kind: 'anchor'; id: string; name: string} | null>(null);
    /*
     * 手柄层分两层画。
     *
     * 一个物体上可能有几百件东西（一张地图的碰撞体），把它们和正在拖的那一件画在一起，
     * 就是每帧把几百条 path 重新拼一遍字符串再整段换掉 DOM。所以：
     *
     * - **静**：没被选中的那些。拖动过程中它们不可能变，整段缓存着不重算。
     * - **动**：选中的那几件、挂点、编辑器自己画的。每帧重算的只有这一层。
     *
     * 命中区和包围盒两层合起来给点击、框选、聚焦用。
     */
    const staticCache = useRef<{svg: string; hits: Hit[]; bodies: Body[]; bounds: Map<string, LocalRect>} | null>(null);
    // 这份缓存是在哪个选中状态下建的：选中变了就不能接着用（见下面）
    const staticCacheSel = useRef('');
    const drawInto = useCallback((g: Any, scope: (id: string | null, o?: {locked?: boolean}) => void, prefix: (p: string) => void, o: GandiObject, want: (t: reg.RigTool, c: RigToolContext) => boolean): void => {
        for (const t of tools) {
            for (const c of ctxsOf(t, o)) {
                if (!want(t, c)) {
                    continue;
                }
                const itemId = c.item?.id ?? '';
                scope(`tool:${t.id}:${itemId}`, {locked: Boolean(c.data._locked)});
                prefix(`tool:${t.id}:${itemId}:`);
                try {
                    t.draw?.(g, c);
                } catch (err) {
                    console.error('[engine] 工具画手柄出错', t.id, err);
                }
                scope(null);
                prefix('');
            }
        }
    }, [tools, ctxsOf]);

    const staticGizmo = useMemo(() => {
        if (!obj || !posed) {
            return {svg: '', hits: [] as Hit[], bodies: [] as Body[], bounds: new Map<string, LocalRect>()};
        }
        /*
         * 拖动中这一层按定义不会变，直接用上一次的 —— 但得是**同一个选中状态**下建的。
         *
         * 从没选中的件上直接按下去拖，这一帧 sel 刚变成它、dragging 也刚变成真；
         * 只看 dragging 就会复用「还没把它排除掉」的那份，于是静态层和动态层各画一份，
         * 画面上原地留一个残影，松手才好。
         */
        if (dragging && staticCache.current && staticCacheSel.current === selKey) {
            return staticCache.current;
        }
        stats.gizmoBuilds++;
        const {g, done, scope, prefix} = makeGizmo(gscale);
        drawInto(g, scope, prefix, obj, (t, c) => !inSelItem(sel, {tool: t.id, id: c.item?.id ?? ''}));
        const out = done();
        staticCache.current = out;
        staticCacheSel.current = selKey;
        return out;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [obj, costume, sel, selKey, tools, gscale, objectsTick, rigTick, drawInto, posed, dragging]);

    const gizmoSvg = useMemo(() => {
        if (!obj || !posed) {
            hitsRef.current = [];
            bodiesRef.current = [];
            boundsRef.current = new Map();
            return '';
        }
        stats.gizmoBuilds++;
        const {g, done, scope, prefix} = makeGizmo(gscale);
        drawInto(g, scope, prefix, obj, (t, c) => inSelItem(sel, {tool: t.id, id: c.item?.id ?? ''}));
        if (editor?.draw) {
            prefix('ed:');
            try {
                editor.draw(g, editorCtx());
            } catch (err) {
                console.error('[engine] 编辑器画手柄出错', editor.id, err);
            }
            prefix('');
        }
        for (const a of obj.anchors) {
            const p = obj.anchor(a.id, costume) ?? {x: 0, y: 0};
            const isSel = inSelAnchor(sel, a.id);
            if (isSel && a.mode === 'perFrame') {
                const pts = frames.map(f => obj.anchor(a.id, f)).filter((q): q is Point => Boolean(q));
                g.trail(pts, {tint: 'var(--g-eng-anchor)'});
            }
            anchorGlyph(g, a.id, p.x, p.y, a.name, isSel, gscale);
        }
        const out = done();
        hitsRef.current = [...out.hits, ...staticGizmo.hits];
        bodiesRef.current = [...out.bodies, ...staticGizmo.bodies];
        boundsRef.current = new Map([...staticGizmo.bounds, ...out.bounds]);
        return out.svg;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [obj, costume, sel, tools, gscale, frames, objectsTick, rigTick, editor, editorCtx, drawInto, posed, staticGizmo]);

    /* ---- 画布上的预览：扩展的 paint / paintAll（光照乘到造型上） ---- */
    const costumeLayer = useRef<HTMLCanvasElement | null>(null);
    const costumeLayerKey = useRef<string>('');
    const costumeLayerDoc = useRef<Doc | null>(null);
    const overlay = useCallback((ctx: CanvasRenderingContext2D, v: Viewport) => {
        if (!preview || !obj) {
            return;
        }
        stats.overlayDraws++;
        const painters = tools.filter(t => t.paint || t.paintAll);
        if (painters.length === 0) {
            return;
        }
        const z = zoomOf(v);
        const o = toScreen(v, centre);
        // 只含造型像素的一张图，和画布同一坐标（设备像素）：扩展拿它当遮罩。
        // 用 paint2 自己的 draw() 画（背景透明、不画网格），几何和底图一模一样；
        // 同一个视口 + 同一份文档只画一次，拖手柄时不重画。
        let costumeCanvas: HTMLCanvasElement | null = null;
        {
            const ratio = ctx.getTransform().a || 1;
            const W = ctx.canvas.width;
            const H = ctx.canvas.height;
            const layer = costumeLayer.current ?? document.createElement('canvas');
            // 缓存键：画布尺寸、视口、看的是哪一张造型、画布配色，还有文档本身（换了一张
            // 图或在造型编辑器里改了笔画，doc 就是新对象）。全没变就直接用上一张 ——
            // 这一步是整张图重新栅格化，拖手柄时每帧都做的话就是编辑器卡顿的根源。
            const key = `${W}x${H}|${JSON.stringify(v.matrix)}|${costume}|${canvasTheme}`;
            if (layer.width !== W || layer.height !== H) {
                layer.width = W;
                layer.height = H;
                costumeLayerKey.current = '';
            }
            costumeLayer.current = layer;
            const lc = layer.getContext('2d');
            if (lc && (costumeLayerKey.current !== key || costumeLayerDoc.current !== doc)) {
                costumeLayerDoc.current = doc;
                lc.setTransform(1, 0, 0, 1, 0, 0);
                lc.clearRect(0, 0, W, H);
                stats.costumeLayerDraws++;
                drawDoc(lc, {
                    doc, view: v, theme: {...paintTheme(canvasTheme), background: 'rgba(0,0,0,0)'},
                    width: W, height: H, ratio, showGrid: false, stage: null
                });
                costumeLayerKey.current = key;
            }
            costumeCanvas = layer;
        }
        const view = {scale: z * res, ox: o.x, oy: o.y, costume: costumeCanvas};
        for (const t of painters) {
            const ctxs = ctxsOf(t, obj);
            try {
                ctx.save();
                if (t.paintAll) {
                    t.paintAll(ctx, view, ctxs);
                } else {
                    for (const c of ctxs) {
                        t.paint?.(ctx, view, c);
                    }
                }
            } catch (err) {
                console.error('[engine] 工具画预览出错', t.id, err);
            } finally {
                ctx.restore();
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [centre, preview, obj, tools, res, ctxsOf, objectsTick, rigTick, doc, costume, canvasTheme]);

    /* ---- 拖 ---- */
    const drag = useRef<((e: React.PointerEvent) => void) | null>(null);
    const pending = useRef<React.PointerEvent | null>(null);
    const queued = useRef(0);
    const bandRef = useRef<Band | null>(null);
    const bandShift = useRef(false);
    /** 工具「拖出来放」时，松手要做的那一下。 */
    const placing = useRef<(() => void) | null>(null);
    /** 拉框 / 拖框的那个矩形：直接改 DOM，不走 state。 */
    const showBand = useCallback((r: Band | null): void => {
        const el = bandEl.current;
        if (!el) {
            return;
        }
        if (!r) {
            el.style.display = 'none';
            return;
        }
        el.style.display = '';
        el.setAttribute('x', String(r.x0));
        el.setAttribute('y', String(r.y0));
        el.setAttribute('width', String(Math.max(0, r.x1 - r.x0)));
        el.setAttribute('height', String(Math.max(0, r.y1 - r.y0)));
    }, []);
    const bandEl = useRef<SVGRectElement | null>(null);

    /**
     * 抓住一件东西拖：它已经在选中里就整组一起挪，不在就换成只选它（按住 Shift 是加进来）。
     * 挂点直接挪；标了 movable 的工具当作拖它的 'pos' 手柄。
     */
    const grab = (e: React.PointerEvent, what: {kind: 'anchor'; id: string} | {kind: 'item'; ref: ItemRef}, start: (move: (ev: React.PointerEvent) => void) => void): void => {
        if (!obj) {
            return;
        }
        let {anchors, items} = partsOf(sel);
        const already = what.kind === 'anchor' ? inSelAnchor(sel, what.id) : inSelItem(sel, what.ref);
        if (already) {
            if (e.shiftKey) {
                if (what.kind === 'anchor') {
                    anchors = anchors.filter(x => x !== what.id);
                } else {
                    items = items.filter(x => !sameRef(x, what.ref));
                }
                setSel(selOf(anchors, items));
                return;
            }
        } else if (e.shiftKey) {
            if (what.kind === 'anchor') {
                anchors = [...anchors, what.id];
            } else {
                items = [...items, what.ref];
            }
        } else {
            anchors = what.kind === 'anchor' ? [what.id] : [];
            items = what.kind === 'item' ? [what.ref] : [];
        }
        // 按住 Alt 拖 = 先复制一份，拖的是那份副本（原件留在原地）
        if (e.altKey && (anchors.length > 0 || items.length > 0)) {
            const made = clipboard.duplicate(obj, {
                items: items.map(r => {
                    const t = tools.find(x => x.id === r.tool);
                    return t ? {ns: t.section, id: r.id} : null;
                }).filter((x): x is {ns: string; id: string} => Boolean(x)),
                anchors
            }, {x: 0, y: 0});
            const copies: ItemRef[] = [];
            for (const m of made) {
                const t = tools.find(x => x.section === m.ns);
                if (t) {
                    copies.push({tool: t.id, id: m.id});
                }
            }
            if (copies.length) {
                anchors = [];
                items = copies;
            }
        }
        setSel(selOf(anchors, items));
        const origin = toLocal(e);
        const startA = anchors.map(aid => ({id: aid, p: obj.anchor(aid, costume) ?? {x: 0, y: 0}}));
        const startT = items.map(ref => ctxOf(ref, obj)).filter((x): x is {tool: reg.RigTool; ctx: RigToolContext} => Boolean(x && x.tool.movable)).map(x => ({...x, p: posOf(x.ctx)}));
        if (startA.length + startT.length === 0) {
            return;
        }
        // 吸附的候选一开始算一次：拖的这几件自己不算，拖动过程中不变
        const moving = startT.map(x => `tool:${x.tool.id}:${x.ctx.item?.id ?? ''}`);
        const targets = snapOn ? snapRig.buildSnapTargets(obj, tools, ctxMap(obj), localBounds, {
            skip: moving, skipAnchors: startA.map(a => a.id), bounds: boundsRef.current, costume
        }) : null;
        // 拖的是一堆东西时按「第一件」找吸附点，整组跟着它走
        const lead = startT[0]?.p ?? startA[0]?.p ?? origin;
        start(ev => {
            const raw0 = toLocal(ev);
            let dx = raw0.x - origin.x;
            let dy = raw0.y - origin.y;
            if (targets) {
                const snapped = snapRig.snapLocal(targets, {x: lead.x + dx, y: lead.y + dy},
                    ev.altKey ? 0 : 6 / gscale, {axisLock: ev.shiftKey ? {from: lead} : null});
                dx = snapped.pt.x - lead.x;
                dy = snapped.pt.y - lead.y;
                paintGuides(snapped.guides);
            }
            for (const a of startA) {
                objects.moveAnchor(obj, a.id, costume, {x: a.p.x + dx, y: a.p.y + dy});
            }
            for (const s of startT) {
                const live = ctxOf({tool: s.tool.id, id: s.ctx.item?.id ?? ''}, obj);
                if (live) {
                    s.tool.onDrag?.('pos', {x: s.p.x + dx, y: s.p.y + dy}, live.ctx);
                }
            }
            showReadout(`x ${Math.round(lead.x + dx)} · y ${Math.round(lead.y + dy)}`);
        });
    };

    const onPointerDown = (e: React.PointerEvent): void => {
        if (!obj || e.button !== 0) {
            return;
        }
        host.current?.focus();
        boxLock.current = liveBox();
        const pt = toLocal(e);
        const hit = hitAt(hitsRef.current, pt);
        const start = (move: (ev: React.PointerEvent) => void): void => {
            drag.current = move;
            setDragging(true);
            (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
            // 这一下拖到抬起算一步：中间的每一步不各自进撤销栈
            objects.beginBatch(i18nT('拖动'));
        };
        if (hit?.id.startsWith('anchor:')) {
            grab(e, {kind: 'anchor', id: hit.id.slice(7)}, start);
            return;
        }
        if (hit?.id.startsWith('tool:')) {
            const [, tid, itemId, ...rest] = hit.id.split(':');
            const ref = {tool: tid, id: itemId};
            const found = ctxOf(ref, obj);
            if (!found) {
                return;
            }
            const handle = rest.join(':');
            if (handle === 'pos') {
                grab(e, {kind: 'item', ref}, start);
                return;
            }
            setSel({kind: 'item', tool: tid, id: itemId});
            activeHandle.current = {ref, handle};
            start(ev => {
                const live = ctxOf(ref, obj);
                if (live) {
                    live.tool.onDrag?.(handle, toLocal(ev), live.ctx);
                }
            });
            return;
        }
        if (hit?.id.startsWith('ed:') && editor?.onDrag) {
            const handle = hit.id.slice(3);
            start(ev => editor.onDrag?.(handle, toLocal(ev), editorCtx()));
            return;
        }
        // 点在谁的身体上就选谁（没选中的时候也能点中）
        const body = bodyAt(bodiesRef.current, pt);
        if (body?.id.startsWith('tool:')) {
            const [, tid, itemId] = body.id.split(':');
            grab(e, {kind: 'item', ref: {tool: tid, id: itemId}}, start);
            return;
        }
        // 空白处：按当前工具落东西
        if (tool === 'anchor') {
            const id = newId();
            objects.setAnchors(obj, [...obj.anchors, {id, name: i18nT('挂点{p}', {p: obj.anchors.length + 1}), mode: 'fixed', at: {x: Math.round(pt.x), y: Math.round(pt.y)}}], i18nT('添加挂点'));
            setSel({kind: 'anchor', id});
            setTool('pick');
            return;
        }
        const t = tools.find(x => x.id === tool);
        if (t) {
            let nearest: Anchor | null = null;
            let best = Infinity;
            for (const a of obj.anchors) {
                const p = obj.anchor(a.id, costume);
                const d = p ? Math.hypot(p.x - pt.x, p.y - pt.y) : Infinity;
                if (d < best) {
                    best = d;
                    nearest = a;
                }
            }
            const ctxs = ctxsOf(t, obj);
            // 手上正选着这把工具的一件：交给它（多边形加顶点）；否则是一份的那种就是那一节
            const current = sel.kind === 'item' && sel.tool === t.id ? ctxs.find(c => (c.item?.id ?? '') === sel.id) ?? null : null;
            const base = current ?? ctxs.find(c => c.item === null) ?? null;
            const create = (patch?: Record<string, unknown>): Any => {
                const it = io(t.section).addItem(t.section, patch, reg.getObjectSection(t.section)?.itemName ?? t.label);
                setSel({kind: 'item', tool: t.id, id: it.id});
                return it;
            };
            const ctx: RigToolContext = base ? {...base, anchor: pt, nearestAnchor: nearest, create, shiftKey: e.shiftKey} : {
                object: obj, costume, data: {...(reg.getObjectSection(t.section)?.defaults ?? {})},
                set: patch => {
                    const it = create(patch);
                    return it;
                },
                item: null, items: obj.items(t.section), create,
                anchor: pt, selected: true, nearestAnchor: nearest, shiftKey: e.shiftKey,
                bounds: toolHost.bounds, rasterize: toolHost.rasterize, refresh: toolHost.refresh
            };
            const place = (): void => {
                if (t.onPlace) {
                    t.onPlace(pt, ctx);
                } else if (!current) {
                    create({});
                }
                if (!t.sticky) {
                    setTool('pick');
                }
            };
            // 声明了「拖出来放」的工具：等松手再决定是点一下还是拖了一段
            if (t.onPlaceDrag) {
                let to = pt;
                start(ev => {
                    to = toLocal(ev);
                    const r = {
                        x0: Math.min(pt.x, to.x), y0: Math.min(pt.y, to.y),
                        x1: Math.max(pt.x, to.x), y1: Math.max(pt.y, to.y)
                    };
                    showBand(r);
                    showReadout(i18nT('{w} × {h}', {w: Math.round(r.x1 - r.x0), h: Math.round(r.y1 - r.y0)}));
                });
                placing.current = () => {
                    showBand(null);
                    if (Math.hypot(to.x - pt.x, to.y - pt.y) * gscale < 6) {
                        place();
                        return;
                    }
                    t.onPlaceDrag?.(pt, to, ctx);
                    if (!t.sticky) {
                        setTool('pick');
                    }
                };
                return;
            }
            place();
            return;
        }
        if (editor?.onPlace) {
            editor.onPlace(pt, editorCtx());
            return;
        }
        // 空白处：拉框
        bandShift.current = e.shiftKey;
        bandRef.current = null;
        start(ev => {
            const q = toLocal(ev);
            const b = {x0: Math.min(pt.x, q.x), y0: Math.min(pt.y, q.y), x1: Math.max(pt.x, q.x), y1: Math.max(pt.y, q.y)};
            bandRef.current = b;
            setBand(b);
        });
    };
    /**
     * 鼠标底下是谁：作用域 id（`tool:光源:l1`）或 `anchor:<id>`，没有就是空。
     * 直接改 DOM 的 class，不走 state —— 鼠标一动就重渲染整个编辑器太贵了。
     */
    const hoverId = useRef<string>('');
    const paintHover = useCallback((id: string): void => {
        if (hoverId.current === id) {
            return;
        }
        hoverId.current = id;
        const root = host.current;
        root?.querySelectorAll('.rig-gizmo .is-hover').forEach(el => el.classList.remove('is-hover'));
        if (id) {
            root?.querySelector(`.rig-gizmo [data-scope="${CSS.escape(id)}"]`)?.classList.add('is-hover');
        }
    }, []);
    /** 鼠标底下这一点上，能点中的是什么。 */
    const whatAt = useCallback((pt: Point): {kind: 'handle' | 'body' | 'anchor' | 'none'; id: string; cursor?: string} => {
        const hit = hitAt(hitsRef.current, pt);
        if (hit) {
            return {kind: hit.id.startsWith('anchor:') ? 'anchor' : 'handle', id: hit.id, cursor: hit.cursor};
        }
        const body = bodyAt(bodiesRef.current, pt);
        return body ? {kind: 'body', id: body.id} : {kind: 'none', id: ''};
    }, []);
    const [cursor, setCursor] = useState<string>('default');
    const onPointerMove = (e: React.PointerEvent): void => {
        if (drag.current) {
            // 攒到下一帧：一帧里来五个 move 也只写一次数据、只重画一次
            pending.current = e;
            if (!queued.current) {
                queued.current = window.requestAnimationFrame(() => {
                    queued.current = 0;
                    const last = pending.current;
                    pending.current = null;
                    if (last && drag.current) {
                        drag.current(last);
                    }
                });
            }
            return;
        }
        const pt = toLocal(e);
        hoverPt.current = pt;
        if (tool !== 'pick') {
            paintHover('');
            return;
        }
        const what = whatAt(pt);
        paintHover(what.kind === 'body' ? what.id : '');
        // 手柄自己说了光标（缩放手柄是对应方向的箭头）就用它，没说的照旧是抓手
        setCursor(what.kind === 'handle' ? what.cursor ?? 'grab' : what.kind === 'anchor' ? 'grab' : what.kind === 'body' ? 'move' : 'default');
    };

    /** 画布上右键：点在谁身上就给谁的菜单。 */
    const onContextMenu = (at: {x: number; y: number}, forced?: {kind: 'anchor'; id: string} | {kind: 'item'; tool: string; id: string}): void => {
        if (!obj) {
            return;
        }
        const pt = toLocal({clientX: at.x, clientY: at.y});
        // 从大纲里右键时点的不是画布，直接指名点的是谁
        const what = forced ? {kind: forced.kind, id: ''} : whatAt(pt);
        const scope = forced
            ? (forced.kind === 'anchor' ? `anchor:${forced.id}` : `tool:${forced.tool}:${forced.id}`)
            : what.id;
        if (what.kind === 'anchor' || scope.startsWith('anchor:')) {
            const aid = scope.slice(scope.indexOf(':') + 1);
            const a = obj.anchors.find(x => x.id === aid);
            if (!a) {
                return;
            }
            if (!inSelAnchor(sel, aid)) {
                setSel({kind: 'anchor', id: aid});
            }
            setMenu({...at, items: buildMenu('anchor', {
                name: a.name,
                mode: a.mode,
                rename: () => setRenaming({kind: 'anchor', id: aid, name: a.name}),
                setMode: mode => objects.setAnchors(obj, obj.anchors.map(x => (x.id === aid
                    ? {...x, mode, ...(mode === 'perFrame' ? {frames: {...(x.frames ?? {}), [costume]: obj.anchor(aid, costume) ?? {x: 0, y: 0}}} : {}),
                        ...(mode === 'fixed' ? {at: obj.anchor(aid, costume) ?? {x: 0, y: 0}} : {})}
                    : x)), i18nT('修改挂点')),
                copyToAllFrames: () => {
                    const here = obj.anchor(aid, costume) ?? {x: 0, y: 0};
                    const next: Record<string, Point> = {};
                    for (const f of frames) {
                        next[f] = {...here};
                    }
                    objects.setAnchors(obj, obj.anchors.map(x => (x.id === aid ? {...x, mode: 'perFrame', frames: next} : x)), i18nT('复制到所有帧'));
                },
                remove: () => objects.setAnchors(obj, obj.anchors.filter(x => x.id !== aid), i18nT('删除挂点'))
            })});
            return;
        }
        if (scope.startsWith('tool:')) {
            const [, tid, itemId] = scope.split(':');
            const found = ctxOf({tool: tid, id: itemId}, obj);
            if (!found) {
                return;
            }
            if (!inSelItem(sel, {tool: tid, id: itemId})) {
                setSel({kind: 'item', tool: tid, id: itemId});
            }
            const d = found.ctx.data;
            const list = obj.items(found.tool.section);
            const at0 = list.findIndex(it => it.id === itemId);
            const def = reg.getObjectSection(found.tool.section);
            const refs = [{ns: found.tool.section, id: itemId}];
            setMenu({...at, items: buildMenu('item', {
                name: found.ctx.item?.name ?? found.tool.label,
                locked: Boolean(d._locked),
                on: d.on !== false,
                attached: Boolean(d.anchor),
                hasAnchors: obj.anchors.length > 0,
                canPaste: clipboard.hasClipboard(),
                isFront: at0 === list.length - 1,
                isBack: at0 <= 0,
                many: sel.kind === 'multi',
                rename: () => setRenaming({kind: 'item', tool: tid, id: itemId, name: found.ctx.item?.name ?? ''}),
                copy: copySel,
                paste: () => pasteAt({at: pt}),
                duplicate: duplicateSel,
                attach: () => {
                    const near = found.ctx.nearestAnchor;
                    const ap = near ? obj.anchor(near.id, costume) : null;
                    if (near && ap) {
                        io(found.tool.section, itemId).setItem(found.tool.section, itemId, {anchor: near.id,
                            dx: Math.round(Number(d.dx || 0) - ap.x), dy: Math.round(Number(d.dy || 0) - ap.y)});
                    }
                },
                detach: () => {
                    const ap = d.anchor ? obj.anchor(String(d.anchor), costume) : null;
                    io(found.tool.section, itemId).setItem(found.tool.section, itemId, {anchor: '',
                        dx: Math.round(Number(d.dx || 0) + (ap?.x ?? 0)), dy: Math.round(Number(d.dy || 0) + (ap?.y ?? 0))});
                },
                toFront: () => objects.moveItem(targetId, obj.id, found.tool.section, itemId, list.length - 1),
                toBack: () => objects.moveItem(targetId, obj.id, found.tool.section, itemId, 0),
                lock: locked => io(found.tool.section, itemId).setItem(found.tool.section, itemId, {_locked: locked}),
                toggleOn: on => io(found.tool.section, itemId).setItem(found.tool.section, itemId, {on}),
                resetDefaults: () => io(found.tool.section, itemId).setItem(found.tool.section, itemId, {...(def?.defaults ?? {})}, {label: i18nT('恢复默认')}),
                focus: () => focusOn(boundsRef.current.get(scope) ?? null),
                remove: () => {
                    io(found.tool.section, itemId).removeItem(found.tool.section, itemId);
                    setSel({kind: 'none'});
                }
            })});
            void refs;
            return;
        }
        setMenu({...at, items: buildMenu('blank', {
            tools: tools.map(t => ({id: t.id, label: t.label, icon: t.icon, tint: t.tint})),
            canPaste: clipboard.hasClipboard(),
            addTool: id => setTool(id),
            addAnchor: () => {
                const id = newId();
                objects.setAnchors(obj, [...obj.anchors, {id, name: i18nT('挂点{p}', {p: obj.anchors.length + 1}), mode: 'fixed', at: {x: Math.round(pt.x), y: Math.round(pt.y)}}], i18nT('添加挂点'));
                setSel({kind: 'anchor', id});
            },
            pasteHere: () => pasteAt({at: pt}),
            selectAll: () => commands.current['engine.selectAll']?.(new KeyboardEvent('keydown')),
            fitAll: () => focusOn(null),
            zoom100: () => {
                touched.current = true;
                setView(zoomTo(view, 1, middle()));
            }
        })});
    };

    /** 把攒着的那一下立刻处理掉（抬手前要补，不然最后几像素丢了）。 */
    const flushDrag = (): void => {
        if (queued.current) {
            window.cancelAnimationFrame(queued.current);
            queued.current = 0;
        }
        const last = pending.current;
        pending.current = null;
        if (last && drag.current) {
            drag.current(last);
        }
    };

    const onPointerCancel = (): void => {
        if (queued.current) {
            window.cancelAnimationFrame(queued.current);
            queued.current = 0;
        }
        pending.current = null;
        boxLock.current = null;
        setDragging(false);
        placing.current = null;
        showBand(null);
        if (drag.current) {
            drag.current = null;
            objects.cancelBatch();
        }
        paintGuides([]);
        showReadout('');
        bandRef.current = null;
        setBand(null);
    };
    const onPointerUp = (): void => {
        flushDrag();
        drag.current = null;
        boxLock.current = null;
        setDragging(false);
        const done = placing.current;
        placing.current = null;
        done?.();
        objects.endBatch();
        paintGuides([]);
        showReadout('');
        const b = bandRef.current;
        if (b === null && band === null) {
            return;
        }
        bandRef.current = null;
        setBand(null);
        if (!obj) {
            return;
        }
        const inside = (p: Point): boolean => Boolean(b) && p.x >= (b as Band).x0 && p.x <= (b as Band).x1 && p.y >= (b as Band).y0 && p.y <= (b as Band).y1;
        const small = !b || ((b.x1 - b.x0) * gscale < 4 && (b.y1 - b.y0) * gscale < 4);
        const was = bandShift.current ? partsOf(sel) : {anchors: [], items: []};
        if (small) {
            setSel(bandShift.current ? sel : {kind: 'none'});
            return;
        }
        const anchors = obj.anchors.filter(a => inside(obj.anchor(a.id, costume) ?? {x: 0, y: 0})).map(a => a.id);
        const items: ItemRef[] = [];
        for (const t of tools) {
            for (const c of ctxsOf(t, obj)) {
                if (c.data.on !== false && inside(posOf(c))) {
                    items.push({tool: t.id, id: c.item?.id ?? ''});
                }
            }
        }
        setSel(selOf([...was.anchors, ...anchors], [...was.items, ...items]));
    };

    /** 删掉选中的：挂点删掉，一列的那种拆掉，一份的那种关掉。 */
    const deleteSelected = useCallback((): void => {
        if (!obj || sel.kind === 'none') {
            return;
        }
        const {anchors, items} = partsOf(sel);
        if (anchors.length) {
            objects.setAnchors(obj, obj.anchors.filter(a => !anchors.includes(a.id)), i18nT('删除挂点'));
        }
        for (const ref of items) {
            const t = tools.find(x => x.id === ref.tool);
            if (!t) {
                continue;
            }
            if (reg.getObjectSection(t.section)?.many) {
                io(t.section, ref.id).removeItem(t.section, ref.id);
            } else {
                obj.set(t.section, {on: false});
            }
        }
        setSel({kind: 'none'});
    }, [obj, sel, tools, setSel]);

    /* ---- 复制、粘贴、微调、聚焦 ---- */

    /** 选中的那些件（按分节记），给剪贴板用。 */
    const selRefs = useCallback((): Array<{ns: string; id: string}> => partsOf(sel).items
        .map(r => {
            const t = tools.find(x => x.id === r.tool);
            return t ? {ns: t.section, id: r.id} : null;
        })
        .filter((x): x is {ns: string; id: string} => Boolean(x)), [sel, tools]);
    /** 粘贴回来的东西要选中：分节 → 画它的那把工具。 */
    const selectRefs = useCallback((refs: ReadonlyArray<{ns: string; id: string}>): void => {
        const items: ItemRef[] = [];
        for (const r of refs) {
            const t = tools.find(x => x.section === r.ns);
            if (t) {
                items.push({tool: t.id, id: r.id});
            }
        }
        if (items.length) {
            setSel(selOf([], items));
        }
    }, [tools, setSel]);

    const copySel = useCallback((): void => {
        if (obj && sel.kind !== 'none') {
            // 每件去它自己那一层取：只属于这张造型的那几件不在物体那一层
            clipboard.copy(obj, {items: selRefs(), anchors: partsOf(sel).anchors}, objFor);
        }
    }, [obj, sel, selRefs, objFor]);
    /**
     * 粘贴。不给位置时：贴回复制时那张造型错开 12，贴到别的造型原位（见 objects.pasteItems）。
     * 宿主一律贴在物体那一层，页要按自己的作用域挪（碰撞页：左栏选中的那张造型），和粘贴
     * 同一条撤销。
     */
    const pasteAt = useCallback((opts: clipboard.PasteOptions = {}): void => {
        if (!obj) {
            return;
        }
        void clipboard.read().then(payload => {
            let refs: Array<{ns: string; id: string}> = [];
            objects.transaction(i18nT('粘贴'), () => {
                refs = clipboard.pasteNow(obj, payload, opts);
                if (refs.length) {
                    page?.pasted?.(refs);
                }
            });
            selectRefs(refs);
        });
    }, [obj, page, selectRefs]);
    const duplicateSel = useCallback((): void => {
        if (!obj || sel.kind === 'none') {
            return;
        }
        const c = scopeRef.current;
        const from = selRefs();
        let refs: Array<{ns: string; id: string}> = [];
        objects.transaction(i18nT('复制'), () => {
            refs = clipboard.duplicate(obj, {items: from, anchors: partsOf(sel).anchors}, undefined, objFor);
            // 复制出来的留在原件那一层：只属于这张造型的，复制一份也只属于这张
            if (c.target && refs.length === from.length) {
                refs.forEach((r, k) => {
                    if (objects.layerOfItem(c.target, from[k].ns, from[k].id, c.costume) === 'costume') {
                        objects.moveItemToLayer(c.target, r.ns, r.id, 'costume', c.costume);
                    }
                });
            }
        });
        selectRefs(refs);
    }, [obj, sel, selRefs, selectRefs, objFor]);

    /**
     * 方向键微调。一串连按合成一条撤销 —— 键里带着选中的签名，换了选中就另起一条，
     * 不会把「挪灯」和「挪碰撞体」并成一步。
     */
    const nudge = useCallback((dx: number, dy: number): void => {
        if (!obj || sel.kind === 'none') {
            return;
        }
        const {anchors, items} = partsOf(sel);
        const key = `nudge|${anchors.join(',')}|${items.map(r => `${r.tool}:${r.id}`).join(',')}`;
        objects.transaction(i18nT('移动'), () => {
            for (const aid of anchors) {
                const p0 = obj.anchor(aid, costume) ?? {x: 0, y: 0};
                objects.moveAnchor(obj, aid, costume, {x: p0.x + dx, y: p0.y + dy});
            }
            for (const ref of items) {
                const found = ctxOf(ref, obj);
                if (!found) {
                    continue;
                }
                const d = found.ctx.data;
                io(found.tool.section, ref.id).setItem(found.tool.section, ref.id,
                    {dx: Math.round(Number(d.dx || 0) + dx), dy: Math.round(Number(d.dy || 0) + dy)}, {key});
            }
        });
    }, [obj, sel, costume, ctxOf]);

    /** 选中的东西在画布上一共占多大（本地坐标）；没选中就是 null。 */
    const selBounds = useCallback((): LocalRect | null => {
        if (!obj || sel.kind === 'none') {
            return null;
        }
        const {anchors, items} = partsOf(sel);
        let box: LocalRect | null = null;
        const add = (b: LocalRect | null | undefined): void => {
            if (!b) {
                return;
            }
            box = box
                ? {x0: Math.min(box.x0, b.x0), y0: Math.min(box.y0, b.y0), x1: Math.max(box.x1, b.x1), y1: Math.max(box.y1, b.y1)}
                : {...b};
        };
        for (const ref of items) {
            add(boundsRef.current.get(`tool:${ref.tool}:${ref.id}`));
        }
        for (const aid of anchors) {
            const p = obj.anchor(aid, costume);
            if (p) {
                add({x0: p.x - 8, y0: p.y - 8, x1: p.x + 8, y1: p.y + 8});
            }
        }
        return box;
    }, [obj, sel, costume]);

    /** 镜头对到一块地方上（本地坐标）；给 null 就是适应全部。 */
    const focusOn = useCallback((box: LocalRect | null): void => {
        const room = canvasBox();
        touched.current = true;
        if (!box) {
            fitView(room.width, room.height);
            return;
        }
        // 本地坐标 → 文档坐标：×res 再挪回旋转中心
        const x = box.x0 * res + centre.x;
        const y = box.y0 * res + centre.y;
        setView(fit(
            {x, y, width: Math.max(1, (box.x1 - box.x0) * res), height: Math.max(1, (box.y1 - box.y0) * res)},
            {x: 0, y: 0, width: room.width, height: room.height}, 80, 4
        ));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fitView, res, centre]);

    /* ---- 快捷键 ---- */

    /*
     * 键盘管的是整个面板（画布、左边的树、右栏、帧条都算），走 keys.ts 的命令表 ——
     * 键位在设置 → 快捷键 →「装配」里能改，扩展工具的键也在同一组。以前只挂在画布那个
     * div 上，焦点一旦在别处（比如刚点过左边一张造型）就整套失灵。
     *
     * 表放在 ref 里每次按键现取：处理器里要读的 sel / tool / view 都在变，挂一次就好，
     * 不用每次改动重新注册。
     */
    const commands = useRef<Record<string, (e: KeyboardEvent) => void>>({});
    commands.current = (() => {
        const far = (e: KeyboardEvent): number => (e.shiftKey ? 10 : 1);
        const table: Record<string, (e: KeyboardEvent) => void> = {
            'engine.undo': () => {
                const done = objects.undoEngine();
                if (done) {
                    toast.info(i18nT('撤销：{what}', {what: done.label}));
                }
            },
            'engine.redo': () => {
                const done = objects.redoEngine();
                if (done) {
                    toast.info(i18nT('重做：{what}', {what: done.label}));
                }
            },
            'engine.delete': () => {
                if (activeHandle.current && obj) {
                    const found = ctxOf(activeHandle.current.ref, obj);
                    if (found?.tool.onDeleteHandle) {
                        found.tool.onDeleteHandle(activeHandle.current.handle, found.ctx);
                        activeHandle.current = null;
                        return;
                    }
                }
                deleteSelected();
            },
            'engine.selectAll': () => {
                if (!obj) {
                    return;
                }
                const items: ItemRef[] = [];
                for (const t of tools) {
                    for (const c of ctxsOf(t, obj)) {
                        if (c.item) {
                            items.push({tool: t.id, id: c.item.id});
                        }
                    }
                }
                setSel(selOf(obj.anchors.map(a => a.id), items));
            },
            'engine.copy': copySel,
            // Ctrl+V 不跟着鼠标走：贴到别的造型是原位（和原版一样），要贴到某一点用右键「粘贴至此处」
            'engine.paste': () => pasteAt(),
            'engine.pasteInPlace': () => pasteAt({offset: {x: 0, y: 0}}),
            'engine.duplicate': duplicateSel,
            'engine.focus': () => focusOn(selBounds()),
            'engine.fitAll': () => focusOn(null),
            'engine.zoom100': () => {
                touched.current = true;
                setView(zoomTo(view, 1, middle()));
            },
            'engine.framePrev': () => stepFrame(-1),
            'engine.frameNext': () => stepFrame(1),
            'engine.nudgeLeft': e => nudge(-far(e), 0),
            'engine.nudgeRight': e => nudge(far(e), 0),
            'engine.nudgeUp': e => nudge(0, -far(e)),
            'engine.nudgeDown': e => nudge(0, far(e)),
            'engine.tool.select': () => setTool('pick'),
            'engine.tool.anchor': () => setTool('anchor'),
            'engine.escape': () => {
                if (bandRef.current) {
                    bandRef.current = null;
                    setBand(null);
                } else if (tool !== 'pick') {
                    setTool('pick');
                } else {
                    setSel({kind: 'none'});
                }
                activeHandle.current = null;
            },
            'engine.enter': () => {
                if (tool !== 'pick') {
                    setTool('pick');
                }
            }
        };
        for (const t of tools) {
            table[toolCommandId(t.id)] = () => setTool(t.id);
        }
        return table;
    })();
    useEffect(() => registerRigCommands(shell, () => commands.current), [shell]);

    /*
     * 下面这一串 hook 必须待在两处「没造型就返回空状态」之前。
     *
     * 早退之后再调 hook，角色从「没造型」变成「有造型」时 hook 数量对不上，React 当场
     * 崩掉整块面板 —— 表现是大纲空白、手柄不见。渲染时要用的缓存一律在这儿声明，
     * 下面只往里写值。
     */
    const rowsRef = useRef<Array<{tool: reg.RigTool; ctx: RigToolContext; ref: ItemRef; name: string}>>([]);
    const pageStateRef = useRef<Any>(null);
    const outRowsRef = useRef<OutlinerRow[]>([]);
    const outlinerBox = useRef<{key: string; el: React.ReactNode}>({key: '', el: null});
    /*
     * 页自己画左右栏 / 整页时拿到的东西。
     *
     * 这个对象的**引用一辈子不变**，字段是 getter，每次读都是当下的值 —— 页只挂一次
     * （Mount 认 render，不认 api），给它一份渲染时的快照它就永远停在打开那一刻：
     * 选中不动、造型不动。变了要重画的话订 on(cb)，自己决定重画哪一块，比整栏重挂
     * 划算得多（整栏重挂会丢掉滚动位置和正在输入的输入框）。
     */
    const [canvasHost, setCanvasHost] = useState<HTMLElement | null>(null);
    const [installing, setInstalling] = useState('');
    const apiNow = useRef<Any>({});
    const apiSubs = useRef<Set<() => void>>(new Set());
    const apiSig = useRef('');
    const apiSent = useRef('');
    const pageApi = useMemo(() => ({
        /**
         * 这个物体本身：名字、造型名单、挂点、一份的那种节（材质、刚体）都在它上面。
         *
         * **一列的那些（灯、发射器、碰撞体）不要用它写** —— 当前造型可能自己配了一套，
         * 写它会写回整组去。用 `objectFor(ns)`。
         */
        get object() {
            return apiNow.current.obj ?? null;
        },
        /**
         * 该写哪个对象。
         *
         * 不给 `itemId` 就是**整套造型共用**的那一层（新建落这儿）；给了 `itemId` 就是
         * 那一件所在的那一层 —— 改已有的件一定要带上它，不然会把共用的那件写成
         * 只属于当前造型的。
         */
        objectFor: (ns: string, itemId?: string): GandiObject | null => objFor(ns, itemId),
        /** 这一件该写哪个对象（= objectFor 带 itemId），改属性、删件用它。 */
        ownerOf: (ns: string, itemId: string): GandiObject | null => objFor(ns, itemId),
        /** 这一张造型自己那一层：往这儿新建就是「只加到这一张」。 */
        costumeObject: (): GandiObject | null => costumeObject(),
        /** 这一件在哪一层：'object' 整套共用、'costume' 只属于这一张、null 找不到。 */
        layerOf: (ns: string, itemId: string): 'object' | 'costume' | null =>
            (apiNow.current.target ? objects.layerOfItem(apiNow.current.target, ns, itemId, apiNow.current.costume) : null),
        /** 把一件搬到另一层。 */
        moveToLayer: (ns: string, itemId: string, to: 'object' | 'costume'): void => {
            if (apiNow.current.target) {
                objects.moveItemToLayer(apiNow.current.target, ns, itemId, to, apiNow.current.costume);
            }
        },
        /** 当前造型的包围盒（本地坐标，空造型是 null）。 */
        get bounds() {
            return toolHostRef.current.bounds;
        },
        /** 把当前造型画成一张 ImageData（1 本地单位 = 1 像素）。 */
        rasterize: (): Promise<ImageData | null> => toolHostRef.current.rasterize(),
        get costume() {
            return apiNow.current.costume ?? '';
        },
        get frames() {
            return apiNow.current.frames ?? [];
        },
        get costumes() {
            return apiNow.current.costumes ?? [];
        },
        get target() {
            return apiNow.current.target ?? null;
        },
        get vm() {
            return engine.vm;
        },
        objects,
        get selection() {
            return apiNow.current.sel ?? {kind: 'none'};
        },
        get status() {
            return apiNow.current.pageState ?? null;
        },
        select: (next: Any) => setSel(next as Sel),
        setCostume: (c: string | number) => {
            const at = typeof c === 'number' ? c : (apiNow.current.costumes ?? []).findIndex((x: Any) => x.name === c);
            if (at >= 0) {
                setSelected(at);
            }
        },
        refresh: () => bumpRig(),
        /** 手上拿着哪把工具：`pick` 是选择，其余是工具 id。 */
        get tool() {
            return apiNow.current.tool ?? 'pick';
        },
        /** 换一把工具；给 `pick` 回到选择。拿起来之后在画布上拖就是放一件。 */
        setTool: (id: string) => setTool(id),
        /** 画布现在的缩放（1 = 100%）。 */
        get zoom() {
            return apiNow.current.zoom ?? 1;
        },
        /** 改缩放，围着画布中心缩。 */
        setZoom: (z: number) => apiNow.current.setZoom?.(z),
        /** 镜头回到「刚好装下这个物体」。 */
        fitView: () => apiNow.current.fit?.(),
        /**
         * 把宿主那块画布挂进你给的容器里（整页接管时用）。
         *
         * 搬过去的是画布本体、手柄层和标尺 —— 缩放平移、吸附、撤销、快捷键作用域、
         * 命中测试都跟着来。工具带、缩放条、引导卡这些外壳不来，归页自己出。
         * 容器要有自己的尺寸（画布跟着它走），返回值是卸载函数。
         */
        mountCanvas: (el: HTMLElement | null) => {
            setCanvasHost(el);
            return () => setCanvasHost(now => (now === el ? null : now));
        },
        /** 上面任何一样变了就叫一声（选中、造型、物体、这个角色名下的数据）。返回退订。 */
        on: (cb: () => void) => {
            apiSubs.current.add(cb);
            return () => {
                apiSubs.current.delete(cb);
            };
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }), []);
    // 没有依赖数组：每次提交后看一眼签名变没变，变了才叫人（签名在下面渲染时写）
    useEffect(() => {
        if (apiSent.current === apiSig.current) {
            return;
        }
        apiSent.current = apiSig.current;
        for (const cb of [...apiSubs.current]) {
            try {
                cb();
            } catch (err) {
                console.error('[engine] 页订阅回调出错', err);
            }
        }
    });

    if (tools.length === 0 && pages.length === 0 && reg.listObjectSections().length === 0) {
        return (
            <div className="rig-empty rig-onboard">
                <span className="rig-onboard-title">{i18nT('尚未安装引擎扩展')}</span>
                <span className="rig-onboard-sub">{i18nT('安装后可在此配置碰撞体、光源与发射器；克隆体自动继承。')}</span>
                <div className="rig-onboard-row">
                    {ENGINE_EXTENSIONS.map(e => (
                        <button
                            type="button"
                            key={e.id}
                            className="rig-onboard-btn"
                            disabled={Boolean(installing)}
                            onClick={async () => {
                                setInstalling(e.id);
                                try {
                                    await installExtension(e);
                                } catch (err) {
                                    toast.error(i18nT('安装失败：{message}', {message: (err as Error).message}));
                                } finally {
                                    setInstalling('');
                                }
                            }}
                        >{installing === e.id ? i18nT('安装中…') : i18nT(String(e.name))}</button>
                    ))}
                </div>
                <button
                    type="button"
                    className="rig-onboard-more"
                    onClick={() => {
                        const w = window as unknown as {__gandi3OpenBeside?: (panel: string, beside: string) => void};
                        w.__gandi3OpenBeside?.('extensions', 'blocks');
                    }}
                >{i18nT('扩展库')}</button>
            </div>
        );
    }
    /*
     * 选着舞台：没有物体可装配，但开了 `stage` 的整页（光与粒子）照样能用 —— 它在舞台那一层调的是
     * 整个场景。只画页签条和这一页自己，造型、物体、工具那一路都不走。
     *
     * 元素一层一层和下面正常那条返回摆得一样（面板 → 舞台 → 宿主 → .p2.rig → 页签条 + 整页），
     * 所以在角色和舞台之间来回切时这一页是同一个实例，不重挂：借来的舞台不闪，页里的状态也在。
     */
    if (target?.isStage) {
        const stagePages = pages.filter(p => p.stage && p.render);
        const stagePage = stagePages.find(p => p.id === pageId) ?? stagePages[0] ?? null;
        if (stagePage) {
            apiNow.current = {obj: null, costume: '', frames: [], costumes: [], target, sel: {kind: 'none'}, pageState: null, tool: 'pick'};
            apiSig.current = `stage\u0000${target.id}\u0000${stagePage.id}\u0000${objectsTick}\u0000${rigTick}`;
            return (
                <div
                    className={`paint-panel rig-panel is-w-${size}`}
                    ref={setShell}
                    tabIndex={-1}
                    onPointerDownCapture={e => {
                        const el = e.target as HTMLElement;
                        if (el.closest('input, textarea, select, [contenteditable="true"]')) {
                            return;
                        }
                        if (!shell?.contains(document.activeElement)) {
                            shell?.focus({preventScroll: true});
                        }
                    }}
                >
                    <div className="paint-stage">
                        <div className="paint-editor-host">
                            <div className="p2 rig" ref={host} tabIndex={-1}>
                                <div className="rig-pages" role="tablist">
                                    {stagePages.map(p => (
                                        <button
                                            type="button"
                                            key={p.id}
                                            role="tab"
                                            aria-selected={p.id === stagePage.id}
                                            className={`rig-page${p.id === stagePage.id ? ' is-on' : ''}`}
                                            onClick={() => setPageId(p.id)}
                                        >{i18nT(p.label)}</button>
                                    ))}
                                </div>
                                <div className="p2-body rig-own-page">
                                    <ErrorBoundary label={i18nT(stagePage.label)} resetKey={`${stagePage.id}|stage`}>
                                        <Mount render={stagePage.render as Any} api={pageApi as Any} isolated={stagePage.isolated} />
                                    </ErrorBoundary>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            );
        }
    }
    if (!target || target.isStage) {
        return <div className="rig-empty">{i18nT('舞台没有物体；装配适用于角色。')}</div>;
    }
    if (costumes.length === 0 || !obj) {
        return <div className="rig-empty">{i18nT('该角色尚无造型。')}</div>;
    }

    // 选中的整体包围盒：多选时画一圈，单选时手柄自己够清楚了就不画
    const selBox = sel.kind === 'multi' ? selBounds() : null;
    const anchorSel = sel.kind === 'anchor' ? obj.anchors.find(a => a.id === sel.id) ?? null : null;
    const itemSel = sel.kind === 'item' ? ctxOf({tool: sel.tool, id: sel.id}, obj) : null;
    const many = all.length > 1;
    const marks = objects.marksOf(targetId);
    const frameIndex = frames.indexOf(costume);
    /*
     * 栏在不在 vs 栏里画什么，是两件事。
     *
     * `chrome.left/right: false` 说的是「不要宿主那份内容」，不是「这一栏没有了」——
     * 页自己画了那一栏，容器（抽屉、折叠按钮、属性栏外壳）还得留着，不然页的 left /
     * right 根本没地方挂。宿主那份内容则两种情况都不画：关掉了，或者页自己出了一份。
     */
    const leftOn = chrome.left !== false || Boolean(page?.left);
    const rightOn = chrome.right !== false || Boolean(page?.right);
    const hostLeft = chrome.left !== false && !page?.left;
    const hostRight = chrome.right !== false && !page?.right;
    const layersOff = !leftOn || !panels.left;
    const dockOff = !rightOn || !panels.right;
    /** 树里每把工具在这个物体上的每一件。 */
    const rowsOf = (o: GandiObject): Array<{tool: reg.RigTool; ctx: RigToolContext; ref: ItemRef; name: string}> => {
        const out: Array<{tool: reg.RigTool; ctx: RigToolContext; ref: ItemRef; name: string}> = [];
        for (const t of tools) {
            const def = reg.getObjectSection(t.section);
            for (const c of ctxsOf(t, o)) {
                if (!def?.many && (Object.keys(o.data(t.section)).length === 0 || c.data.on === false)) {
                    continue;
                }
                out.push({tool: t, ctx: c, ref: {tool: t.id, id: c.item?.id ?? ''}, name: c.item?.name ?? t.label});
            }
        }
        return out;
    };
    /*
     * 「装了什么」那张表和页头那句状态都要把这个物体上的件走一遍。拖动时每帧走一遍，
     * 几百个碰撞体就是每帧几百次展开默认值 —— 而拖动中它们要显示的内容根本没变。
     * 拖完（松手）自然会再算一次。
     */
    const rows = dragging ? rowsRef.current : rowsOf(obj);
    rowsRef.current = rows;

    /* ---- 左栏大纲：这个物体上装了什么 ---- */
    /*
     * 页头右边那句状态：由这一页的扩展自己算（碰撞页报「形状判定」还是「逐像素」）。
     * 扩展抛错不能把编辑器带崩，兜住。
     */
    const pageState = (() => {
        if (dragging) {
            return pageStateRef.current;
        }
        if (!page?.status || !obj) {
            return null;
        }
        try {
            return page.status(obj, costume);
        } catch (err) {
            console.error('[engine] 页状态出错', page.id, err);
            return null;
        }
    })();
    pageStateRef.current = pageState;
    /*
     * 还没装的引擎扩展，紧跟在页签后面各给一颗：它们是「还没有的页」，长得像虚线的页签。
     *
     * 碰撞是内置的（不装扩展也能配），光照和粒子还在扩展里 —— 与其让作者自己去扩展库
     * 里找，不如在这儿点一下就装上。装扩展会改作品内容，所以由作者点，不偷偷装。
     */
    const notInstalled = ENGINE_EXTENSIONS.filter(e => !(engine.vm?.runtime as Any)?.[`ext_${e.id}`]);
    const addExt: React.ReactNode = notInstalled.length ? (
        <span className="rig-pages-add">
            {notInstalled.map(e => (
                <button
                    type="button"
                    key={e.id}
                    className="rig-page-add"
                    disabled={Boolean(installing)}
                    title={i18nT('将{name}扩展添加到此作品', {name: i18nT(String(e.name))})}
                    onClick={async () => {
                        setInstalling(e.id);
                        wantAfterInstall.current = e.id;
                        try {
                            await installExtension(e);
                        } catch (err) {
                            toast.error(i18nT('安装失败：{message}', {message: (err as Error).message}));
                        } finally {
                            setInstalling('');
                        }
                    }}
                >{installing === e.id ? i18nT('安装中…') : `+ ${i18nT(String(e.name))}`}</button>
            ))}
        </span>
    ) : null;
    const pageExtra: React.ReactNode = pageState ? (
        <span className={`rig-page-state is-${pageState.tone ?? 'plain'}`} title={pageState.hint}>{i18nT(pageState.text)}</span>
    ) : null;
    /*
     * 页自己画左右栏 / 整页时拿到的东西。
     *
     * 这个对象的**引用一辈子不变**，字段是 getter，每次读都是当下的值 —— 页只挂一次
     * （Mount 认 render，不认 api），所以给它一份渲染时的快照，它就永远停在打开那一刻：
     * 选中不动、造型不动。变了要重画的话订 `on(cb)`，自己决定重画哪一块，比整栏重挂
     * 划算得多（整栏重挂会丢掉滚动位置和正在输入的输入框）。
     */
    // 上面那个 pageApi 的字段从这儿读；签名变了，提交后那个 effect 就会叫订阅的人
    apiNow.current = {
        obj, costume, frames, costumes, target, sel, pageState, tool,
        zoom: zoomOf(view),
        setZoom: (z: number) => {
            touched.current = true;
            setView(zoomTo(view, Math.max(0.05, Math.min(64, z)), middle()));
        },
        fit: () => {
            const room = canvasBox();
            touched.current = true;
            fitView(room.width, room.height);
        }
    };
    apiSig.current = `${obj.id}\u0000${costume}\u0000${selKey}\u0000${objectsTick}\u0000${rigTick}\u0000${pageState?.text ?? ''}\u0000${pageState?.tone ?? ''}\u0000${zoomOf(view)}\u0000${tool}`;

    /** 这一页里「一个物体一份」的那几节（碰撞页的「物理」、光照页的「材质」）。 */
    const pageOwnSections = (page ? page.sections : reg.listObjectSections()).filter(d => !d.many);
    const outGroups = [
        {ns: 'anchors', title: i18nT('挂点')},
        ...tools.map(t => {
            const def = reg.getObjectSection(t.section);
            return {ns: t.section, title: def?.title ?? t.label, tint: def?.tint ?? t.tint};
        })
    ];
    /*
     * 大纲的行：拖动中不重算。几百件时每帧重建一遍行数组、让 Outliner 整棵重渲染，
     * 是拖动掉帧的一大块 —— 拖的那一件的摘要晚一帧更新，看不出来。
     */
    const showAnchors = page?.anchors !== false;
    const outRows: OutlinerRow[] = dragging ? outRowsRef.current : [
        ...(showAnchors ? obj.anchors : []).map(a => ({
            kind: 'anchor' as const, ns: 'anchors', id: a.id, name: a.name,
            summary: a.mode === 'perFrame' ? i18nT('逐帧') : a.mode === 'center' ? i18nT('跟随旋转中心') : i18nT('固定'),
            tint: 'var(--g-eng-anchor)', icon: 'anchor', on: true, locked: false
        })),
        ...rows.map(r => {
            const def = reg.getObjectSection(r.tool.section);
            return {
                kind: 'item' as const, ns: r.tool.section, id: r.ref.id, name: r.name,
                summary: def?.summary ? def.summary(r.ctx.data) : undefined,
                tint: r.tool.tint, icon: r.tool.icon,
                on: r.ctx.data.on !== false,
                locked: Boolean(r.ctx.data._locked),
                // 只属于当前造型的那几件，行里标一下（整套共用的不标）
                layer: target && costume
                    ? objects.layerOfItem(target, r.tool.section, r.ref.id, costume) ?? undefined
                    : undefined
            };
        })
    ];
    outRowsRef.current = outRows;
    // 空的组不占地方：一件都没有的分类先不画，放进第一件时它自己出现
    const outShownGroups = outGroups.filter(g => outRows.some(r => r.ns === g.ns));
    const outSelected = (() => {
        const {anchors, items} = partsOf(sel);
        const keys = anchors.map(a => `anchors:${a}`);
        for (const ref of items) {
            const t = tools.find(x => x.id === ref.tool);
            if (t) {
                keys.push(`${t.section}:${ref.id}`);
            }
        }
        return keys;
    })();
    /** 存档里有、但画它的扩展没装：大纲里留一行灰的，别让配置无声消失。 */
    const outMissing = (() => {
        const known = new Set(reg.listObjectSections().map(d => d.id));
        const out: Array<{ns: string; count: number}> = [];
        const raw = (target?.extensionStorage?.[objects.STORE_KEY] as Any)?.objects?.[obj.id]?.items ?? {};
        for (const ns of Object.keys(raw)) {
            const list = raw[ns] as unknown[];
            if (!known.has(ns) && Array.isArray(list) && list.length) {
                out.push({ns, count: list.length});
            }
        }
        return out;
    })();
    /** 大纲里点一行 = 选中画布上那一件。 */
    const pickKey = (key: string, mode: 'set' | 'toggle' | 'range'): void => {
        const at = key.indexOf(':');
        const ns = key.slice(0, at);
        const id = key.slice(at + 1);
        const asSel = ns === 'anchors' ? {kind: 'anchor' as const, id} : (() => {
            const t = tools.find(x => x.section === ns);
            return t ? {kind: 'item' as const, tool: t.id, id} : null;
        })();
        if (!asSel) {
            return;
        }
        if (mode === 'set') {
            setSel(asSel);
            return;
        }
        const {anchors, items} = partsOf(sel);
        if (asSel.kind === 'anchor') {
            setSel(selOf(anchors.includes(id) ? anchors.filter(x => x !== id) : [...anchors, id], items));
        } else {
            const ref = {tool: asSel.tool, id};
            setSel(selOf(anchors, items.some(x => sameRef(x, ref)) ? items.filter(x => !sameRef(x, ref)) : [...items, ref]));
        }
    };
    const nsTool = (ns: string): reg.RigTool | undefined => tools.find(x => x.section === ns);

    /*
     * 大纲整块 memo 起来。
     *
     * 它有一百多行时，每帧重建一遍 JSX 就是拖动掉帧的大头（React 开发版还要逐个属性
     * 校验）。拖动过程中行、选中、回调都不变，依赖里不带它们变的东西就够了。
     */
    const groupsKey = outShownGroups.map(g => g.ns).join('|');
    const selectedKey = outSelected.join('|');
    const missingKey = outMissing.map(m => m.ns + m.count).join('|');
    /*
     * 大纲整块记一份。
     *
     * 它有一百多行时，每帧重建一遍 JSX 就是拖动掉帧的大头（React 开发版还要逐个属性
     * 校验）。这里不用 useMemo —— 上面有两处「没造型就返回空状态」的早退，早退之后
     * 再调 hook 会把 hook 的顺序打乱。
     */
    // 拖动中这一栏按定义不变：连键都不重算（几百行拼一次串也是钱）
    const outlinerKey = dragging ? outlinerBox.current.key : [
        groupsKey, selectedKey, missingKey, obj.id, costume, targetId, frames.length, page?.id ?? '',
        outRows.map(r => [r.ns, r.id, r.name, r.on ? 1 : 0, r.locked ? 1 : 0, r.layer ?? '', r.summary ?? ''].join(':')).join(',')
    ].join('\u0000');
    if (outlinerBox.current.key !== outlinerKey) {
        outlinerBox.current = {
            key: outlinerKey,
            el: (
        <Outliner
                rows={outRows}
                groups={outShownGroups}
                selected={outSelected}
                objectName={obj.name}
                costumeCount={frames.length}
                missing={outMissing}
                onSelect={pickKey}
                onRename={(ns, id, name) => {
                    if (ns === 'anchors') {
                        objects.setAnchors(obj, obj.anchors.map(a => (a.id === id ? {...a, name} : a)), i18nT('修改挂点'));
                    } else {
                        io(ns, id).setItem(ns, id, {name});
                    }
                }}
                onToggleOn={(ns, id, on) => io(ns, id).setItem(ns, id, {on})}
                onLock={(ns, id, locked) => io(ns, id).setItem(ns, id, {_locked: locked})}
                onReorder={(ns, id, to) => objects.moveItem(targetId, io(ns, id).id, ns, id, to)}
                onDelete={(ns, id) => {
                    if (ns === 'anchors') {
                        objects.setAnchors(obj, obj.anchors.filter(a => a.id !== id), i18nT('删除挂点'));
                    } else {
                        io(ns, id).removeItem(ns, id);
                    }
                    setSel({kind: 'none'});
                }}
                onMenu={(ns, id, at) => {
                    pickKey(`${ns}:${id}`, 'set');
                    const t = nsTool(ns);
                    onContextMenu(at, ns === 'anchors' ? {kind: 'anchor', id} : t ? {kind: 'item', tool: t.id, id} : undefined);
                }}
                onOpenExtensions={() => {
                    const w = window as unknown as {__gandi3OpenBeside?: (panel: string, beside: string) => void};
                    w.__gandi3OpenBeside?.('extensions', 'blocks');
                }}
            />
        // 依赖必须是稳定的值：outShownGroups / outMissing 每次渲染都是新数组，
        // 直接写进依赖等于每帧都重建这一百多行
        // eslint-disable-next-line react-hooks/exhaustive-deps
)
        };
    }
    const outliner = outlinerBox.current.el;

    /**
     * 选中的若干件是不是同一类：是的话右栏给一份能一起改的属性栏（值不一样的显示「—」，
     * 改一下全都跟着变，只记一条撤销）。混着选就只列名单。
     */
    const sameKind = (() => {
        if (sel.kind !== 'multi' || sel.anchors.length > 0 || sel.items.length < 2) {
            return null;
        }
        const first = sel.items[0].tool;
        if (!sel.items.every(r => r.tool === first)) {
            return null;
        }
        const t = tools.find(x => x.id === first);
        const def = t ? reg.getObjectSection(t.section) : undefined;
        return def?.many ? {def, ids: sel.items.map(r => r.id)} : null;
    })();
    /** 这个物体上什么都没有、手上也没工具：画布中间给一张入口卡。 */
    // 页自己画了右栏，新建入口就在它那儿，画布中间这张引导卡是重复的
    const nothingYet = rows.length === 0 && obj.anchors.length === 0 && sel.kind === 'none' &&
        tool === 'pick' && tools.length > 0 && chrome.right !== false && !page?.right && !page?.render;

    const toolButton = (id: string, label: string, key: string | undefined, icon: React.ReactNode, tint?: string, hint?: string): React.ReactNode => (
        <Tip key={id} name={label} icon={icon} command={toolCommandId(id)} keys={key} hint={hint}>
            <button
                type="button"
                className={`p2-tool${tool === id ? ' is-on' : ''}`}
                aria-label={label}
                aria-pressed={tool === id}
                style={tint ? ({'--tint': tint} as React.CSSProperties) : undefined}
                onClick={() => setTool(id)}
            >{icon}</button>
        </Tip>
    );
    const toggle = (on: boolean, set: (v: boolean) => void, label: string, icon: React.ReactNode): React.ReactNode => (
        <button type="button" className={`p2-tool${on ? ' is-on' : ''}`} title={label} aria-label={label} aria-pressed={on} onClick={() => set(!on)}>{icon}</button>
    );
    /* 工具组下面那条：正在改哪一件 */
    const modebar = anchorSel ? (
        <div className="p2-nodebar rig-nodebar" style={{'--hue': 'var(--g-eng-anchor)'} as React.CSSProperties}>
            <span className="rig-nodebar-ico"><Icon icon="anchor" /></span>
            <b>{anchorSel.name}</b>
            <span className="p2-nodebar-hint">{i18nT('{p} · 拖动十字调整位置 · Del 删除', {p: anchorSel.mode === 'perFrame' ? i18nT('逐帧 · 第 {i} / {n} 帧', {i: frameIndex + 1, n: frames.length}) : anchorSel.mode === 'center' ? i18nT('跟随旋转中心') : i18nT('所有帧同一位置')})}</span>
        </div>
    ) : itemSel ? (
        <div className="p2-nodebar rig-nodebar" style={{'--hue': itemSel.tool.tint ?? 'var(--g-accent)'} as React.CSSProperties}>
            <span className="rig-nodebar-ico"><Icon icon={itemSel.tool.icon} fallback={itemSel.tool.label} /></span>
            <b>{itemSel.ctx.item?.name ?? itemSel.tool.label}</b>
            <span className="p2-nodebar-hint">{tool === itemSel.tool.id && itemSel.tool.placeHint ? itemSel.tool.placeHint : i18nT('拖动手柄调整，右侧可输入数值 · Del 删除')}</span>
        </div>
    ) : sel.kind === 'multi' ? (
        <div className="p2-nodebar rig-nodebar">
            <b>{i18nT('选中 {p} 件', {p: sel.anchors.length + sel.items.length})}</b>
            <span className="p2-nodebar-hint">{i18nT('拖动任意一项可整组移动 · Shift 单击增减 · Del 删除')}</span>
        </div>
    ) : tool !== 'pick' ? (
        <div className="p2-nodebar rig-nodebar">
            <span className="p2-nodebar-hint">{i18nT('{p} · Esc 退出工具', {p: tool === 'anchor' ? i18nT('在画布上单击以添加挂点') : (tools.find(t => t.id === tool)?.placeHint ?? i18nT('在画布上单击以添加{p}', {p: tools.find(t => t.id === tool)?.label ?? ''}))})}</span>
        </div>
    ) : null;

    const zoomBar = (
        <div className="p2-zoom">
            <button type="button" title={i18nT('缩小')} onClick={() => { touched.current = true; setView(zoomBy(view, 1 / 1.25, middle())); }}><LuMinus size={17} /></button>
            <button type="button" className="p2-zoom-pct" title={i18nT('适应内容')} onClick={() => { const b = canvasBox(); touched.current = true; fitView(b.width, b.height); }}>{posed ? `${Math.round(zoom * 100)}%` : ''}</button>
            <button type="button" title={i18nT('放大')} onClick={() => { touched.current = true; setView(zoomBy(view, 1.25, middle())); }}><LuPlus size={17} /></button>
            <div className="p2-sep" />
            <button type="button" title={i18nT('适应内容')} onClick={() => { const b = canvasBox(); touched.current = true; fitView(b.width, b.height); }}><LuMaximize size={16} /></button>
            <div className="p2-sep" />
            <button type="button" title={i18nT('编辑画面：打开造型编辑器')} aria-label={i18nT('编辑画面')} onClick={() => {
                const w = window as unknown as {__gandi3OpenBeside?: (p: string, b: string) => void};
                w.__gandi3OpenBeside?.(`costumes@${targetId}`, 'blocks');
            }}>{icons.paint}</button>
        </div>
    );

    /* 右栏标题：现在在看什么 */
    const what = sel.kind === 'multi' ? {icon: <Icon icon="select" />, tint: 'var(--g-accent)', name: i18nT('选中 {p} 件', {p: sel.anchors.length + sel.items.length})}
        : anchorSel ? {icon: <Icon icon="anchor" />, tint: 'var(--g-eng-anchor)', name: i18nT('挂点 · {name}', {name: anchorSel.name})}
        : itemSel ? {icon: <Icon icon={itemSel.tool.icon} fallback={itemSel.tool.label} />, tint: itemSel.tool.tint ?? 'var(--g-accent)', name: itemSel.ctx.item?.name ?? itemSel.tool.label}
        : {icon: <Icon icon="objectSolid" />, tint: 'var(--g-accent)', name: obj.name};
    const itemDef = itemSel ? reg.getObjectSection(itemSel.tool.section) : null;

    /*
     * 画布这一块（底图、手柄层、标尺、工具带）。
     *
     * 整页接管的页可以把它原样搬进自己的布局里（`api.mountCanvas(el)`）—— 走 React
     * portal，所以缩放平移、吸附、撤销、快捷键作用域、命中测试全都是同一套，
     * 一行都不用改；搬过去时工具带和引导卡不跟着走，那是外壳，归页自己出。
     */
    const stageBody = (
        <>
        {problem ? <div className="p2-problem">{problem}</div> : null}
        <Canvas
            doc={doc}
            view={view}
            onView={onView}
            onReady={poseCamera}
            hold={!posed}
            overlay={overlay}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onMenu={onContextMenu}
            cursor={tool === 'pick' ? cursor : 'crosshair'}
        >
            {/* 手柄：一层 SVG 盖在画布上，坐标是物体本地坐标，整体对到旋转中心 */}
            {/*
              * 静的那层单独一张 <svg>：和动的那层放一起的话，动的每帧一改，
              * 浏览器要把整张（含几百条没动的路径）重新栅格化一遍 —— 实测
              * 一百个碰撞体时拖动掉到 37 帧。分开之后静的那张原样合成。
              */}
            <svg className="rig-gizmo rig-gizmo-static" aria-hidden="true">
                <g transform={`translate(${origin.x} ${origin.y}) scale(${gscale})`} dangerouslySetInnerHTML={{__html: staticGizmo.svg}} />
            </svg>
            <svg className="rig-gizmo" aria-hidden="true">
                <g transform={`translate(${origin.x} ${origin.y}) scale(${gscale})`} dangerouslySetInnerHTML={{__html: gizmoSvg}} />
                {/* 对齐线和拖框都用物体本地坐标，跟手柄同一个变换组 */}
                <g transform={`translate(${origin.x} ${origin.y}) scale(${gscale})`}>
                    <g className="rig-guides" ref={guideLayer} />
                    <rect className="rig-band" ref={bandEl} style={{display: 'none'}} />
                </g>
                {selBox ? (
                    <rect
                        className="rig-bbox"
                        x={origin.x + selBox.x0 * gscale - 4}
                        y={origin.y + selBox.y0 * gscale - 4}
                        width={(selBox.x1 - selBox.x0) * gscale + 8}
                        height={(selBox.y1 - selBox.y0) * gscale + 8}
                    />
                ) : null}
                {band ? <rect className="rig-band" x={origin.x + band.x0 * gscale} y={origin.y + band.y0 * gscale} width={(band.x1 - band.x0) * gscale} height={(band.y1 - band.y0) * gscale} /> : null}
            </svg>
        </Canvas>
        {nothingYet ? (
            <div className="rig-empty-card">
                <span className="rig-empty-title">{i18nT('该物体尚未配置任何项目')}</span>
                <div className="rig-empty-tools">
                    {tools.map(t => (
                        <button
                            type="button"
                            key={t.id}
                            className="rig-empty-tool"
                            style={t.tint ? ({'--tint': t.tint} as React.CSSProperties) : undefined}
                            onClick={() => setTool(t.id)}
                        >
                            <span className="rig-empty-ico"><Icon icon={t.icon} fallback={t.label} /></span>
                            {t.label}
                            <span className="rig-empty-key">{readable(rigCombo(toolCommandId(t.id), t.key))}</span>
                        </button>
                    ))}
                    {showAnchors ? (
                    <button type="button" className="rig-empty-tool" style={{'--tint': 'var(--g-eng-anchor)'} as React.CSSProperties} onClick={() => setTool('anchor')}>
                        <span className="rig-empty-ico"><Icon icon="anchor" /></span>
                        {i18nT('挂点')}
                        <span className="rig-empty-key">{readable(rigCombo('engine.tool.anchor', 'k'))}</span>
                    </button>
                    ) : null}
                </div>
            </div>
        ) : null}
        <Rulers doc={doc} view={view} selection={null} on={rulersOn && posed} />
        {page?.render ? null : (
        <div className="p2-lane">
            <div className="p2-toolbar">
                {chrome.tools === false || page?.render ? null : (
                <div className="p2-tools">
                    {toolButton('pick', i18nT('选择'), 'V', icons.select, undefined, i18nT('选择、拖动、框选'))}
                    {page?.anchors === false ? null : toolButton('anchor', i18nT('挂点'), 'K', icons.anchor, 'var(--g-eng-anchor)', i18nT('物体上的一个位置，可供光源与发射器挂载'))}
                    {tools.length ? <div className="p2-sep" /> : null}
                    {tools.map(t => toolButton(t.id, t.label, t.key, <Icon icon={t.icon} fallback={t.label} />, t.tint, t.hint ?? t.placeHint))}
                    <div className="p2-sep" />
                    {tools.some(t => t.paint || t.paintAll) ? toggle(preview, setPreview, preview ? i18nT('预览已开启：画布显示光照等效果') : i18nT('预览已关闭：仅显示手柄'), icons.fx) : null}
                </div>
                )}
                {modebar}
                <span className="rig-readout" ref={readout} style={{display: 'none'}} />
            </div>
            <div className="p2-hud">{zoomBar}</div>
        </div>
        )}
        </>
    );

    return (
        <div
            className={`paint-panel rig-panel is-w-${size}${dockOff ? ' is-dock-off' : ''}`}
            ref={setShell}
            tabIndex={-1}
            onPointerDownCapture={e => {
                // 在面板里按一下，键盘就归这个面板管（快捷键的作用域是它）。
                // 点在输入框上不抢焦点，不然打字第一下就被吃掉。
                const el = e.target as HTMLElement;
                if (el.closest('input, textarea, select, [contenteditable="true"]')) {
                    return;
                }
                if (!shell?.contains(document.activeElement)) {
                    shell?.focus({preventScroll: true});
                }
            }}
        >
            <div className="paint-stage">
                <div className="paint-editor-host">
                    <div className={`p2 rig${layersOff ? ' is-layers-off' : ''}`} ref={host} tabIndex={-1}>
                        {/*
                          * 页头从左往右读：现在在哪一页 → 还能装哪几页 ……（空）…… 舞台上怎么看 → 这个物体的状态。
                          * 只有一页时页签也画：它是这一行的开头，没有它左半边就是空的。
                          */}
                        {pages.length > 0 || pageExtra || addExt || pageHasGuides(page?.id) ? (
                            <div className="rig-pages" role="tablist">
                                {pages.map(p => (
                                    <button
                                        type="button"
                                        key={p.id}
                                        role="tab"
                                        aria-selected={p.id === page?.id}
                                        className={`rig-page${p.id === page?.id ? ' is-on' : ''}`}
                                        onClick={() => {
                                            setPageId(p.id);
                                            setSel({kind: 'none'});
                                            setTool('pick');
                                        }}
                                    >{i18nT(p.label)}</button>
                                ))}
                                {addExt}
                                <span className="rig-pages-rest">
                                    {/* 这一页的辅助线在舞台上画不画，见 OverlayBar 的 StageGuides */}
                                    {page && page.guides !== false ? <StageGuides pluginId={page.id} /> : null}
                                    {pageExtra}
                                </span>
                            </div>
                        ) : null}
                        {/* 整页接管：画布也归这一页自己画 */}
                        {page?.render ? (
                            <div className="p2-body rig-own-page">
                                <ErrorBoundary label={i18nT(page.label)} resetKey={`${page.id}|${obj.id}`}>
                                    <Mount render={page.render as Any} api={pageApi as Any} isolated={page.isolated} />
                                </ErrorBoundary>
                                {canvasHost ? createPortal(
                                    <div className={`p2-stage rig-stage-mounted${rulersOn ? ' has-rulers' : ''}`}>{stageBody}</div>,
                                    canvasHost
                                ) : null}
                            </div>
                        ) : (
                        <div className="p2-body">
                            <div
                                className={`p2-stage${rulersOn ? ' has-rulers' : ''}`}
                                onPointerLeave={() => {
                                    hoverPt.current = null;
                                    paintHover('');
                                }}
                            >
                                {stageBody}

                                {/* 左：物体树，和造型编辑器的图层卡片同一个抽屉 */}
                                {leftOn ? (
                                    <Drawer
                                        side="left"
                                        open={!layersOff}
                                        onToggle={() => setPanel('left', layersOff)}
                                        className="p2-layers-card"
                                        titles={{
                                            open: hoverExpand ? i18nT('收起物体（鼠标移至左侧自动展开）') : i18nT('收起物体'),
                                            closed: i18nT('保持展开物体')
                                        }}
                                    >
                                        <Slot name="editor.rig.left" subject={{spriteId: targetId, objectId: obj.id}}>
                                            {page?.left ? <Mount render={page.left as Any} api={pageApi as Any} isolated={page.isolated} /> : null}
                                            {hostLeft ? outliner : null}
                                            {hostLeft ? (
                                                <CostumeTree
                                                    targetId={targetId}
                                                    costumes={costumes}
                                                    selected={shown}
                                                    onSelect={i => { setSel({kind: 'none'}); setSelected(i); }}
                                                    marks={marks}
                                                    onMark={(f, on) => objects.markFolder(targetId, f, on)}
                                                />
                                            ) : null}
                                        </Slot>
                                    </Drawer>
                                ) : null}
                            </div>

                            {/* 右：属性栏 */}
                            {rightOn ? (
                                <div className="p2-dock">
                                    <div className="p2-dock-props">
                                        <div className="p2-design">
                                            {hostRight ? (
                                            <div className="p2-what">
                                                <span className="p2-what-icon" style={{color: what.tint, background: `color-mix(in srgb, ${what.tint} 14%, transparent)`}}>{what.icon}</span>
                                                <span className="rig-what-name">{what.name}</span>
                                                {many && !anchorSel && !itemSel && sel.kind !== 'multi' ? <span className="eng-chip">{i18nT('{length} 帧', {length: frames.length})}</span> : null}
                                                {itemSel ? (
                                                    <button type="button" className="rig-icon-btn" title={i18nT('删除  Del')} aria-label={i18nT('删除')} onClick={deleteSelected}>{icons.trash}</button>
                                                ) : null}
                                            </div>
                                            ) : null}
                                            <ErrorBoundary label={i18nT('属性栏')} resetKey={`${obj.id}|${sel.kind}`}>
                                            <Slot name="editor.rig.right" subject={{spriteId: targetId, objectId: obj.id}}>
                                                {page?.right ? <Mount render={page.right as Any} api={pageApi as Any} isolated={page.isolated} /> : null}
                                                {page?.right ? null : editor?.render ? <Mount render={editor.render as Any} api={editorCtx()} isolated={editor.isolated} /> : null}
                                                {editor?.component ? <editor.component {...editorCtx()} /> : null}
                                                {hostRight && itemSel && itemDef ? (
                                                    <SectionView
                                                        def={itemDef}
                                                        store={itemDef.many && itemSel.ctx.item ? itemStore(io(itemDef.id, itemSel.ctx.item.id), itemDef, itemSel.ctx.item.id) : objectStore(obj, itemDef)}
                                                        object={obj}
                                                        costume={costume}
                                                        title={itemDef.many ? (itemSel.ctx.item?.name ?? itemDef.title) : itemDef.title}
                                                        forceOpen
                                                        right={many ? <span className="eng-chip eng-scope">◆ {io(itemDef.id, itemSel.ctx.item?.id).name}</span> : null}
                                                        head={itemDef.many && itemSel.ctx.item ? (
                                                            <div className="eng-rows">
                                                                <div className="eng-row-label">{i18nT('名字')}</div>
                                                                <div className="eng-row-ctl">
                                                                    <input className="eng-text" value={itemSel.ctx.item.name} onChange={e => io(itemDef.id, itemSel.ctx.item?.id).setItem(itemDef.id, itemSel.ctx.item?.id ?? '', {name: e.target.value})} />
                                                                </div>
                                                            </div>
                                                        ) : null}
                                                    />
                                                ) : null}
                                                {anchorSel ? <AnchorPanel obj={obj} anchor={anchorSel} costume={costume} frames={frames} rows={rows} onStep={stepFrame} /> : null}
                                                {hostRight && sel.kind === 'multi' && sameKind ? (
                                                    <SectionView
                                                        def={sameKind.def}
                                                        store={multiStore(io(sameKind.def.id, sameKind.ids[0]), sameKind.def, sameKind.ids)}
                                                        object={obj}
                                                        costume={costume}
                                                        title={i18nT('{n} 个{what}', {n: sameKind.ids.length, what: sameKind.def.itemName ?? sameKind.def.title})}
                                                        forceOpen
                                                    />
                                                ) : null}
                                                {hostRight && sel.kind === 'multi' ? (
                                                    <div className="p2-group eng-section">
                                                        <div className="p2-group-head"><span className="p2-group-title">{i18nT('选中')}</span></div>
                                                        <div className="p2-group-body rig-summary">
                                                            {sel.anchors.map(aid => {
                                                                const a = obj.anchors.find(x => x.id === aid);
                                                                return a ? (
                                                                    <button type="button" key={aid} className="rig-summary-row" onClick={() => setSel({kind: 'anchor', id: aid})}>
                                                                        <span className="p2-layer-icon" style={{color: 'var(--g-eng-anchor)'}}><Icon icon="anchor" /></span>
                                                                        <span className="p2-layer-name">{a.name}</span>
                                                                    </button>
                                                                ) : null;
                                                            })}
                                                            {sel.items.map(ref => {
                                                                const t = tools.find(x => x.id === ref.tool);
                                                                return t ? (
                                                                    <button type="button" key={`${ref.tool}:${ref.id}`} className="rig-summary-row" onClick={() => setSel({kind: 'item', tool: ref.tool, id: ref.id})}>
                                                                        <span className="p2-layer-icon" style={{color: t.tint}}><Icon icon={t.icon} fallback={t.label} /></span>
                                                                        <span className="p2-layer-name">{nameOf(ref, obj)}</span>
                                                                    </button>
                                                                ) : null;
                                                            })}
                                                        </div>
                                                    </div>
                                                ) : null}
                                                {!itemSel && !anchorSel && sel.kind !== 'multi' && !editor?.render && !editor?.component ? (
                                                    <>
                                                        {/* 这一页物体级的那几节（碰撞页就是「物理」）：没选中东西时直接在这儿改，
                                                            不用切回角色栏 */}
                                                        {(hostRight ? pageOwnSections : []).map(def => (
                                                            <SectionView
                                                                key={def.id}
                                                                def={def}
                                                                store={objectStore(obj, def)}
                                                                object={obj}
                                                                costume={costume}
                                                            />
                                                        ))}
                                                        {hostRight ? <ObjectSummary obj={obj} tools={tools} rows={rows} onPick={setSel} onTool={setTool} /> : null}
                                                    </>
                                                ) : null}
                                            </Slot>
                                            </ErrorBoundary>
                                        </div>
                                    </div>
                                </div>
                            ) : null}
                        </div>
                        )}
                    </div>
                </div>
                {rightOn && !page?.render ? (
                    <button
                        type="button"
                        className="paint-dock-handle"
                        title={dockOff ? i18nT('保持展开属性栏') : (hoverExpand ? i18nT('收起属性栏（鼠标移至右侧自动展开）') : i18nT('收起属性栏'))}
                        onClick={e => {
                            // 点的是「收起」：鼠标还压在把手上，悬停展开先别把它顶开
                            if (!dockOff) {
                                holdHoverUntilLeave(e.currentTarget);
                            }
                            setPanel('right', dockOff);
                        }}
                    >
                        {dockOff ? <LuChevronLeft size={13} /> : <LuChevronRight size={13} />}
                    </button>
                ) : null}
                {dockOff && rightOn && !page?.render ? <div className="paint-dock-edge" /> : null}
                {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
                {renaming ? (
                    <NameDialog
                        title={i18nT('名字')}
                        initial={renaming.name}
                        onOk={name => {
                            const next = name.trim();
                            if (next && obj) {
                                if (renaming.kind === 'item') {
                                    const t = tools.find(x => x.id === renaming.tool);
                                    if (t) {
                                        io(t.section, renaming.id).setItem(t.section, renaming.id, {name: next});
                                    }
                                } else {
                                    objects.setAnchors(obj, obj.anchors.map(a => (a.id === renaming.id ? {...a, name: next} : a)), i18nT('修改挂点'));
                                }
                            }
                            setRenaming(null);
                        }}
                        onCancel={() => setRenaming(null)}
                    />
                ) : null}
                {chrome.strip !== false && costumes.length > 1 ? (
                    <Slot name="editor.rig.strip" subject={{spriteId: targetId, objectId: obj.id}}>
                        <FrameStrip costumes={costumes} selected={shown} onSelect={setSelected} object={obj} />
                    </Slot>
                ) : null}
            </div>
        </div>
    );
};

/* ---------- 帧条：只管切帧 ---------- */

/**
 * 底下那条：这个角色的造型缩略图，点哪个看哪个。
 *
 * 不是造型编辑器那条时间轴 —— 这里不画帧、不排帧、不补间，只是挑一帧来看挂件
 * 在这一帧上的样子。属于当前物体的帧亮着，别的物体的帧灰一点。
 */
const FrameStrip: React.FC<{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    costumes: Array<{index: number; name: string; asset: any | null}>;
    selected: number;
    onSelect: (i: number) => void;
    object: GandiObject;
}> = ({costumes, selected, onSelect, object}) => (
    <div className="rig-strip">
        <span className="rig-strip-label">
            <Icon icon="objectSolid" />
            {i18nT('造型')}
            <span className="eng-chip">{selected + 1} / {costumes.length}</span>
        </span>
        <div className="rig-strip-frames">
            {costumes.map(c => (
                <button
                    type="button"
                    key={c.index}
                    className={`rig-frame${c.index === selected ? ' is-on' : ''}${object.costumes.includes(c.name) ? '' : ' is-other'}`}
                    title={c.name}
                    onClick={() => onSelect(c.index)}
                >
                    {c.asset ? <AssetThumb asset={c.asset} size={192} /> : <span />}
                    <span className="rig-num">{c.index + 1}</span>
                </button>
            ))}
        </div>
        <span className="rig-strip-nav">
            <button type="button" title={i18nT('上一帧  ←')} aria-label={i18nT('上一帧')} onClick={() => onSelect((selected - 1 + costumes.length) % costumes.length)}>{icons.prev}</button>
            <button type="button" title={i18nT('下一帧  →')} aria-label={i18nT('下一帧')} onClick={() => onSelect((selected + 1) % costumes.length)}>{icons.next}</button>
        </span>
    </div>
);

/* ---------- 没选中东西时右栏：这个物体装了什么 ---------- */

const ObjectSummary: React.FC<{
    obj: GandiObject;
    tools: reg.RigTool[];
    rows: Array<{tool: reg.RigTool; ctx: RigToolContext; ref: ItemRef; name: string}>;
    onPick: (s: Sel) => void;
    onTool: (id: string) => void;
}> = ({obj, tools, rows, onPick, onTool}) => (
    <>
        <div className="p2-group eng-section">
            <div className="p2-group-head"><span className="p2-group-title">{i18nT('已配置')}</span><span className="p2-group-right"><span className="eng-chip">{obj.anchors.length + rows.length}</span></span></div>
            <div className="p2-group-body rig-summary">
                {obj.anchors.map(a => (
                    <button type="button" key={a.id} className="rig-summary-row" onClick={() => onPick({kind: 'anchor', id: a.id})}>
                        <span className="p2-layer-icon" style={{color: 'var(--g-eng-anchor)'}}><Icon icon="anchor" /></span>
                        <span className="p2-layer-name">{a.name}</span>
                        <span className="rig-count">{a.mode === 'perFrame' ? i18nT('逐帧') : a.mode === 'center' ? i18nT('旋转中心') : i18nT('固定')}</span>
                    </button>
                ))}
                {rows.map(r => {
                    const def = reg.getObjectSection(r.tool.section);
                    const summary = def?.summary ? def.summary(r.ctx.data) : '';
                    return (
                        <button type="button" key={`${r.ref.tool}:${r.ref.id}`} className="rig-summary-row" onClick={() => onPick({kind: 'item', tool: r.ref.tool, id: r.ref.id})}>
                            <span className="p2-layer-icon" style={{color: r.tool.tint}}><Icon icon={r.tool.icon} fallback={r.tool.label} /></span>
                            <span className="p2-layer-name">{r.name}</span>
                            <span className="rig-count">{summary}</span>
                        </button>
                    );
                })}
                {obj.anchors.length === 0 && rows.length === 0 ? (
                    <div className="p2-hint p2-hint-tight">{i18nT('尚未配置任何项目。')}</div>
                ) : null}
            </div>
        </div>
        <div className="p2-group eng-section">
            <div className="p2-group-head"><span className="p2-group-title">{i18nT('放置一个')}</span></div>
            <div className="p2-group-body rig-summary">
                {tools.map(t => (
                    <button type="button" key={t.id} className="rig-summary-row" onClick={() => onTool(t.id)}>
                        <span className="p2-layer-icon" style={{color: t.tint}}><Icon icon={t.icon} fallback={t.label} /></span>
                        <span className="p2-layer-name">{t.label}</span>
                        <span className="rig-count">{i18nT('在画布上单击{p}', {p: t.key ? ` · ${t.key.toUpperCase()}` : ''})}</span>
                    </button>
                ))}
                <button type="button" className="rig-summary-row" onClick={() => onTool('anchor')}>
                    <span className="p2-layer-icon" style={{color: 'var(--g-eng-anchor)'}}><Icon icon="anchor" /></span>
                    <span className="p2-layer-name">{i18nT('挂点')}</span>
                    <span className="rig-count">{i18nT('在画布上单击 · K')}</span>
                </button>
            </div>
        </div>
    </>
);

/* ---------- 挂点属性 ---------- */

const AnchorPanel: React.FC<{
    obj: GandiObject;
    anchor: Anchor;
    costume: string;
    frames: readonly string[];
    rows: Array<{tool: reg.RigTool; ctx: RigToolContext; ref: ItemRef; name: string}>;
    onStep: (delta: number) => void;
}> = ({obj, anchor, costume, frames, rows, onStep}) => {
    const p = obj.anchor(anchor.id, costume) ?? {x: 0, y: 0};
    const update = (patch: Partial<Anchor>, label?: string): void =>
        objects.setAnchors(obj, obj.anchors.map(a => (a.id === anchor.id ? {...a, ...patch} : a)), label);
    const holders = rows.filter(r => String(r.ctx.data.anchor ?? '') === anchor.id);
    const idx = frames.indexOf(costume);
    return (
        <div className="p2-group eng-section">
            <div className="p2-group-head">
                <span className="p2-group-title">{i18nT('挂点')}</span>
                <span className="p2-group-right">
                    <button type="button" className="rig-icon-btn" title={i18nT('删除该挂点  Del')} aria-label={i18nT('删除该挂点')} onClick={() => objects.setAnchors(obj, obj.anchors.filter(a => a.id !== anchor.id), i18nT('删除挂点'))}>{icons.trash}</button>
                </span>
            </div>
            <div className="p2-group-body">
                <div className="eng-rows">
                    <div className="eng-row-label">{i18nT('名字')}</div>
                    <div className="eng-row-ctl"><input className="eng-text" value={anchor.name} onChange={e => update({name: e.target.value})} /></div>
                    <div className="eng-row-label">{i18nT('位置')}</div>
                    <div className="eng-row-ctl">
                        <div className="eng-group" style={{gridTemplateColumns: 'repeat(2, minmax(0, 1fr))'}}>
                            <span className="p2-number"><span className="p2-number-label">X</span><span className="val">{Math.round(p.x)}</span></span>
                            <span className="p2-number"><span className="p2-number-label">Y</span><span className="val">{Math.round(p.y)}</span></span>
                        </div>
                    </div>
                    <div className="eng-row-label">{i18nT('其余帧')}</div>
                    <div className="eng-row-ctl">
                        <Select
                            value={anchor.mode}
                            options={[{value: 'fixed', label: i18nT('固定于当前帧')}, {value: 'perFrame', label: i18nT('逐帧')}, {value: 'center', label: i18nT('跟随旋转中心')}]}
                            onChange={v => {
                                if (v === 'perFrame') {
                                    update({mode: 'perFrame', frames: {...(anchor.frames ?? {}), [costume]: p}}, i18nT('挂点改逐帧'));
                                } else if (v === 'fixed') {
                                    update({mode: 'fixed', at: p}, i18nT('挂点改固定'));
                                } else {
                                    update({mode: 'center'}, i18nT('挂点跟随旋转中心'));
                                }
                            }}
                        />
                    </div>
                    {anchor.mode === 'perFrame' ? (
                        <>
                            <div className="eng-row-label">{i18nT('帧')}</div>
                            <div className="eng-row-ctl">
                                <span className="rig-framenav">
                                    <button type="button" className="rig-icon-btn" title={i18nT('上一帧  ←')} aria-label={i18nT('上一帧')} disabled={frames.length < 2} onClick={() => onStep(-1)}>{icons.prev}</button>
                                    <span className="rig-framenav-pos">{idx + 1} / {frames.length}</span>
                                    <button type="button" className="rig-icon-btn" title={i18nT('下一帧  →')} aria-label={i18nT('下一帧')} disabled={frames.length < 2} onClick={() => onStep(1)}>{icons.next}</button>
                                </span>
                            </div>
                            <div className="eng-row-label" />
                            <div className="eng-row-ctl">
                                <span className="rig-framenav">
                                    <button type="button" className="eng-btn" disabled={idx <= 0} onClick={() => {
                                        const prev = obj.anchor(anchor.id, frames[idx - 1]);
                                        if (prev) {
                                            objects.moveAnchor(obj, anchor.id, costume, prev);
                                        }
                                    }}>{i18nT('按前一帧')}</button>
                                    <button type="button" className="eng-btn" disabled={frames.length < 3} onClick={() => {
                                        const f0 = anchor.frames?.[frames[0]] ?? p;
                                        const f1 = anchor.frames?.[frames[frames.length - 1]] ?? p;
                                        const next: Record<string, Point> = {};
                                        frames.forEach((f, i) => {
                                            const k = i / (frames.length - 1);
                                            next[f] = {x: Math.round(f0.x + (f1.x - f0.x) * k), y: Math.round(f0.y + (f1.y - f0.y) * k)};
                                        });
                                        update({frames: next}, i18nT('首尾补间'));
                                    }}>{i18nT('首尾补间')}</button>
                                </span>
                            </div>
                        </>
                    ) : null}
                    <div className="eng-row-label">{i18nT('挂着')}</div>
                    <div className="eng-row-ctl">
                        <span className="eng-tags">
                            {holders.length ? holders.map(r => (
                                <span key={`${r.ref.tool}:${r.ref.id}`} className="eng-chip rig-holder" style={{color: r.tool.tint}}>
                                    <Icon icon={r.tool.icon} fallback={r.tool.label} /> {r.name}
                                </span>
                            )) : <span className="eng-chip">{i18nT('空')}</span>}
                        </span>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default RigEditor;
