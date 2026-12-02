/**
 * 数据面板读值、判变化、写回的地方。界面只经过这里碰 VM 的变量。
 *
 * **读**：直接读 `variable.value`（同一个 JS 环境，零拷贝）。编译器把纯数字变量换成槽模式时
 * `value` 是个取值器，读法照旧。列表只读长度和看得见的那几项，绝不整张复制、不 stringify。
 *
 * **判变化**：列表看 VM 的写入版本号（`listToken` → `variable.version`），配上调用方比的数组引用。
 *
 * **写**：走 `vm.setVariableValue`（云变量顺带上报），再告诉协作这是一次显式改值
 * （`noteExplicitEdit(…, 'values')`，和舞台上拖滑杆同一条路），最后记一次作品改动。
 */
import {engine, targetById} from '@/vm/engine';
import {noteExplicitEdit} from '@/collab/session';
import type {Entry, SensorId} from './model';
import type {DebugOverlaySource} from './bus';
import {editingStage} from './model';
import {allProviders, valuesOf} from './providers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const runtime = (): Any => engine.vm?.runtime;

/** 这一项的主人：舞台 / 场景变量是编辑场景的舞台，私有变量是角色本体（休眠的也找得到）。 */
export const ownerOf = (entry: Entry): Any => {
    if (entry.scope === 'local') {
        return targetById(entry.ownerId);
    }
    if (entry.scope === 'global' || entry.scope === 'scene') {
        return editingStage() ?? targetById(entry.ownerId);
    }
    return null;
};

/** VM 里的 Variable 对象；找不到（刚删掉）是 null。 */
export const variableOf = (entry: Entry, target?: Any): Any => {
    const owner = target ?? ownerOf(entry);
    return owner?.variables?.[entry.varId] ?? null;
};

/** 这个角色此刻的全部实例（本体在前）。舞台、传感值返回空数组。 */
export const instancesOf = (entry: Entry): Any[] => {
    if (entry.scope !== 'local') {
        return [];
    }
    const owner = ownerOf(entry);
    const clones = owner?.sprite?.clones;
    return Array.isArray(clones) && clones.length > 0 ? clones : (owner ? [owner] : []);
};

/** 「加到调试信息」「在数据面板中查看」两边认的描述，见 bus.ts。 */
export const sourceOf = (e: Entry): DebugOverlaySource => ({
    kind: e.kind === 'list' ? 'list' : e.kind === 'sensor' ? 'sensor' : 'variable',
    targetId: e.scope === 'local' ? e.ownerId : null,
    variableId: e.varId,
    ownerId: e.ownerId,
    scope: e.scope,
    name: e.name
});

/** 扩展给的全局数据，一次读一个扩展的整组，同一拍里的几十个格子共用（values() 可能不便宜）。 */
const extCache = new Map<string, {at: number; map: Map<string, unknown>}>();

const extValue = (id: string): unknown => {
    const rest = id.slice(4);
    const cut = rest.indexOf(':');
    const providerId = rest.slice(0, cut);
    const valueId = rest.slice(cut + 1);
    const now = performance.now();
    let hit = extCache.get(providerId);
    if (!hit || now - hit.at > 50) {
        const p = allProviders().find(x => x.id === providerId);
        hit = {at: now, map: new Map(p ? valuesOf(p).map(v => [v.id, v.value]) : [])};
        extCache.set(providerId, hit);
    }
    return hit.map.get(valueId);
};

export const sensorValue = (id: SensorId | string): unknown => {
    if (typeof id === 'string' && id.startsWith('ext:')) {
        return extValue(id);
    }
    const rt = runtime();
    try {
        if (id === 'timer') {
            return Math.round((rt?.ioDevices?.clock?.projectTimer?.() ?? 0) * 100) / 100;
        }
        if (id === 'mouse') {
            const mouse = rt?.ioDevices?.mouse;
            return `${mouse?.getScratchX?.() ?? 0}, ${mouse?.getScratchY?.() ?? 0}`;
        }
        return rt?.ext_scratch3_sensing?._answer ?? '';
    } catch {
        return '';
    }
};

/* ---- 判变化 ------------------------------------------------------------------ */

/**
 * 列表此刻的「样子」。一样就当没变。
 *
 * 只看 VM 的写入版本号 `variable.version`（scratch-vm `Variable#version`）：上次读过之后只要写过一次
 * （积木、编译产物、`setVariableValue`、编辑器、照规矩清 `_monitorUpToDate` 的扩展），读到的就是新号。
 * 读它会收回 `_monitorUpToDate` 标记，所以这里别再直接读那个标记。换了整张数组由调用方的 `refOf` 管。
 */
export const listToken = (variable: Any): string => {
    if (!Array.isArray(variable?.value)) {
        return 'x';
    }
    return String(variable.version);
};

/** 引用也要比：换了一张数组（setVariableValue、重开作品）令牌可能碰巧一样。 */
const refIds = new WeakMap<object, number>();
let nextRef = 1;
export const refOf = (value: unknown): number => {
    if (typeof value !== 'object' || value === null) {
        return 0;
    }
    let id = refIds.get(value);
    if (!id) {
        id = nextRef++;
        refIds.set(value, id);
    }
    return id;
};

/* ---- 显示 -------------------------------------------------------------------- */

/** 长文本只取开头：几兆的字符串画进一行没有意义，还会拖慢布局。 */
const PREVIEW_CHARS = 200;

export const isNumeric = (v: unknown): boolean => {
    if (typeof v === 'number') {
        return !Number.isNaN(v);
    }
    if (typeof v !== 'string') {
        return false;
    }
    const s = v.trim();
    return s !== '' && !Number.isNaN(Number(s));
};

export const toNumber = (v: unknown): number => (typeof v === 'number' ? v : Number(String(v).trim()));

export interface JsonShape {
    kind: 'object' | 'array';
    size: number;
}

/**
 * 一个字符串是不是 JSON 对象 / 数组，是的话有几个键 / 几项。
 *
 * 按字符串本身缓存（同一个值每秒要问十次），只认 `{` `[` 开头、两兆以内的；解析失败也记住，
 * 不会每次重新试。
 */
const jsonCache = new Map<string, JsonShape | null>();
const JSON_CACHE_MAX = 400;
const JSON_MAX_CHARS = 2_000_000;

export const jsonShapeOf = (v: unknown): JsonShape | null => {
    if (typeof v !== 'string' || v.length < 2 || v.length > JSON_MAX_CHARS) {
        return null;
    }
    const head = v.trimStart()[0];
    if (head !== '{' && head !== '[') {
        return null;
    }
    const hit = jsonCache.get(v);
    if (hit !== undefined) {
        return hit;
    }
    let shape: JsonShape | null = null;
    try {
        const parsed = JSON.parse(v);
        if (Array.isArray(parsed)) {
            shape = {kind: 'array', size: parsed.length};
        } else if (parsed && typeof parsed === 'object') {
            shape = {kind: 'object', size: Object.keys(parsed).length};
        }
    } catch {
        shape = null;
    }
    if (jsonCache.size >= JSON_CACHE_MAX) {
        jsonCache.clear();
    }
    jsonCache.set(v, shape);
    return shape;
};

export const previewText = (v: unknown): string => {
    if (typeof v === 'number') {
        return Number.isNaN(v) ? 'NaN' : String(v);
    }
    const s = typeof v === 'string' ? v : String(v ?? '');
    return s.length > PREVIEW_CHARS ? `${s.slice(0, PREVIEW_CHARS)}…` : s;
};

/* ---- 写回 -------------------------------------------------------------------- */

/**
 * 输入框里打的字变成什么值：像数字的变成数字（`007`、`1 ` 这种保持文本，和舞台监视器一致），
 * 其余原样。
 */
export const parseInput = (raw: string): string | number => {
    const s = raw.trim();
    if (s !== '' && s === raw && !Number.isNaN(Number(s)) && !/^0\d/.test(s) && !/^[+-]?0x/i.test(s)) {
        return Number(s);
    }
    return raw;
};

const markEdited = (target: Any): void => {
    const rt = runtime();
    // 克隆体的值不存进作品，协作也不同步它；只给本体记
    if (target?.isOriginal !== false) {
        noteExplicitEdit(target?.id, 'values');
        rt?.emitProjectChanged?.();
    }
    rt?.requestRedraw?.();
};

/**
 * 写一个变量（或整张列表）。target 不传就写主人；克隆体的私有变量传那个克隆体。
 *
 * 编辑场景是休眠的时候 `setVariableValue` 找不到舞台（它只看在场的 target），那时直接写
 * 那张表里的实例：值属于那个场景，等它上场时就是这个值。
 */
export const writeValue = (entry: Entry, value: unknown, target?: Any): boolean => {
    const owner = target ?? ownerOf(entry);
    const variable = variableOf(entry, owner);
    if (!owner || !variable) {
        return false;
    }
    const vm = engine.vm as Any;
    const done = typeof vm.setVariableValue === 'function' &&
        vm.runtime?.getTargetById?.(owner.id) === owner &&
        vm.setVariableValue(owner.id, entry.varId, value);
    if (!done) {
        variable.value = value;
    }
    // 监视器靠这个标记知道「该重取了」（列表监视器的版本号也从这里加）
    variable._monitorUpToDate = false;
    markEdited(owner);
    return true;
};

/**
 * 改列表：在副本上改，整张换上去。
 *
 * 不原地改是为了让「数组引用变了」这件事被所有人看见——监视器、协作的值比较、以后的版本号
 * 通道都认它。二十万项复制一次约一毫秒，只在用户动手时发生。
 */
export const editList = (entry: Entry, fn: (list: unknown[]) => unknown[] | void): boolean => {
    const variable = variableOf(entry);
    if (!variable || !Array.isArray(variable.value)) {
        return false;
    }
    const copy = variable.value.slice();
    const out = fn(copy);
    return writeValue(entry, Array.isArray(out) ? out : copy);
};

/** 可以改吗：传感值不行；协作里没有改作品的权限时 VM 照样能写，但不会同步，界面不拦。 */
export const canEdit = (entry: Entry): boolean => entry.kind !== 'sensor';
