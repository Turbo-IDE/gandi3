import type {ContextMenuItem, ContextMenuState} from '@/ui/ContextMenu';

export interface MenuContribution {
    id: string;
    /** Matches menu.scope; '*' receives every shared React context menu. */
    scope: string;
    order?: number;
    provide(context: {scope: string; subject: unknown; x: number; y: number}): ContextMenuItem[];
}
const menus = new Map<string, MenuContribution>();
export const addMenuContribution = (key: string, def: MenuContribution): (() => void) => {
    if (menus.has(key)) throw new Error(`Duplicate menu contribution: ${key}`);
    menus.set(key, def);
    return () => { if (menus.get(key) === def) menus.delete(key); };
};
export const contributedMenuItems = (menu: ContextMenuState): ContextMenuItem[] => {
    const scope = menu.scope ?? 'generic';
    const out: ContextMenuItem[] = [];
    for (const def of [...menus.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
        if (def.scope !== '*' && def.scope !== scope) continue;
        try { out.push(...def.provide({scope, subject: menu.subject, x: menu.x, y: menu.y})); }
        catch (error) { console.error('[plugins] Menu provider failed', error); }
    }
    return out;
};
