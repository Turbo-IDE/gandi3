/**
 * 「多莉 Pro」（witCat.dollyPro）的编译配置。
 *
 * 用到的积木都对着扩展源码核过是同步的（不返回 Promise、不让出、不改线程状态），声明 sync。
 * 「ID 的属性」「我的 ID」两块另有替身（fast）：一个单位由好几个克隆体拼成的作品里，每个部件
 * 每帧都要按 ID 取一遍主体的坐标和方向，一帧几千次。扩展的实现：
 *
 *   getClonePropertyWithID(e): t = getTargetByID(Cast.toString(e.ID)); return t ? propertyOfTarget(t, e.PROPERTY) : ""
 *   getTargetByID(id): IDtoTargets 里有（hasOwnProperty）就用它，否则去 runtime 里找再登记
 *   propertyOfTarget(t, p): 造型、名字、id、数据、特效这几项各有算法；其余 default 分支 t[p] ?? ""
 *   myID(e, util): getIDOfTarget(util.target) = 没登记就先登记，再返回 DollyPro.ID
 *
 * 替身只接 ID 是字符串、表里已有、属性走 default 分支的情况，以及已经登记过的「我的 ID」；
 * 其余交还给扩展。fastGuard 核对这些方法的源码哈希，扩展更新了就退回普通调用。
 */

type Args = Record<string, unknown>;
type Block = (args: Args, util: unknown) => unknown;
interface Dolly {
    IDtoTargets: Record<string, Record<string, unknown> | undefined>;
    accessTransfer: Record<string, unknown>;
    groupsOfClones: Record<string, unknown>;
}
interface Target {
    x: number;
    y: number;
    isOriginal: boolean;
    lookupVariableById: (id: string) => {type: string; value: unknown} | undefined;
}

const hasOwn = Object.prototype.hasOwnProperty;

/** propertyOfTarget 里不走 default 分支的属性。 */
const SPECIAL = new Set(['currentCostume', 'currentCostumeName', 'name', 'id', 'dataJSON', 'dataObj',
    'color', 'fisheye', 'whirl', 'pixelate', 'brightness', 'ghost', 'mosaic']);

const getClonePropertyWithID = (e: Args, util: unknown, ext: unknown, block: Block): unknown => {
    const id = e.ID;
    const property = e.PROPERTY;
    if (typeof id !== 'string' || typeof property !== 'string' || SPECIAL.has(property)) return block(e, util);
    const table = (ext as Dolly).IDtoTargets;
    if (!hasOwn.call(table, id)) return block(e, util);
    const target = table[id];
    if (!target) return block(e, util);
    const value = target[property];
    return value !== null && value !== undefined ? value : '';
};

/** IDtoTargets 里登记着的目标（getTargetByID 的第一个分支），没有就 null（交还）。 */
const known = (ext: unknown, id: unknown): Target | null => {
    if (typeof id !== 'string') return null;
    const table = (ext as Dolly).IDtoTargets;
    if (!hasOwn.call(table, id)) return null;
    return (table[id] as unknown as Target) || null;
};

/** getTargetXYDir 在 accessTransfer 没设 x / y 时读的就是目标自己的 x、y。 */
const plainXY = (ext: unknown): boolean => {
    const at = (ext as Dolly).accessTransfer;
    return !at.x && !at.y;
};

// isCloneOrIsOriginal(e, t): "clone" === e.TYPE ? !t.target.isOriginal : t.target.isOriginal —— 照抄。
const isCloneOrIsOriginal = (e: Args, util: unknown): unknown => {
    const target = (util as {target: Target}).target;
    return e.TYPE === 'clone' ? !target.isOriginal : target.isOriginal;
};

// ifCloneExists(e): !!getTargetByID(Cast.toString(e.ID))。
const ifCloneExists = (e: Args, util: unknown, ext: unknown, block: Block): unknown => {
    const id = e.ID;
    if (typeof id !== 'string') return block(e, util);
    const table = (ext as Dolly).IDtoTargets;
    return hasOwn.call(table, id) ? !!table[id] : block(e, util);
};

// getPrivateVarOfClone(e): t = getTargetByID(ID)；o = t.lookupVariableById(VAR) || 按名字找；list 转 JSON，否则 o.value。
const getPrivateVarOfClone = (e: Args, util: unknown, ext: unknown, block: Block): unknown => {
    const target = known(ext, e.ID);
    const name = e.VAR;
    if (target === null || typeof name !== 'string') return block(e, util);
    const variable = target.lookupVariableById(name);
    if (!variable || variable.type === 'list') return block(e, util);
    return variable.value;
};

// infoBetweenCloneAndPoint(e)：dis = sqrt(pow(g - l, 2) + pow(p - c, 2))；
// dir = atan((g - l) / (p - c)) / PI * 180 + (c > p ? 180 : 0)，大于 180 减 360。其余菜单交还。
const infoBetweenCloneAndPoint = (e: Args, util: unknown, ext: unknown, block: Block): unknown => {
    const menu = e.MENU;
    const g = e.X;
    const p = e.Y;
    if ((menu !== 'dis' && menu !== 'dir') || typeof g !== 'number' || typeof p !== 'number' ||
        g !== g || p !== p || !plainXY(ext)) {
        return block(e, util);
    }
    const target = known(ext, e.ID);
    if (target === null) return block(e, util);
    const l = target.x;
    const c = target.y;
    if (menu === 'dis') return Math.sqrt(Math.pow(g - l, 2) + Math.pow(p - c, 2));
    let h = Math.atan((g - l) / (p - c)) / Math.PI * 180 + (c > p ? 180 : 0);
    if (h > 180) h -= 360;
    return h;
};

// calcDistanceToClone(e, t)：a = getTargetByID(ID)；a ? calcInfoBetweenTargets(t.target, a, MENU) : 0。
//   dis: sqrt(pow(s - r, 2) + pow(l - a, 2))，dir: atan((s - r) / (l - a)) / PI * 180 + (a > l ? 180 : 0)，大于 180 减 360。
const calcDistanceToClone = (e: Args, util: unknown, ext: unknown, block: Block): unknown => {
    const menu = e.MENU;
    if ((menu !== 'dis' && menu !== 'dir') || !plainXY(ext)) return block(e, util);
    const other = known(ext, e.ID);
    if (other === null) return block(e, util);
    const self = (util as {target: Target}).target;
    const r = self.x;
    const a = self.y;
    const s = other.x;
    const l = other.y;
    if (menu === 'dis') return Math.sqrt(Math.pow(s - r, 2) + Math.pow(l - a, 2));
    let c = Math.atan((s - r) / (l - a)) / Math.PI * 180 + (a > l ? 180 : 0);
    if (c > 180) c -= 360;
    return c;
};

// isTouchingClone(e, t) → targetTouchingClone(t.target, MENU, Cast.toString(VALUE))：没有这个分组时
// getClonesOfGroupOrSprite 返回 undefined，结果是 false；有分组就要走渲染器，交还。
const isTouchingClone = (e: Args, util: unknown, ext: unknown, block: Block): unknown => {
    const value = e.VALUE;
    if (e.MENU !== 'group' || typeof value !== 'string') return block(e, util);
    return (ext as Dolly).groupsOfClones[value] ? block(e, util) : false;
};

const myID = (e: Args, util: unknown, _ext: unknown, block: Block): unknown => {
    const target = (util as {target?: {DollyPro?: {ID: unknown}}}).target;
    const dolly = target && target.DollyPro;
    return dolly ? dolly.ID : block(e, util);
};

/** 写替身时的扩展版本：下列方法源码的 FNV-1a 哈希。 */
const KNOWN = '18e0c695';
const METHODS = ['getClonePropertyWithID', 'getTargetByID', 'propertyOfTarget', 'myID', 'getIDOfTarget',
    'isCloneOrIsOriginal', 'ifCloneExists', 'getPrivateVarOfClone', '_lookUpPrivateVarByIdOrName', 'returnList',
    'infoBetweenCloneAndPoint', 'calcDistanceToClone', 'calcInfoBetweenTargets', 'calcDistanceBetweenTargets',
    'calcDirectionBetweenTargets', 'getTargetXYDir', 'isTouchingClone', 'targetTouchingClone',
    'getClonesOfGroupOrSprite', 'getGroupByName'];

const fnv = (s: string): string => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    return h.toString(16);
};

const fastGuard = (ext: unknown): boolean => fnv(METHODS.map(n => {
    const f = ext && (ext as Record<string, unknown>)[n];
    return typeof f === 'function' ? f.toString() : `<missing ${n}>`;
}).join('\n')) === KNOWN;

const sync = {sync: true};

export default {
    id: 'witCat.dollyPro',
    fastGuard,
    blocks: {
        addOrRemoveMyselfFromGroup: sync,
        calcDistanceToClone: {sync: true, fast: calcDistanceToClone},
        createCloneAndSpecifyID: sync,
        getClonePropertyWithID: {sync: true, fast: getClonePropertyWithID},
        getJustCreatedCloneID: sync,
        getNearestClone: sync,
        getPrivateVarOfClone: {sync: true, fast: getPrivateVarOfClone},
        ifCloneExists: {sync: true, fast: ifCloneExists},
        infoBetweenCloneAndPoint: {sync: true, fast: infoBetweenCloneAndPoint},
        isCloneOrIsOriginal: {sync: true, fast: isCloneOrIsOriginal},
        isTouchingClone: {sync: true, fast: isTouchingClone},
        myID: {sync: true, fast: myID},
        presetPropertyForTheNextClone: sync,
        presetVarForTheNextClone: sync,
        setCloneProperty: sync,
        setOrChangeMyValueWithKey: sync,
        setPrivateVarOfClone: sync
    }
};
