import type {DockApi} from '@/dock/DockContext';
import {insetOf, visibleView} from '@/blocks/visibleArea';
import {revealBlock, uncover} from '@/blocks/reveal';
import {engine, targetById} from '@/vm/engine';
import {setCurrentFile} from '@/files/currentFile';
import {setCurrentAsset} from '@/files/currentAsset';
import {noteOpened} from '@/files/QuickOpen';
import {panelId} from '@/panels/registry';
import {panelsIn} from '@/dock/model';
import type {Hit} from './index';
import {findTargetBlockWorkspace} from './workspaceMatch';
import {codePageOfBlock, hasVisibleCodeNavigation, requestCodeNavigation} from '@/codemode/navigation';
import {resolveBlockPage} from './blockPage';

/**
 * 从搜索结果跳到那个东西跟前。
 *
 * 积木是最要紧的一种：目标角色的工作区可能已经开着（gandi3 允许同时开好几个），
 * 开着就直接滚过去；没开就切过去等它画出来，再滚、再让它发一下光。等的是「工作区
 * 里出现了这块」这件事本身，不是猜一个毫秒数 —— 大作品切角色要几百毫秒到一两秒。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blockly = (): Any => (window as Any).Blockly;

/** 页面上所有正经的工作区（不含积木栏的 flyout、缩略图那个）。 */
const workspaces = (): Any[] => {
    const db = blockly()?.Workspace?.WorkspaceDB_ ?? {};
    const out: Any[] = [];
    for (const key of Object.keys(db)) {
        const ws = db[key];
        if (!ws?.isFlyout && ws.rendered && ws.getInjectionDiv?.()?.closest?.('.blocks-host')) {
            out.push(ws);
        }
    }
    return out;
};

const workspaceWith = (targetId: string, blockId: string, fileId: string): Any =>
    findTargetBlockWorkspace(workspaces(), targetId, blockId, fileId);

const workspaceOfTarget = (targetId: string): Any =>
    workspaces().find(ws => ws.getInjectionDiv?.()?.closest?.('.blocks-host')?.dataset?.targetId === targetId) ?? null;

const sleep = (ms: number): Promise<void> => new Promise(r => window.setTimeout(r, ms));

/** 每 60ms 看一眼，最多等 `ms`。 */
const waitFor = async <T>(probe: () => T | null, ms: number,
    valid: () => boolean = () => true): Promise<T | null> => {
    const until = Date.now() + ms;
    for (;;) {
        if (!valid()) return null;
        const got = probe();
        if (got) {
            return got;
        }
        if (Date.now() > until) {
            return null;
        }
        await sleep(60);
    }
};

/**
 * 把装着这个工作区的面板叫到前面来。
 *
 * 用工作区所在 dock-body 的真实面板 ID，包含固定的脚本页；不能只激活同角色的其他页。
 * 旧宿主没有面板 ID 时仍保留跟随工作区的兼容入口。
 */
const reveal = (ws: Any, targetId: string, dock: DockApi): void => {
    const host: HTMLElement | null = ws.getInjectionDiv?.()?.closest?.('.blocks-host') ?? null;
    const actualPanel = host?.closest<HTMLElement>('.dock-body[data-panel-id]')?.dataset.panelId;
    if (actualPanel) {
        dock.activate(actualPanel);
    } else if (host && host.offsetParent === null) {
        dock.activate('blocks');
        dock.activate(panelId('blocks', targetId));
    }
    host?.closest?.('.dock-cell, .dock-float')?.scrollIntoView?.({block: 'nearest'});
};

/** 高亮停多久；样式在 search.css 的 .gs-spot 那几条。 */
const SPOT_MS = 2600;

/**
 * 滚到眼前，选中它，再让它明显一下。
 *
 * 积木库自己的 glowBlock 是给「正在运行」用的一圈淡光，在一堆积木里根本看不出是哪块。
 * 这里三样叠着来：这一块的描边变黄（motion 关了也在）、三下光晕、外面两圈往外扩散
 * 的环（画在积木画布上，跟着缩放和滚动），2.6 秒后自己收掉。
 */
export const spotlight = (ws: Any, blockId: string): void => {
    const block = ws.getBlockById?.(blockId);
    if (!block) {
        return;
    }
    const root: SVGGElement | null = block.getSvgRoot?.() ?? null;
    if (root) {
        root.classList.remove('gs-spot');
        // 重新触发动画：连着跳两次同一块也要再闪一遍。
        void root.getBoundingClientRect();
        root.classList.add('gs-spot');
        window.setTimeout(() => root.classList.remove('gs-spot'), SPOT_MS);
    }
    try {
        const canvas: SVGGElement | null = ws.getCanvas?.() ?? null;
        const xy = block.getRelativeToSurfaceXY?.();
        const w = Number(block.width) || 0;
        const h = Number(block.height) || 0;
        if (canvas && xy && w && h) {
            const ring = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            ring.setAttribute('class', 'gs-spot-ring');
            ring.setAttribute('x', String(xy.x - 6));
            ring.setAttribute('y', String(xy.y - 6));
            ring.setAttribute('width', String(w + 12));
            ring.setAttribute('height', String(h + 12));
            ring.setAttribute('rx', '8');
            canvas.appendChild(ring);
            window.setTimeout(() => ring.remove(), SPOT_MS);
        }
    } catch {
        // 画不了环就只有描边和光晕。
    }
    // 落在看得见的那一块的正中，长串从头对齐；见 blocks/reveal。
    revealBlock(ws, block);
    uncover(ws, block);
    try {
        block.select?.();
    } catch {
        // 不能选中的块（比如正在拖的）无所谓。
    }
    if (typeof ws.glowBlock === 'function') {
        try {
            ws.glowBlock(blockId, true);
            window.setTimeout(() => {
                try {
                    ws.glowBlock(blockId, false);
                } catch {
                    // 已经没了。
                }
            }, 1500);
        } catch {
            // 发不了光就不发。
        }
    }
};

/** 跳到某个角色的某块积木。 */
export const jumpToBlock = async (
    targetId: string, blockId: string, _fileId: string | undefined, dock: DockApi,
    valid: () => boolean = () => true
): Promise<boolean> => {
    if (!valid()) return false;
    // Search hits can be stale, and nested block IDs do not themselves own a page assignment.
    const fileId = resolveBlockPage(targetId, blockId);
    if (!fileId) return false;
    const stillValid = (): boolean => valid() && resolveBlockPage(targetId, blockId) === fileId;
    const pageId = codePageOfBlock(targetId, blockId) ?? fileId;
    const navigateCode = (): boolean | null => {
        const result = requestCodeNavigation({targetId, blockId, pageId});
        // fallback 已聚焦目标代码窗并明确提示原因；算「已处理」，避免 SearchPalette 再误报工作区打不开。
        return result.kind === 'unavailable' ? null : true;
    };
    const code = navigateCode();
    if (code !== null) return code;
    const waitWorkspace = (): Promise<Any> => waitFor(() => hasVisibleCodeNavigation(targetId, pageId) ?
        {codeView: true} : workspaceWith(targetId, blockId, fileId), 2500, stillValid);
    let ws = workspaceWith(targetId, blockId, fileId);
    if (!ws) {
        setCurrentFile(targetId, fileId);
        noteOpened(targetId, fileId);
        engine.setEditingTarget(targetId);
        if (!stillValid()) return false;
        // 跟随选中角色的那个工作区开着就用它：setEditingTarget 已经让它换成了这个角色，
        // 不要另开一个钉住的窗口（每跳一次多一个工作区）。没有它、也没有这个角色已钉住的
        // 窗口时才新开。钉住的窗口不会被改指向别处。
        const open = panelsIn(dock.layout);
        const pinned = panelId('blocks', targetId, fileId);
        const following = panelId('blocks');
        if (open.includes(pinned) || !open.includes(following)) {
            // Open the actual page before waiting: an inactive/lazy panel has no workspace yet.
            dock.open(pinned);
        } else {
            dock.activate(following);
        }
        ws = await waitWorkspace();
    }
    if (!ws || !stillValid()) return false;
    const loadedCode = navigateCode();
    if (loadedCode !== null) return loadedCode;
    if (ws.codeView) return false;
    reveal(ws, targetId, dock);
    // 面板刚露出来那一帧尺寸还没量好，等一拍再滚。
    await sleep(30);
    if (!stillValid()) return false;
    const revealedCode = navigateCode();
    if (revealedCode !== null) return revealedCode;
    // 重新检查角色、实际脚本页以及积木，不能命中同角色的另一页。
    ws = workspaceWith(targetId, blockId, fileId);
    // 代码/文件预览盖着的积木工作区尺寸仍非零；找不到可见 editor 时也不能伪称已定位。
    if (ws?.getInjectionDiv?.()?.closest?.('.ws-blocks.is-covered')) return false;
    if (!ws) return false;
    spotlight(ws, blockId);
    return true;
};

/** 跳到某个角色的工作区里的一个位置（工作区坐标）。 */
const jumpToXY = async (targetId: string, x: number, y: number, dock: DockApi): Promise<boolean> => {
    let ws = workspaceOfTarget(targetId);
    if (!ws) {
        engine.setEditingTarget(targetId);
        ws = await waitFor(() => workspaceOfTarget(targetId), 2500);
    }
    if (!ws) {
        return false;
    }
    reveal(ws, targetId, dock);
    await sleep(30);
    const m = ws.getMetrics?.();
    const view = visibleView(ws);
    if (m && view && ws.scrollbar) {
        const scale = ws.scale ?? 1;
        // 三分之一处，按**看得见的**那一块算 —— 用整块面板的宽度，注释会被内置
        // 积木栏盖掉一半。见 blocks/visibleArea。
        const inset = insetOf(ws);
        ws.scrollbar.set(
            (x * scale) - m.contentLeft - inset.left - (view.width / 3),
            (y * scale) - m.contentTop - inset.top - (view.height / 3)
        );
    }
    return true;
};

/** 用到这个变量 / 列表 / 广播的第一块积木在哪。 */
const firstUse = (variableId: string, preferTarget: string): {targetId: string; blockId: string} | null => {
    const runtime = (engine.vm as Any)?.runtime;
    const targets: Any[] = runtime?.scenes?.allOriginalTargets?.() ?? runtime?.targets ?? [];
    const ordered = [...targets].sort((a, b) => (a.id === preferTarget ? -1 : 0) - (b.id === preferTarget ? -1 : 0));
    for (const target of ordered) {
        const blocks: Record<string, Any> = target?.blocks?._blocks ?? {};
        for (const id of Object.keys(blocks)) {
            const fields = blocks[id]?.fields ?? {};
            for (const name of Object.keys(fields)) {
                if (fields[name]?.id === variableId) {
                    const block = blocks[id];
                    // 命中的是影子块（下拉菜单）的话，跳它外面那块。
                    const owner = block.shadow && block.parent ? block.parent : id;
                    return {targetId: target.id, blockId: owner};
                }
            }
        }
    }
    return null;
};

/** 按结果的种类各走各的路；返回有没有跳成。 */
export const jumpTo = async (hit: Hit, dock: DockApi): Promise<boolean> => {
    switch (hit.kind) {
    case 'block':
        return hit.blockId ? jumpToBlock(hit.targetId, hit.blockId, hit.fileId, dock) : false;
    case 'sprite':
        engine.setEditingTarget(hit.targetId);
        dock.activate('blocks');
        return true;
    case 'page':
        if (hit.fileId) {
            setCurrentFile(hit.targetId, hit.fileId);
            noteOpened(hit.targetId, hit.fileId);
        }
        engine.setEditingTarget(hit.targetId);
        dock.open('blocks');
        return true;
    case 'costume':
        engine.setEditingTarget(hit.targetId);
        if (hit.assetIndex !== undefined) {
            setCurrentAsset(hit.targetId, 'costume', hit.assetIndex);
        }
        dock.open('costumes');
        dock.activate('costumes');
        return true;
    case 'sound':
        engine.setEditingTarget(hit.targetId);
        if (hit.assetIndex !== undefined) {
            setCurrentAsset(hit.targetId, 'sound', hit.assetIndex);
        }
        dock.open('sounds');
        dock.activate('sounds');
        return true;
    case 'variable':
    case 'list':
    case 'broadcast': {
        const use = hit.variableId ? firstUse(hit.variableId, hit.targetId) : null;
        if (use) {
            return jumpToBlock(use.targetId, use.blockId, undefined, dock);
        }
        engine.setEditingTarget(hit.targetId);
        return true;
    }
    case 'comment': {
        if (hit.blockId) {
            return jumpToBlock(hit.targetId, hit.blockId, undefined, dock);
        }
        const target = targetById(hit.targetId);
        const c = hit.commentId ? target?.comments?.[hit.commentId] : null;
        if (!c) {
            return false;
        }
        return jumpToXY(hit.targetId, Number(c.x) || 0, Number(c.y) || 0, dock);
    }
    default:
        return false;
    }
};
