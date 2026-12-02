import {costumeIs} from '@gandi-engine/fx-core/src/costume-sources.js';
import {ID} from './id.js';
/*
 * 角色的内部 id：软体绑定、世界存档拿它认「是哪个角色」（角色改了名、克隆体同名，名字不够用）。
 *
 * **只放在内存里**（下面这张表），不写进角色的 extensionStorage —— 积木不往作品里写东西，这一条没有例外。
 * 所以它只在这一次打开作品期间有效：重开之后对不上了，resolveTargetReference 退回按角色名认。
 *
 * 更早的版本把它写在 `extensionStorage[扩展 id].targetRef` 里。作品里已经存着的照样读（老作品存着的
 * 软体、身体靠它认回角色），只是不再新写。存档只留作品用到的扩展的那一格，所以那个键就是扩展 id。
 */
const KEY = ID;
/** 角色 → 这一次打开期间现发的 id。跟着角色对象走，换了作品自己就没了。 */
const issued = new WeakMap();
const valid = id => typeof id === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(id);
export function normalizePersistentId(id) {
    if (id === undefined || id === '') return '';
    if (!valid(id)) throw Error('角色持久引用无效');
    return id;
}
/** 作品里存着的那个（更早的版本写的）。只读。 */
const storedPersistentId = target => {
    const id = target?.extensionStorage?.[KEY]?.targetRef;
    return valid(id) ? id : '';
};
export const targetPersistentId = target => (target && issued.get(target)) || storedPersistentId(target);
const originals = runtime => (runtime.targets || []).filter(t => t.isOriginal !== false && !t.isStage);
const nameOf = target => target.getName?.() || target.sprite?.name || '';
export function ensureTargetReference(target, runtime = {targets: [target]}) {
    if (!target || target.isStage || target.isOriginal === false) throw Error('只有原角色可以建立持久引用');
    let id = targetPersistentId(target);
    // 没有，或者和别的角色撞了（复制角色会把存着的那一格一起复制过去）：现发一个，只记在内存里
    if (!id || originals(runtime).some(t => t !== target && targetPersistentId(t) === id)) {
        id = 'target:' + globalThis.crypto.randomUUID();
        issued.set(target, id);
    }
    return {name: nameOf(target), stage: false, persistentId: id};
}
export function resolveTargetReference(runtime, reference, {legacy = true} = {}) {
    if (!reference || reference.stage) throw Error('物理角色引用无效');
    const id = normalizePersistentId(reference.persistentId),
        targets = originals(runtime);
    const byId = id ? targets.filter(t => targetPersistentId(t) === id) : [];
    /*
     * 按 id 找不到就按角色名：id 是现发的、只在内存里，把世界存档串存进变量、重开作品再读时已经对不上了。
     * 名字也对不上（改过名）就是认不回来，下面照旧报「角色不存在」。
     */
    const matches = byId.length ? byId : legacy ? targets.filter(t => nameOf(t) === reference.name) : [];
    if (matches.length !== 1)
        throw Error(
            matches.length ? '角色引用不唯一：' + reference.name : '物理对象引用的角色不存在：' + reference.name
        );
    return matches[0];
}
const softTargetReference = b => ({name: b.targetName, stage: false, persistentId: b.persistentId});
export function resolveSoftTarget(runtime, b) {
    if (b.transient) {
        const target = (runtime.targets || []).find(t => t.isOriginal === false && t.id === b.targetId);
        if (!target) throw Error('软体克隆引用已失效');
        return target;
    }
    return resolveTargetReference(runtime, softTargetReference(b));
}
export function sameSoftTarget(a, b) {
    return (
        a.transient === b.transient &&
        (a.transient
            ? a.targetId === b.targetId
            : a.persistentId || b.persistentId
              ? a.persistentId === b.persistentId
              : a.targetName === b.targetName)
    );
}

// Rebase only a source that originally belonged to the bound sprite. A
// separately selected sprite's costume keeps its own resource reference.
export function rebaseBoundCostume(source, reference, target) {
    if (typeof source !== 'string' || !source.startsWith('costume-ref:')) return source;
    let ref;
    try {
        ref = JSON.parse(decodeURIComponent(source.slice(12)));
    } catch {
        return source;
    }
    if (
        ref.stage ||
        (ref.targetId !== target.id &&
            ref.targetId !== reference.targetId &&
            ref.targetName !== (reference.name ?? reference.targetName))
    )
        return source;
    const costume =
        target.getCostumes?.().find(c => costumeIs(c, ref.costumeName)) ||
        target.getCostumes?.().find(c => ref.assetId && (c.assetId || c.asset?.assetId) === ref.assetId);
    if (!costume) return source;
    return (
        'costume-ref:' +
        encodeURIComponent(
            JSON.stringify({
                ...ref,
                targetId: target.id,
                targetName: target.getName?.() || target.sprite?.name || '',
                costumeName: costume.name
            })
        )
    );
}
