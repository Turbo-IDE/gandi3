/**
 * 离线改动被别人的版本盖掉时说一声。
 *
 * 断线期间的本地改动在重连时自动合并（Yjs），同一个键两边都改了的，只留一边（按客户端 id 定，不按时间）。
 * 留下的是对方那边时，自己的改动就悄悄没了。所以断线期间记下自己改过的每个键、改成了什么；重连同步完，
 * 文档里这个键已经不是自己写的值，就是被盖掉了。
 *
 * 只看 Y.Map 的键：积木、造型、属性这些按实体存的记录都是这种，后写的盖先写的。代码文件正文（Y.Text）
 * 逐字合并，不会整段丢；评论、聊天一条一个键，不会撞。
 */
import * as Y from 'yjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 一处被盖掉的改动：在文档里的位置（根、键……）和最后那个键。 */
export interface LostEdit {
    path: string[];
    key: string;
}

/** 不用看的根：一条一个键，两个人不会写同一个键。 */
const SKIP_ROOTS = new Set(['comments', 'chat']);

const pathOf = (doc: Y.Doc, type: Y.AbstractType<Any>): string[] | null => {
    const out: string[] = [];
    let t: Any = type;
    while (t._item) {
        const item = t._item;
        if (typeof item.parentSub !== 'string') {
            return null;
        }
        out.unshift(item.parentSub);
        t = item.parent;
    }
    for (const [name, root] of doc.share) {
        if (root === t) {
            out.unshift(name);
            return out;
        }
    }
    return null;
};

const mapAt = (doc: Y.Doc, path: string[]): Y.Map<Any> | null => {
    if (!doc.share.has(path[0])) {
        return null;
    }
    let m: Any = doc.getMap(path[0]);
    for (const k of path.slice(1)) {
        m = m.get(k);
        if (!(m instanceof Y.Map)) {
            return null;
        }
    }
    return m;
};

const encode = (v: unknown): string => v === undefined ? '\u0000deleted' : JSON.stringify(v);

/**
 * 记下 origins 这几种来源（本地编辑）的事务改过的键。start() 开始记（断线时），check() 比对并清空（同步完时）。
 */
export const offlineEdits = (doc: Y.Doc, origins: unknown[]) => {
    let recording = false;
    const edits = new Map<string, {path: string[]; key: string; value: string}>();
    const onTransaction = (txn: Y.Transaction): void => {
        if (!recording || !origins.includes(txn.origin)) {
            return;
        }
        txn.changed.forEach((keys, type) => {
            if (!(type instanceof Y.Map)) {
                return;
            }
            const path = pathOf(doc, type);
            if (!path || SKIP_ROOTS.has(path[0])) {
                return;
            }
            keys.forEach(key => {
                if (typeof key !== 'string') {
                    return;
                }
                const v = (type as Y.Map<Any>).get(key);
                // 新建的子表（一个新角色、新造型的表）：里面的键各自记，这一层不比
                if (v instanceof Y.AbstractType) {
                    return;
                }
                edits.set(`${path.join('\u0002')}\u0002${key}`, {path, key, value: encode(v)});
            });
        });
    };
    doc.on('afterTransaction', onTransaction);
    return {
        start (): void {
            recording = true;
        },
        get recording (): boolean {
            return recording;
        },
        /** 自己记下的值里，现在文档里已经不是这个值的。 */
        check (): LostEdit[] {
            const lost: LostEdit[] = [];
            for (const e of edits.values()) {
                const m = mapAt(doc, e.path);
                const now = m ? m.get(e.key) : undefined;
                if (now instanceof Y.AbstractType) {
                    continue;
                }
                if (encode(now) !== e.value) {
                    lost.push({path: e.path, key: e.key});
                }
            }
            edits.clear();
            recording = false;
            return lost;
        },
        destroy (): void {
            doc.off('afterTransaction', onTransaction);
            edits.clear();
        }
    };
};

/** 被盖掉的改动落在哪几个角色（或作品的哪一部分）：给提示用的名字，去重。 */
export const whereLost = (doc: Y.Doc, lost: LostEdit[], names: {project: string; scenes: string; library: string; files: string}): string[] => {
    const out = new Set<string>();
    const targets = doc.getMap<Y.Map<Any>>('targets');
    for (const e of lost) {
        const [root, id] = e.path;
        if (root === 'targets') {
            const targetId = id ?? e.key;
            const props = targets.get(targetId)?.get('props') as Any;
            out.add(String(props?.name ?? targetId));
        } else if (root === 'scenes') {
            out.add(names.scenes);
        } else if (root === 'library') {
            out.add(names.library);
        } else if (root === 'gandi' || root === 'files') {
            out.add(names.files);
        } else {
            out.add(names.project);
        }
    }
    return [...out];
};
