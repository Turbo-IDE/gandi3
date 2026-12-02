import {printSelectionDsl} from '@/dsl/selection';
import {runtimeSchema} from '@/dsl/runtimeSchema';
import {DslPrintError} from '@/dsl/printer';
import {engine, targetById} from '@/vm/engine';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import {clipboardPriority} from './clipboardPriority';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const variableContext = (owner: Any): Array<{id: string; name: string; type: '' | 'list' | 'broadcast_msg'; value: unknown}> =>
    Object.entries(owner?.variables ?? {}).filter(([, variable]) =>
        ['', 'list', 'broadcast_msg'].includes((variable as Any).type)).map(([id, variable]) => ({
        id, name: String((variable as Any).name), type: (variable as Any).type, value: (variable as Any).value
    }));

/**
 * 选中的积木（或框里的积木）写成 DSL 文本。
 *
 * 复制菜单和 Ctrl+C 共用这一个。
 * picked：批量选择里选中的积木 id；传了就只写选中的那一段，每串里没选的后续积木不带。
 */
export const selectionDsl = (workspace: Any, ids: string[], frame?: Any, picked?: string[]): string => {
    const target = targetById(workspace?.documentId);
    if (!target) throw new Error(t('工作区不可用'));
    const runtime = engine.vm.runtime as Any;
    const schema = runtimeSchema();
    const positions = Object.fromEntries(ids.map(id => {
        const point = workspace.getBlockById?.(id)?.getRelativeToSurfaceXY?.();
        return [id, point ? {x: point.x, y: point.y} : undefined];
    }).filter(([, point]) => point));
    const stage = runtime.getStageForTarget?.(target) ?? runtime.getEditingStage?.() ?? runtime.getTargetForStage();
    const bounds = frame?.getBoundingFrameRect?.();
    let table = target.blocks._blocks;
    if (picked) {
        // 只复制选中的那一段：每串里最后一块选中的，next 切断（只改这一份拷贝）
        const inSet = new Set(picked);
        table = {...table};
        for (const id of picked) {
            const block = table[id];
            if (block?.next && !inSet.has(block.next)) table[id] = {...block, next: null};
        }
    }
    return printSelectionDsl(table, ids, positions, target.comments ?? {}, schema,
        {stage: variableContext(stage), sprite: target === stage ? [] : variableContext(target)},
        frame ? {title: String(frame.title ?? ''), x: Number(bounds?.x ?? frame.x ?? 0),
            y: Number(bounds?.y ?? frame.y ?? 0),
            width: Number(bounds?.width ?? frame.rect_?.width ?? 400),
            height: Number(bounds?.height ?? frame.rect_?.height ?? 300),
            color: String(frame.color ?? '45, 140, 255'), locked: !!frame.locked,
            collapsed: !!frame.isCollapsed} : undefined);
};

const copySelection = async (workspace: Any, ids: string[], frame?: Any): Promise<void> => {
    try {
        const source = selectionDsl(workspace, ids, frame);
        if (!source) throw new Error(t('没有可复制的积木'));
        await navigator.clipboard.writeText(source);
        // 明确的文本复制：之后 Ctrl+V 按这段文本贴，不再优先积木库里更早复制的积木
        clipboardPriority.noteSystemText();
        toast.success(t('已复制 DSL'));
    } catch (error) {
        if (error instanceof DslPrintError) {
            // 有积木 schema 里没有（扩展没装上）：说清楚是哪几块、哪个扩展
            const names = [...new Set(error.missing.map(item => item.extension))].join('、');
            toast.error(names ? t('部分积木无法转换为 DSL，请先安装扩展：{names}', {names}) : error.message);
            return;
        }
        toast.error(error instanceof Error ? error.message : t('复制 DSL 失败'));
    }
};

let installed = false;

/** Add to the existing Blockly menus without overwriting per-block customContextMenu mixins. */
export const installCopyDslMenu = (Blockly: Any): void => {
    if (installed || !Blockly?.ContextMenu || !Blockly?.BlockSvg || !Blockly?.Frame) return;
    installed = true;
    let subject: {workspace: Any; ids: string[]; frame: Any | null} | null = null;
    const show = Blockly.ContextMenu.show;
    Blockly.ContextMenu.show = function (this: Any, event: Any, options: Any[], rtl: boolean): Any {
        const current = subject;
        if (current && !current.workspace?.isFlyout && !current.workspace?.options?.readOnly && current.ids.length) {
            // group：积木菜单里和导出图片收进同一个二级菜单（contextMenuLayout）。
            options.push({enabled: true, text: current.frame ? t('复制框内积木为 DSL') : t('复制为 DSL'),
                group: 'export', callback: () => { void copySelection(current.workspace, current.ids, current.frame); }});
        }
        return show.call(this, event, options, rtl);
    };
    const blockMenu = Blockly.BlockSvg.prototype.showContextMenu_;
    Blockly.BlockSvg.prototype.showContextMenu_ = function (this: Any, event: Any): void {
        const previous = subject;
        subject = !this.isInFlyout && !this.isShadow?.() && this.type !== 'procedures_prototype' ?
            {workspace: this.workspace, ids: [String(this.id)], frame: null} : null;
        try { blockMenu.call(this, event); }
        finally { subject = previous; }
    };
    const frameMenu = Blockly.Frame.prototype.showContextMenu_;
    Blockly.Frame.prototype.showContextMenu_ = function (this: Any, event: Any): void {
        const previous = subject;
        subject = {workspace: this.workspace, ids: this.getBlockIds?.() ?? [], frame: this};
        try { frameMenu.call(this, event); }
        finally { subject = previous; }
    };
};
