import {canEdit as canEditCollab} from '@/collab/session';
import {clipboardPriority} from '@/blocks/clipboardPriority';
import {ask} from '@/ui/ask';
import {toast} from '@/ui/toast';
import {insertDsl, isDsl, resemblesDsl} from './dslInsert';
import {classifyPaste, pasteDsl, type EditorRequest, type PasteDeps} from './pasteDsl';
import {toWorkspace} from './build';
import {notifySourcesChanged} from '@/blocks/dynamicCategories';
import {t} from '@/i18n';

/**
 * 在积木工作区里按 Ctrl+V，剪贴板里是 DSL 就直接变成积木。
 *
 * 积木库在 keydown 里就处理了 Ctrl+V，而剪贴板文本只有 paste 事件的 clipboardData 读得到
 * （不需要任何权限，不像 navigator.clipboard.readText）。所以：keydown 先拦下来，等紧跟着的
 * paste 事件看剪贴板里是什么 ——
 *   - 是 DSL：吃掉这次粘贴，编译插入；
 *   - 不是，或者积木库自己的剪贴板更新（clipboardPriority）：把这次按键原样重放一遍，
 *     积木库和批量选择插件照常粘贴，一点不变。
 * 拦在 window 的捕获阶段，比批量选择插件挂在 document 上的 keydown 还早，它才不会抢先粘贴。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 粘贴失败后「在快捷添加里编辑」：QuickAdd 听这个事件，把原文放进面板。 */
export const QUICKADD_EDIT_EVENT = 'gandi:quickadd-edit';

export interface QuickAddEditDetail extends EditorRequest {
    clientX: number;
    clientY: number;
}

/** paste 事件迟迟不来（按键没有触发粘贴）时，多久后自己把按键放回去。 */
const REPLAY_AFTER_MS = 120;

const blockly = (): Any => (window as Any).Blockly;

/** 这些元素里按 Ctrl+V 是在往里面输入，不归工作区。 */
const isEditorTarget = (target: EventTarget | null): boolean => {
    const el = target instanceof Element ? target : null;
    return !!el?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], .monaco-editor, ' +
        '.qa-root, .blocklyWidgetDiv, .blocklyDropDownDiv, .blocklyHtmlInput');
};

/** 这个 .blocks-host 里的正经工作区（不是它的积木栏）。 */
const workspaceIn = (host: HTMLElement): Any => {
    const db = blockly()?.Workspace?.WorkspaceDB_ ?? {};
    for (const key of Object.keys(db)) {
        const ws = db[key];
        if (!ws?.isFlyout && ws.rendered && host.contains(ws.getInjectionDiv?.() ?? null)) return ws;
    }
    return null;
};

interface Context {
    ws: Any;
    at: {x: number; y: number};
    client: {x: number; y: number};
}

/** 鼠标没在画布上时落在画布可视区的左上偏中：这是用户正看着的地方。 */
const viewportSpot = (ws: Any): {x: number; y: number} | null => {
    const rect = ws.getInjectionDiv?.()?.getBoundingClientRect?.();
    return rect ? {x: rect.left + rect.width * 0.3, y: rect.top + rect.height * 0.25} : null;
};

/**
 * 这次粘贴落在哪个工作区：
 *  1. 鼠标正压着的画布（不是积木栏）；
 *  2. 否则，没有任何东西占着键盘焦点、而积木库认为键盘在某个工作区上（点过画布）：那个工作区，落在可视区左上偏中。
 * 都不是就不管。
 */
/** 屏幕上这一点压着的画布（不是积木栏、不是盖在上面的别的东西）。 */
const contextAt = (point: {x: number; y: number}): Context | null => {
    const hovered = document.elementFromPoint(point.x, point.y);
    const host = hovered?.closest('.blocks-host') as HTMLElement | null;
    if (!host || hovered?.closest('.blocklyFlyout, .blocklyToolboxDiv')) return null;
    const ws = workspaceIn(host);
    return ws ? {ws, at: toWorkspace(ws, point.x, point.y), client: point} : null;
};

const contextOf = (pointer: {x: number; y: number} | null): Context | null => {
    if (pointer) {
        const found = contextAt(pointer);
        if (found) return found;
    }
    const focused = document.activeElement;
    const nothingFocused = !focused || focused === document.body || focused === document.documentElement;
    const keyWs = blockly()?.keyboardWorkspace_?.();
    const hostOf = keyWs?.getInjectionDiv?.()?.closest?.('.blocks-host') as HTMLElement | null;
    if (keyWs && !keyWs.isFlyout && hostOf && (hostOf.contains(focused) || (nothingFocused && keyWs.isWorkspaceFocused))) {
        const spot = viewportSpot(keyWs);
        if (spot) return {ws: keyWs, at: toWorkspace(keyWs, spot.x, spot.y), client: spot};
    }
    return null;
};

const hasInternalClipboard = (): boolean => {
    const b = blockly();
    return !!(b?.clipboardXml_ || b?.clipboardBatchElements?.length);
};

export const installPasteDsl = (): (() => void) => {
    let pointer: {x: number; y: number} | null = null;
    let pending: {event: KeyboardEvent; timer: number} | null = null;
    const replayed = new WeakSet<Event>();

    /** 把拦下的那次按键原样放回去：积木库和批量选择插件的粘贴照常跑。 */
    const replay = (): void => {
        if (!pending) return;
        const {event, timer} = pending;
        window.clearTimeout(timer);
        pending = null;
        const copy = new KeyboardEvent('keydown', {key: event.key, code: event.code, ctrlKey: event.ctrlKey,
            metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey, bubbles: true, cancelable: true});
        replayed.add(copy);
        const target = event.target instanceof Node && event.target.isConnected ? event.target : document.body;
        target.dispatchEvent(copy);
    };

    /** 刚贴的这一批：撤销只撤积木，新建的变量、列表、广播留着，撤销之后说一句。 */
    let lastPaste: {ws: Any; ids: string[]} | null = null;

    const deps = (ctx: Context): PasteDeps => ({
        isDsl, resemblesDsl, insert: insertDsl, canEdit: () => canEditCollab('edit.blocks'),
        onInserted: (blocks, ws) => {
            // 变量、列表、广播刚建好：让积木栏重画，分类里马上能看到
            if ((blocks as Any).declared > 0) notifySourcesChanged();
            lastPaste = (blocks as Any).declared > 0 ? {ws, ids: blocks.map(block => String(block.id))} : null;
        },
        toast: {error: (text, options) => toast.error(text, options), info: text => toast.info(text)},
        ask: options => ask(options),
        openEditor: request => window.dispatchEvent(new CustomEvent<QuickAddEditDetail>(QUICKADD_EDIT_EVENT,
            {detail: {...request, clientX: ctx.client.x, clientY: ctx.client.y}}))
    });

    const onMove = (e: MouseEvent): void => { pointer = {x: e.clientX, y: e.clientY}; };

    const onUndoKey = (e: KeyboardEvent): void => {
        if (!lastPaste || !blockly()?.Keys?.is?.('undo', e) || isEditorTarget(e.target)) return;
        const {ws, ids} = lastPaste;
        window.setTimeout(() => {
            if (lastPaste?.ws !== ws || ids.some(id => ws.getBlockById?.(id))) return;
            lastPaste = null;
            toast.info(t('已撤销积木，变量保留'));
        }, 300);
    };

    const onKeyDown = (e: KeyboardEvent): void => {
        onUndoKey(e);
        if (replayed.has(e) || e.isComposing || isEditorTarget(e.target) || !blockly()?.Keys?.is?.('paste', e)) return;
        if (!contextOf(pointer)) return;
        replay();
        // 不取消默认动作：浏览器还得照常发 paste 事件，clipboardData 才读得到
        e.stopPropagation();
        pending = {event: e, timer: window.setTimeout(replay, REPLAY_AFTER_MS)};
    };

    const onPaste = (e: ClipboardEvent): void => {
        const ctx = !isEditorTarget(e.target) ? contextOf(pointer) : null;
        const text = e.clipboardData?.getData('text/plain') ?? '';
        const pasteDeps = ctx ? deps(ctx) : null;
        const kind = pasteDeps ? classifyPaste(text, pasteDeps) : 'plain';
        const takeOver = !!ctx && kind !== 'plain' && !clipboardPriority.internalWins(text) &&
            !(kind === 'draft' && hasInternalClipboard());
        if (!takeOver || !ctx || !pasteDeps) {
            replay();
            return;
        }
        if (pending) window.clearTimeout(pending.timer);
        pending = null;
        e.preventDefault();
        e.stopPropagation();
        void pasteDsl(text, ctx.ws, ctx.at, pasteDeps);
    };

    /* 把选中的 DSL 文本从别处（网页、文档、聊天）拖到画布上，等同于贴在落点。
     * 积木自己的拖动是鼠标事件，不是 HTML5 拖放，两边不冲突；落下的不是 DSL 就什么也不做。 */
    const isTextDrag = (e: DragEvent): boolean => {
        const types = [...(e.dataTransfer?.types ?? [])];
        return types.includes('text/plain') && !types.includes('Files');
    };
    const onDragOver = (e: DragEvent): void => {
        if (!isTextDrag(e) || isEditorTarget(e.target) || !contextAt({x: e.clientX, y: e.clientY})) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDrop = (e: DragEvent): void => {
        if (!isTextDrag(e) || isEditorTarget(e.target)) return;
        const ctx = contextAt({x: e.clientX, y: e.clientY});
        const text = e.dataTransfer?.getData('text/plain') ?? '';
        if (!ctx || classifyPaste(text, deps(ctx)) === 'plain') return;
        e.preventDefault();
        e.stopPropagation();
        void pasteDsl(text, ctx.ws, ctx.at, deps(ctx));
    };

    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('paste', onPaste, true);
    window.addEventListener('dragover', onDragOver, true);
    window.addEventListener('drop', onDrop, true);
    return () => {
        window.removeEventListener('mousemove', onMove, true);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('paste', onPaste, true);
        window.removeEventListener('dragover', onDragOver, true);
        window.removeEventListener('drop', onDrop, true);
        if (pending) window.clearTimeout(pending.timer);
    };
};
