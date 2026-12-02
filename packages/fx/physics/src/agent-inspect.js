import {UNIT_SCALE} from './config.js';

/**
 * 给 CLI / 智能体看的两样东西（编辑器的运行器按约定调扩展实例上的这两个方法，见 gandi-gui-3.0 的 agent/runner.ts）：
 *
 * - agentState(target)：这个角色在物理里是什么样（刚体类型、质量、速度、醒没醒、是不是软体、角色手感的状态）。
 *   `gandi state --engine` 读的就是它；积木读得到的值这里不重复，只给积木看不见的。
 * - agentDiagnostics({since})：积木出过的错（以前只进调试面板，作品里什么都没发生），和「藏起来的本体还在挡路」
 *   这类看不出来的坑。`gandi run` 的结果带着它。
 */
const round = value => (Number.isFinite(value) ? Math.round(value * 100) / 100 : undefined);

export const agentInspectMethods = {
    agentState(target) {
        const c = this.controller,
            out = {};
        const entry = target && c.targets.get(target.id);
        if (entry) {
            const body = entry.record.native,
                config = entry.record.config,
                v = body?.getLinearVelocity?.();
            out.body = {
                type: config.type,
                mass: round(body?.getMass?.()),
                awake: body?.isAwake?.(),
                active: body?.isActive?.(),
                ...(v ? {vx: round(v.x * UNIT_SCALE), vy: round(v.y * UNIT_SCALE)} : {}),
                ...(config.sensor ? {sensor: true} : {}),
                ...(config.hiddenMode && config.hiddenMode !== 'keep' ? {whenHidden: config.hiddenMode} : {})
            };
            if (config.type === 'character') {
                const s = c.characters.states.get(entry.id);
                if (s) out.character = {grounded: !!s.grounded, ...(s.inWater ? {inWater: true} : {}),
                    ...(s.climb ? {climbing: true} : {}), facing: s.facing ?? 1, vx: round(s.vx), vy: round(s.vy)};
            }
        }
        const soft = target && c.softTargets.entries.get(target.id);
        if (soft) out.soft = {kind: soft.record.config.kind, name: soft.record.config.name,
            nodes: soft.record.indices?.length ?? 0, ...(soft.record.waterSubmerged ? {submergedNodes: soft.record.waterSubmerged} : {})};
        if (target && c.pending.has(target.id)) out.pending = true;
        return Object.keys(out).length ? out : null;
    },
    agentDiagnostics({since = 0} = {}) {
        const c = this.controller,
            items = [];
        for (const error of c.currentErrors()) if (error.time >= since) items.push({kind: 'block-error', message: error.message,
            ...(error.target ? {target: error.target} : {}), ...(error.opcode ? {block: error.opcode} : {})});
        // Scratch 的老写法：本体藏起来、只放克隆体。物理默认「隐藏时照常」，本体还是一块实心的东西，停在原地挡路
        for (const entry of c.targets.values()) {
            const t = entry.target;
            if (!t || t.isOriginal === false || t.visible !== false || entry.record.config.type === 'character') continue;
            if ((entry.record.config.hiddenMode ?? 'keep') !== 'keep' || !entry.record.native?.isActive?.()) continue;
            if ((t.sprite?.clones?.length ?? 0) < 2) continue;
            const name = t.getName?.() ?? '?';
            items.push({kind: 'hidden-collides', target: name,
                message: `「${name}」的本体藏着但仍在参与碰撞（它的克隆体会撞上一堵看不见的墙）。把它的物理「隐藏时」设成「暂停」（物理.json whenHidden:"off"）`});
        }
        return items;
    }
};
