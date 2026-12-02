/**
 * 变量里存的不是数字、文本时，怎么说它是什么、怎么展开。
 *
 * Scratch 的变量照理只放数字和文本，但扩展会往里放别的：
 * - 高级数据结构（moreDataTypes）的 `SafeObject`：继承 `String`、真值在 `.value` 上的对象 / 列表，
 *   当字符串用时是一串 JSON，所以监视器和积木都认得它；
 * - 有的扩展直接放 JS 的对象、数组、Map、Set。
 *
 * 认法的先后：先问扩展自己注册的 `describeValue`（providers.ts），再用这里内置的几种。认出来的
 * 值在表里显示成「对象 { 3 个键 }」，在检查器里是一棵只读的树。
 */
import {tm} from '@/i18n';
import {describeByProviders, type ValueShape} from './providers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export const isSafeObjectLike = (v: unknown): boolean =>
    v instanceof String && 'value' in (v as Any) && typeof (v as Any).value === 'object' && (v as Any).value !== null;

const entriesOf = (obj: Any): [string | number, unknown][] => {
    if (Array.isArray(obj)) {
        return obj.map((x, i) => [i, x]);
    }
    if (obj instanceof Map) {
        return [...obj.entries()].map(([k, x]) => [String(k), x]);
    }
    if (obj instanceof Set) {
        return [...obj.values()].map((x, i) => [i, x]);
    }
    return Object.keys(obj).map(k => [k, obj[k]]);
};

/** 类型名在画的地方用 t() 翻。 */
export const SHAPE_TYPE = {
    object: tm('对象'),
    array: tm('列表'),
    map: tm('映射'),
    set: tm('集合')
};

/** 认得就返回它的样子，认不得（数字、文本、空）返回 null。 */
export const describeValue = (v: unknown): ValueShape | null => {
    if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean') {
        return null;
    }
    if (typeof v === 'string') {
        return null;
    }
    const custom = describeByProviders(v);
    if (custom) {
        return custom;
    }
    if (isSafeObjectLike(v)) {
        const inner = (v as Any).value;
        return {type: Array.isArray(inner) ? SHAPE_TYPE.array : SHAPE_TYPE.object, children: entriesOf(inner)};
    }
    if (typeof v !== 'object') {
        return null;
    }
    if (v instanceof String || v instanceof Number || v instanceof Boolean) {
        return null;
    }
    if (Array.isArray(v)) {
        return {type: SHAPE_TYPE.array, children: entriesOf(v)};
    }
    if (v instanceof Map) {
        return {type: SHAPE_TYPE.map, children: entriesOf(v)};
    }
    if (v instanceof Set) {
        return {type: SHAPE_TYPE.set, children: entriesOf(v)};
    }
    return {type: SHAPE_TYPE.object, children: entriesOf(v)};
};

/**
 * 转成普通的 JSON 值给树看（只读）。嵌套的结构照样认；层数、项数有上限，环引用写成「（循环引用）」，
 * 几万项的对象不会把面板卡死。
 */
export const toPlain = (v: unknown, depth = 0, seen = new Set<unknown>()): Any => {
    const shape = describeValue(v);
    if (!shape) {
        if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
            return v;
        }
        return v === undefined ? null : String(v);
    }
    if (seen.has(v) || depth > 12) {
        return '…';
    }
    seen.add(v);
    const kids = (shape.children ?? []).slice(0, 2000);
    const arrayLike = kids.every(([k], i) => k === i);
    if (arrayLike) {
        return kids.map(([, x]) => toPlain(x, depth + 1, seen));
    }
    const out: Record<string, Any> = {};
    for (const [k, x] of kids) {
        out[String(k)] = toPlain(x, depth + 1, seen);
    }
    return out;
};
