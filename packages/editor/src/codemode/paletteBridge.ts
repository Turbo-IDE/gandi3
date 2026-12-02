/** Blockly 指针协议（不是 HTML5 DnD）。core 只知道通用外部 target，代码模式在这里提供宿主。 */
import {blocksFromDom, printFragment, type CodeFragment} from './fragment';
import {sourceOf, viewPrintOptions} from './source';
import {printPage} from '@/dsl/segments';
import {parseDsl} from '@/dsl/parser';
import type {PageDoc} from './pageDoc';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
 type Any = any;
export interface PaletteTargetBridge {
    enabled: () => boolean;
    begin?: (block: Any, event?: MouseEvent) => unknown;
    cancel?: (token: unknown, reason?: string) => void;
    afterRestore?: (token: unknown, block: Any) => void;
    restoreSource?: (token: unknown, block: Any, coordinate?: {x: number; y: number} | null) => boolean;
    hover: (block: Any, x: number, y: number, token?: unknown) => boolean;
    drop: (block: Any, x: number, y: number, token?: unknown) => boolean;
    click: (block: Any) => boolean;
    clear: () => void;
}

/** 目标页当前变量 alias 和真实 printer 保持一致；未在声明区出现的变量拒绝，不能偷偷修改只读声明。 */
export const fragmentForBlock = (block: Any, doc: PageDoc): CodeFragment | null => {
    const B = (window as Any).Blockly;
    const source = sourceOf(doc.targetId, doc.pageId);
    if (!block || block.disabled || block.temporaryBatchElements || !source?.schema || !B?.Xml?.blockToDom) return null;
    try {
        const dom = B.Xml.blockToDom(block, true, undefined, true) as Element;
        const {blocks, rootId} = blocksFromDom(dom);
        const page = printPage(source, viewPrintOptions(source));
        const declarations = doc.segments.filter(segment => segment.kind === 'decl').flatMap(segment => parseDsl(doc.textOf(segment)).declarations);
        const ids = new Set<string>();
        const identifiers = {...page.identifiers};
        for (const scope of ['stage', 'sprite'] as const) for (const variable of source.context?.[scope] ?? []) {
            const declaration = declarations.find(item => item.name === variable.name &&
                (item.type === 'broadcast' ? variable.type === 'broadcast_msg' : item.scope === scope &&
                    (item.type === 'list' ? variable.type === 'list' : variable.type === '')));
            if (declaration) { ids.add(variable.id); identifiers[variable.id] = declaration.identifier; }
        }
        return printFragment(blocks, rootId, source.schema, source.context, {...viewPrintOptions(source), identifiers}, ids);
    } catch { return null; }
};

/** 首个 CodeView 挂载才安装，最后一个卸载还原；不轮询、不开 VM listener。 */
export const installPaletteBridge = (bridge: PaletteTargetBridge): (() => void) => {
    const B = (window as Any).Blockly;
    if (!B) return () => undefined;
    const previous = B.ExternalBlockTarget;
    const target = {
        enabled: bridge.enabled,
        begin: bridge.begin,
        cancel: bridge.cancel,
        afterRestore: bridge.afterRestore,
        restoreSource: bridge.restoreSource,
        hover(block: Any, x: number, y: number, token?: unknown) {
            if (block?.temporaryBatchElements) { bridge.clear(); return false; }
            return bridge.enabled() && bridge.hover(block, x, y, token);
        },
        drop(block: Any, x: number, y: number, token?: unknown) {
            if (block?.temporaryBatchElements) { bridge.clear(); return false; }
            return bridge.enabled() && bridge.drop(block, x, y, token);
        },
        click(block: Any, event?: MouseEvent) {
            if (event?.shiftKey || !bridge.enabled()) return false;
            return bridge.click(block);
        },
        clear: bridge.clear
    };
    B.ExternalBlockTarget = target;
    return () => {
        bridge.clear();
        if (B.ExternalBlockTarget === target) B.ExternalBlockTarget = previous;
    };
};
