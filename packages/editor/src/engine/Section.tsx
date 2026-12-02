import React, {useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {ColourField, NumberField, Segmented, Select} from '@/paint2/ui/bits';
import '@/paint2/ui/paint2.css';
import './engine.css';
import {engine} from '@/vm/engine';
import * as reg from './registry';
import * as objects from './objects';
import {openRigPage} from './rigSession';
import {ErrorBoundary} from './ErrorBoundary';
import {stats} from './stats';
import {registerRigCommands} from './keys';
import {TextRow} from './TextRow';
import {Icon} from './icons';
import type {Any, GandiObject, Row, SectionApi, SectionDef, SetOptions} from './types';
import {t, te} from '@/i18n';

/**
 * 扩展报上来的字（节名、行名、选项、提示）显示前过这一道：扩展交过译文的换成当前语言，
 * 没交过的原样。只给扩展写在定义里的字用，用户起的名字（灯、发射器的名字）不许送进来。
 */
const x = <T extends string | undefined | null>(text: T): T => (text ? te(text) as T : text);

/**
 * 一节检查器：三档写法在这儿汇合。
 *
 * - `rows`：按 schema 用 paint2 的控件画，主题、四个倍数、撤销、存档全是白拿的；
 * - `component`：扩展自己的 React，用宿主那一份 React 渲染；
 * - `render`：一块空地，宿主只保证容器裹着 contain: layout、卸载时清掉、set 照样
 *   进撤销栈。
 *
 * 一节里可以混：rows 里任何一行都能是 mount / component。
 *
 * 刷新靠版本号，不靠比对数据：每个 store 报一个数字，数据没变数字就不变，行不重画。
 * store 本身按（物体, 节, 件）缓存，同一个地址两次拿到的是同一个对象 —— 订阅、
 * memo 都认引用，每次渲染新建一个 store 等于每次都重订阅。
 */

/* ---------- 数据绑定 ---------- */

export interface Store {
    data<T = Any>(): T;
    set(patch: Record<string, unknown>, opts?: SetOptions): void;
    onData(fn: () => void): () => void;
    /** 版本号：数据没变就不变，订阅者拿它当 memo 的键。 */
    version(): number;
    /** 这一节的默认值（↺ 回默认用）。 */
    defaults?: Record<string, unknown>;
    /** 多选：这个键在几件里的值不一样。 */
    mixed?: (key: string) => boolean;
}

const CHANGE_KINDS: Array<'change' | 'reset' | 'targets'> = ['change', 'reset', 'targets'];

/**
 * 一个地址上的订阅与版本。
 *
 * 版本号来自 objects.versionOf，但它只认走过写路径的地址：探针或存档载入整个换掉
 * 存档时，从没写过的地址仍是 0。所以 reset / targets 这两种「整份换了」的事件在这里
 * 再加一个本地计数，两数相加，任一变了和就变。
 */
const addressed = (addr: {spriteId: string; objectId: string; ns: string}): Pick<Store, 'onData' | 'version'> => {
    let bumps = 0;
    return {
        version: () => objects.versionOf(addr) + bumps,
        onData: fn => objects.onChange({...addr, kinds: CHANGE_KINDS}, c => {
            if (c.kind !== 'change') {
                bumps++;
            }
            fn();
        })
    };
};

const makeObjectStore = (obj: GandiObject, def: SectionDef): Store => ({
    ...addressed({spriteId: obj.spriteId, objectId: obj.id, ns: def.id}),
    data: <T = Any>(): T => ({...def.defaults, ...obj.data(def.id)}) as T,
    set: (patch, opts) => obj.set(def.id, patch, opts),
    defaults: def.defaults
});

const makeItemStore = (obj: GandiObject, def: SectionDef, itemId: string): Store => ({
    ...addressed({spriteId: obj.spriteId, objectId: obj.id, ns: def.id}),
    data: <T = Any>(): T => ({...def.defaults, ...(obj.items(def.id).find(it => it.id === itemId) ?? {})}) as T,
    set: (patch, opts) => obj.setItem(def.id, itemId, patch, opts),
    defaults: def.defaults
});

/**
 * 多选：几件一起改。data 是交集 —— 值一样的键给值，不一样的标 mixed（数字框显示 —）；
 * set 在一个批里对每一件 setItem，撤销只进一条。
 */
const makeMultiStore = (obj: GandiObject, def: SectionDef, ids: readonly string[]): Store => {
    const base = addressed({spriteId: obj.spriteId, objectId: obj.id, ns: def.id});
    let cached: {v: number; data: Record<string, unknown>; mixed: Set<string>} | null = null;
    const compute = (): {data: Record<string, unknown>; mixed: Set<string>} => {
        const v = base.version();
        if (cached && cached.v === v) {
            return cached;
        }
        const all = obj.items(def.id);
        const picked = ids.map(id => ({...def.defaults, ...(all.find(it => it.id === id) ?? {})}));
        const data: Record<string, unknown> = {...(picked[0] ?? def.defaults)};
        const mixed = new Set<string>();
        for (const key of Object.keys(data)) {
            const first = JSON.stringify(data[key]);
            if (picked.some(p => JSON.stringify(p[key]) !== first)) {
                mixed.add(key);
            }
        }
        // 名字和 id 是每一件自己的，多选里没意义
        mixed.delete('id');
        mixed.delete('name');
        cached = {v, data, mixed};
        return cached;
    };
    return {
        ...base,
        data: <T = Any>(): T => ({...compute().data}) as T,
        set: (patch, opts) => {
            objects.beginBatch(opts?.label ?? t('修改 {n} 项', {n: ids.length}));
            for (const id of ids) {
                // 合并键要带上是哪一件：几件共用一个键的话，这一批会被当成「同一处改了几次」
                // 并成一条，撤销时只有第一件回得去
                obj.setItem(def.id, id, patch, opts?.key ? {...opts, key: `${opts.key}|${id}`} : opts);
            }
            objects.endBatch();
        },
        mixed: key => compute().mixed.has(key),
        defaults: def.defaults
    };
};

const stageId = (): string => (engine.vm?.runtime?.getTargetForStage?.()?.id as string | undefined) ?? '';

/**
 * 场景分节的定义带了版本号（`version`）：这一节头一回写的时候把 `v` 一起写进去，已经有 `v` 的不动。
 * 读的一方把没有 `v` 的当最早的格式。`version` 不在 SectionDef 的类型里（扩展那边是 JS），这里按可选的读。
 */
const withVersion = (def: SectionDef, saved: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> => {
    const version = (def as SectionDef & {version?: number}).version;
    return version && !('v' in saved) && !('v' in patch) ? {...patch, v: version} : patch;
};

const makeSceneStore = (def: SectionDef): Store => ({
    ...addressed({spriteId: stageId(), objectId: '', ns: def.id}),
    data: <T = Any>(): T => ({...def.defaults, ...objects.sceneData(def.id)}) as T,
    set: (patch, opts) => objects.setSceneData(def.id, withVersion(def, objects.sceneData(def.id), patch), opts),
    defaults: def.defaults
});

/*
 * store 缓存：按物体挂（WeakMap，物体换了 —— 删角色再撤销回来是新的 GandiObject ——
 * 就自然拿到新 store），物体下面按「种类 | 节 | 件」；节的定义换了（扩展重装）也重建。
 * 场景那份按节 id 存，reset 时清。
 */
interface Cached {
    def: SectionDef;
    store: Store;
}
const objectStores = new WeakMap<GandiObject, Map<string, Cached>>();
const sceneStores = new Map<string, Cached>();
objects.onChange({kinds: ['reset']}, () => sceneStores.clear());

const cachedOn = (map: Map<string, Cached>, key: string, def: SectionDef, make: () => Store): Store => {
    const hit = map.get(key);
    if (hit && hit.def === def) {
        return hit.store;
    }
    const store = make();
    map.set(key, {def, store});
    return store;
};

/**
 * 拿一个缓存的 store。
 * @param kind 'object' | 'item' | 'multi'
 * @param obj 物体
 * @param def 节
 * @param key 件 id（item）或 id 列表（multi）
 * @return 同一地址两次拿到同一个对象
 */
export const getStore = (kind: 'object' | 'item' | 'multi', obj: GandiObject, def: SectionDef, key: string | readonly string[] = ''): Store => {
    let bucket = objectStores.get(obj);
    if (!bucket) {
        bucket = new Map();
        objectStores.set(obj, bucket);
    }
    const ids = Array.isArray(key) ? key : [String(key)];
    const k = `${kind}\u0000${def.id}\u0000${ids.join('\u0000')}`;
    return cachedOn(bucket, k, def, () => (
        kind === 'object' ? makeObjectStore(obj, def) :
            kind === 'item' ? makeItemStore(obj, def, ids[0]) :
                makeMultiStore(obj, def, ids)
    ));
};

/** 绑到一个物体上的某一节。 */
export const objectStore = (obj: GandiObject, def: SectionDef): Store => getStore('object', obj, def);

/** 绑到一列里的某一件上。 */
export const itemStore = (obj: GandiObject, def: SectionDef, itemId: string): Store => getStore('item', obj, def, itemId);

/** 一列里的几件一起改（框选）。 */
export const multiStore = (obj: GandiObject, def: SectionDef, ids: readonly string[]): Store => getStore('multi', obj, def, ids);

/** 绑到当前场景（舞台）上的某一节。 */
export const sceneStore = (def: SectionDef): Store => cachedOn(sceneStores, def.id, def, () => makeSceneStore(def));

/** 一份本地状态（装配编辑器的临时件、没有物体时的槽位行都用它）。 */
export const memoryStore = (initial: Record<string, unknown>, onChange?: (d: Record<string, unknown>) => void): Store => {
    let d = {...initial};
    let v = 0;
    const subs = new Set<() => void>();
    return {
        data: <T = Any>(): T => ({...d}) as T,
        set: patch => {
            d = {...d, ...patch};
            v++;
            onChange?.(d);
            subs.forEach(fn => fn());
        },
        onData: fn => {
            subs.add(fn);
            return () => {
                subs.delete(fn);
            };
        },
        version: () => v
    };
};

/** 订阅一个 store：版本号变了才重新取数据。 */
export const useStore = (store: Store): Any => {
    const ver = useSyncExternalStore(store.onData, store.version, store.version);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return useMemo(() => store.data(), [store, ver]);
};

/* ---------- 行 ---------- */

type Opt = string | {value: string; label: string};
const optionsOf = (list: readonly Opt[]): Array<{value: string; label: string}> =>
    list.map(o => (typeof o === 'string' ? {value: o, label: o} : {...o, label: x(o.label)}));
const labelOf = (list: readonly Opt[], value: string): string =>
    optionsOf(list).find(o => o.value === value)?.label ?? value;

const keyOf = (row: Row): string | null => ('key' in row ? row.key : null);

/** 和默认值不一样才给 ↺；数组 / 对象按内容比。 */
const differs = (a: unknown, b: unknown): boolean => {
    if (a === b) {
        return false;
    }
    if (typeof a === 'object' && typeof b === 'object' && a && b) {
        return JSON.stringify(a) !== JSON.stringify(b);
    }
    return true;
};

/* 子组（进阶）开没开，按「节 / 标签」记 */
const SUBS_KEY = 'gandi3.engine.subs';
const readJson = (key: string): Record<string, boolean> => {
    try {
        return JSON.parse(localStorage.getItem(key) ?? '{}');
    } catch {
        return {};
    }
};
const writeJson = (key: string, value: Record<string, boolean>): void => {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // 存不下就算了
    }
};
const subState = readJson(SUBS_KEY);

interface RowsProps {
    rows: Row[];
    store: Store;
    api: SectionApi;
    /** 子组折叠状态的命名空间（节 id）。 */
    scope: string;
}

/**
 * 一节里的行：两列网格，左边一列标签、右边一列控件。
 *
 * 不用 flex 一行一行排：数字框在造型编辑器里悬停会收窄（那是给它自己那种一行挤五个
 * 的场合准备的），放进会折行的 flex 里就成了「鼠标一碰就变一行、移开又变两行」。
 * 网格的列宽是定死的，控件在格子里怎么变都不影响别的行。
 *
 * memo：父级重画（装配面板整棵刷新）不带着行一起刷，只有数据版本变了才动。
 */
const Rows: React.FC<RowsProps> = React.memo(({rows, store, api, scope}) => {
    stats.sectionRenders++;
    const d = useStore(store);
    return <div className="eng-rows">{renderRows(rows, d, store, api, scope)}</div>;
});
Rows.displayName = 'Rows';

const renderRows = (rows: Row[], d: Any, store: Store, api: SectionApi, scope: string): React.ReactNode =>
    rows.map((row, i) => {
        if (row.kind === 'ref') {
            // 资源类型还没接上：画一个空下拉只会误导
            return null;
        }
        if (row.when && !row.when(d)) {
            return null;
        }
        const off = row.disabled?.(d) ?? false;
        const hint = x(row.hint?.(d));
        const wide = row.kind === 'button' || row.kind === 'note' || row.kind === 'mount' || row.kind === 'component' || row.kind === 'sub';
        const label = 'label' in row && row.kind !== 'button' && row.kind !== 'sub' ? x(row.label) : undefined;
        if (row.kind === 'sub') {
            return <Sub key={i} row={row} d={d} store={store} api={api} scope={scope} off={off} />;
        }
        if (wide) {
            return (
                <div className={`eng-row-wide${off ? ' is-off' : ''}`} key={i}>
                    <RowView row={row} d={d} store={store} api={api} off={off} />
                    {hint ? <div className="eng-hint">{hint}</div> : null}
                </div>
            );
        }
        const key = keyOf(row);
        const defaults = store.defaults;
        const revert = key && defaults && key in defaults && row.kind !== 'group' && differs(d[key], defaults[key]);
        return (
            <React.Fragment key={i}>
                <div className={`eng-row-label${off ? ' is-off' : ''}`}>{label ?? (row.kind === 'anchor' ? t('挂在') : '')}</div>
                <div className={`eng-row-ctl${off ? ' is-off' : ''}`}>
                    <div className="eng-ctl-line">
                        <RowView row={row} d={d} store={store} api={api} off={off} />
                        {revert ? <Revert onClick={() => store.set({[key]: defaults[key]}, {key})} /> : null}
                    </div>
                    {hint ? <div className="eng-hint">{hint}</div> : null}
                </div>
            </React.Fragment>
        );
    });

const Revert: React.FC<{onClick: () => void}> = ({onClick}) => (
    <button type="button" className="eng-revert" title={t('恢复默认')} aria-label={t('恢复默认')} onClick={onClick}>
        <Icon icon="reset" />
    </button>
);

/** 可折叠的子组：「进阶」那种。开没开记在本地，下次打开还是那样。 */
const Sub: React.FC<{row: Extract<Row, {kind: 'sub'}>; d: Any; store: Store; api: SectionApi; scope: string; off: boolean}> =
    ({row, d, store, api, scope, off}) => {
        const k = `${scope}/${row.label}`;
        const [open, setOpen] = useState<boolean>(subState[k] ?? !(row.collapsed ?? true));
        const toggle = (): void => setOpen(was => {
            subState[k] = !was;
            writeJson(SUBS_KEY, subState);
            return !was;
        });
        return (
            <div className={`eng-row-wide eng-sub${open ? ' is-open' : ''}${off ? ' is-off' : ''}`} data-label={row.label}>
                <button type="button" className="eng-toggle eng-sub-head" onClick={toggle} aria-expanded={open}>
                    <span className={`p2-caret${open ? ' is-open' : ''}`}>▾</span>
                    <span className="eng-sub-title">{x(row.label)}</span>
                </button>
                {open ? <div className="eng-rows eng-sub-body">{renderRows(row.children, d, store, api, scope)}</div> : null}
            </div>
        );
    };

interface ViewProps {
    row: Row;
    d: Any;
    store: Store;
    api: SectionApi;
    off?: boolean;
}

/** 多选里值不一样的数字框：空着，盖一个「—」。 */
const Mixed: React.FC<{on: boolean; children: React.ReactNode}> = ({on, children}) => (
    on ? <span className="eng-mixed">{children}<span className="eng-mixed-mark" aria-hidden="true">—</span></span> : <>{children}</>
);

/** 一格里的控件：组里的每一项都走这里，标签塞进控件里，不另起一格。 */
const Cell: React.FC<ViewProps> = ({row, d, store, api, off}) => {
    const set = (key: string, value: unknown): void => store.set({[key]: value}, {key});
    const mixed = (key: string): boolean => store.mixed?.(key) ?? false;
    switch (row.kind) {
    case 'number':
        return (
            <Mixed on={mixed(row.key)}>
                <NumberField label={x(row.label)} value={mixed(row.key) ? null : Number(d[row.key] ?? 0)} onChange={v => set(row.key, v)} min={row.min} max={row.max} step={row.step} suffix={row.suffix} disabled={off} />
            </Mixed>
        );
    case 'switch':
        return (
            <span className="eng-cell">
                {row.label ? <span className="eng-cell-label">{x(row.label)}</span> : null}
                <Segmented value={mixed(row.key) ? '' : d[row.key] ? 'on' : 'off'} options={[{value: 'on', label: t('开')}, {value: 'off', label: t('关')}]} onChange={v => set(row.key, v === 'on')} disabled={off} />
            </span>
        );
    case 'seg':
        return (
            <span className="eng-cell">
                {row.label ? <span className="eng-cell-label">{x(row.label)}</span> : null}
                <Segmented value={mixed(row.key) ? '' : String(d[row.key] ?? optionsOf(row.options)[0]?.value ?? '')} options={optionsOf(row.options)} onChange={v => set(row.key, v)} disabled={off} />
            </span>
        );
    case 'select':
        return (
            <span className="eng-cell">
                {row.label ? <span className="eng-cell-label">{x(row.label)}</span> : null}
                <Select value={mixed(row.key) ? '' : String(d[row.key] ?? optionsOf(row.options)[0]?.value ?? '')} options={optionsOf(row.options)} onChange={v => set(row.key, v)} disabled={off} />
            </span>
        );
    case 'text':
        return (
            <span className="eng-cell">
                {row.label ? <span className="eng-cell-label">{x(row.label)}</span> : null}
                <TextRow value={String(d[row.key] ?? '')} placeholder={x(row.placeholder)} onCommit={v => set(row.key, v)} disabled={off} />
            </span>
        );
    case 'colour':
        return <ColourField value={String(d[row.key] ?? '#ffffff')} onChange={v => set(row.key, v)} disabled={off} />;
    default:
        return <RowView row={row} d={d} store={store} api={api} off={off} />;
    }
};

const RowView: React.FC<ViewProps> = ({row, d, store, api, off}) => {
    stats.rowRenders++;
    const set = (key: string, value: unknown): void => store.set({[key]: value}, {key});
    const mixed = (key: string): boolean => store.mixed?.(key) ?? false;
    switch (row.kind) {
    case 'number':
        return (
            <Mixed on={mixed(row.key)}>
                <NumberField value={mixed(row.key) ? null : Number(d[row.key] ?? 0)} onChange={v => set(row.key, v)} min={row.min} max={row.max} step={row.step} suffix={row.suffix} disabled={off} />
            </Mixed>
        );
    case 'slider': {
        const v = Number(d[row.key] ?? row.min);
        const k = ((v - row.min) / (row.max - row.min)) * 100;
        return (
            <span className="eng-slider-row">
                <input
                    className="eng-slider"
                    type="range"
                    min={row.min}
                    max={row.max}
                    step={row.step ?? (row.max - row.min) / 100}
                    value={v}
                    disabled={off}
                    style={{'--k': `${Math.max(0, Math.min(100, k))}%`} as React.CSSProperties}
                    onChange={e => set(row.key, Number(e.target.value))}
                />
                <span className="eng-readout">{mixed(row.key) ? '—' : Number.isInteger(row.step ?? 0.1) ? v : v.toFixed(2).replace(/\.?0+$/, '')}</span>
            </span>
        );
    }
    case 'seg':
        return <Segmented value={mixed(row.key) ? '' : String(d[row.key] ?? optionsOf(row.options)[0]?.value ?? '')} options={optionsOf(row.options)} onChange={v => set(row.key, v)} disabled={off} />;
    case 'select':
        return <Select value={mixed(row.key) ? '' : String(d[row.key] ?? optionsOf(row.options)[0]?.value ?? '')} options={optionsOf(row.options)} onChange={v => set(row.key, v)} disabled={off} />;
    case 'switch':
        return <Segmented value={mixed(row.key) ? '' : d[row.key] ? 'on' : 'off'} options={[{value: 'on', label: t('开')}, {value: 'off', label: t('关')}]} onChange={v => set(row.key, v === 'on')} disabled={off} />;
    case 'colour':
        return <ColourField value={String(d[row.key] ?? '#ffffff')} onChange={v => set(row.key, v)} disabled={off} />;
    case 'text':
        return <TextRow value={String(d[row.key] ?? '')} placeholder={x(row.placeholder)} onCommit={v => set(row.key, v)} disabled={off} />;
    case 'tags': {
        const on: string[] = Array.isArray(d[row.key]) ? d[row.key] : [];
        return (
            <span className="eng-tags">
                {optionsOf(row.options).map(o => (
                    <button
                        type="button"
                        key={o.value}
                        className={`eng-tag${on.includes(o.value) ? ' is-on' : ''}`}
                        disabled={off}
                        onClick={() => set(row.key, on.includes(o.value) ? on.filter(x => x !== o.value) : [...on, o.value])}
                    >{o.label}</button>
                ))}
            </span>
        );
    }
    case 'anchor':
        // 挂点不再能新建：没挂着就不给选
        if (!d[row.key]) {
            return null;
        }
        return <AnchorSelect anchorKey={row.key} xKey="dx" yKey="dy" d={d} store={store} api={api} off={off} />;
    case 'button':
        return <button type="button" className="eng-btn" disabled={off} onClick={() => row.onClick(api)}>{x(row.label)}</button>;
    case 'group':
        return (
            <div className="eng-group" style={{gridTemplateColumns: `repeat(${Math.max(1, row.children.length)}, minmax(0, 1fr))`}}>
                {row.children.map((c, i) => {
                    // 组里的每一项各自看 when / disabled / hint
                    if (c.when && !c.when(d)) {
                        return null;
                    }
                    const cOff = off || (c.disabled?.(d) ?? false);
                    const cHint = x(c.hint?.(d));
                    return (
                        <div key={i} className={`eng-group-cell${cOff ? ' is-off' : ''}`}>
                            <Cell row={c} d={d} store={store} api={api} off={cOff} />
                            {cHint ? <div className="eng-hint">{cHint}</div> : null}
                        </div>
                    );
                })}
            </div>
        );
    case 'note':
        return <span className="eng-note">{x(row.text)}</span>;
    case 'mount':
        return <Mount render={row.render} api={api} />;
    case 'component': {
        const C = row.of;
        return <C data={d} set={store.set} api={api} />;
    }
    default:
        return null;
    }
};

/**
 * 「挂在」：选一个挂点。换挂点时东西不动 —— 位置从「相对旧挂点」换算成「相对新挂点」。
 * 当前挂点已经不在了（删掉了）就多列一项「（不在了）」，旁边给「解开」。
 */
const AnchorSelect: React.FC<{anchorKey: string; xKey: string; yKey: string; d: Any; store: Store; api: SectionApi; off?: boolean}> =
    ({anchorKey, xKey, yKey, d, store, api, off}) => {
        const list = api.object?.anchors ?? [];
        const cur = String(d[anchorKey] ?? '');
        const gone = cur !== '' && !list.some(a => a.id === cur);
        const at = (id: string): {x: number; y: number} => (id && api.object?.anchor(id, api.costume ?? undefined)) || {x: 0, y: 0};
        const pick = (v: string): void => {
            const was = at(cur);
            const now = at(v);
            store.set({
                [anchorKey]: v,
                [xKey]: Math.round(Number(d[xKey] || 0) + was.x - now.x),
                [yKey]: Math.round(Number(d[yKey] || 0) + was.y - now.y)
            }, {key: anchorKey});
        };
        const options = [{value: '', label: t('不跟随')}, ...list.map(a => ({value: a.id, label: `✛ ${a.name}`}))];
        if (gone) {
            options.push({value: cur, label: t('{name}（已不存在）', {name: cur})});
        }
        return (
            <span className="eng-anchor-row">
                <Select value={cur} options={options} onChange={pick} disabled={off} />
                {gone ? <button type="button" className="eng-btn eng-unlink" disabled={off} onClick={() => pick('')}>{t('解开')}</button> : null}
            </span>
        );
    };

// 摘要里也用得上：把选项值翻成它的中文
export {labelOf as optionLabel};

/* ---------- 档 3：一块空地 ---------- */

export const Mount: React.FC<{render: (host: HTMLElement, api: SectionApi) => (() => void) | void; api: SectionApi; isolated?: boolean}> = ({render, api, isolated}) => {
    const host = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const el = host.current;
        if (!el) {
            return undefined;
        }
        let target: HTMLElement = el;
        if (isolated) {
            const root = el.shadowRoot ?? el.attachShadow({mode: 'open'});
            // 主题变量是继承的，能漏进 shadow root；扩展自己的 CSS 漏不出去
            target = root as unknown as HTMLElement;
        }
        let off: (() => void) | void;
        try {
            off = render(target, api);
        } catch (err) {
            console.error('[engine] 分节渲染出错', err);
            target.textContent = t('渲染出错：{message}', {message: (err as Error).message});
        }
        return () => {
            try {
                off?.();
            } catch {
                // 它自己收尾出错，我们照样清空
            }
            if (!isolated) {
                el.replaceChildren();
            }
        };
        // render 换了才重挂；api 是稳定的引用
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [render, isolated]);
    return <div className="eng-mount" ref={host} />;
};

/* ---------- 位置与挂在 ---------- */

type Position = {x: string; y: string; anchor?: string};

/** 这一节的位置字段：给了按给的，many 且 defaults 有 dx / dy 的自动来，false 关。 */
const positionOf = (def: SectionDef): Position | null => {
    if (def.position === false) {
        return null;
    }
    if (def.position) {
        return def.position;
    }
    if (def.many && 'dx' in def.defaults && 'dy' in def.defaults) {
        return {x: 'dx', y: 'dy', anchor: 'anchor'};
    }
    return null;
};

/** 宿主已经画了位置和挂点，扩展 rows 里同名的行跳过，别画两遍。 */
const stripRows = (rows: Row[], keys: Set<string>): Row[] => {
    const out: Row[] = [];
    for (const row of rows) {
        const key = keyOf(row);
        if (key && keys.has(key)) {
            continue;
        }
        if (row.kind === 'group' || row.kind === 'sub') {
            const children = stripRows(row.children, keys);
            if (children.length === 0) {
                continue;
            }
            out.push(children === row.children ? row : {...row, children} as Row);
            continue;
        }
        out.push(row);
    }
    return out.length === rows.length && out.every((r, i) => r === rows[i]) ? rows : out;
};

const rowsCache = new WeakMap<Row[], {keys: string; rows: Row[]}>();
const rowsFor = (def: SectionDef, pos: Position | null): Row[] => {
    const rows = def.rows ?? [];
    if (!pos) {
        return rows;
    }
    const keys = [pos.x, pos.y, pos.anchor ?? ''].filter(Boolean);
    const sig = keys.join('\u0000');
    const hit = rowsCache.get(rows);
    if (hit && hit.keys === sig) {
        return hit.rows;
    }
    const out = stripRows(rows, new Set(keys));
    rowsCache.set(rows, {keys: sig, rows: out});
    return out;
};

/** 标题下面那两行：「位置 x y」和「挂在 [挂点▾]」。永远可编辑，不看 when。 */
const PositionRows: React.FC<{pos: Position; store: Store; api: SectionApi}> = React.memo(({pos, store, api}) => {
    const d = useStore(store);
    const mixed = (key: string): boolean => store.mixed?.(key) ?? false;
    const setXY = (key: string, v: number): void => store.set({[key]: v}, {key: 'pos'});
    return (
        <div className="eng-rows eng-pos">
            <div className="eng-row-label">{t('位置')}</div>
            <div className="eng-row-ctl">
                <div className="eng-group" style={{gridTemplateColumns: 'repeat(2, minmax(0, 1fr))'}}>
                    <Mixed on={mixed(pos.x)}>
                        <NumberField label="x" value={mixed(pos.x) ? null : Number(d[pos.x] ?? 0)} onChange={v => setXY(pos.x, v)} />
                    </Mixed>
                    <Mixed on={mixed(pos.y)}>
                        <NumberField label="y" value={mixed(pos.y) ? null : Number(d[pos.y] ?? 0)} onChange={v => setXY(pos.y, v)} />
                    </Mixed>
                </div>
            </div>
            {pos.anchor && api.object && d[pos.anchor] ? (
                <>
                    <div className="eng-row-label">{t('挂在')}</div>
                    <div className="eng-row-ctl">
                        <AnchorSelect anchorKey={pos.anchor} xKey={pos.x} yKey={pos.y} d={d} store={store} api={api} />
                    </div>
                </>
            ) : null}
        </div>
    );
});
PositionRows.displayName = 'PositionRows';

/* ---------- 一节 ---------- */

const OPEN_KEY = 'gandi3.engine.sections';
const openState = readJson(OPEN_KEY);

/** SectionApi 一次造好、一直是同一个引用：里面读的都是最新的 store / 物体 / 帧。 */
const useSectionApi = (store: Store, object: GandiObject | null, costume: string | null): SectionApi => {
    const latest = useRef({store, object, costume});
    latest.current = {store, object, costume};
    const api = useRef<SectionApi | null>(null);
    if (!api.current) {
        api.current = {
            data: <T = Any>(): T => latest.current.store.data<T>(),
            set: (patch, opts) => latest.current.store.set(patch, opts),
            onData: fn => {
                const s = latest.current.store;
                return s.onData(() => fn(s.data()));
            },
            get object() {
                return latest.current.object;
            },
            get costume() {
                return latest.current.costume;
            }
        };
    }
    return api.current;
};

export const SectionView: React.FC<{
    def: SectionDef;
    store: Store;
    object: GandiObject | null;
    costume: string | null;
    /** 标题右边多画的东西（作用域 chip 之类）。 */
    right?: React.ReactNode;
    /** 标题换一个（一列里的某一件用它的名字）。 */
    title?: string;
    /** 一直展开：装配编辑器的右栏就是为了看它，收起来没意义。 */
    forceOpen?: boolean;
    /** 标题下面先塞几行（名字框之类）。 */
    head?: React.ReactNode;
}> = ({def, store, object, costume, right, title, forceOpen, head}) => {
    const [openRaw, setOpen] = useState(openState[def.id] ?? true);
    const open = forceOpen || openRaw;
    const d = useStore(store);
    const api = useSectionApi(store, object, costume);
    const pos = positionOf(def);

    const toggle = (): void => {
        setOpen(was => {
            openState[def.id] = !was;
            writeJson(OPEN_KEY, openState);
            return !was;
        });
    };

    let body: React.ReactNode = null;
    if (open) {
        if (def.render) {
            body = <Mount render={def.render} api={api} isolated={def.isolated} />;
        } else if (def.component) {
            const C = def.component;
            body = <C data={d} set={store.set} api={api} />;
        } else if (def.rows) {
            body = <Rows rows={rowsFor(def, pos)} store={store} api={api} scope={def.id} />;
        }
        // 扩展自己画的那一档抛了错，只让这一节变红：一个坏扩展不该把整条角色栏带走
        body = (
            <ErrorBoundary label={title ?? x(def.title)} resetKey={`${def.id}|${object?.id ?? ''}|${costume ?? ''}`}>
                {body}
            </ErrorBoundary>
        );
    }

    return (
        <div className={`p2-group eng-section${open ? '' : ' is-collapsed'}`}>
            <div className="p2-group-head">
                <button type="button" className="eng-toggle" onClick={toggle} aria-expanded={open}>
                    <span className={`p2-caret${open ? ' is-open' : ''}`}>▾</span>
                    {def.tint ? <span className="eng-dot" style={{background: def.tint}} /> : null}
                    <span className="p2-group-title">{title ?? x(def.title)}</span>
                </button>
                <span className="p2-group-right">
                    {right}
                    {!open && def.summary ? <span className="eng-chip">{def.summary(d)}</span> : null}
                </span>
            </div>
            {open ? (
                <div className="p2-group-body">
                    {head}
                    {pos ? <PositionRows pos={pos} store={store} api={api} /> : null}
                    {body}
                </div>
            ) : null}
        </div>
    );
};

/* ---------- 一个角色的全部物体分节 ---------- */

/**
 * 当前物体变了（点选、换角色、造型名单变了、标了新文件夹、换作品）才刷新；
 * 物体上的数据变了由各节自己的 store 管，这里不动。
 */
const useCurrentObject = (spriteId: string): {obj: GandiObject | null; costume: string | null} => {
    const ver = useRef(0);
    useSyncExternalStore(
        fn => objects.onChange(c => (
            c.kind === 'change' ? c.addr.spriteId === spriteId && c.addr.kind === 'marks' :
                c.kind !== 'targets' || c.spriteId === null || c.spriteId === spriteId
        ), () => {
            ver.current++;
            fn();
        }),
        () => ver.current,
        () => ver.current
    );
    const obj = objects.currentObject(spriteId) ?? objects.listObjects(spriteId)[0] ?? null;
    return {obj, costume: objects.currentCostume(spriteId)};
};

/** 分节根上的撤销 / 重做：焦点在检查器里按 Ctrl+Z 撤的是引擎的改动，不是积木。 */
const useUndoKeys = (root: HTMLDivElement | null): void => {
    useEffect(() => registerRigCommands(root, () => ({
        'engine.undo': () => {
            objects.undoEngine();
        },
        'engine.redo': () => {
            objects.redoEngine();
        }
    })), [root]);
};

/**
 * 角色栏底下那块：当前物体的每一节。
 *
 * 角色只有一个物体时不画作用域 chip —— 那时没有歧义，chip 是噪音。
 */
export const ObjectSections: React.FC<{spriteId: string}> = React.memo(({spriteId}) => {
    reg.useEngine();
    const {obj, costume} = useCurrentObject(spriteId);
    const [root, setRoot] = useState<HTMLDivElement | null>(null);
    useUndoKeys(root);
    const defs = reg.listObjectSections();
    if (defs.length === 0 || !obj) {
        return null;
    }
    const all = objects.listObjects(spriteId);
    const scope = all.length > 1 ? <span className="eng-chip eng-scope" title={t('该分节作用于整个物体，使用这套造型的克隆体同步生效')}>◆ {obj.name}</span> : null;
    return (
        <div className="eng-sections" ref={setRoot} tabIndex={-1}>
            {defs.map(def => (def.many
                ? <ItemsSummary key={def.id} def={def} obj={obj} right={scope} />
                : <SectionView key={def.id} def={def} store={objectStore(obj, def)} object={obj} costume={costume} right={scope} />
            ))}
        </div>
    );
});
ObjectSections.displayName = 'ObjectSections';

/** 角色栏里一列挂件的样子：几件、各叫什么、一句摘要；改它们去装配编辑器。 */
const ItemsSummary: React.FC<{def: SectionDef; obj: GandiObject; right: React.ReactNode}> = ({def, obj, right}) => {
    const [open, setOpen] = useState(openState[def.id] ?? true);
    // 物体 store 的版本号和这一节的挂件共用一个地址：件变了它也变
    useStore(objectStore(obj, def));
    const list = obj.items(def.id);
    const toggle = (): void => {
        setOpen(was => {
            openState[def.id] = !was;
            writeJson(OPEN_KEY, openState);
            return !was;
        });
    };
    return (
        <div className={`p2-group eng-section${open ? '' : ' is-collapsed'}`}>
            <div className="p2-group-head">
                <button type="button" className="eng-toggle" onClick={toggle} aria-expanded={open}>
                    <span className={`p2-caret${open ? ' is-open' : ''}`}>▾</span>
                    {def.tint ? <span className="eng-dot" style={{background: def.tint}} /> : null}
                    <span className="p2-group-title">{x(def.title)}</span>
                </button>
                <span className="p2-group-right">
                    {right}
                    <span className="eng-chip">{list.length}</span>
                </span>
            </div>
            {open ? (
                <div className="p2-group-body eng-items">
                    {list.map(it => (
                        <div className="eng-item" key={it.id}>
                            <span className="eng-item-name">{it.name}</span>
                            <span className="eng-item-sum">{def.summary ? def.summary({...def.defaults, ...it}) : ''}</span>
                            {def.itemAction ? (
                                <button type="button" className="eng-item-act" title={x(def.itemAction.title)}
                                    onClick={() => def.itemAction?.run({...def.defaults, ...it}, {
                                        spriteId: obj.spriteId,
                                        update: patch => obj.setItem(def.id, it.id, patch)
                                    })}>{x(def.itemAction.label)}</button>
                            ) : null}
                        </div>
                    ))}
                    {list.length === 0 ? <span className="eng-note">{t('尚未配置，请在装配编辑器中添加。')}</span> : null}
                    <button
                        type="button"
                        className="eng-btn"
                        onClick={() => {
                            // 打开装配编辑器（跟着当前角色的那一个，不再另开一个「角色 · 装配」），翻到这个扩展那一页
                            const plugin = (def as SectionDef & {pluginId?: string}).pluginId;
                            if (plugin) {
                                openRigPage(plugin);
                                return;
                            }
                            const w = window as unknown as {__gandi3OpenBeside?: (p: string, b: string) => void};
                            w.__gandi3OpenBeside?.('rig', 'blocks');
                        }}
                    >{t('打开装配')}</button>
                </div>
            ) : null}
        </div>
    );
};

/* ---------- 场景分节 ---------- */

/**
 * 舞台检查器底下那块：扩展注册的场景设置，一个扩展一节。
 *
 * 数据在舞台上，切场景跟着换 —— 每个场景自己的重力、自己的环境光。
 */
export const SceneSections: React.FC = React.memo(() => {
    reg.useEngine();
    const [root, setRoot] = useState<HTMLDivElement | null>(null);
    useUndoKeys(root);
    const defs = reg.listSceneSections();
    if (defs.length === 0) {
        return null;
    }
    return (
        <div className="eng-sections" ref={setRoot} tabIndex={-1}>
            {defs.map(def => (
                <SectionView key={def.id} def={def} store={sceneStore(def)} object={null} costume={null} />
            ))}
        </div>
    );
});
SceneSections.displayName = 'SceneSections';
