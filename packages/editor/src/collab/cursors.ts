/**
 * 协作者的指针，和他们正在拖的积木（REQ-PRE-1、REQ-DND-3）。
 *
 * 指针：每个"画面"（collab/surfaces）以自己的文档坐标收发。积木工作区在这里自动登记
 * （文档坐标 = 工作区画布坐标，和缩放、滚动无关）；造型 / 声音 / 装配编辑器各自登记。
 *
 * 拖积木：别人拖着一串积木时，本地那串积木跟着他的指针走 —— 半透明、不发事件、不进 VM，
 * 位置 = 他的指针 - 他按下时抓住的那一点相对顶块的偏移。松手后真正的结果由文档同步落地，
 * 本地的这份"预览"先放回原位（如果结果还没到），避免两份位置打架。
 */
import {forEachWorkspace} from '@/blocks/dragBridge';
import {
    allSurfaces, currentLocalDrag, dragsOn, livePeers, onLivePeers, onLocalDrag, onSurfacesChanged,
    registerSurface, reportDrag, surfaceAt, type LiveDrag, type Surface
} from './surfaces';
import type {Presence} from './presence';
import {noteFocus} from './where';
import {currentFollow, onFollowChanged} from './follow';
import {createCodeBadges} from './codeBadges';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

/* ---- 积木工作区当作画面 ------------------------------------------------- */

const wsToDoc = (ws: Any, clientX: number, clientY: number): {x: number; y: number} | null => {
    const m = ws.getCanvas?.()?.getScreenCTM?.();
    if (!m) {
        return null;
    }
    const inv = m.inverse();
    return {
        x: Math.round((inv.a * clientX + inv.c * clientY + inv.e) * 10) / 10,
        y: Math.round((inv.b * clientX + inv.d * clientY + inv.f) * 10) / 10
    };
};

const wsToClient = (ws: Any, x: number, y: number): {x: number; y: number} | null => {
    const m = ws.getCanvas?.()?.getScreenCTM?.();
    if (!m) {
        return null;
    }
    return {x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f};
};

/** 同一个角色的同一个积木页才算"看着同一处"。页还没装好时只按角色。 */
const blocksKey = (targetId: string, ws?: Any): string =>
    ws?.__collabPage ? `blocks:${targetId}/${ws.__collabPage}` : `blocks:${targetId}`;

/** 登记所有在场的积木工作区；工作区增减时重对一遍。 */
const syncWorkspaceSurfaces = (known: Map<Any, () => void>): void => {
    const seen = new Set<Any>();
    forEachWorkspace((ws, targetId) => {
        if (!targetId || ws.isFlyout) {
            return;
        }
        const host = ws.getInjectionDiv?.() as HTMLElement | undefined;
        if (!host) {
            return;
        }
        seen.add(ws);
        if (known.has(ws)) {
            return;
        }
        ws.__collabTargetId = targetId;
        const s: Surface & {ws: Any} = {
            get key () {
                return blocksKey(targetId, ws);
            },
            host,
            ws,
            toDoc: (cx, cy) => wsToDoc(ws, cx, cy),
            toClient: p => wsToClient(ws, p.x, p.y),
            panTo: (x, y, scale) => {
                // 缩放在积木库允许的范围里跟上，再让 (x, y) 落在画面中心
                const min = ws.options?.zoomOptions?.minScale ?? 0.3;
                const max = ws.options?.zoomOptions?.maxScale ?? 3;
                const want = Math.min(max, Math.max(min, scale));
                if (Math.abs((ws.scale ?? 1) - want) > 0.01) {
                    ws.setScale?.(want);
                }
                // 和 search/jump 的 jumpToXY 同一个算法：scrollbar.set 的参数是相对内容左上角的视口位置
                const m = ws.getMetrics?.();
                if (!m || !ws.scrollbar) {
                    return;
                }
                const s = ws.scale ?? 1;
                ws.scrollbar.set(
                    (x * s) - m.contentLeft - (m.viewWidth / 2),
                    (y * s) - m.contentTop - (m.viewHeight / 2)
                );
            }
        };
        known.set(ws, registerSurface(s));
    });
    for (const [ws, off] of known) {
        if (!seen.has(ws)) {
            off();
            known.delete(ws);
        }
    }
};

/* ---- 别人拖的积木跟着他的指针走 ----------------------------------------- */

interface BlockDragData {
    blockId: string;
    /**
     * 这串积木 VM 里还没有（刚从积木栏拖出来、从别的角色带过来）时，带上它的 XML：
     * 别人那边工作区里也没有它，得照着 XML 临时造一串来跟着指针走。
     */
    xml?: string;
    /** 按下那一刻，指针相对顶块左上角的偏移（工作区单位） */
    grabX: number;
    grabY: number;
    /** 拖到别处去了（积木栏、别的工作区）：这一页上先藏起来 */
    away?: boolean;
    /**
     * 拖进了别的工作区（别的角色 / 别的积木页）：那个工作区的画面 key。那边没有这串积木，
     * 照 overXml 临时造一串跟着指针走（指针位置在 pointer 里，是那个画面的坐标）。
     */
    over?: string;
    overXml?: string;
}

interface Ghost {
    ws: Any;
    blockId: string;
    /** 这串是照着 XML 临时造的（VM 里没有），结束时要拆掉 */
    made?: boolean;
    /** 最后一次看到时是被拖到别处去的（积木栏 / 别的工作区） */
    away?: boolean;
    /** 他已经松手、我还在拖：先显示成放下的样子，等我松手再按 VM 收尾（见 settleGhost） */
    settled?: boolean;
    /** 最后一次跟手时用的：谁在拖、在哪一页、抓取偏移（松手那一下补最后一步用，见 catchUp） */
    peer?: number;
    page?: string;
    grabX?: number;
    grabY?: number;
    /** 拖动开始前这串积木的位置，松手后如果同步结果还没到就先放回这里 */
    homeX: number;
    homeY: number;
    parentId: string | null;
}

const OPACITY = '0.6';

/*
 * 别人手里正拖着的积木（预览）：锁住，谁都不能把积木接上去，也不能从上面接走。
 *
 * 做法是把这串积木所有的连接点从工作区的连接表里摘掉（Blockly 找吸附目标只查那张表，见
 * RenderedConnection.setHidden）：我拖着别的积木靠过去，不会出现落点预览，松手就只是放在旁边。
 * 之前试过"让他接上去，再在他那边预接跟着走"，两边手里的积木、插入标记、VM 的中间状态纠缠在一起，
 * 问题太多，改成干脆不允许。
 *
 * 只对工作区里渲染出来的积木做；放手时（releaseGhost）解开，按 VM 的样子重新登记。
 */
const lockGhost = (block: Any): void => {
    if (block.__collabLocked) {
        return;
    }
    block.__collabLocked = true;
    block.setConnectionsHidden?.(true);
};

const unlockGhost = (block: Any): void => {
    if (!block?.__collabLocked) {
        return;
    }
    block.__collabLocked = false;
    // 折叠的积木 Blockly 自己只露出外面那一圈，setConnectionsHidden(false) 会照这个规矩来
    block.setConnectionsHidden?.(false);
};

/*
 * 把一串积木整个藏起来 / 放出来。
 *
 * 光给积木的根元素写 visibility: hidden 不够：积木库给空着的参数槽（布尔六边形、圆的数字 / 文字槽）
 * 画的那条轮廓，行内样式写死了 visibility: visible（见 gandi-blocks 的 renderInputShape_），子元素显式
 * 写的 visible 会盖过从父元素继承来的 hidden —— 积木本身藏了，一个个空槽的轮廓还浮在原处。
 *
 * 所以藏的时候再挂一个类，样式表里让这个类下面的所有元素一律 hidden（!important 压过行内样式）。
 * 根元素上的 visibility: hidden 照样写：文字层按它判断这串的字要不要画（见 TextLayer）。
 */
const HIDDEN_CLASS = 'collab-hidden';

const isHidden = (root: Any): boolean => root.style.visibility === 'hidden';

const setHidden = (root: Any, hide: boolean): void => {
    root.style.visibility = hide ? 'hidden' : '';
    root.classList?.toggle(HIDDEN_CLASS, hide);
};

const moveSilently = (block: Any, x: number, y: number): void => {
    const B = blockly();
    const cur = block.getRelativeToSurfaceXY?.();
    if (!cur) {
        return;
    }
    const dx = x - cur.x;
    const dy = y - cur.y;
    if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) {
        return;
    }
    B?.Events?.disable?.();
    try {
        block.moveBy(dx, dy);
    } finally {
        B?.Events?.enable?.();
    }
    const layer = block.workspace?.textLayer;
    layer?.invalidate?.();
    layer?.scheduleDraw?.();
};

/** 一次别人的拖动在一个工作区里的预览。键：`clientId/工作区序号` */
const ghosts = new Map<string, Ghost>();
const wsIds = new WeakMap<Any, number>();
let wsSeq = 0;
const wsIdOf = (ws: Any): number => {
    let id = wsIds.get(ws);
    if (id === undefined) {
        id = ++wsSeq;
        wsIds.set(ws, id);
    }
    return id;
};

/**
 * 别人的拖动结束了：把这串积木交还给 VM 里的真实状态。
 *
 * 松手的结果（落在新位置 / 接到别的积木下面）走文档同步进 VM，面板随后按 VM 重建这串积木。
 * 两件事的先后不定：结果可能已经到了（VM 里是新位置），也可能还在路上（VM 里还是旧的）。
 * 所以这里一律按 VM 现在的样子摆 —— 顶层积木就移到 VM 记的坐标；原本接在别人下面、VM 里
 * 也还接着的，重新接回去。之后结果到了，面板的增量刷新会再按最终状态摆一次。
 */
/**
 * 他松手了，但我还在拖（VM 暂时不收他的结果）：这串先显示成放下的样子。
 *
 * 只改样子：去掉半透明、露出来（拖去积木栏 / 别的工作区的不在此列，仍然藏着）。位置就是他松手时它在的
 * 地方（最后一次跟着他指针挪到的）。结构（接没接到别的积木上）等我松手、结果落地后由面板按 VM 重建。
 */
/*
 * 松手那一下补上最后一步。
 *
 * 他最后一下移动和松手常常在同一次在线状态更新里一起到（发送端 33ms 合一次）：这一次里他已经不在拖了，
 * 预览却还停在上一次跟手的位置 —— 放下的样子出现在离落点差一步的地方，再被结果拉过去，看上去就是
 * 松手时漂了一下。同一次更新里他的指针就是松手的位置：先按它挪到位，再放下。
 */
const catchUp = (g: Ghost): void => {
    if (g.peer === undefined || g.grabX === undefined || g.grabY === undefined || g.away) {
        return;
    }
    const peer = livePeers().find(p => p.clientId === g.peer);
    const ptr = peer?.pointer;
    if (!ptr || ptr.key !== g.page) {
        return;
    }
    const block = g.ws.getBlockById?.(g.blockId);
    if (!block || block.getParent?.()) {
        return;
    }
    moveSilently(block, ptr.x - g.grabX, ptr.y - g.grabY);
};

const settleGhost = (g: Ghost): void => {
    catchUp(g);
    g.settled = true;
    const block = g.ws.getBlockById?.(g.blockId);
    const root = block?.getSvgRoot?.();
    if (!root || g.away) {
        return;
    }
    /*
     * 仍然是协作的预览，只是不再半透明：面板按 VM 对账时要跳过它（见 BlocksPanel 的 isCollabPreview）。
     * VM 里这会儿还是他拿起之前的样子，面板要是把它当成普通积木，就会按旧位置重建 —— 刚放下又跳回原处。
     */
    block.__collabSettling = true;
    root.style.opacity = '';
    if (isHidden(root)) {
        setHidden(root, false);
    }
    const layer = g.ws.textLayer;
    layer?.invalidate?.();
    layer?.scheduleDraw?.();
};

const releaseGhost = (g: Ghost): void => {
    /*
     * 普通的一串（不是临时造的、没拖到别处去）：他松手的这一刻，VM 里多半还是他拿起之前的样子（落下的结果
     * 还在路上）。马上按 VM 摆，就会先闪回原处一帧、再跳到落点 —— 看起来就是松手那一下"漂了一下"。
     * 所以先原地显示成放下的样子，等 VM 里有了结果再按它收尾（和我拖动中他先松手是同一条路）。
     */
    if (!g.settled && !g.made && !g.away) {
        settleGhost(g);
    }
    if (g.settled) {
        /*
         * 先前在我拖动期间已经显示成放下的样子：我刚松手，同步引擎这会儿才开始收我的改动、再落他的结果，
         * VM 里还是他拿起之前的样子。按 VM 摆会让它先跳回原处、再跳到落点。等 VM 里有了他的结果
         *（位置或挂在谁下面变了）再收尾；一直没等到（比如他放回了原处）两秒后照常收尾。
         */
        const vm = (window as unknown as {__engine?: Any}).__engine?.vm;
        const tid = g.ws.__collabTargetId as string | undefined;
        const before = tid ? vm?.runtime?.getTargetById?.(tid)?.blocks?.getBlock?.(g.blockId) : null;
        const was = before ? `${before.parent ?? ''}|${Math.round(before.x ?? 0)}|${Math.round(before.y ?? 0)}` : 'none';
        const started = performance.now();
        const wait = (): void => {
            const rec = tid ? vm?.runtime?.getTargetById?.(tid)?.blocks?.getBlock?.(g.blockId) : null;
            const now = rec ? `${rec.parent ?? ''}|${Math.round(rec.x ?? 0)}|${Math.round(rec.y ?? 0)}` : 'none';
            /*
             * 等的这段时间里有人又拿起了这一串（同一个人再拖一次、或者换了个人）：那已经是新的一次拖动，
             * 它的样子归新的预览管，这里不能再去收尾 —— 否则会把新拖动的半透明、锁住一并清掉。
             */
            for (const other of ghosts.values()) {
                if (other !== g && other.ws === g.ws && other.blockId === g.blockId) {
                    return;
                }
            }
            if (now === was && performance.now() - started < 2000) {
                window.setTimeout(wait, 80);
                return;
            }
            releaseGhostNow({...g, settled: false});
            window.setTimeout(() => requestRebuild(g.ws), 400);
        };
        window.setTimeout(wait, 80);
        return;
    }
    releaseGhostNow(g);
    /*
     * 放手后再对一次：这一刻 VM 可能还是旧的（结果还在路上），面板会在结果到达时重建，但如果结果
     * 和预览前一模一样（对方最后放回了原处），就不会有"改动"来触发重建 —— 预览摆出来的形状（摘下
     * 来的一串、挪过的位置）就一直留着。等一会儿按 VM 核对一遍。
     */
    window.setTimeout(() => requestRebuild(g.ws), 400);
};

const releaseGhostNow = (g: Ghost): void => {
    const block = g.ws.getBlockById?.(g.blockId);
    const root = block?.getSvgRoot?.();
    if (!block || !root) {
        return;
    }
    // 不管走哪条路收尾，这串都不再是"刚放下、等结果"的预览了：面板照常按 VM 对账
    block.__collabSettling = false;
    if (g.made) {
        /*
         * 临时造的那串：拆掉。松手的结果（落在工作区里 = 新建了这串）稍后由文档同步进 VM，
         * 面板按 VM 重建真的那一串；拖回积木栏 = 不要了，就什么都不留。
         * 结果如果已经先到了（VM 里有了），面板的增量刷新会跳过工作区里已有的这串 ——
         * 那就把它就地转正：去掉半透明，留着。
         */
        const vm = (window as unknown as {__engine?: Any}).__engine?.vm;
        const targetId = g.ws.__collabTargetId as string | undefined;
        const inVm = targetId ? !!vm?.runtime?.getTargetById?.(targetId)?.blocks?.getBlock?.(g.blockId) : false;
        if (inVm) {
            block.__collabSettling = false;
            unlockGhost(block);
            root.style.opacity = '';
            root.style.pointerEvents = '';
            setHidden(root, false);
            block.__collabGhost = false;
            const rec = vm.runtime.getTargetById(targetId).blocks.getBlock(g.blockId);
            if (rec?.topLevel) {
                moveSilently(block, rec.x ?? 0, rec.y ?? 0);
            }
            return;
        }
        const B = blockly();
        B?.Events?.disable?.();
        try {
            block.dispose(false);
        } finally {
            B?.Events?.enable?.();
        }
        const layer = g.ws.textLayer;
        layer?.invalidate?.();
        layer?.scheduleDraw?.();
        return;
    }
    if (g.away && !block.getParent?.()) {
        /*
         * 松手时是在别处（积木栏 = 删掉、别的工作区 = 搬走）：结果马上会从文档同步过来，这串要么
         * 被拆掉，要么换到别的页上被面板收走。在那之前别让它闪回原处 —— 继续藏着，等结果；
         * 结果一直不来（比如对方最后又把它放回了原页、只是松手时指针在外面），两秒后照常放回。
         */
        const ws = g.ws;
        const id = g.blockId;
        const started = performance.now();
        const wait = (): void => {
            const b = ws.getBlockById?.(id);
            if (!b) {
                return;
            }
            const vm = (window as unknown as {__engine?: Any}).__engine?.vm;
            const tid = ws.__collabTargetId as string | undefined;
            const gone = tid ? !vm?.runtime?.getTargetById?.(tid)?.blocks?.getBlock?.(id) : false;
            if (gone) {
                // VM 里已经没有了，面板的增量刷新会拆掉它；以防万一自己也拆
                const B = blockly();
                B?.Events?.disable?.();
                try {
                    b.dispose(false);
                } finally {
                    B?.Events?.enable?.();
                }
                ws.textLayer?.invalidate?.();
                ws.textLayer?.scheduleDraw?.();
                return;
            }
            if (performance.now() - started < 2000) {
                window.setTimeout(wait, 100);
                return;
            }
            releaseGhostNow({...g, away: false});
        };
        window.setTimeout(wait, 100);
        return;
    }
    block.__collabSettling = false;
    unlockGhost(block);
    root.style.opacity = '';
    root.style.pointerEvents = '';
    if (isHidden(root)) {
        setHidden(root, false);
        const layer = g.ws.textLayer;
        layer?.invalidate?.();
        layer?.scheduleDraw?.();
    }
    if (block.getParent?.()) {
        return;
    }
    const vm = (window as unknown as {__engine?: Any}).__engine?.vm;
    const targetId = g.ws.__collabTargetId as string | undefined;
    const target = targetId ? vm?.runtime?.getTargetById?.(targetId) : null;
    const rec = target?.blocks?.getBlock?.(g.blockId);
    if (rec && rec.topLevel) {
        moveSilently(block, rec.x ?? g.homeX, rec.y ?? g.homeY);
        return;
    }
    if (rec?.parent) {
        /*
         * VM 里它接在某块下面（结果还没到，或者别人最后把它放回了原处）：按 VM 接回去 —— 接在父积木
         * 的哪个口上（next 还是 C 口 / 参数口）从 VM 读，不能只试 next：从 C 口里拖出来预览的一串，
         * 按 next 接回去就挂到了 C 形积木的下面，工作区和 VM 从此对不上。口子已经被占了（远程改动先
         * 到了）就不硬接，交给面板按 VM 重建。
         */
        const parent = g.ws.getBlockById?.(rec.parent);
        const pRec = target?.blocks?.getBlock?.(rec.parent);
        let conn: Any = null;
        if (parent && pRec) {
            if (pRec.next === g.blockId) {
                conn = parent.nextConnection;
            } else {
                const name = Object.keys(pRec.inputs ?? {}).find(k => pRec.inputs[k].block === g.blockId);
                conn = name ? parent.getInput?.(name)?.connection : null;
            }
        }
        const B = blockly();
        /*
         * 父积木在工作区里是这串的子孙（预览时把它挪进了这串下面，或者 VM 和工作区此刻形状不同）：
         * 接上去就是一个环，积木库沿父链找根会死循环、整页卡死。只在父积木不在这串里时才接。
         */
        let inside = false;
        for (let cur = parent; cur; cur = cur.getParent?.()) {
            if (cur === block) {
                inside = true;
                break;
            }
        }
        if (conn && !inside && !conn.targetBlock?.() && block.previousConnection) {
            B?.Events?.disable?.();
            try {
                conn.connect(block.previousConnection);
            } finally {
                B?.Events?.enable?.();
            }
            return;
        }
        // 接不上：请面板按 VM 重建这串（工作区里单独摆着、VM 里接着别人的，面板会把它收回去）
        requestRebuild(g.ws);
        return;
    }
    moveSilently(block, g.homeX, g.homeY);
    // VM 里它不在任何地方（被删了）或者别的形状：请面板再对一次，别让一串"放回原处"的预览留在那儿
    requestRebuild(g.ws);
};

/** 让某个工作区所在的面板按 VM 对一次（发一条空的远程改动，面板会顺带收拾对不上的积木）。 */
const requestRebuild = (ws: Any): void => {
    const vm = (window as unknown as {__engine?: Any}).__engine?.vm;
    const targetId = ws.__collabTargetId as string | undefined;
    if (vm && targetId) {
        vm.runtime.emitTargetBlocksChanged?.(targetId, ['remote', {changed: [], removed: []}]);
    }
};

/**
 * 照着对方发来的 XML 在本地工作区里造一串临时积木（不发事件、不进 VM）。
 *
 * 积木栏拖出来的新积木 VM 里还没有，别人那边工作区里也就没有可以挪的那一串。
 * 这一串只是预览：跟着指针走，结束时拆掉（见 releaseGhost）。造不出来（缺扩展等）就算了。
 */
const buildGhost = (ws: Any, xml: string): Any => {
    const B = blockly();
    if (!B?.Xml) {
        return null;
    }
    B.Events.disable();
    try {
        const dom = B.Xml.textToDom(xml);
        const block = B.Xml.domToBlock(dom, ws);
        block.__collabGhost = true;
        return block;
    } catch (e) {
        console.warn('[collab] ghost block', e);
        return null;
    } finally {
        B.Events.enable();
    }
};

/**
 * 别人拿起的那一块在我手里那串里（不是串头）：把它连同下面的一截从我手里摘下来。
 *
 * 我手里的那串在积木库里是这样拿着的：串头挂在拖动层上跟手，整串的积木都标着 beingDragged_、连接点记在
 * Blockly.draggingConnections_ 里，插入标记管理器记着串尾（lastOnStack_）和一块按串尾造的标记积木。摘下半截要把
 * 这几处都改对，不然松手时积木库按旧的串尾去接，接出来的形状两边都不认。返回是否摘成。
 */
const splitFromMyDrag = (ws: Any, block: Any): boolean => {
    const dragger = ws.currentGesture_?.blockDragger_;
    const top = dragger?.draggingBlock_;
    if (!top || block === top || block.getRootBlock?.() !== top) {
        return false;
    }
    const mgr = dragger.draggedConnectionManager_;
    /*
     * 我手里那串此刻正在预览落点（插入标记接在别的积木里、或者高亮着要替换的那块）：先不摘，等下一帧。
     * 预览里标记积木是真的接进了别的串，这时把我手里的串尾换掉，松手时积木库按旧的状态去拆 / 接，会接出一个环 ——
     * 沿父链找根的循环再也出不来，整页卡死。预览一般只持续几帧，移开就撤了。
     */
    if (mgr && (mgr.markerConnection_ || mgr.highlightingBlock_ || mgr.showingLine_)) {
        return false;
    }
    const B = blockly();
    const xy = block.getRelativeToSurfaceXY?.() ?? {x: 0, y: 0};
    B?.Events?.disable?.();
    try {
        block.unplug?.(false);
        // 摘下来的这截不再"正在被我拖"：标记、连接点表、画布位置都还原
        block.setDragging?.(false);
        B.draggingConnections_ = (B.draggingConnections_ ?? []).filter((c: Any) => c.sourceBlock_?.getRootBlock?.() !== block);
        const canvas = ws.getCanvas?.();
        const root = block.getSvgRoot?.();
        if (canvas && root && root.parentNode !== canvas) {
            B.BlockSvg?.appendToGroup ? B.BlockSvg.appendToGroup(canvas, root) : canvas.appendChild(root);
        }
        // 顶层积木的位置就是它自己的平移（摘下来之前在串里，平移是相对上一块的），换成工作区坐标
        block.translate?.(xy.x, xy.y);
        /*
         * 插入标记管理器记着"串尾"（整串的最后一个 next 口）和按它造的那块标记积木，松手时可能用串尾去接。
         * 串尾那一截现在归他了：改成我手里剩下这串的串尾（没有就不再用串尾接）。不整个换掉管理器 —— 它身上还挂着
         * 这次拖动的其它状态，换掉的那个没人收拾。
         */
        if (mgr) {
            const avail: Any[] = mgr.availableConnections_ ?? [];
            const gone = (c: Any): boolean => c?.sourceBlock_?.getRootBlock?.() === block;
            for (let i = avail.length - 1; i >= 0; i--) {
                if (gone(avail[i])) {
                    avail.splice(i, 1);
                }
            }
            if (gone(mgr.lastOnStack_)) {
                const last = top.lastConnectionInStack?.();
                if (last && last !== top.nextConnection) {
                    mgr.lastOnStack_ = last;
                    avail.push(last);
                } else {
                    mgr.lastOnStack_ = null;
                }
            }
        }
        top.render?.();
    } finally {
        B?.Events?.enable?.();
    }
    const layer = ws.textLayer;
    layer?.invalidate?.();
    layer?.scheduleDraw?.();
    return true;
};
const updateBlockGhosts = (): void => {
    const live = new Set<string>();
    forEachWorkspace((ws, targetId) => {
        if (!targetId || ws.isFlyout) {
            return;
        }
        const key0 = blocksKey(targetId, ws);
        /*
         * 我自己正在这个工作区里拖东西：别人的预览全部让路，这一轮不动这个工作区里的任何积木（不造、
         * 不收、不挪）。拖动期间 Blockly 手上有一块插入标记（灰色的落点预览）接在某串积木里，我们
         * 悄悄摘 / 挪别的积木会把标记接着的那一串换掉，下一次移动或松手时它去断开标记就找不到对面
         * （"reading 'unplug'"），整个手势卡死。等我松手再照常跟随。
         */
        if (ws.currentGesture_?.blockDragger_) {
            /*
             * 他那边已经松手了（不在拖了）：这一串马上显示成放下的样子 —— 不透明、停在他松手的地方。
             * 我还按着，VM 这时不收别人的改动（见同步引擎），放下的结果要等我松手才落地，所以这里只改
             * 样子、不按 VM 摆，更不去接、摘积木（碰不得我手上的插入标记）。连接点先继续锁着，等我
             * 松手再按 VM 的结果一并收尾（见 releaseGhost 的 settled）。
             */
            const stillDragging = new Set(dragsOn<BlockDragData>(key0, 'blocks')
                .map(({peer, data}) => `${peer.clientId}/${wsIdOf(ws)}:${data.blockId}`));
            for (const [k, g] of ghosts) {
                if (!k.endsWith(`/${wsIdOf(ws)}`)) {
                    continue;
                }
                live.add(k);
                if (!g.settled && !stillDragging.has(`${k}:${g.blockId}`)) {
                    settleGhost(g);
                }
            }
            /*
             * 但已经在跟着别人指针走的那几串，照样挪：只是平移一串已经摘下来的积木，不摘、不接、不造、
             * 不拆，碰不到插入标记 —— 它们的连接点是锁住的（lockGhost），标记根本接不到它们身上。
             * 不挪的话，我一开始拖东西，别人手里那串就停在原地，看上去像是被放下了，而他其实还拿着。
             */
            const mine = ws.currentGesture_?.blockDragger_?.draggingBlock_ ?? null;
            const marker = ws.currentGesture_?.blockDragger_?.draggedConnectionManager_?.markerConnection_ ?? null;
            for (const {peer, data} of dragsOn<BlockDragData>(key0, 'blocks')) {
                if (data.away || !peer.pointer || peer.pointer.key !== key0) {
                    continue;
                }
                const key = `${peer.clientId}/${wsIdOf(ws)}`;
                let g = ghosts.get(key);
                let block = ws.getBlockById?.(data.blockId);
                if (!block && data.xml && (!g || g.blockId !== data.blockId)) {
                    /*
                     * 他从积木栏新拖出来的（这边还没有）：照 XML 造一串顶层的临时预览。只是往工作区里加一串
                     * 新积木（连接点马上锁住），不碰任何已有的积木，我手上的插入标记接不到它，可以在我拖动中造。
                     */
                    if (g) {
                        releaseGhost(g);
                        ghosts.delete(key);
                        g = undefined;
                    }
                    block = buildGhost(ws, data.xml);
                    if (block) {
                        g = {ws, blockId: block.id, homeX: 0, homeY: 0, parentId: null, made: true};
                        ghosts.set(key, g);
                        const root = block.getSvgRoot?.();
                        if (root) {
                            root.style.opacity = OPACITY;
                            root.style.pointerEvents = 'none';
                        }
                        lockGhost(block);
                    }
                }
                if (!block || block === mine) {
                    continue;
                }
                if (block.beingDragged_) {
                    /*
                     * 他拿的这一块此刻在我手里那串的下半截（我抓了上面，他抓了中间）：一人一块，下半截归他。
                     * 从我手里那串上摘下来，变成他的预览、跟着他走；我手里只剩上半截。
                     * 手里那串在积木库里是一整串（拖动层上画着、插入标记管理器记着"串尾"），所以摘完要把这几处都
                     * 对上：摘下来的这串回到工作区画布上、不再算"正在被我拖"，插入标记按新的串尾重算。
                     */
                    if (!mine || !g || g.blockId !== data.blockId) {
                        if (splitFromMyDrag(ws, block)) {
                            if (g) {
                                releaseGhost(g);
                                ghosts.delete(key);
                            }
                            const home = block.getRelativeToSurfaceXY?.() ?? {x: 0, y: 0};
                            g = {ws, blockId: data.blockId, homeX: home.x, homeY: home.y, parentId: null, made: false};
                            ghosts.set(key, g);
                            const root = block.getSvgRoot?.();
                            if (root) {
                                root.style.opacity = OPACITY;
                                root.style.pointerEvents = 'none';
                            }
                            lockGhost(block);
                        } else {
                            continue;
                        }
                    }
                }
                if (!g || g.blockId !== data.blockId) {
                    /*
                     * 我开始拖之后，他才拿起的这一串：现在就把它变成"正在被拖"（半透明、锁住、跟着他走）。
                     * 要是它还接在别的积木下面，得先摘下来 —— 摘之前确认我的插入标记没接在那一串上（标记接着的
                     * 那串被换掉，下一次移动时积木库断开标记会找不到对面、手势卡死）；接着就先不摘，下一帧再看。
                     * 临时造的预览（他从积木栏拖出来的）这时不造，等我松手。
                     */
                    const parent = block.getParent?.();
                    if (parent && marker) {
                        const root = parent.getRootBlock?.() ?? parent;
                        const markerRoot = marker.sourceBlock_?.getRootBlock?.();
                        if (markerRoot && markerRoot === root) {
                            live.add(key);
                            continue;
                        }
                    }
                    if (g) {
                        releaseGhost(g);
                        ghosts.delete(key);
                    }
                    const home = block.getRelativeToSurfaceXY?.() ?? {x: 0, y: 0};
                    g = {ws, blockId: data.blockId, homeX: home.x, homeY: home.y, parentId: parent?.id ?? null, made: !!block.__collabGhost};
                    ghosts.set(key, g);
                    if (parent) {
                        const B = blockly();
                        B?.Events?.disable?.();
                        try {
                            block.unplug?.(false);
                        } finally {
                            B?.Events?.enable?.();
                        }
                    }
                    const root = block.getSvgRoot?.();
                    if (root) {
                        root.style.opacity = OPACITY;
                        root.style.pointerEvents = 'none';
                    }
                    lockGhost(block);
                }
                live.add(key);
                if (block.getParent?.()) {
                    continue;
                }
                if (g) {
                    g.peer = peer.clientId;
                    g.page = key0;
                    g.grabX = data.grabX;
                    g.grabY = data.grabY;
                }
                moveSilently(block, peer.pointer.x - data.grabX, peer.pointer.y - data.grabY);
            }
            return;
        }
        for (const {peer, data} of dragsOn<BlockDragData>(key0, 'blocks')) {
            // 拖到别处去的（away）指针不在这一页上，照样要处理：把那串藏起来
            if (!data.away && (!peer.pointer || peer.pointer.key !== key0)) {
                continue;
            }
            const key = `${peer.clientId}/${wsIdOf(ws)}`;
            let g = ghosts.get(key);
            /*
             * 换了一串（或者同一次拖动里积木库给它换了 id —— 从积木栏拖出来的积木进工作区时会
             * 重建一次）：先把上一串的预览收掉，再为这一串造 / 找。先收再造，不然临时造的那串
             * 每换一次 id 就多留一串。
             */
            if (g && g.blockId !== data.blockId) {
                releaseGhost(g);
                ghosts.delete(key);
                g = undefined;
            }
            let block = ws.getBlockById?.(data.blockId);
            let made = false;
            if (!block && data.xml) {
                block = buildGhost(ws, data.xml);
                made = !!block;
            }
            if (!block) {
                continue;
            }
            if (block.beingDragged_) {
                continue;
            }
            live.add(key);
            if (!g) {
                const home = block.getRelativeToSurfaceXY?.() ?? {x: 0, y: 0};
                const parent = block.getParent?.();
                g = {ws, blockId: data.blockId, homeX: home.x, homeY: home.y, parentId: parent?.id ?? null, made: made || !!block.__collabGhost};
                ghosts.set(key, g);
                // 从别的积木下面拖出来的：本地先把它摘下来（不发事件），才能单独跟着走
                if (parent) {
                    const B = blockly();
                    B?.Events?.disable?.();
                    try {
                        block.unplug?.(false);
                    } finally {
                        B?.Events?.enable?.();
                    }
                }
            }
            const root = block.getSvgRoot?.();
            if (root) {
                root.style.opacity = OPACITY;
                // 预览不能被自己点到（点了等于抢别人手里的积木）
                root.style.pointerEvents = 'none';
                lockGhost(block);
                /*
                 * 被拖到别处（积木栏 = 要删、别的工作区 = 要搬走）：这一页上先藏起来，不当成松手放回原处。
                 * 用 visibility 而不是 display：积木库拖动结束时会把 display 改回来（见 TextLayer 的注释），
                 * 文字层也认 visibility:hidden，不会把这串的字单独画出来。
                 */
                const hide = !!data.away;
                if (isHidden(root) !== hide) {
                    setHidden(root, hide);
                    const layer = block.workspace?.textLayer;
                    layer?.invalidate?.();
                    layer?.scheduleDraw?.();
                }
            }
            g.away = !!data.away;
            if (!data.away && peer.pointer) {
                if (g) {
                    g.peer = peer.clientId;
                    g.page = key0;
                    g.grabX = data.grabX;
                    g.grabY = data.grabY;
                }
                moveSilently(block, peer.pointer.x - data.grabX, peer.pointer.y - data.grabY);
            }
        }
    });
    /*
     * 别人把一串积木拖进了另一个工作区（别的角色 / 别的积木页）：那个工作区里没有这串，照发来的样子
     * 临时造一串预览，跟着他的指针走（出发页那边已经藏起来了，见上面的 away）。松手后真正的结果
     * （搬进来的积木）由文档同步到这个工作区，预览拆掉（见 releaseGhost 的 made 分支）。
     */
    for (const peer of livePeers()) {
        const d = peer.drag;
        const data = d?.kind === 'blocks' ? d.data as BlockDragData : null;
        if (!data?.over || !data.overXml || !peer.pointer || peer.pointer.key !== data.over) {
            continue;
        }
        const s = allSurfaces().find(x => x.key === data.over && (x as Any).ws);
        const ws = s ? (s as Any).ws : null;
        if (!ws || ws.isFlyout) {
            continue;
        }
        // 我自己正在这个工作区里拖东西：别碰它（同上面的理由）
        if (ws.currentGesture_?.blockDragger_) {
            const k = `over:${peer.clientId}/${wsIdOf(ws)}`;
            if (ghosts.has(k)) {
                live.add(k);
            }
            continue;
        }
        const key = `over:${peer.clientId}/${wsIdOf(ws)}`;
        let g = ghosts.get(key);
        if (g && g.blockId !== data.blockId) {
            releaseGhost(g);
            ghosts.delete(key);
            g = undefined;
        }
        let block = ws.getBlockById?.(data.blockId);
        if (!block) {
            block = buildGhost(ws, data.overXml);
        }
        if (!block) {
            continue;
        }
        live.add(key);
        if (!g) {
            const home = block.getRelativeToSurfaceXY?.() ?? {x: 0, y: 0};
            g = {ws, blockId: data.blockId, homeX: home.x, homeY: home.y, parentId: null, made: !!block.__collabGhost};
            ghosts.set(key, g);
        }
        const root = block.getSvgRoot?.();
        if (root) {
            root.style.opacity = OPACITY;
            root.style.pointerEvents = 'none';
            lockGhost(block);
            if (isHidden(root)) {
                setHidden(root, false);
            }
        }
        /*
         * 抓取偏移是按出发页的单位记的；两个工作区缩放不同时按比例换过来，积木才正好在指针下面同一处。
         */
        const from = allSurfaces().find(x => x.key === d!.key && (x as Any).ws);
        const k = from ? ((from as Any).ws.scale ?? 1) / (ws.scale ?? 1) : 1;
        moveSilently(block, peer.pointer.x - data.grabX * k, peer.pointer.y - data.grabY * k);
    }
    for (const [key, g] of ghosts) {
        if (!live.has(key)) {
            releaseGhost(g);
            ghosts.delete(key);
        }
    }
};

/* ---- 指针层 ------------------------------------------------------------- */

const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, ch => `&#${ch.charCodeAt(0)};`);

const cursorHtml = (x: number, y: number, name: string, colour: string, typing?: string | null): string =>
    // 盒子是一个点，箭头的尖端就在这个点上（路径从 svg 原点起笔）
    `<div class="collab-cursor" style="transform:translate(${x}px,${y}px)">` +
    `<svg class="collab-cursor-arrow" width="14" height="18" viewBox="0 0 14 18"><path d="M0 0L12 8L6 9L3 15Z" fill="${colour}" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/></svg>` +
    // 他正在 Ctrl+M 里打字：名字标签换成气泡，里面是他正打着的字（纯文本，转义过）
    (typing != null
        ? `<span class="collab-cursor-label collab-cursor-typing" style="background:${colour}"><b>${escapeHtml(name)}</b>${escapeHtml(typing) || '<i class="collab-cursor-dots"><i></i><i></i><i></i></i>'}</span></div>`
        : `<span class="collab-cursor-label" style="background:${colour}">${escapeHtml(name)}</span></div>`);

/*
 * 松手接积木之前核对一次：接上去会不会成环。
 *
 * 协作时，我拖着的那串松手的那一刻，工作区可能刚被别人的改动（或者他那边正拖着的预览）改过：落点那块积木此刻
 * 可能已经挂到了我手里这串下面（最常见的是两人同时拖同一串的上下两截、又同时放下）。积木库照旧接上去，就是一个
 * 环 —— 之后任何"沿父链找根"的循环都出不来，整页卡死，只能刷新。
 *
 * 接之前看一眼：落点积木沿父链往上走能走到我手里这串的串头、或者落点本身是别人手里锁着的预览，就不接，
 * 当成放在空白处（结果照样同步给别人，只是没接上）。只在协作时装。
 */
let guardedApply: ((...a: Any[]) => Any) | null = null;
const installConnectGuard = (): (() => void) => {
    const B = blockly();
    const proto = B?.InsertionMarkerManager?.prototype;
    if (!proto || guardedApply) {
        return () => undefined;
    }
    const orig = proto.applyConnections as (...a: Any[]) => Any;
    guardedApply = orig;
    proto.applyConnections = function (this: Any, ...args: Any[]): Any {
        const closest = this.closestConnection_;
        const top = this.topBlock_;
        const target = closest?.sourceBlock_;
        if (closest && top && target) {
            let loops = false;
            const seen = new Set<Any>();
            for (let cur = target; cur; cur = cur.getParent?.()) {
                if (cur === top || seen.has(cur)) {
                    loops = true;
                    break;
                }
                seen.add(cur);
            }
            const locked = !!target.__collabLocked || !!target.getRootBlock?.()?.__collabLocked;
            if (loops || locked) {
                B.Events.disable();
                try {
                    this.hidePreview_?.();
                } catch {
                    // 预览拆不干净也照样不接
                } finally {
                    B.Events.enable();
                }
                this.closestConnection_ = null;
                this.localConnection_ = null;
                top.render?.();
                return undefined;
            }
        }
        return orig.apply(this, args);
    };
    return () => {
        if (guardedApply) {
            proto.applyConnections = guardedApply;
            guardedApply = null;
        }
    };
};

export const installCursors = (presence: Presence, opts: {
    /** 这块积木协作文档里有没有（别人那边有没有） */
    inDoc: (targetId: string, blockId: string) => boolean;
}): (() => void) => {
    const known = new Map<Any, () => void>();
    const codeBadges = createCodeBadges();
    syncWorkspaceSurfaces(known);
    const unguard = installConnectGuard();
    // 工作区随面板开合增减：低频地对一遍就够（dragBridge 没有登记事件）
    const wsTimer = window.setInterval(() => { syncWorkspaceSurfaces(known); schedule(); }, 1000);

    /* 发：指针在哪个画面上 + 本地正在拖什么 */
    let lastClient: {x: number; y: number} | null = null;
    let movedWhileFollowing = false;
    let dragWatch = 0;
    /*
     * 我正在拖的积木。
     *
     * 拖动属于它**出发的那一页**（起手时指针下的工作区）：拖到积木栏上（要删）、拖进别的角色的
     * 工作区（要搬过去）时，指针已经不在那一页上了，但那一页上看着的人应该知道"这串还在别人手里，
     * 只是到别处去了"——所以这时仍以出发那一页发，带上 away，对方把那串藏起来，而不是当成松手
     * 放回原处。松手后真正的结果（删掉 / 搬走）由文档同步落地。
     */
    let origin: {key: string; ws: Any} | null = null;
    const blockDrag = (s: Surface | null, p: {x: number; y: number} | null): LiveDrag | null => {
        let dragging: Any = null;
        let host: Any = null;
        forEachWorkspace(w => {
            const d = w?.currentGesture_?.blockDragger_?.draggingBlock_;
            if (d && !dragging) {
                dragging = d;
                host = w;
            }
        });
        if (!dragging) {
            origin = null;
            return null;
        }
        const here = s && (s as Any).ws ? s : null;
        if (!origin) {
            // 起手：从积木栏拖出来的，出发页就是指针下那一页；否则是手势所在的工作区那一页
            const start = here ?? allSurfaces().find(x => (x as Any).ws === host) ?? null;
            if (!start) {
                return null;
            }
            origin = {key: start.key, ws: (start as Any).ws};
        }
        const ws = origin.ws;
        const away = !here || here.key !== origin.key;
        const grab = ws.__collabGrab;
        if (!grab || grab.id !== dragging.id) {
            /*
             * 第一次看到这次拖动：记下抓住的那一点相对顶块的偏移（出发页的单位）。
             * 顶块可能还在积木栏的工作区里（坐标系不同），所以先按它自己的工作区换到屏幕，
             * 再换回出发页。
             */
            const own = dragging.workspace ?? ws;
            const xy = dragging.getRelativeToSurfaceXY?.() ?? {x: 0, y: 0};
            const c = wsToClient(own, xy.x, xy.y);
            const o = c ? wsToDoc(ws, c.x, c.y) : xy;
            const at = !away && p ? p : (lastClient ? wsToDoc(ws, lastClient.x, lastClient.y) : null);
            ws.__collabGrab = {id: dragging.id, x: (at?.x ?? 0) - (o?.x ?? 0), y: (at?.y ?? 0) - (o?.y ?? 0)};
        }
        /*
         * 抓取偏移每一帧按"指针此刻在哪 − 手里那串此刻在哪"重算。只在起手那一下算一次的话：积木库在拖过
         * 起拖阈值那一刻才把积木摘下来开始跟手，第一次看到拖动时指针和积木已经错开了一点，别人那边就按这个
         * 带偏的差值摆 —— 开始拖那一下往旁边跳一截、整个拖动都偏着，松手时才被真实结果拉回来（"漂移"）。
         * 重算要用同一个坐标系：积木在自己的工作区里（从积木栏拖出来时还不在出发页上），换成出发页的单位。
         */
        if (!away && p) {
            const own = dragging.workspace ?? ws;
            const xy = dragging.getRelativeToSurfaceXY?.();
            const c = xy ? wsToClient(own, xy.x, xy.y) : null;
            const o = c ? wsToDoc(ws, c.x, c.y) : null;
            if (o) {
                ws.__collabGrab.x = p.x - o.x;
                ws.__collabGrab.y = p.y - o.y;
            }
        }
        const data: BlockDragData = {blockId: dragging.id, grabX: ws.__collabGrab.x, grabY: ws.__collabGrab.y};
        if (away) {
            data.away = true;
            /*
             * 离开出发页、到了另一个工作区（不是积木栏）：告诉别人现在在哪个工作区上，并带上这串的样子
             * —— 那个工作区里没有它，别人那边要照着造一串预览。一次拖动只序列化一次。
             */
            if (here && here.key !== origin.key) {
                data.over = here.key;
                if (ws.__collabGrab.overXml === undefined) {
                    try {
                        const B = blockly();
                        ws.__collabGrab.overXml = B.Xml.domToText(B.Xml.blockToDom(dragging, false));
                    } catch {
                        ws.__collabGrab.overXml = null;
                    }
                }
                if (ws.__collabGrab.overXml) {
                    data.overXml = ws.__collabGrab.overXml;
                }
            }
        }
        /*
         * 协作文档里还没有这串（刚从积木栏拖出来）：带上 XML，同一次拖动只取一次。
         * 不能问 VM：积木库一建出来就告诉了 VM，可同步要等松手才收集，别人那边还没有。
         */
        if (!opts.inDoc(ws.__collabTargetId, dragging.id)) {
            if (ws.__collabGrab.xml === undefined) {
                try {
                    const B = blockly();
                    // 要带 id（第二个参数是 opt_noId）：别人那边按 id 找这串，也按 id 在松手后换成真的
                    ws.__collabGrab.xml = B.Xml.domToText(B.Xml.blockToDom(dragging, false));
                } catch {
                    ws.__collabGrab.xml = null;
                }
            }
            if (ws.__collabGrab.xml) {
                data.xml = ws.__collabGrab.xml;
            }
        }
        return {key: origin.key, kind: 'blocks', data};
    };
    const send = (): void => {
        const at = lastClient;
        const s = at ? surfaceAt(at.x, at.y) : null;
        const p = s && at ? s.toDoc(at.x, at.y) : null;
        const pointer = s && p ? {key: s.key, x: p.x, y: p.y} : null;
        /*
         * 整窗位置（相对编辑器主体 .app-body 的比例）：跟随我的人在任何地方都看得见我的指针，
         * 包括不在任何画面上的时候（角色列表、积木栏、属性栏……）。他的布局就是我的布局，
         * 同一比例落在同一个面板的同一处。
         */
        // 和布局按同一个框算比例（停靠区），两者才对得上
        const body = (document.querySelector('.dock-root') ?? document.querySelector('.app-body'))?.getBoundingClientRect();
        const screen = at && body && body.width && body.height
            ? {x: Math.round((at.x - body.left) / body.width * 10000) / 10000, y: Math.round((at.y - body.top) / body.height * 10000) / 10000}
            : null;
        // 积木的拖动由这里自己看（Blockly 的手势），其它编辑器通过 reportDrag 报上来
        let drag = currentLocalDrag();
        if (!drag) {
            drag = blockDrag(s, p);
        }        /*
         * 跟随别人时，开始跟随那一刻鼠标停在哪就不发了：画面是被他带着走的，鼠标不动的话那个位置
         * 只是跟随前随手停的一个点，他那边会看到一个钉死不动的"影子"。跟随者一动鼠标（他也能编辑）
         * 就照常发，被跟随的人看得见他在指哪、在改哪。
         */
        if (currentFollow() && !movedWhileFollowing) {
            presence.set({pointer: null, drag: null, screen: null});
            return;
        }
        presence.set({pointer, drag, screen});
        /*
         * 拖动中每帧再看一次，直到拖动结束：松手之后积木库要过一会儿才收掉手势（从积木栏拖出来的
         * 那种还要先把积木搬进工作区、换一次 id），只在松手那一下看一次会错过，别人那边就留着一串
         * 半透明的预览不走。
         */
        if (drag && !dragWatch) {
            dragWatch = requestAnimationFrame(() => {
                dragWatch = 0;
                send();
            });
        }
    };
    /*
     * 一帧只算一次：换算要读布局（getScreenCTM、getBoundingClientRect），每个 pointermove 都算的话，
     * 拖动工作区时每一步都逼浏览器同步重排，一帧里来五六次就卡。
     */
    let moveFrame = 0;
    const onMove = (e: PointerEvent): void => {
        // 跟随中真的动了鼠标（不是画面在底下挪）：从现在起照常发指针
        if (currentFollow() && lastClient && (lastClient.x !== e.clientX || lastClient.y !== e.clientY)) {
            movedWhileFollowing = true;
        }
        lastClient = {x: e.clientX, y: e.clientY};
        if (moveFrame) {
            return;
        }
        moveFrame = requestAnimationFrame(() => {
            moveFrame = 0;
            if (lastClient) {
                noteFocus(lastClient.x, lastClient.y);
            }
            send();
        });
    };
    const onUp = (): void => {
        // 松手那一下拖动结束了：马上发，别等下一次移动
        window.setTimeout(send, 0);
    };
    const onLeave = (): void => {
        lastClient = null;
        presence.set({pointer: null, drag: null, screen: null});
    };
    window.addEventListener('pointermove', onMove, {passive: true});
    window.addEventListener('pointerup', onUp, {passive: true});
    document.addEventListener('pointerleave', onLeave);
    const offLocal = onLocalDrag(send);

    /* 画 */
    const layers = new Map<HTMLElement, HTMLDivElement>();
    const layerOf = (host: HTMLElement): HTMLDivElement => {
        let layer = layers.get(host);
        if (!layer || !layer.isConnected) {
            layer = document.createElement('div');
            layer.className = 'collab-cursor-layer';
            if (getComputedStyle(host).position === 'static') {
                host.style.position = 'relative';
            }
            host.appendChild(layer);
            layers.set(host, layer);
        }
        return layer;
    };
    let frame = 0;
    const draw = (): void => {
        frame = 0;
        const peers = livePeers();
        const codePeers = presence.getPeers();
        forEachWorkspace((ws, target) => {
            if (target && !ws.isFlyout) codeBadges.paint(ws, target, codePeers);
        });
        const used = new Set<HTMLElement>();
        for (const s of allSurfaces()) {
            if (!s.host.isConnected) {
                continue;
            }
            const rendered: {id: string; x: number; y: number; html: string}[] = [];
            const followed = currentFollow()?.clientId;
            for (const p of peers) {
                // 跟随中他的指针由整窗那一层画（FollowOverlay），这里不再画一份
                if (p.pointer?.key !== s.key || p.clientId === followed) {
                    continue;
                }
                const c = s.toClient(p.pointer);
                if (!c) {
                    continue;
                }
                const box = s.host.getBoundingClientRect();
                rendered.push({id: String(p.clientId), x: c.x - box.left, y: c.y - box.top,
                    html: cursorHtml(0, 0, p.name, p.colour, p.typing)});
            }
            if (rendered.length || layers.has(s.host)) {
                const layer = layerOf(s.host);
                const keep = new Set(rendered.map(p => p.id));
                for (const child of [...layer.children] as HTMLElement[]) {
                    if (!keep.has(child.dataset.peer ?? '')) child.remove();
                }
                for (const p of rendered) {
                    let node = [...layer.children].find(el => (el as HTMLElement).dataset.peer === p.id) as HTMLElement | undefined;
                    if (!node || node.dataset.content !== p.html) {
                        const template = document.createElement('template');
                        template.innerHTML = p.html;
                        const next = template.content.firstElementChild as HTMLElement;
                        next.dataset.peer = p.id;
                        next.dataset.content = p.html;
                        if (node) node.replaceWith(next); else layer.appendChild(next);
                        node = next;
                    }
                    node.style.transform = `translate(${p.x}px,${p.y}px)`;
                }
                used.add(s.host);
            }
        }
        for (const [host, layer] of layers) {
            if (!used.has(host)) {
                layer.remove();
                layers.delete(host);
            }
        }
        updateBlockGhosts();
    };
    const schedule = (): void => {
        if (!frame) {
            frame = requestAnimationFrame(draw);
        }
    };
    const offPeers = onLivePeers(schedule);
    const offCodePresence = presence.onChange(schedule);
    const offSurfaces = onSurfacesChanged(schedule);
    const offFollow = onFollowChanged(() => {
        // 开始 / 停止跟随：先不算"动过"，等下一次真的移动
        movedWhileFollowing = false;
        schedule();
        send();
    });
    // 自己滚动 / 缩放时别人的指针也要跟着挪
    window.addEventListener('wheel', schedule, {passive: true});
    window.addEventListener('pointerup', schedule, {passive: true});

    return () => {
        window.clearInterval(wsTimer);
        unguard();
        cancelAnimationFrame(moveFrame);
        cancelAnimationFrame(dragWatch);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointerleave', onLeave);
        window.removeEventListener('wheel', schedule);
        window.removeEventListener('pointerup', schedule);
        offLocal();
        offPeers();
        offCodePresence();
        offSurfaces();
        offFollow();
        cancelAnimationFrame(frame);
        for (const g of ghosts.values()) {
            releaseGhost(g);
        }
        ghosts.clear();
        layers.forEach(l => l.remove());
        layers.clear();
        codeBadges.clear();
        known.forEach(off => off());
        known.clear();
        reportDrag(null);
    };
};
