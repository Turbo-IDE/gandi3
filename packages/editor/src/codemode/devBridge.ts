import type {PageCheck, CheckSource, SegmentCheck} from '@/dsl/selfcheck';

interface Target {id: string}
interface DiagnosticDoc {
    targetId: string;
    pageId: string;
    model: {isDisposed(): boolean};
    selfCheck(): PageCheck | null;
}
interface Dependencies {
    targets(): Target[];
    targetById(id: string): Target | null | undefined;
    pageIdsOf(target: Target): string[];
    sourceOf(targetId: string, pageId: string): CheckSource | null;
    check(source: CheckSource): PageCheck;
    table(rows: Array<{category: string; scripts: number}>): void;
}
export interface ProjectCheck {
    pages: number;
    scripts: number;
    identical: number;
    changedBlocks: number;
    readonly: Array<SegmentCheck & {targetId: string; pageId: string}>;
    categories: Record<string, number>;
}
interface Bridge {
    doc: DiagnosticDoc;
    editor: unknown;
    selfCheckPage(): PageCheck | null;
    /** Preserve the existing current-page fields; project contains every page's summary. */
    selfCheck(): (PageCheck & {project: ProjectCheck}) | null;
}
type Host = {__codemode?: Bridge};

/** Development-only, explicit diagnostics. Never acquires docs, edits models, or applies blocks. */
export const attachCodeDevBridge = (host: Host, doc: DiagnosticDoc, editor: unknown,
    isCurrent: () => boolean, deps: Dependencies): (() => void) => {
    let disposed = false;
    const target = deps.targetById(doc.targetId);
    const valid = (): boolean => !disposed && isCurrent() && !doc.model.isDisposed() && !!target &&
        deps.targetById(doc.targetId) === target && deps.pageIdsOf(target).includes(doc.pageId);
    const bridge: Bridge = {
        doc, editor,
        selfCheckPage: () => valid() ? doc.selfCheck() : null,
        selfCheck: () => {
            if (!valid()) return null;
            const current = doc.selfCheck();
            if (!current || !valid()) return null;
            const project: ProjectCheck = {pages: 0, scripts: 0, identical: 0, changedBlocks: 0, readonly: [], categories: {}};
            for (const owner of deps.targets()) {
                for (const pageId of deps.pageIdsOf(owner)) {
                    if (!valid() || deps.targetById(owner.id) !== owner) return null;
                    const source = deps.sourceOf(owner.id, pageId);
                    if (!source) return null;
                    const result = owner === target && pageId === doc.pageId ? current : deps.check(source);
                    if (!valid() || deps.targetById(owner.id) !== owner || !deps.pageIdsOf(owner).includes(pageId)) return null;
                    project.pages++;
                    project.scripts += result.scripts;
                    project.identical += result.identical;
                    project.changedBlocks += result.changedBlocks;
                    for (const item of result.readonly) {
                        project.readonly.push({...item, targetId: owner.id, pageId});
                        const category = item.category ?? item.reason ?? 'unknown';
                        project.categories[category] = (project.categories[category] ?? 0) + 1;
                    }
                }
            }
            deps.table(Object.entries(project.categories).map(([category, scripts]) => ({category, scripts})));
            return {...current, project};
        }
    };
    host.__codemode = bridge;
    return () => {
        disposed = true;
        // A different view may have registered since this one mounted.
        if (host.__codemode === bridge) delete host.__codemode;
    };
};
