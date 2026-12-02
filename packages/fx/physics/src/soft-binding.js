import {poseMatrix, softTargetPose} from './soft-transform.js';
import {normalizePersistentId, ensureTargetReference} from './target-reference.js';
import {copy} from './config.js';

const number = (value, key, min = -1e7, max = 1e7) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
        throw Error('软体绑定参数无效：' + key);
    return value;
};
const string = (value, key, maximum = 4096) => {
    if (typeof value !== 'string' || !value || value.length > maximum) throw Error('软体绑定参数无效：' + key);
    return value;
};
export const rawTargetScale = t => Array.from(t.size2d || t._size2d || [t.size ?? 100, t.size ?? 100]);
export const captureSoftTarget = t => ({
    x: t.x,
    y: t.y,
    direction: t.direction,
    size: t.size,
    size2d: rawTargetScale(t),
    rotationStyle: t.rotationStyle || 'all around',
    visible: t.visible !== false,
    costume: t.getCostumes?.()[t.currentCostume]?.name || '',
    costumeAssetId: t.getCostumes?.()[t.currentCostume]?.assetId || ''
});
export function normalizeSoftSource(v = {}) {
    const source = string(v.source ?? 'costume:current', 'source');
    if (!source.startsWith('costume:') && !source.startsWith('costume-ref:')) throw Error('角色软体需要造型来源');
    const followCostume = v.followCostume ?? source === 'costume:current';
    if (typeof followCostume !== 'boolean') throw Error('跟随造型需要开启或关闭');
    return {
        source,
        followCostume,
        spacing: number(v.spacing ?? 16, 'spacing', 1, 10000),
        threshold: number(v.threshold ?? 0.1, 'threshold', 0, 1),
        precision: number(v.precision ?? 0, 'precision', 0, 1000)
    };
}
const pose = input => {
    const p = {};
    for (const key of ['x', 'y', 'direction', 'scaleX', 'scaleY']) p[key] = number(input?.[key], key);
    poseMatrix(p);
    return p;
};
const state = input => {
    if (!input || typeof input !== 'object') throw Error('软体角色快照无效');
    const s = {};
    for (const key of ['x', 'y', 'direction', 'size']) s[key] = number(input[key], key);
    if (!Array.isArray(input.size2d) || input.size2d.length !== 2) throw Error('软体角色缩放快照无效');
    s.size2d = input.size2d.map(v => number(v, 'size2d'));
    s.rotationStyle = input.rotationStyle;
    if (!['all around', 'left-right', "don't rotate"].includes(s.rotationStyle)) throw Error('软体角色旋转模式无效');
    if (typeof input.visible !== 'boolean') throw Error('软体角色可见性无效');
    s.visible = input.visible;
    s.costume = string(input.costume, 'costume');
    s.costumeAssetId = typeof input.costumeAssetId === 'string' ? input.costumeAssetId : '';
    return s;
};
export function normalizeSoftBinding(input) {
    if (input == null) return null;
    if (input.version !== 1) throw Error('软体绑定版本无效');
    const b = {
        version: 1,
        ...normalizeSoftSource(input),
        targetName: string(input.targetName, 'targetName', 512),
        targetId: typeof input.targetId === 'string' ? input.targetId : '',
        transient: input.transient ?? false,
        ...(input.persistentId !== undefined && input.persistentId !== ''
            ? {persistentId: normalizePersistentId(input.persistentId)}
            : {})
    };
    if (typeof b.transient !== 'boolean' || (b.transient && !b.targetId)) throw Error('软体克隆绑定无效');
    b.referencePose = pose(input.referencePose);
    b.pose = pose(input.pose ?? input.referencePose);
    b.initialTarget = state(input.initialTarget);
    b.targetState = state(input.targetState ?? input.initialTarget);
    return b;
}
export function createSoftBinding(target, source, runtime) {
    const p = softTargetPose(target),
        s = captureSoftTarget(target);
    const persistentId = target.isOriginal === false ? '' : ensureTargetReference(target, runtime).persistentId;
    return normalizeSoftBinding({
        version: 1,
        ...source,
        targetName: target.getName?.() || target.sprite?.name,
        targetId: target.id,
        persistentId,
        transient: target.isOriginal === false,
        referencePose: p,
        pose: p,
        initialTarget: s,
        targetState: s
    });
}
export function serializeSoftBinding(binding, runtime) {
    if (!binding) return undefined;
    const b = copy(binding);
    if (!runtime) {
        b.pose = copy(b.referencePose);
        b.targetState = copy(b.initialTarget);
        if (!b.transient) b.targetId = '';
    }
    return b;
}
