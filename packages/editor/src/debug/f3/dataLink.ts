/**
 * 调试信息和数据面板之间的反方向：调试信息里的一行 → 数据面板里的那一项（datapanel/bus 的约定）。
 * 单独一个模块：叠加层（overlay）和编辑弹层（EditUI）都要用，放在 index 里会成环。
 */
import {engine} from '@/vm/engine';
import {revealInDataPanel, type DebugOverlaySource} from '@/datapanel/bus';
import type {Row} from './layout';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 调试信息里一行对应的数据面板条目（反方向：「在数据面板中查看」）。不是变量、传感值就是 null。 */
export const sourceOfRow = (row: Row): DebugOverlaySource | null => {
    const rt: Any = engine.vm.runtime;
    const refs = Object.values(row.refs ?? {});
    for (const m of row.text.matchAll(/\{([^{}]+)\}/g)) refs.push(row.refs?.[m[1].trim()] ?? m[1].trim());
    for (const ref of refs) {
        if (ref === 'timer' || ref === 'mouse' || ref === 'answer') {
            return {kind: 'sensor', targetId: null, variableId: ref, scope: 'sensor'};
        }
        const m = ref.match(/^var:([^]*):([^:]+)$/);
        if (!m) continue;
        const owner = m[1] ? rt.getSpriteTargetByName?.(m[1]) : rt.getTargetForStage?.();
        const v = owner?.variables?.[m[2]];
        if (!owner || !v) continue;
        return {
            kind: v.type === 'list' ? 'list' : 'variable',
            targetId: owner.isStage ? null : owner.id,
            variableId: m[2],
            ownerId: owner.id,
            scope: owner.isStage ? 'global' : 'local',
            name: String(v.name)
        };
    }
    return null;
};

export const showRowInDataPanel = (row: Row): boolean => {
    const src = sourceOfRow(row);
    if (src) revealInDataPanel(src);
    return !!src;
};
