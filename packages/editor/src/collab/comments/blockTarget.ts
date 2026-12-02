import type {Anchor} from './model';
import {useEffect, useState} from 'react';
import {allSurfaces, onSurfacesChanged} from '../surfaces';

/** 积木删除、改字段后及时刷新目标状态，不必等下一条聊天消息。 */
export const useBlockTargetChanges = (): void => {
    const [, refresh] = useState(0);
    useEffect(() => {
        const watched = new Set<Any>();
        let frame = 0;
        const changed = (): void => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => refresh(n => n + 1));
        };
        const attach = (): void => {
            for (const surface of allSurfaces()) {
                const ws = (surface as Any).ws;
                if (ws && !watched.has(ws)) { ws.addChangeListener(changed); watched.add(ws); }
            }
        };
        attach();
        const off = onSurfacesChanged(attach);
        return () => { off(); cancelAnimationFrame(frame); watched.forEach(ws => ws.removeChangeListener(changed)); };
    }, []);
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const targetFor = (a: Anchor): Any => {
    const vm = (window as Any).__engine?.vm;
    const id = a.target ?? a.location?.target;
    return vm?.runtime?.scenes?.getTargetInAnyScene?.(id) ?? vm?.runtime?.getTargetById?.(id);
};
export const blockMissing = (a: Anchor): boolean => !!a.block && !targetFor(a)?.blocks?.getBlock?.(a.block);

/** 使用 Blockly 实际字段文本，不能用搜索索引的语义简写替代可见文案。 */
export const blockDisplayText = (a: Anchor): string | null => {
    if (!a.block) return null;
    const B = (window as Any).Blockly;
    for (const ws of Object.values(B?.Workspace?.WorkspaceDB_ ?? {}) as Any[]) {
        if (ws.isFlyout) continue;
        const block = ws.getBlockById?.(a.block);
        if (!block) continue;
        const text = block.toString?.(undefined, undefined);
        if (text) return String(text).replace(/\s+/g, ' ').trim();
    }
    return a.label ?? null;
};
