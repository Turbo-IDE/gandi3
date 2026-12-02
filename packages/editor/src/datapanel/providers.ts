/**
 * 扩展往数据面板里加数据的口子：`Scratch.gandi.data.registerProvider(provider)`。
 *
 * 数据面板不可能给每个扩展都写一份适配，所以反过来：扩展自己说「我有哪些数据」。三种：
 *
 * - `fields`：给每个角色 / 克隆体多几样可看的东西（多莉 Pro 的克隆体 ID、物理扩展的速度……）。
 *   在「角色」页的实例表里是列，在实例详情里是一节。
 * - `values`：扩展自己的一批全局数据（世界里有几个刚体、当前存档槽……）。在「变量」页里是一个
 *   以扩展命名的分组，只读。
 * - `describeValue`：认得自己的值类型（高级数据结构的对象、自定义类的实例）。变量里存着这种值时，
 *   面板显示成可以展开的结构，不再是一串 `[object Object]`。
 *
 * 注册表放在编辑器这一侧、和面板开没开无关：扩展通常在加载时就注册，那时面板可能还没打开过。
 * 每个回调都在 try 里调，扩展的回调抛错只影响它自己那一格，不会把面板弄坏。
 *
 * 内置的两个（多莉 Pro、高级数据结构）也走这一套，见本文件末尾。
 */

import {tm} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface DataField {
    /** 在这个扩展里唯一。 */
    id: string;
    /** 列标题 / 字段名。 */
    label: string;
    /** 读值。`target` 是角色本体或克隆体（VM 的 RenderedTarget）。返回 undefined 表示这一项没有。 */
    get: (target: Any) => unknown;
    /** 可选：能改的话给一个写回的函数，面板里双击就能改。 */
    set?: (target: Any, value: unknown) => void;
}

export interface DataValue {
    id: string;
    label: string;
    value: unknown;
}

export interface ValueShape {
    /** 显示在值前面的类型名，比如「对象」「列表」「向量」。 */
    type: string;
    /** 一行摘要，比如「{ 3 个键 }」。不给就按 children 的个数说。 */
    summary?: string;
    /** 展开后的子项：[键, 值]。值可以又是能描述的结构。 */
    children?: [string | number, unknown][];
}

export interface DataProvider {
    /** 一般用扩展 id。同一个 id 再注册一次会替换掉上一次的。 */
    id: string;
    /** 面板里显示的名字。 */
    name: string;
    /** 只对哪些角色给字段（按角色名）；不给就是全部。 */
    sprites?: string[];
    fields?: DataField[] | ((target: Any) => DataField[]);
    values?: () => DataValue[];
    describeValue?: (value: unknown) => ValueShape | null | undefined;
}

export interface Registration {
    dispose: () => void;
}

const providers = new Map<string, DataProvider>();
const subs = new Set<() => void>();
let version = 0;

const emit = (): void => {
    version++;
    for (const fn of [...subs]) {
        try {
            fn();
        } catch (err) {
            console.warn('[datapanel] provider listener', err);
        }
    }
};

const warned = new Set<string>();
const warnOnce = (key: string, err: unknown): void => {
    if (!warned.has(key)) {
        warned.add(key);
        console.warn(`[datapanel] 数据提供方 ${key} 出错，这一项先不显示`, err);
    }
};

/** 扩展调的那个。参数不对时抛错（这是写扩展时就该发现的问题）。 */
export const registerProvider = (provider: DataProvider): Registration => {
    if (!provider || typeof provider !== 'object' || typeof provider.id !== 'string' || !provider.id) {
        throw new TypeError('Scratch.gandi.data.registerProvider：provider 需要一个非空的 id'); // @i18n-ignore
    }
    const p: DataProvider = {...provider, name: String(provider.name || provider.id)};
    providers.set(p.id, p);
    emit();
    return {
        dispose: () => {
            if (providers.get(p.id) === p) {
                providers.delete(p.id);
                emit();
            }
        }
    };
};

export const subscribeProviders = (fn: () => void): (() => void) => {
    subs.add(fn);
    return () => {
        subs.delete(fn);
    };
};

export const providersVersion = (): number => version;

export const allProviders = (): DataProvider[] => [...providers.values()];

/** 这个角色 / 克隆体能多看哪些字段（各扩展的拼在一起，id 加上扩展前缀免得撞）。 */
export const fieldsFor = (target: Any): (DataField & {key: string; provider: string})[] => {
    const out: (DataField & {key: string; provider: string})[] = [];
    if (!target) {
        return out;
    }
    const spriteName = target.sprite?.name;
    for (const p of providers.values()) {
        if (!p.fields || (p.sprites && !p.sprites.includes(spriteName))) {
            continue;
        }
        let list: DataField[] = [];
        try {
            list = typeof p.fields === 'function' ? p.fields(target) ?? [] : p.fields;
        } catch (err) {
            warnOnce(p.id, err);
            continue;
        }
        for (const f of list) {
            if (f && typeof f.id === 'string' && typeof f.get === 'function') {
                out.push({...f, key: `${p.id}:${f.id}`, provider: p.name});
            }
        }
    }
    return out;
};

export const readField = (f: DataField & {key: string}, target: Any): unknown => {
    try {
        return f.get(target);
    } catch (err) {
        warnOnce(f.key, err);
        return undefined;
    }
};

export const valuesOf = (p: DataProvider): DataValue[] => {
    if (!p.values) {
        return [];
    }
    try {
        const list = p.values();
        return Array.isArray(list) ? list.filter(v => v && typeof v.id === 'string') : [];
    } catch (err) {
        warnOnce(p.id, err);
        return [];
    }
};

/** 扩展认不认得这个值。先问注册的扩展，再用内置的认法（见 values.ts）。 */
export const describeByProviders = (value: unknown): ValueShape | null => {
    for (const p of providers.values()) {
        if (!p.describeValue) {
            continue;
        }
        try {
            const shape = p.describeValue(value);
            if (shape && typeof shape === 'object' && typeof shape.type === 'string') {
                return shape;
            }
        } catch (err) {
            warnOnce(p.id, err);
        }
    }
    return null;
};

/* ---- 内置：多莉 Pro ------------------------------------------------------------ */

/**
 * 多莉 Pro（witCat.dollyPro）给每个克隆体挂一份 `target.DollyPro = {ID, extraData, isInGroup}`：
 * 多莉 ID、键值数据、所在分组。没装这个扩展时角色身上没有这个字段，这几列自然是空的，
 * 所以不必判断扩展装没装。键值数据的键每个克隆体可能不一样，按这一个实例自己的键出字段。
 */
const dollyFields = (target: Any): DataField[] => {
    const d = target?.DollyPro;
    if (!d || typeof d !== 'object') {
        return [];
    }
    const out: DataField[] = [
        {id: 'id', label: tm('多莉 ID'), get: tg => tg?.DollyPro?.ID},
        {
            id: 'groups',
            label: tm('多莉分组'),
            get: tg => Object.keys(tg?.DollyPro?.isInGroup ?? {}).filter(k => tg.DollyPro.isInGroup[k]).join('、')
        }
    ];
    for (const key of Object.keys(d.extraData ?? {})) {
        out.push({
            id: `kv:${key}`,
            label: key,
            get: tg => tg?.DollyPro?.extraData?.[key],
            set: (tg, v) => {
                if (tg?.DollyPro?.extraData) {
                    tg.DollyPro.extraData[key] = v;
                }
            }
        });
    }
    return out;
};

registerProvider({id: 'witCat.dollyPro', name: '多莉 Pro', fields: dollyFields}); // @i18n-ignore
