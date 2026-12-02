/**
 * 变量放进 F3 调试信息的两条路：
 *
 * - 积木栏（或工作区）里变量 / 列表积木右键 →「加到调试信息」。菜单项加在菜单要画出来的那一刻
 *   （包 `ContextMenu.show`），不走 `customContextMenu`：那是积木自己的成员，混进去会和自制积木的
 *   mixin 撞（见 blocks/snippetMenu）。
 * - 把变量积木拖到舞台的叠加层上松手。积木的拖动是 Blockly 的指针手势，舞台收不到 drop，照云背包的
 *   办法（apps/backpack/blockDrop）：一直记着指针，VM 发 BLOCK_DRAG_END 时问「松手的地方是不是叠加层」，
 *   落在哪两行之间就插在哪。
 */
import {engine} from '@/vm/engine';
import {t} from '@/i18n';
import {dropAt, endDrop, overlayRoot} from './overlay';
import {setState, state} from './state';
import {addExpressionAt, addVariableAt, watchVariable} from './index';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const VAR_OPCODES = new Set(['data_variable', 'data_listcontents']);

/** 这块积木读的是哪个变量：{变量 id, 所在 target 的 id}。 */
const varOfBlock = (block: Any): {varId: string; ownerId: string} | null => {
    if (!block || !VAR_OPCODES.has(block.type)) return null;
    const field = block.getField?.(block.type === 'data_variable' ? 'VARIABLE' : 'LIST');
    const varId = field?.getValue?.();
    if (!varId) return null;
    const rt: Any = engine.vm.runtime;
    const editing = engine.vm.editingTarget;
    const owner = editing?.variables?.[varId] ? editing : rt.getTargetForStage?.();
    return {varId, ownerId: owner?.id ?? ''};
};

let installed = false;

export const installF3BlockMenu = (Blockly: Any): void => {
    if (installed || !Blockly?.ContextMenu || !Blockly?.BlockSvg) return;
    installed = true;
    let forBlock: Any = null;
    const realShow = Blockly.ContextMenu.show;
    Blockly.ContextMenu.show = function (this: Any, e: Any, options: Any[], rtl: boolean): Any {
        const v = forBlock ? varOfBlock(forBlock) : null;
        forBlock = null;
        if (v && Array.isArray(options)) {
            options.push({
                enabled: true,
                text: t('加到调试信息'),
                callback: () => {
                    watchVariable(v.ownerId, v.varId);
                }
            });
        }
        return realShow.call(this, e, options, rtl);
    };
    const realMenu = Blockly.BlockSvg.prototype.showContextMenu_;
    Blockly.BlockSvg.prototype.showContextMenu_ = function (this: Any, e: Any): void {
        forBlock = this;
        try {
            realMenu.call(this, e);
        } finally {
            forBlock = null;
        }
    };
};

/* ---- 拖到舞台上 ----------------------------------------------------------- */

let px = -1;
let py = -1;

/** 这一次拖的是什么（第一次拖出工作区时按 Blockly.selected 认）。 */
interface Carry {
    kind: 'variable' | 'reporter' | 'other';
    bool: boolean;
    label: string;
}
let carry: Carry | null = null;
/** 这一次拖动里叠加层是不是被我们摊开了 */
let session = false;
let endTimer = 0;

const overOverlay = (): boolean => {
    const root = overlayRoot();
    if (!root || !state.open || root.ownerDocument !== document) return false;
    const r = root.getBoundingClientRect();
    return px >= r.left && px <= r.right && py >= r.top && py <= r.bottom;
};

const carryOf = (): Carry => {
    const Blockly = (window as Any).Blockly;
    const b = Blockly?.selected;
    if (!b) return {kind: 'other', bool: false, label: ''};
    let label = '';
    try {
        label = String(b.toString?.(40) ?? '').replace(/[{}]/g, '').trim();
    } catch {
        label = '';
    }
    if (VAR_OPCODES.has(b.type)) return {kind: 'variable', bool: false, label};
    // 有输出口的就是带返回值的积木：圆的、六边形的、有返回值的自制积木
    if (b.outputConnection) {
        const hex = Blockly.OUTPUT_SHAPE_HEXAGONAL ?? 1;
        return {kind: 'reporter', bool: b.getOutputShape?.() === hex, label};
    }
    return {kind: 'other', bool: false, label};
};

const endSession = (): void => {
    if (!session) return;
    session = false;
    endDrop();
    setState({dropping: false});
};

const track = (e: PointerEvent | MouseEvent): void => {
    px = e.clientX;
    py = e.clientY;
    if (!carry || carry.kind === 'other' || !state.open) return;
    if (overOverlay()) {
        // 进了舞台：叠加层临时把全部内容摊开、两栏显示落点，直到这次拖动结束
        if (!session) {
            session = true;
            setState({dropping: true});
        }
        dropAt(px, py);
    } else if (session) {
        endDrop();
    }
};

const onUp = (): void => {
    // 落回工作区里就没有 BLOCK_DRAG_END：稍等一下，没等到就把摊开的收回去
    window.clearTimeout(endTimer);
    endTimer = window.setTimeout(() => {
        carry = null;
        endSession();
    }, 200);
};

/** 这块积木（工作区里拖的）属于哪个角色；积木栏里拖的算积木栏正对着的那个角色。 */
const ownerOfBlock = (topBlockId: string): Any => {
    const rt: Any = engine.vm.runtime;
    const found = rt.targets.find((tg: Any) => tg.isOriginal && tg.blocks?.getBlock?.(topBlockId));
    return found ?? rt.getPaletteTarget?.() ?? engine.vm.editingTarget;
};

export const installF3BlockDrop = (): (() => void) => {
    const vm = engine.vm as Any;
    const onUpdate = (outside: boolean): void => {
        if (outside && !carry) carry = carryOf();
    };
    const onEnd = (blocks: Any[], topBlockId: string): void => {
        window.clearTimeout(endTimer);
        const info = carry;
        carry = null;
        // BLOCK_DRAG_END 只在拖到工作区外面松手时才发；只看松手的地方
        const at = session && overOverlay() ? dropAt(px, py) : null;
        endSession();
        if (!at || !info || !Array.isArray(blocks)) return;
        const top = blocks.find(b => b && b.id === topBlockId) ?? blocks[0];
        if (!top) return;
        if (VAR_OPCODES.has(top.opcode)) {
            const field = top.fields?.VARIABLE ?? top.fields?.LIST;
            const varId = field?.id;
            if (!varId) return;
            const rt: Any = engine.vm.runtime;
            const editing = engine.vm.editingTarget;
            const owner = editing?.variables?.[varId] ? editing : rt.getTargetForStage?.();
            addVariableAt(owner?.id ?? '', varId, at);
            return;
        }
        if (info.kind === 'reporter') {
            addExpressionAt(blocks, top.id, ownerOfBlock(topBlockId), info, at);
        }
    };
    window.addEventListener('pointermove', track, true);
    window.addEventListener('mousemove', track, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('mouseup', onUp, true);
    vm.on('BLOCK_DRAG_UPDATE', onUpdate);
    vm.on('BLOCK_DRAG_END', onEnd);
    return () => {
        window.removeEventListener('pointermove', track, true);
        window.removeEventListener('mousemove', track, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('mouseup', onUp, true);
        vm.off('BLOCK_DRAG_UPDATE', onUpdate);
        vm.off('BLOCK_DRAG_END', onEnd);
    };
};
