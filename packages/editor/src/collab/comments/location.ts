/** 历史位置必须按完整 id 匹配，Scratch id 自身也可能含冒号和斜杠。 */
import {engine} from '@/vm/engine';
import {readWhere, type Where} from '../where';
import type {Anchor} from './model';

export const locationFor = (anchor: Anchor): Where => {
    const where = readWhere();
    where.focus = anchor.key || where.focus;
    const targets = engine.vm.runtime.scenes?.allOriginalTargets?.() ?? engine.vm.runtime.targets;
    for (const target of targets) {
        const id = String(target.id);
        const blockPrefix = `blocks:${id}/`;
        if (anchor.key.startsWith(blockPrefix)) {
            where.target = id;
            where.page = anchor.key.slice(blockPrefix.length);
        } else if (target.getCostumes?.().some((c: {id: string}) => `paint:${c.id}` === anchor.key)) {
            where.target = id;
            where.costume = anchor.key.slice('paint:'.length);
        } else {
            const sound = target.getSounds?.().find((s: {id: string}) =>
                anchor.key === `wave:${id}/${s.id}` || anchor.key === `arrange:${s.id}`);
            if (sound) {
                where.target = id;
                where.sound = String(sound.id);
            } else if (anchor.target !== id) {
                continue;
            } else {
                where.target = id;
            }
        }
        // 跨场景角色保留发送时的编辑场景，不把 '*' 当作场景 id。
        if (typeof target.sceneId === 'string' && target.sceneId !== '*') {
            where.scene = target.sceneId;
        }
        break;
    }
    return JSON.parse(JSON.stringify(where)) as Where;
};
