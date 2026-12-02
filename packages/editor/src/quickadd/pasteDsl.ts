import {t} from '@/i18n';
import type {Diagnostic} from '@/dsl/parser';
import type {InsertOptions} from './dslInsert';

/**
 * 在积木工作区里粘贴 DSL 文本：判断 + 编译 + 插入 + 反馈。
 *
 * 只有判断和反馈在这里；真正把积木放进工作区的是 dslInsert.insertDsl（和快捷添加同一条路径：
 * 缺的扩展自动装、声明新建变量、define 一起贴、场景名按场景表解析、整次插入一个撤销组）。
 * 依赖全部注入，单测不需要浏览器。监听 Ctrl+V 的 DOM 接线在 pasteListener.ts。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 超过任一阈值先问用户：编译一大段代码会让界面停一会儿。 */
export const PASTE_CONFIRM_BYTES = 200 * 1024;
export const PASTE_CONFIRM_LINES = 2000;
/** 比这还大的一律当普通文本放行：连解析都不值得。 */
export const PASTE_HARD_LIMIT = 5 * 1024 * 1024;

export type PasteKind = 'plain' | 'dsl' | 'draft';

/** 剪贴板文本是什么：plain 普通文本；dsl 解析通过；draft 长得像 DSL 但解析不过（半截代码）。 */
export const classifyPaste = (text: string, deps: Pick<PasteDeps, 'isDsl' | 'resemblesDsl'>): PasteKind => {
    if (!text.trim() || text.length > PASTE_HARD_LIMIT) return 'plain';
    if (deps.isDsl(text)) return 'dsl';
    return deps.resemblesDsl(text) ? 'draft' : 'plain';
};

export interface EditorRequest {
    ws: Any;
    text: string;
    x: number;
    y: number;
}

export interface PasteDeps {
    isDsl(text: string): boolean;
    resemblesDsl(text: string): boolean;
    insert(ws: Any, text: string, x: number, y: number, options: InsertOptions): Promise<Any[]>;
    canEdit(): boolean;
    toast: {
        error(text: string, options?: {life?: number; action?: {label: string; run: () => void}}): unknown;
        info(text: string): unknown;
    };
    ask(options: {title: string; body?: string; okLabel?: string}): Promise<boolean>;
    /** 插入成功之后：blocks 带 declared（这次新建的变量 / 列表 / 广播个数）。 */
    onInserted?(blocks: Any[], ws: Any): void;
    /** 把原文放进快捷添加面板让用户改。 */
    openEditor(request: EditorRequest): void;
}

export type PasteOutcome = 'inserted' | 'rejected' | 'failed' | 'cancelled';

/** 第一条诊断写成一行：位置、说明、修法；还有别的就报个数。 */
export const describeDiagnostics = (diagnostics: Diagnostic[]): string => {
    const first = diagnostics[0];
    if (!first) return '';
    const head = t('第 {line} 行第 {column} 列：{message}', {line: first.line, column: first.column, message: first.message});
    // 修法里可能列着一长串候选名，toast 里只留开头
    const fix = first.fix ? ` (${first.fix.length > 80 ? `${first.fix.slice(0, 80)}...` : first.fix})` : '';
    const more = diagnostics.length > 1 ? ` ${t('另有 {count} 条', {count: diagnostics.length - 1})}` : '';
    return `${head}${fix}${more}`;
};

export const pasteDsl = async (text: string, ws: Any, at: {x: number; y: number}, deps: PasteDeps): Promise<PasteOutcome> => {
    if (!ws || ws.isFlyout || ws.options?.readOnly) {
        deps.toast.error(t('这里不能粘贴积木'));
        return 'rejected';
    }
    if (!deps.canEdit()) {
        deps.toast.error(t('没有编辑积木的权限'));
        return 'rejected';
    }
    const lines = text.split('\n').length;
    if (text.length > PASTE_CONFIRM_BYTES || lines > PASTE_CONFIRM_LINES) {
        const ok = await deps.ask({title: t('粘贴 {lines} 行代码？', {lines}),
            body: t('内容较大，生成积木可能需要一些时间'), okLabel: t('粘贴')});
        if (!ok) return 'cancelled';
    }
    try {
        const blocks = await deps.insert(ws, text, at.x, at.y, {avoidOverlap: true, selectAll: true, anchor: true});
        deps.onInserted?.(blocks, ws);
        return 'inserted';
    } catch (error) {
        const diagnostics: Diagnostic[] | undefined = (error as Any)?.diagnostics;
        const message = diagnostics?.length ? describeDiagnostics(diagnostics) : (error as Error)?.message ?? String(error);
        // 编译没过的可以整段交给快捷添加去改；工作区不可用之类改不了的不给入口
        const editable = !!diagnostics?.length;
        deps.toast.error(message, editable ? {life: 10000, action: {label: t('在快捷添加里编辑'),
            run: () => deps.openEditor({ws, text, x: at.x, y: at.y})}} : undefined);
        return 'failed';
    }
};
