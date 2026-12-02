import {targetById} from '@/vm/engine';
import {allOriginalTargets} from '@/blocks/crossTargetEdit';
import {childMutation, procedureName, readIds, renameInputs} from '@/library/snippetProcedures';
import {draggingBlocks} from '@/blocks/dragState';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';

/**
 * 调用块被粘贴或拖进另一个角色时，让它在那边接得上定义。
 *
 * 自制积木不是全局的，定义只在原来的角色身上。只把调用块带过去，那边就是一块点了没反应
 * 的积木，所以这里补两件事：
 *
 *  - 那边没有同名定义：把原来的定义（连同里面用到的别的自制积木）一起带过去。认「原来的
 *    定义」靠 argumentids 而不只是名字，别的角色恰好同名的积木不算。
 *  - 那边有同名定义：调用块改接它。输入槽的名字就是参数 id，不换的话参数全是空的。
 *
 * 听工作区的 create 事件，因为粘贴、框选粘贴、跨工作区拖动都走这里。放进没打开的角色走的
 * 是 VM 的 shareBlocksToTarget，同样的规则在那边写了一份（carryProceduresToTarget）。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

const isCaller = (block: Any): boolean => String(block?.type ?? '').startsWith('procedures_call');

interface VmProcedure {
    defId: string;
    procCode: string;
    ids: string[];
    mutation: Any;
    isGlobal: boolean;
}

/** VM 里一个角色定义的自制积木。不看工作区：定义可能在这个角色没打开的另一页上。 */
const proceduresOf = (target: Any): VmProcedure[] => {
    const blocks = target?.blocks?._blocks ?? {};
    const out: VmProcedure[] = [];
    for (const id of Object.keys(blocks)) {
        if (blocks[id]?.opcode !== 'procedures_definition') {
            continue;
        }
        const mutation = blocks[blocks[id].inputs?.custom_block?.block]?.mutation;
        if (typeof mutation?.proccode !== 'string') {
            continue;
        }
        let ids: string[] = [];
        try {
            ids = JSON.parse(mutation.argumentids ?? '[]');
        } catch {
            // 坏掉的 mutation 当没有参数。
        }
        out.push({
            defId: id,
            procCode: mutation.proccode,
            ids,
            mutation,
            isGlobal: mutation.isglobal === 'true'
        });
    }
    return out;
};

const sameIds = (a: string[], b: string[]): boolean =>
    a.length === b.length && a.every((id, i) => id === b[i]);

/** 从别的角色的 VM 积木拼出一份不带积木 id 的定义。字段上的 id 是变量 id，不能清。 */
const definitionDom = (lib: Any, source: Any, defId: string): Element | null => {
    const text = source.blocks.blockToXML(defId, source.comments);
    if (!text) {
        return null;
    }
    const root = lib.Xml.textToDom(`<xml>${text}</xml>`);
    const dom = root.firstElementChild as Element | null;
    if (!dom) {
        return null;
    }
    dom.removeAttribute('id');
    for (const el of Array.from(dom.querySelectorAll('block, shadow'))) {
        el.removeAttribute('id');
    }
    return dom;
};

/** 放在刚放下的积木下面，压着别的脚本就继续往下挪。 */
const placeBelow = (ws: Any, block: Any, anchor: Any): void => {
    const GAP = 48;
    const at = anchor.getRootBlock().getRelativeToSurfaceXY();
    const size = block.getHeightWidth();
    let y = at.y + anchor.getRootBlock().getHeightWidth().height + GAP;
    for (let moved = true; moved;) {
        moved = false;
        for (const other of ws.getTopBlocks(false)) {
            if (other === block) {
                continue;
            }
            const xy = other.getRelativeToSurfaceXY();
            const hw = other.getHeightWidth();
            const overlap = at.x < xy.x + hw.width && xy.x < at.x + size.width &&
                y < xy.y + hw.height && xy.y < y + size.height;
            if (overlap) {
                y = xy.y + hw.height + GAP;
                moved = true;
            }
        }
    }
    const from = block.getRelativeToSurfaceXY();
    block.moveBy(at.x - from.x, y - from.y);
};

/**
 * 调用块改接本角色的定义：换 mutation 和按参数 id 命名的输入，再放回原来的位置。
 *
 * 只能重建：VM 的输入是按名字存的，单发一条 mutation 变化，它那边的输入还叫旧 id。
 */
const rebindCaller = (lib: Any, ws: Any, caller: Any, oldIds: string[], local: VmProcedure): Any => {
    // blockToDom 给的是 HTML 元素，标签名是大写的；转成 XML 才和存档读进来的一样。
    const text = lib.Xml.domToText(lib.Xml.blockToDom(caller));
    const dom = lib.Xml.textToDom(`<xml>${text}</xml>`).firstElementChild as Element;
    const mutation = childMutation(dom);
    if (!mutation) {
        return caller;
    }
    for (const child of Array.from(dom.children) as Element[]) {
        if (child.tagName.toLowerCase() === 'next') {
            dom.removeChild(child);
        }
    }
    for (const name of ['proccode', 'argumentids', 'argumentnames', 'argumentdefaults', 'warp']) {
        const value = local.mutation[name];
        if (typeof value === 'string') {
            mutation.setAttribute(name, value);
        }
    }
    renameInputs(dom, new Map(oldIds.map((id, i) => [id, local.ids[i]])));

    const wasSelected = lib.selected === caller;
    const xy = caller.getRelativeToSurfaceXY();
    const parentConnection = (caller.previousConnection ?? caller.outputConnection)?.targetConnection ?? null;
    const next = caller.getNextBlock();
    if (next) {
        next.previousConnection.disconnect();
    }
    caller.dispose(false);

    const fresh = lib.Xml.domToBlock(dom, ws);
    const own = fresh.previousConnection ?? fresh.outputConnection;
    if (parentConnection && own) {
        parentConnection.connect(own);
    } else {
        fresh.moveBy(xy.x, xy.y);
    }
    if (next && fresh.nextConnection) {
        fresh.nextConnection.connect(next.previousConnection);
    }
    if (wasSelected) {
        fresh.select();
    }
    return fresh;
};

/** 处理一块新放下的积木；返回带过来的定义，它们里面的调用还要接着看。 */
const settle = (lib: Any, ws: Any, targetId: string, root: Any, names: string[]): Any[] => {
    const target = targetById(targetId);
    if (!target) {
        return [];
    }
    const carried: Any[] = [];
    for (const block of root.getDescendants(false)) {
        if (!isCaller(block) || !block.workspace) {
            continue;
        }
        const mutation = block.mutationToDom();
        const procCode = mutation?.getAttribute('proccode');
        if (!procCode || mutation.getAttribute('isglobal') === 'true') {
            continue;
        }
        const ids = readIds(mutation);
        const local = proceduresOf(target).find(p => p.procCode === procCode);
        if (local) {
            if (!sameIds(local.ids, ids) && local.ids.length === ids.length) {
                rebindCaller(lib, ws, block, ids, local);
            }
            continue;
        }
        // 刚带过来的定义 VM 可能还没听说，工作区里有就算有。
        if (lib.Procedures.getDefineBlock(procCode, ws)) {
            continue;
        }
        const others = allOriginalTargets().filter((other: Any) => other.id !== targetId);
        // 全局的同名积木在每个角色的积木栏里都列着，再带一份就是两块一样的积木。
        if (others.some((o: Any) => proceduresOf(o).some(p => p.procCode === procCode && p.isGlobal))) {
            continue;
        }
        const source = others.find((o: Any) =>
            proceduresOf(o).some(p => p.procCode === procCode && sameIds(p.ids, ids)));
        const def = source && proceduresOf(source).find(p => p.procCode === procCode && sameIds(p.ids, ids));
        const dom = def && definitionDom(lib, source, def.defId);
        if (!dom) {
            continue;
        }
        const made = lib.Xml.domToBlock(dom, ws);
        placeBelow(ws, made, root);
        carried.push(made);
        names.push(procedureName(procCode));
    }
    return carried;
};

interface Pending {
    id: string;
    group: string;
    undoable: boolean;
}

/**
 * 盯着一个工作区。
 * @param ws 工作区。
 * @param targetId 它属于哪个角色。
 * @return 取消监听。
 */
export const watchProcedureCarry = (ws: Any, targetId: string): (() => void) => {
    const pending: Pending[] = [];
    let timer = 0;

    const flush = (): void => {
        timer = 0;
        if (draggingBlocks()) {
            // 拖过这个工作区不算放下，也可能还会拖走。
            timer = window.setTimeout(flush, 120);
            return;
        }
        const lib = blockly();
        if (!lib || ws.isClearing) {
            pending.length = 0;
            return;
        }
        const names: string[] = [];
        const recordUndo = lib.Events.recordUndo;
        const outer = lib.Events.getGroup();
        try {
            for (const item of pending.splice(0)) {
                lib.Events.setGroup(item.group || true);
                lib.Events.recordUndo = item.undoable && recordUndo;
                // 带过来的定义里可能还调用别的自制积木，一路带到底。
                const queue = [ws.getBlockById(item.id)];
                while (queue.length) {
                    const root = queue.pop();
                    if (root) {
                        queue.push(...settle(lib, ws, targetId, root, names));
                    }
                }
            }
        } finally {
            lib.Events.recordUndo = recordUndo;
            lib.Events.setGroup(outer);
        }
        if (names.length) {
            toast.info(t('已一并复制自制积木定义：{names}', {names: names.join('、')}));
        }
    };

    const listener = (e: Any): void => {
        /*
         * 撤销、重做和多窗口同步来的 create 都不记撤销，不该处理。跨工作区拖动的到达也不记
         * 撤销（见 BlockDragger.transferToWorkspace_），但手势在这个工作区上。
         */
        if (e?.type !== 'create' || !e.blockId || !(e.recordUndo || ws.currentGesture_)) {
            return;
        }
        pending.push({id: e.blockId, group: e.group ?? '', undoable: !!e.recordUndo});
        if (!timer) {
            timer = window.setTimeout(flush, 0);
        }
    };
    ws.addChangeListener(listener);
    return () => {
        ws.removeChangeListener(listener);
        if (timer) {
            window.clearTimeout(timer);
            timer = 0;
        }
        pending.length = 0;
    };
};
