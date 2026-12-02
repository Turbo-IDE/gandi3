/**
 * 「更多数据类型」（moreDataTypes）的编译配置。
 *
 * 用到的积木都是同步的，声明 sync 让用到它们的自制积木能内联。取 / 设对象属性这两块另有
 * 替身（fast）：这两块在对象当状态用的作品里一帧能调上万次，扩展自己的实现每次都要把
 * 动态参数收成数组、用 Babel 的 slicedToArray 解构返回值，开销是积木本身的好几倍。替身只
 * 接最常见的形状 —— 对象已经是 SafeObject、里面是普通对象（不是数组）、最多往下一层、
 * 取到的是普通值 —— 其余一律交还给扩展。每一步都对着扩展源码写：
 *
 *   getPropOfObject(e):
 *     t = __getObjByNameOrObj(e.NAME_OR_OBJ)       对象就 getActualObject，非对象查表 / 解析 JSON
 *     [a, i] = __getDeepestObjAndProp(t, [DYNAMIC_ARGS1, …], e.PROP)
 *     return a ? anythingToSCArg(a[i]) : ""
 *   __getDeepestObjAndProp 往下走一层：数组要换算下标（交还）；取到的不是对象就返回 [null, ""]；
 *     是普通对象且原型不为 null 时会把它的原型改成 null（有副作用，交还）。
 *   anythingToSCArg(v) = toSafeObject(v ?? "")：基本类型原样，SafeObject 原样，别的对象要包一层（交还）。
 *
 * 替身是扩展逻辑的一份拷贝，所以只在扩展还是写它时那个版本时装上：fastGuard 把相关方法的
 * 源码做哈希，和下面记的值比。扩展更新了就自动退回普通调用。
 */

type Args = Record<string, unknown>;
type Block = (args: Args, util: unknown) => unknown;

interface SafeObjectLike extends String {
    value: unknown;
}

const hasOwn = Object.prototype.hasOwnProperty;

/** SafeObject.isSafeObjectLike：`e instanceof String && "value" in e`。 */
const isSafeObjectLike = (v: unknown): v is SafeObjectLike => v instanceof String && 'value' in v;

/*
 * 下面两个函数一帧要跑上万次，所以写成不分配任何东西的直线代码：
 *
 * 1. NAME_OR_OBJ 必须是 SafeObject，里面是普通对象（不是数组）——对应 __getObjByNameOrObj 的对象分支，
 *    以及 __getDeepestObjAndProp 第一层的数组判断。
 * 2. 动态参数：扩展按 DYNAMIC_ARGS1、2… 连续收集，遇到缺的就停。DYNAMIC_ARGS1 缺失或为 undefined 时
 *    不往下走（扩展在第一个 undefined 处就返回）；有 DYNAMIC_ARGS1 且还有 DYNAMIC_ARGS2 的交还。
 * 3. 往下一层：取到的不是对象，扩展返回 [null, ""]（取属性得 ""）；是数组要换算下标、原型不为 null
 *    会被改成 null，这两种交还。
 */

const getPropOfObject = (e: Args, util: unknown, _ext: unknown, block: Block): unknown => {
    const o = e.NAME_OR_OBJ;
    if (!isSafeObjectLike(o)) return block(e, util);
    let a = o.value as Record<string, unknown>;
    if (typeof a !== 'object' || a === null || Array.isArray(a)) return block(e, util);
    let i = e.PROP as string;
    if (hasOwn.call(e, 'DYNAMIC_ARGS1')) {
        const l = e.DYNAMIC_ARGS1 as string;
        if (l !== undefined) {
            if (hasOwn.call(e, 'DYNAMIC_ARGS2')) return block(e, util);
            let next = a[i];
            if (isSafeObjectLike(next)) next = next.value;
            if (typeof next !== 'object' || next === null) return '';
            if (Array.isArray(next) || Object.getPrototypeOf(next) !== null) return block(e, util);
            a = next as Record<string, unknown>;
            i = l;
        }
    }
    const v = a[i];
    if (v === undefined || v === null) return '';
    if (typeof v !== 'object') return v;
    if (isSafeObjectLike(v)) return v;
    return block(e, util);
};

/**
 * setPropOfObject(e)：t = __getObjByNameOrObj(NAME_OR_OBJ, autoCreate)，[a, i] =
 * __getDeepestObjAndProp(t, dyn, PROP, autoCreate)，a && __setDataByOption(a, i, OP, VALUE)。
 * 替身只接 OP 为 set、路径上的对象都已存在的情况（autoCreate 只在要新建时才起作用）。
 */
const setPropOfObject = (e: Args, util: unknown, _ext: unknown, block: Block): unknown => {
    if (e.OP !== 'set') return block(e, util);
    const o = e.NAME_OR_OBJ;
    if (!isSafeObjectLike(o)) return block(e, util);
    let a = o.value as Record<string, unknown>;
    if (typeof a !== 'object' || a === null || Array.isArray(a)) return block(e, util);
    let i = e.PROP as string;
    if (hasOwn.call(e, 'DYNAMIC_ARGS1')) {
        const l = e.DYNAMIC_ARGS1 as string;
        if (l !== undefined) {
            if (hasOwn.call(e, 'DYNAMIC_ARGS2')) return block(e, util);
            let next = a[i];
            if (isSafeObjectLike(next)) next = next.value;
            if (typeof next !== 'object' || next === null || Array.isArray(next) ||
                Object.getPrototypeOf(next) !== null) {
                return block(e, util);
            }
            a = next as Record<string, unknown>;
            i = l;
        }
    }
    a[i] = e.VALUE;
    return undefined;
};

/**
 * 写替身时的扩展版本：下面 METHODS / STATICS 列的那些方法的源码（`Function.prototype.toString`）按顺序拼起来，做 FNV-1a 哈希。
 * 扩展改了其中任何一个方法，哈希就变，替身不再装上（退回扩展自己的实现）；换扩展版本、替身逻辑跟着改完之后，才来更新这个值。
 */
export const FAST_GUARD_HASH = 'eb13b2a5';
const KNOWN = FAST_GUARD_HASH;
const METHODS = ['getPropOfObject', 'setPropOfObject', '__getObjByNameOrObj', '__getDeepestObjAndProp',
    '__setDataByOption', 'anythingToSCArg'];
const STATICS = ['isSafeObjectLike', 'getActualObject', 'toSafeObject'];

const fnv = (s: string): string => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    return h.toString(16);
};

const sourceOf = (o: unknown, names: string[]): string => names.map(n => {
    const f = o && (o as Record<string, unknown>)[n];
    return typeof f === 'function' ? f.toString() : `<missing ${n}>`;
}).join('\n');

const fastGuard = (ext: unknown, runtime: {SafeObject?: unknown}): boolean =>
    fnv(`${sourceOf(ext, METHODS)}\n${sourceOf(runtime.SafeObject, STATICS)}`) === KNOWN;

const sync = {sync: true};

/*
 * 扩展里其余的积木：列表、临时数据、类型判断、配置命令、对旧作品留着的隐藏积木。逐个对着扩展源码核过：没有
 * Promise、没有 async / await、不调 util.yield / startBranch（整份 moreDataTypes.js 里一处都没有），所以和上面
 * 十块一样声明 sync，让用到它们的自制积木能内联。不写 fast：这些积木每次调用的开销本来就小，没有哪一块像
 * 取 / 设属性那样一帧上万次。数目：原有 10 块 + 下面 SYNC_ONLY 的 47 块 = 线上版全部 57 块；集市版再加 15 块 = 72 块 sync
 * （集市版共 87 块 = 72 块 sync + 7 块 lambda / 循环积木 + 8 块参数 reporter）。
 *
 * 配置命令（setAutoCreate 等）会写舞台上的配置注释（storeExtConfig → target.createComment、emitProjectChanged），
 * 都是同步调用。getScratchList / setScratchList 读 util.target 的变量，也是同步的。
 */
const SYNC_ONLY = ['JSONOf', 'typeOf', 'checkType', 'strictlyEqual',
    'deleteAllTempData', 'listAllData', 'delTempData', 'ifTempDataExist', 'setTempData', 'getTempData', 'getCountOfTempData',
    'delPropOfObject', 'setPropOfObjectAndReturn', 'createObjFromKeyValue', 'getAllProperties', 'getSubObject', 'clear',
    'setProtoOfObj', 'newEmptyObjOrArray', 'createOrClearObject', 'createOrClearList', 'createListWithLength',
    'addItemToList', 'addItemToList2', 'addItemToListAndReturn', 'insertItemIntoList', 'setItemOfList', 'delItemOfList',
    'getItemOfList', 'lengthOfList', 'ifListItemExist', 'getListItemIdxByItem', 'indexOf', 'pop', 'mergeList', 'slice',
    'split', 'join', 'opList', 'sortListByProp', 'getScratchList', 'setScratchList',
    'setAutoCreate', 'setShowPrefix', 'allowInputJSON', 'indexStart', 'setCase'];

export default {
    id: 'moreDataTypes',
    fastGuard,
    blocks: {
        ...Object.fromEntries(SYNC_ONLY.map(opcode => [opcode, sync])),
        copyFrom: sync,
        getNewList: sync,
        getNewObject: sync,
        getObjFromJson: sync,
        getPropOfObject: {sync: true, fast: getPropOfObject},
        getPropOfObjectByIdx: sync,
        ifObjectPropExist: sync,
        mergeObject: sync,
        setPropOfObject: {sync: true, fast: setPropOfObject},
        sizeOfObject: sync
    }
};

/*
 * 集市版「高级数据结构 v1.6.0（预览版）」（扩展 id `test.moreDataTypes`，1.6.18 实测）：是上面这份的超集，多出 22 块
 * 积木加 8 块可再生参数 reporter。多出来的积木里，下面这些逐个对着扩展源码核过：只调同步函数（_toSet、_mergeSet、
 * _addToSet、_flat、_splitToObj、getPropByPath……整份源码里的 Promise / async 只有加载 JSONPath 库的 import，
 * 积木本身不碰；getByJsonPath 在库没加载好时返回空串），声明 sync：
 *   equivalent、flat、findByProp、splitToObj、joinObj、getPropByPath、getByJsonPath、merge、getNewSet、toSet、
 *   mergeSet、createOrClearSet、addToSet、removeFromSet、allowNegIdx。
 *
 * 不声明的：mapList、reduceList、someAll、findInList、listFrom、sortListByRule 是 lambda 积木（扩展自己的编译补丁里
 * `script.yields = true`，解释执行靠线程上的内联执行），forEachWithObj 是循环（util.startBranch），它们都会让出，
 * 声明 sync 就错了；8 个参数 reporter（index、item、accValue、curValue、valueA、valueB、forEachKey、forEachValue）只读
 * 线程上的参数栈，也不声明。快路径（fast）不带：替身是对着旧版源码写的，集市版的哈希对不上，用不上。
 */
const MARKET_SYNC = [...SYNC_ONLY, 'copyFrom', 'getNewList', 'getNewObject', 'getObjFromJson', 'getPropOfObject',
    'getPropOfObjectByIdx', 'ifObjectPropExist', 'mergeObject', 'setPropOfObject', 'sizeOfObject',
    'equivalent', 'flat', 'findByProp', 'splitToObj', 'joinObj', 'getPropByPath', 'getByJsonPath', 'merge', 'getNewSet', 'toSet',
    'mergeSet', 'createOrClearSet', 'addToSet', 'removeFromSet', 'allowNegIdx'];

export const marketProfile = {
    id: 'test.moreDataTypes',
    blocks: Object.fromEntries(MARKET_SYNC.map(opcode => [opcode, sync]))
};
