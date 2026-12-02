/**
 * 协作文档（Y.Doc）的布局。见 docs/collaboration/design.md §3。
 *
 * 根类型都是 Y.Map；叶子值多数是普通 JSON（一个实体一条），合并粒度就是实体。只有
 * 每个角色下面那几张表是嵌套的 Y.Map，好让"两个人改同一个角色的不同积木"各写各的
 * 键、互不覆盖。
 */
import * as Y from 'yjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * 文档格式版本。
 *  1 —— 一块积木整条存。
 *  2 —— 一块积木拆成本身、挂在哪、坐标、字段几条（见 model/blockDoc）。格式 1 的文档照样能读。
 * 比这个大的文档是更新的编辑器写的，不能读（按旧格式理解会把积木读错），进房间时拦住，让人刷新。
 */
export const FORMAT_VERSION = 2;

/** 每个角色下面的子表。 */
export const TARGET_TABLES = ['blocks', 'comments', 'frames', 'variables', 'costumes', 'sounds'] as const;
export type TargetTable = typeof TARGET_TABLES[number];

/** 角色下面整条存的值。 */
export const TARGET_VALUES = ['props', 'codeFiles', 'ext'] as const;

export const roots = (doc: Y.Doc) => ({
    meta: doc.getMap<Any>('meta'),
    targets: doc.getMap<Y.Map<Any>>('targets'),
    monitors: doc.getMap<Any>('monitors'),
    scenes: doc.getMap<Any>('scenes'),
    library: doc.getMap<Any>('library'),
    gandi: doc.getMap<Any>('gandi'),
    files: doc.getMap<Y.Text>('files'),
    paint: doc.getMap<Y.Map<Any>>('paint'),
    score: doc.getMap<Y.Map<Any>>('score')
});

export type Roots = ReturnType<typeof roots>;

/** 取（或建）角色的 Y.Map。建的时候把子表一起建好。 */
export const ensureTarget = (r: Roots, id: string): Y.Map<Any> => {
    let t = r.targets.get(id);
    if (!t) {
        t = new Y.Map();
        for (const table of TARGET_TABLES) {
            t.set(table, new Y.Map());
        }
        r.targets.set(id, t);
    }
    return t;
};

export const table = (t: Y.Map<Any>, name: TargetTable): Y.Map<Any> => {
    let m = t.get(name);
    if (!(m instanceof Y.Map)) {
        m = new Y.Map();
        t.set(name, m);
    }
    return m;
};

/** 把一张 Y.Map 读成普通对象。 */
export const plain = <T = Any>(m: Y.Map<Any> | undefined): Record<string, T> => {
    const out: Record<string, T> = {};
    if (!m) {
        return out;
    }
    m.forEach((v, k) => {
        out[k] = (v instanceof Y.AbstractType ? v.toJSON() : v) as T;
    });
    return out;
};
