/**
 * F3 调试信息：像 Minecraft 的 F3，舞台上铺满一层调试信息。这里是总开关和各个组合键做的事。
 *
 *     overlay.ts   叠加层的 DOM 和取数循环
 *     sources.ts   数据源（性能、系统、运行、角色属性、变量、扩展）
 *     layout.ts    页和行、两份存档
 *     look.ts      外观（三种样式、跟随主题）
 *     keys.ts      F3 和组合键
 *     EditUI.tsx   编辑模式的弹层（选择器、行设置、外观）
 *     blockMenu.ts 积木栏里变量右键「加到调试信息」、把变量积木拖到舞台上
 *
 * 取代了原来舞台角上的性能仪表（debug/hud.ts）：它开着的项搬进了「性能」页。
 */
import React from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {engine, targetById} from '@/vm/engine';
import {t, tm} from '@/i18n';
import {toast} from '@/ui/toast';
import {onAddToDebugOverlay, type DebugOverlaySource} from '@/datapanel/bus';
import {displayName} from '@/vm/displayName';
import * as pip from '@/stage/pipState';
import * as reg from '@/engine/registry';
import {layerMode, setLayerMode, setShowWhileRunning, showWhileRunning, type LayerMode} from '@/engine/OverlayBar';
import {installKeys, type ChordAction} from './keys';
import {describeDrop, flash, pointedTarget, startOverlay, stopOverlay, toggleLock} from './overlay';
import {invalidateExpr, mayHaveEffects, type RowExpr} from './expr';

const TIP_KEY = 'gandi3.debug.f3.tips';
const KEYS_KEY = 'gandi3.debug.f3.keys';

/** 快捷键列表显示 / 隐藏，记住这次的选择。 */
export const toggleKeysList = (): void => {
    setState({keys: !state.keys});
    try {
        localStorage.setItem(KEYS_KEY, state.keys ? '1' : '0');
    } catch {
        // 记不住而已
    }
};
import {
    addRow, beginEditSession, currentPage, endEditSession, flushLayout, insertRows, layoutDoc, newId, redoLayout, reloadProjectPart,
    removeRows, setPage, undoLayout, updateRow, type Row
} from './layout';
import {evalText} from './template';
import {makeCtx, targetLabel, varRef} from './sources';
import {onState, setState, state} from './state';
import EditUI from './EditUI';
import {installF3BlockDrop, installF3BlockMenu} from './blockMenu';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export {state, setState};

export const isF3Open = (): boolean => state.open;

export const setF3Open = (on: boolean): void => {
    if (on === state.open) return;
    if (on) {
        setState({open: true});
        startOverlay();
        mountEditUI();
        // 快捷键列表：前 3 次打开默认显示，之后按用户上次的选择（F3 + Q / 「?」切换时记下）
        try {
            const n = Number(localStorage.getItem(TIP_KEY)) || 0;
            const saved = localStorage.getItem(KEYS_KEY);
            if (n < 3) localStorage.setItem(TIP_KEY, String(n + 1));
            setState({keys: saved !== null ? saved === '1' : n < 3});
        } catch {
            setState({keys: false});
        }
    } else {
        // 关的时候编辑、弹层、锁定一起收掉；开关类（碰撞框、网格）留着，下次打开还在
        setState({open: false, edit: false, panel: null, selected: null, locked: null});
        stopOverlay();
        if (boxesRestore) restoreHullLayers();
    }
};

export const toggleF3 = (): void => setF3Open(!state.open);

/** 打开并进入编辑模式（调试工作台、设置里的入口用）。 */
export const openF3Editor = (panel: null | 'look' = null): void => {
    setF3Open(true);
    setState({edit: true, panel});
};

/* ---- 碰撞框：顺带打开装配编辑器的「碰撞体」舞台辅助线 ------------------------- */

let boxesRestore: {modes: Record<string, LayerMode>; running: boolean} | null = null;

const hullLayers = (): Any[] => reg.listStageLayers().filter((l: Any) => /hull|collision/i.test(String(l.id)));

const showHullLayers = (): void => {
    const layers = hullLayers();
    if (!layers.length) return;
    boxesRestore = {modes: {}, running: showWhileRunning()};
    for (const l of layers) {
        boxesRestore.modes[l.id] = layerMode(l.id, l.defaultOn ?? 'off');
        setLayerMode(l.id, 'on');
    }
    setShowWhileRunning(true);
};

const restoreHullLayers = (): void => {
    const saved = boxesRestore;
    boxesRestore = null;
    if (!saved) return;
    for (const [id, mode] of Object.entries(saved.modes)) setLayerMode(id, mode);
    setShowWhileRunning(saved.running);
};

/* ---- 暂停与单步：接调试工作台的那套（runtime.debugger） ------------------------ */

const togglePause = (): void => {
    const rt: Any = engine.vm.runtime;
    const dbg = rt.debugger;
    if (dbg?.pausedAt || rt.isPaused?.()) {
        if (dbg?.pausedAt) dbg.resume();
        else rt.setPaused(false);
        flash(t('已继续'));
    } else {
        if (dbg) dbg.pauseAll();
        else rt.setPaused(true);
        flash(t('已暂停'));
    }
};

/** 暂停着时往前走一帧：放开，等这一帧的脚本跑完再按住。没暂停就先暂停。 */
const stepFrame = (): void => {
    const rt: Any = engine.vm.runtime;
    const dbg = rt.debugger;
    if (!dbg?.pausedAt && !rt.isPaused?.()) {
        togglePause();
        return;
    }
    const pauseAgain = (): void => {
        if (dbg) dbg.pauseAll();
        else rt.setPaused(true);
    };
    rt.once('AFTER_EXECUTE', pauseAgain);
    if (dbg?.pausedAt) dbg.resume();
    else rt.setPaused(false);
    flash(t('单步一帧'));
};

/* ---- 复制成文本 ----------------------------------------------------------- */

/** 此刻这一页的全部调试信息写成文本（发反馈、问 AI 助手用）。 */
export const debugText = (): string => {
    const ctx = makeCtx();
    ctx.pointed = pointedTarget();
    const page = currentPage();
    const lines: string[] = [`${t('Gandi 调试信息')} · ${t(page.name) || page.name} · ${new Date().toLocaleString()}`];
    const varLines = (target: Any): string[] => {
        const out: string[] = [];
        for (const id in target.variables) {
            const v = target.variables[id];
            if (v.type !== 'broadcast_msg') out.push(`${v.name} ${Array.isArray(v.value) ? t('{n} 项', {n: v.value.length}) : v.value}`);
        }
        return out;
    };
    for (const side of ['l', 'r'] as const) {
        const rows = page.rows.filter(r => r.side === side && r.as !== 'chart');
        // 节末尾要补的那几行（编辑中角色、指向的那个的私有变量）
        let tail: string[] = [];
        const flush = (): void => {
            lines.push(...tail);
            tail = [];
        };
        rows.forEach((row, i) => {
            if (row.kind === 'line' || row.kind === 'note') {
                const text = evalText(row.text, row.refs, ctx, {fmt: row.fmt, clone: row.clone});
                if (text) lines.push(text);
                return;
            }
            flush();
            if (row.kind === 'gap') {
                lines.push('');
            } else if (row.kind === 'hero') {
                lines.push(evalText(`{fps}  {frame}  ${t('最长')} {frameMax}  ${t('分段')} {breakdown}  ${t('超预算')} {slow}`, undefined, ctx));
            } else if (row.kind === 'title') {
                const next = rows[i + 1];
                // 「关注」没有内容就不写
                if (row.vars && (!next || next.kind !== 'line')) return;
                const title = evalText(row.text, row.refs, ctx);
                if (!title || title === '–') return;
                const sub = row.sub ? evalText(row.sub, row.refs, ctx) : '';
                lines.push('', `[${title}]${sub && sub !== '–' ? ` ${sub}` : ''}`);
                if (row.autoVars && ctx.editing && !ctx.editing.isStage) tail = varLines(ctx.editing);
            } else if (row.kind === 'aim') {
                const p = ctx.pointed;
                if (!p) return;
                lines.push('', `[${t('指向')}] ${targetLabel(p)}`);
                lines.push(evalText(`${t('位置')} {prop:@pointed:xy}  ${t('造型')} {prop:@pointed:costume}  ${t('图层')} {prop:@pointed:layer}  ${t('大小')} {prop:@pointed:size}`, undefined, ctx));
                tail = varLines(p);
            }
        });
        flush();
    }
    return lines.join('\n').replace(/\n{3,}/g, '\n\n');
};

const copyAll = (): void => {
    const text = debugText();
    const done = (): void => flash(t('已复制调试信息'));
    try {
        void navigator.clipboard.writeText(text).then(done, () => {
            fallbackCopy(text);
            done();
        });
    } catch {
        fallbackCopy(text);
        done();
    }
};

const fallbackCopy = (text: string): void => {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
        document.execCommand('copy');
    } catch {
        // 复制不了也没别的办法
    }
    area.remove();
};

/* ---- 键 ------------------------------------------------------------------- */

const pageAt = (index: number): void => {
    const pages = layoutDoc().pages;
    const page = pages[index];
    if (!page) return;
    setPage(page.id);
    flash(t(page.name) || page.name);
};

const runChord = (action: ChordAction): void => {
    // 组合键在叠加层关着时也认，先把它打开（除了暂停 / 单步这两个跟叠加层无关的）
    if (action !== 'pause' && action !== 'step' && !state.open) setF3Open(true);
    switch (action) {
    case 'page1': pageAt(0); break;
    case 'page2': pageAt(1); break;
    case 'page3': pageAt(2); break;
    case 'page4': pageAt(3); break;
    case 'edit': setState({edit: !state.edit, panel: null, selected: null, sel: []}); break;
    case 'boxes':
        setState({boxes: !state.boxes});
        if (state.boxes) showHullLayers();
        else restoreHullLayers();
        flash(state.boxes ? t('碰撞框：开') : t('碰撞框：关'));
        break;
    case 'cloneIds':
        setState({cloneIds: !state.cloneIds});
        flash(state.cloneIds ? t('克隆体编号：开') : t('克隆体编号：关'));
        break;
    case 'grid':
        setState({grid: !state.grid});
        flash(state.grid ? t('坐标网格：开') : t('坐标网格：关'));
        break;
    case 'pause': togglePause(); break;
    case 'step': stepFrame(); break;
    case 'lock': {
        if (state.locked) {
            toggleLock();
            flash(t('已解锁指向'));
        } else if (toggleLock()) {
            flash(t('已锁定指向'));
        } else {
            flash(t('鼠标未指向任何角色'));
        }
        break;
    }
    case 'copy': copyAll(); break;
    case 'keys': toggleKeysList(); break;
    default: break;
    }
};

const handlers = {
    toggle: toggleF3,
    profile: () => {
        if (!state.open) {
            setF3Open(true);
            setState({ring: true});
        } else {
            setState({ring: !state.ring});
        }
    },
    chord: runChord,
    editKey: (e: KeyboardEvent): boolean => {
        if (!state.open || !state.edit) return false;
        const key = e.key.toLowerCase();
        const mod = e.ctrlKey || e.metaKey;
        if ((key === 'delete' || key === 'backspace') && !mod && state.sel.length) {
            removeRows(state.sel);
            setState({sel: [], selected: null});
            return true;
        }
        if (mod && !e.altKey && key === 'z') {
            if (e.shiftKey) redoLayout();
            else undoLayout();
            return true;
        }
        if (mod && !e.altKey && key === 'y') {
            redoLayout();
            return true;
        }
        return false;
    },
    page: pageAt,
    escape: (): boolean => {
        if (!state.open) return false;
        // 页签菜单、删页确认开着时 Esc 只关它们（它们自己听）
        if (document.querySelector('.f3e-menu, .f3e-confirm')) return false;
        if (state.edit && state.sel.length) {
            setState({sel: [], selected: null});
            return true;
        }
        if (state.edit) {
            setState({edit: false, selected: null, sel: []});
            return true;
        }
        return false;
    }
};

/* ---- 加变量 --------------------------------------------------------------- */

/**
 * 把一个变量 / 列表加进「关注」（积木栏右键、拖到舞台上都走这里）。全局的写名字，角色私有的写
 * 「角色名.变量名」；行记在这个作品名下。
 * @param ownerId 变量所在的 target id（舞台或角色本体）
 * @param varId 变量 id
 * @param afterId 加在哪一行后面（拖到两行之间时）
 */
export const watchVariable = (ownerId: string, varId: string, afterId: string | null = null): Row | null => {
    const found = variableRef(ownerId, varId);
    if (!found) return null;
    setF3Open(true);
    // 当前页没有「关注」那一节就加到「关注」页
    const page = currentPage();
    const target = page.rows.some(r => r.vars) || afterId ? page : layoutDoc().pages.find(p => p.rows.some(r => r.vars)) ?? page;
    if (target.id !== page.id) setPage(target.id);
    const {row, added} = watchRef(found.label, found.ref, target.id, afterId);
    if (!added) setState({selected: row.id});
    flash(added ? t('已加到调试信息') : t('已在调试信息中'));
    return row;
};

/** 变量在调试信息里的引用和标签：全局的写名字，角色私有的写「角色名.变量名」。 */
const variableRef = (ownerId: string | null | undefined, varId: string): {ref: string; label: string} | null => {
    const rt: Any = engine.vm.runtime;
    let owner = ownerId ? rt.getTargetById?.(ownerId) ?? targetById(ownerId) : null;
    if (owner && !owner.isOriginal) owner = owner.sprite?.clones?.[0] ?? owner;
    // 积木栏里的变量 id 在舞台和角色之间找
    if (!owner?.variables?.[varId]) {
        owner = [rt.getTargetForStage?.(), ...rt.targets].find((tg: Any) => tg && tg.isOriginal && tg.variables?.[varId]) ?? null;
    }
    const v = owner?.variables?.[varId];
    if (!v) return null;
    const ownerName = owner.isStage ? '' : String(owner.sprite.name);
    return {
        ref: varRef(ownerName, varId),
        label: owner.isStage ? String(v.name) : `${displayName(ownerName, true)}.${v.name}`
    };
};

/** 拖到叠加层上松手的变量：插到落点。 */
export const addVariableAt = (ownerId: string, varId: string, at: {side: 'l' | 'r'; before: string | null}): Row | null => {
    const found = variableRef(ownerId, varId);
    if (!found) return null;
    const page = currentPage();
    const exists = page.rows.find(r => r.refs && Object.values(r.refs).includes(found.ref));
    if (exists) {
        setState({selected: exists.id, sel: [exists.id]});
        flash(t('已在调试信息中'));
        return exists;
    }
    const where = describeDrop(at);
    const [row] = insertRows([{text: `${found.label} {${found.label}}`, refs: {[found.label]: found.ref}, scope: 'project'}],
        {beforeId: at.before, side: at.side});
    flash(t('已加到 {where}', {where}));
    return row ?? null;
};

/**
 * 拖到叠加层上松手的报告积木（任何带返回值的积木）：存成一行表达式，插到落点。积木本身存在这一行上，
 * 不写进作品；默认对拖它的那个角色求值。
 */
export const addExpressionAt = (blocks: Any[], top: string, owner: Any, info: {bool: boolean; label: string},
    at: {side: 'l' | 'r'; before: string | null}): Row | null => {
    const id = newId();
    const effect = mayHaveEffects(blocks);
    const expr: RowExpr = {
        id, top, blocks: JSON.parse(JSON.stringify(blocks)),
        label: (info.label || t('表达式')).replace(/[{}]/g, '').slice(0, 60),
        target: owner?.isStage ? '@stage' : owner?.sprite?.name ?? '@editing',
        bool: info.bool, rate: 4, effect
    };
    const where = describeDrop(at);
    const [row] = insertRows([{text: `${expr.label} {expr:${id}}`, expr, scope: 'project'}], {beforeId: at.before, side: at.side});
    flash(t('已加到 {where}', {where}));
    if (effect && row) {
        // 自制积木、扩展积木求值时可能改东西，说一声，给一个改成「只在暂停时求值」的口子
        toast.info(t('这块积木每次刷新都会执行一次'), {action: {label: t('改为只在暂停时求值'), run: () => {
            updateRow(row.id, {expr: {...expr, pausedOnly: true}});
            invalidateExpr(id);
        }}});
    }
    return row ?? null;
};

/** 往某一页的「关注」里加一行；已经有了就不重复加。 */
const watchRef = (label: string, ref: string, pageId: string, afterId: string | null = null): {row: Row; added: boolean} => {
    const page = layoutDoc().pages.find(p => p.id === pageId) ?? currentPage();
    const exists = page.rows.find(r => r.refs && Object.values(r.refs).includes(ref));
    if (exists) return {row: exists, added: false};
    return {row: addRow({text: `${label} {${label}}`, refs: {[label]: ref}, scope: 'project'}, {afterId, pageId: page.id}), added: true};
};

const SENSOR_REF: Record<string, [string, string]> = {timer: ['timer', tm('计时器')], mouse: ['mouse', tm('鼠标')], answer: ['answer', tm('回答')]};

/**
 * 数据面板「加到调试信息」（datapanel/bus 的 gandi3:debug-overlay-add）：加进「关注」页。叠加层关着也加，
 * 加完提示一句，可以顺手打开。
 */
const addFromDataPanel = (src: DebugOverlaySource): boolean => {
    let found: {ref: string; label: string} | null = null;
    if (src.kind === 'sensor') {
        const s = SENSOR_REF[src.variableId];
        if (s) found = {ref: s[0], label: t(s[1])};
    } else {
        found = variableRef(src.ownerId ?? src.targetId, src.variableId);
    }
    if (!found) return false;
    const page = layoutDoc().pages.find(p => p.id === 'vars') ?? layoutDoc().pages.find(p => p.rows.some(r => r.vars)) ?? currentPage();
    const {added} = watchRef(found.label, found.ref, page.id);
    const open = (): void => {
        setF3Open(true);
        setPage(page.id);
    };
    toast.success(added ? t('已加到调试信息') : t('已在调试信息中'),
        state.open && currentPage().id === page.id ? undefined : {action: {label: t('打开调试信息'), run: open}});
    return true;
};

/* ---- 编辑模式的弹层（React） ------------------------------------------------ */

let uiRoot: Root | null = null;

const mountEditUI = (): void => {
    if (uiRoot) return;
    const host = document.createElement('div');
    host.className = 'f3-ui-host';
    document.body.appendChild(host);
    uiRoot = createRoot(host);
    uiRoot.render(React.createElement(EditUI));
};

/* ---- 装上 ----------------------------------------------------------------- */

let initialised = false;

/** 编辑器启动时装一次（debug/DebugPanel 引入时）。 */
export const initF3 = (): void => {
    if (initialised) return;
    initialised = true;
    const enabled = (): boolean => true;
    installKeys(window, handlers, enabled);
    // 画中画的窗口另装一份：焦点在那扇窗时按键进的是它的文档
    pip.onChanged(on => {
        if (!on) return;
        window.setTimeout(() => {
            const canvas = (engine.vm?.renderer as Any)?.canvas as HTMLCanvasElement | undefined;
            const win = canvas?.ownerDocument?.defaultView;
            if (win && win !== window) {
                const off = installKeys(win, handlers, enabled);
                win.addEventListener('pagehide', off);
            }
        }, 0);
    });
    installF3BlockDrop();
    // 编辑模式那一次里的改动能撤销：进来时开一段，出去时收掉
    let editing = false;
    onState(() => {
        if (state.edit === editing) return;
        editing = state.edit;
        if (editing) beginEditSession();
        else endEditSession();
    });
    // 数据面板的「加到调试信息」
    onAddToDebugOverlay(addFromDataPanel);
    // 积木库是异步加载的，等它出现再给变量积木的右键菜单加一项（不为这个去提前加载它）
    const waitBlockly = window.setInterval(() => {
        const Blockly = (window as Any).Blockly;
        if (Blockly?.ContextMenu && Blockly?.BlockSvg) {
            window.clearInterval(waitBlockly);
            installF3BlockMenu(Blockly);
        }
    }, 1000);
    engine.vm.on('PROJECT_LOADING', flushLayout);
    engine.vm.on('PROJECT_LOADED', () => {
        setState({locked: null});
        reloadProjectPart();
    });
    reloadProjectPart();
};

// 开发期给探针用
if (import.meta.env.DEV) {
    (window as Any).__f3 = {setF3Open, toggleF3, openF3Editor, debugText, watchVariable, state, setState, runChord, handlers};
}
