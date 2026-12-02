/**
 * 引擎存档（`target.extensionStorage['gandi3.engine']`）里拿文件夹和造型名当键的地方，
 * 跟着文件夹操作一起改写。
 *
 * 存档的键有四处是从「造型在哪个文件夹、叫什么」算出来的（见 engine/objects.ts 文件头）：
 *
 * - `marks[]`：哪些造型文件夹是物体，值是文件夹路径（各级用 `//` 连）；
 * - `objects[文件夹路径]`：物体那一层的配置（`''` 是默认物体，不动）；
 * - `costumes[造型全名]`：单个造型自己的那一套，全名 = `文件夹//名字`；
 * - `anchors[].frames[造型全名]`：挂点按帧记的位置，`objects` 和 `costumes` 的每一行里都可能有。
 *
 * 造型挪了文件夹、改了名，文件夹改名 / 移动 / 删除之后，这些键不跟着改，数据就静静地对不上了。
 *
 * 这里是纯函数：不认 VM、不认界面，只改传进来的那份存档对象，并把**实际做了的改动**交回去，
 * 调用方拿它做撤销（{@link invertEngineRekey}）和重做。接线在 vm/tree.ts。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** [旧键, 新键] */
export type KeyPair = [string, string];

/** 一次改写里实际发生的事；原样再放一遍就是重做，{@link invertEngineRekey} 之后放就是撤销。 */
export interface EngineRekey {
    /** 标记清单整份的前后；没变是 null。 */
    marks: {before: string[]; after: string[]} | null;
    /** `objects` 里搬了家的键。 */
    objects: KeyPair[];
    /** `costumes` 里搬了家的键。 */
    costumes: KeyPair[];
    /** 挂点 `frames` 里要跟着改的造型全名（每个挂点各自有就改）。 */
    frames: KeyPair[];
}

export interface EngineKeyChange {
    /** 造型全名的变化：[旧全名, 新全名]，引擎写法（`//`）。 */
    costumes?: KeyPair[];
    /** 文件夹路径的变化（引擎写法）：给旧路径，回新路径；没变就原样回。 */
    folder?: (path: string) => string;
}

const isTable = (value: unknown): value is Record<string, Any> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

const has = (table: Record<string, Any>, key: string): boolean =>
    Object.prototype.hasOwnProperty.call(table, key);

/**
 * 在一张表里按 [旧键, 新键] 搬家，一批同时生效（甲的新键可以是乙的旧键）。
 * 新键上已经有东西的不覆盖：那一条原样留在旧键上。
 * @returns 实际搬了的那些
 */
export const moveKeys = (table: unknown, pairs: readonly KeyPair[]): KeyPair[] => {
    if (!isTable(table)) {
        return [];
    }
    const taken: Array<{from: string; to: string; value: Any}> = [];
    for (const [from, to] of pairs) {
        if (from !== to && has(table, from)) {
            taken.push({from, to, value: table[from]});
        }
    }
    for (const one of taken) {
        delete table[one.from];
    }
    const done: KeyPair[] = [];
    for (const one of taken) {
        if (has(table, one.to)) {
            table[one.from] = one.value;
        } else {
            table[one.to] = one.value;
            done.push([one.from, one.to]);
        }
    }
    return done;
};

/** 存档里所有带挂点的行：物体那一层和造型那一层的。 */
const rowsOf = (store: Record<string, Any>): Any[] => {
    const out: Any[] = [];
    for (const key of ['objects', 'costumes']) {
        if (isTable(store[key])) {
            out.push(...Object.values(store[key]));
        }
    }
    return out;
};

const moveFrames = (store: Record<string, Any>, pairs: readonly KeyPair[]): boolean => {
    let changed = false;
    for (const row of rowsOf(store)) {
        for (const anchor of (Array.isArray(row?.anchors) ? row.anchors : [])) {
            if (isTable(anchor?.frames) && moveKeys(anchor.frames, pairs).length) {
                changed = true;
            }
        }
    }
    return changed;
};

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && a.every((one, i) => one === b[i]);

/**
 * 按一次文件夹操作改写存档里的键。就地改 `store`。
 * @returns 实际做了的改动；什么都没动是 null
 */
export const rekeyEngineStore = (store: unknown, change: EngineKeyChange): EngineRekey | null => {
    if (!isTable(store)) {
        return null;
    }
    const done: EngineRekey = {marks: null, objects: [], costumes: [], frames: []};
    const folder = change.folder;
    if (folder) {
        if (Array.isArray(store.marks)) {
            const before = (store.marks as unknown[]).filter((m): m is string => typeof m === 'string');
            // 两个标记落到同一个文件夹上只留一个；落到根上的（文件夹删了、内容上移到根）不再是标记：根是默认物体
            const after = [...new Set(before.map(folder))].filter(Boolean);
            if (!sameList(before, after)) {
                // 记下来的那份不和存档共用数组：存档之后还会被引擎层就地改
                store.marks = after.slice();
                done.marks = {before, after};
            }
        }
        if (isTable(store.objects)) {
            const pairs: KeyPair[] = [];
            for (const key of Object.keys(store.objects)) {
                // 默认物体（''）是「没被标记盖住的造型」，不属于哪个文件夹
                if (key && folder(key) !== key) {
                    pairs.push([key, folder(key)]);
                }
            }
            done.objects = moveKeys(store.objects, pairs);
        }
    }
    const costumes = (change.costumes ?? []).filter(([from, to]) => from !== to);
    if (costumes.length) {
        done.costumes = moveKeys(store.costumes, costumes);
        if (moveFrames(store, costumes)) {
            done.frames = costumes.map(([from, to]) => [from, to]);
        }
    }
    return done.marks || done.objects.length || done.costumes.length || done.frames.length ? done : null;
};

/** 一次改写的反方向：放一遍就是撤销。 */
export const invertEngineRekey = (rekey: EngineRekey): EngineRekey => {
    const flip = (pairs: readonly KeyPair[]): KeyPair[] => pairs.map(([from, to]) => [to, from]);
    return {
        marks: rekey.marks ? {before: rekey.marks.after, after: rekey.marks.before} : null,
        objects: flip(rekey.objects),
        costumes: flip(rekey.costumes),
        frames: flip(rekey.frames)
    };
};

/**
 * 把记下来的一次改写原样放到存档上（撤销 / 重做）。就地改 `store`。
 *
 * 标记清单在两次之间可能被引擎层自己的编辑动过：还是记下来的样子就整份换回去，不是的话只把
 * 认得出的那几项换掉，别的不碰。
 * @returns 有没有改动
 */
export const applyEngineRekey = (store: unknown, rekey: EngineRekey): boolean => {
    if (!isTable(store)) {
        return false;
    }
    let changed = false;
    if (rekey.marks && Array.isArray(store.marks)) {
        const {before, after} = rekey.marks;
        const now = store.marks as string[];
        if (sameList(now, before)) {
            store.marks = after.slice();
            changed = true;
        } else if (before.length === after.length) {
            const map = new Map(before.map((one, i) => [one, after[i]]));
            const next = [...new Set(now.map(one => map.get(one) ?? one))].filter(Boolean);
            if (!sameList(now, next)) {
                store.marks = next;
                changed = true;
            }
        }
    }
    if (moveKeys(store.objects, rekey.objects).length) {
        changed = true;
    }
    if (moveKeys(store.costumes, rekey.costumes).length) {
        changed = true;
    }
    if (rekey.frames.length && moveFrames(store, rekey.frames)) {
        changed = true;
    }
    return changed;
};

/** 两份「造型 id → 全名」对出改了全名的那些。 */
export const diffCostumeKeys = (
    before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>
): KeyPair[] => {
    const out: KeyPair[] = [];
    for (const [id, was] of before) {
        const now = after.get(id);
        if (now !== undefined && now !== was) {
            out.push([was, now]);
        }
    }
    return out;
};
