import {getSettings} from '@/settings';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import {selectionDsl} from './copyDslMenu';
import {clipboardPriority} from './clipboardPriority';

/**
 * 在工作区里 Ctrl+C / Ctrl+X 复制积木时，同时把对应的 DSL 文本写进系统剪贴板。
 *
 * 积木库自己的剪贴板（Blockly.copy_ / 批量选择插件的那份）照常工作，这里只多写一份文本：
 * 复制出去的文字可以贴进聊天、文档、另一个作品、AI 对话，再贴回工作区就变回积木
 * （见 quickadd/pasteListener）。
 *
 * 选择怎么读：批量选择（框选 / Ctrl 点选）在 Blockly.batchSelectedElements[0]，单选在
 * Blockly.selected（一块积木或一个框）。判据照抄积木库 onKeyDown_ 的复制分支：积木要
 * 可删可挪，积木栏里的不算。**走 keydown 而不是 copy 事件**：批量选择插件会拦下 keydown
 * 的默认行为，浏览器就不再发 copy 事件了。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 超过这个块数就不写文本了（只留积木库的剪贴板）。 */
export const COPY_TEXT_MAX_BLOCKS = 200;

const isEditable = (target: EventTarget | null): boolean => {
    const el = target instanceof Element ? target : null;
    return !!el?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], .monaco-editor, ' +
        '.blocklyWidgetDiv, .blocklyDropDownDiv');
};

/** 当前选中的东西：要写成 DSL 的 id 们，以及批量选择里被选中的积木（单选是 null）。 */
interface Selection {
    ws: Any;
    ids: string[];
    frame?: Any;
    picked?: string[];
    blocks: Any[];
}

/**
 * 读出当前的选择；没有可复制的东西返回 null。
 * 导出给单测：传一个假的 Blockly 就能验。
 */
export const readSelection = (Blockly: Any): Selection | null => {
    const batch = Blockly?.batchSelectedElements?.[0] as Record<string, Any> | undefined;
    const blocks = batch ? Object.values(batch).filter(block => block?.workspace && !block.workspace.isFlyout) : [];
    if (blocks.length) {
        const ids = new Set(blocks.map(block => String(block.id)));
        const heads = blocks.filter(block => !block.parentBlock_ || !ids.has(String(block.parentBlock_.id)));
        return {ws: blocks[0].workspace, ids: heads.map(block => String(block.id)), picked: [...ids], blocks: heads};
    }
    const selected = Blockly?.selected;
    if (!selected || selected.workspace?.isFlyout || selected.workspace?.options?.readOnly) return null;
    if (Blockly.Frame && selected instanceof Blockly.Frame) {
        const ids: string[] = selected.getBlockIds?.() ?? [];
        const members = ids.map(id => selected.workspace.getBlockById?.(id)).filter(Boolean);
        return ids.length ? {ws: selected.workspace, ids, frame: selected, blocks: members} : null;
    }
    if (selected.isComment || selected.isShadow?.() || selected.type === 'procedures_prototype') return null;
    if (!(selected.isDeletable?.() ?? true) || !(selected.isMovable?.() ?? true)) return null;
    return {ws: selected.workspace, ids: [String(selected.id)], blocks: [selected]};
};

const blockCount = (blocks: Any[]): number =>
    blocks.reduce((sum, block) => sum + (block.getDescendants?.(false)?.length ?? 1), 0);

export interface CopyTextDeps {
    blockly: () => Any;
    enabled: () => boolean;
    print: (selection: Selection) => string;
    write: (text: string) => Promise<void>;
    info: (text: string) => void;
}

/** Ctrl+C / Ctrl+X 的这一下：写不写文本、写什么。返回写进去的文本（没写是 null），没有可复制的返回 undefined。 */
export const copyTextOnKey = (deps: CopyTextDeps): string | null | undefined => {
    const selection = readSelection(deps.blockly());
    if (!selection) return undefined;
    if (!deps.enabled()) return null;
    if (blockCount(selection.blocks) > COPY_TEXT_MAX_BLOCKS) {
        deps.info(t('选中的积木超过 {max} 块，仅复制了积木，未复制文本', {max: COPY_TEXT_MAX_BLOCKS}));
        return null;
    }
    let text = '';
    try { text = deps.print(selection); } catch { return null; }
    if (!text) return null;
    void deps.write(text).catch(() => clipboardPriority.noteInternalCopy(null));
    return text;
};

export const installCopyText = (): (() => void) => {
    const deps: CopyTextDeps = {
        blockly: () => (window as Any).Blockly,
        enabled: () => getSettings().copyBlocksAsText,
        print: s => selectionDsl(s.ws, s.ids, s.frame, s.picked),
        write: async text => { await navigator.clipboard.writeText(text); },
        info: text => { toast.info(text); }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
        const Blockly = deps.blockly();
        if (e.defaultPrevented || e.isComposing || isEditable(e.target)) return;
        const copy = Blockly?.Keys?.is?.('copy', e);
        const cut = !copy && Blockly?.Keys?.is?.('cut', e);
        if (!copy && !cut) return;
        // 页面里有选中的文字（聊天、文档）：用户要复制的是文字，交给浏览器
        if (window.getSelection?.()?.toString()) {
            clipboardPriority.noteSystemText();
            return;
        }
        const text = copyTextOnKey(deps);
        if (text !== undefined) clipboardPriority.noteInternalCopy(text);
    };
    // 页面里别的复制（输入框里、选中的文字）让系统剪贴板的文本更新
    const onCopy = (e: ClipboardEvent): void => {
        if (isEditable(e.target) || window.getSelection?.()?.toString()) clipboardPriority.noteSystemText();
    };
    const onBlur = (): void => clipboardPriority.noteFocusLost();
    const onVisibility = (): void => { if (document.hidden) clipboardPriority.noteFocusLost(); };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('copy', onCopy, true);
    window.addEventListener('cut', onCopy, true);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('copy', onCopy, true);
        window.removeEventListener('cut', onCopy, true);
        window.removeEventListener('blur', onBlur);
        document.removeEventListener('visibilitychange', onVisibility);
    };
};
