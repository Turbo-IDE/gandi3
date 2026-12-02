import * as Y from 'yjs';

/**
 * 瓦片地图的协作同步。
 *
 * 一只角色的地图在文档里是 `targets/<角色>/tilemap` 这张表，键是 meta、每套图块集、每张地图、
 * 每一块 32×32 的格子（拆法见 scratch-vm 的 engine/tilemap/collab.js）。
 *
 * 和别的部分一样是三方比较：「底」是上一次和文档对齐时这边的样子，只把「现在 ≠ 底」的键写出去。
 * 文档里别人刚改、这边还没落下来的键，底和现在是一样的，不会被当成本地改动写回去。
 *
 * 一个键在文档里是后写的盖先写的。图块集、地图的设置这样就够了；格子不行 —— 两个人凑在同一块里
 * 画（一起摆一个房间），谁晚到谁就把对方刚画的整块盖掉。所以格子那些键再按格合并一次：
 *
 *   写出去的时候，文档里这一块已经不是底了（别人的改动先到）：这边动过的格子用这边的，
 *     没动过的用文档里的，合好再写。
 *   写出去以后几秒内，文档里这一块变成了别人的（两边同时写，文档挑了他的）：记着刚才是在什么
 *     上面改成什么的，照样合一遍，合出来和文档不一样就再写回去。对面收到的是带着两边改动的一块。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 写出去以后多久之内，被别人盖掉还算「同时改的」。 */
const ECHO_MS = 4000;

interface Sent {
    /** 改之前这一块的样子；没有这一块是 undefined。 */
    before: string | undefined;
    wrote: string;
    at: number;
}

export class TilemapSync {
    private base = new Map<string, Map<string, string>>();
    /** 刚写出去的格子块，按角色、按键。 */
    private sent = new Map<string, Map<string, Sent>>();

    /**
     * @param runtime VM 的运行时。
     * @param rewrite 合并以后这只角色还有东西要写回文档：叫同步引擎再收一次。
     */
    constructor (private runtime: Any, private rewrite?: (targetId: string) => void) {}

    private get manager (): Any {
        return this.runtime.tilemaps ?? null;
    }

    private static tableOf (y: Y.Map<Any>): Y.Map<Any> | null {
        const table = y.get('tilemap');
        return table instanceof Y.Map ? table : null;
    }

    private static wanted (y: Y.Map<Any>): Map<string, string> {
        const want = new Map<string, string>();
        TilemapSync.tableOf(y)?.forEach((value: Any, key: string) => {
            if (typeof value === 'string') {
                want.set(key, value);
            }
        });
        return want;
    }

    /**
     * 这个键是不是一块能按格合并的格子：手画的层才合。照规则生成的层是算出来的，不是谁画的，
     * 两边各算各的，结果本来就一样。
     */
    private mergeable (t: Any, key: string): boolean {
        if (key.charCodeAt(0) !== 99 || key.charCodeAt(1) !== 32) {
            return false;
        }
        const tm = this.manager;
        const address = tm?.constructor?.collab?.chunkAddress?.(key);
        const store = address ? tm.storeOf(t) : null;
        const layer = store?.maps.find((m: Any) => m.id === address.mapId)?.layers.find((l: Any) => l.id === address.layerId);
        return Boolean(layer && !layer.auto);
    }

    /**
     * 按格合并一块：这边动过的格子（mine ≠ before）用这边的，别的用对面的。yieldSame：两边都动过的
     * 格子让给对面。
     * @returns 合好的那一块；整块都空了是 ''；数据坏了读不出来是 null（那就不合，照原来的规矩办）。
     */
    private merge (
        before: string | undefined, mine: string | undefined, theirs: string | undefined, yieldSame = false
    ): string | null {
        const collab = this.manager?.constructor?.collab;
        if (!collab) {
            return null;
        }
        const read = (text: string | undefined): Uint32Array | null | undefined =>
            (typeof text === 'string' ? collab.decodeChunk(text)?.ids ?? null : undefined);
        const a = read(before);
        const b = read(mine);
        const c = read(theirs);
        if (a === null || b === null || c === null) {
            return null;
        }
        const size: number = (a ?? b ?? c)?.length ?? 0;
        if (!size) {
            return '';
        }
        const out = new Uint32Array(size);
        let any = false;
        for (let i = 0; i < size; i++) {
            const was = a ? a[i] : 0;
            const now = b ? b[i] : 0;
            const other = c ? c[i] : 0;
            // 两边改了同一格：文档已经挑了对面的，就听文档的（不然两边各自把自己的写回去，来回盖）
            out[i] = now === was || (yieldSame && other !== was) ? other : now;
            any = any || out[i] !== 0;
        }
        return any ? collab.encodeChunk({ids: out, version: 0}) : '';
    }

    /**
     * 本地 → 文档：把这只角色的地图里改过的键写出去。要在文档事务里调。
     * @returns 写了几个键。
     */
    collect (t: Any, y: Y.Map<Any>): number {
        const tm = this.manager;
        if (!tm || t.isStage) {
            return 0;
        }
        const now: Map<string, string> = tm.collabRecord(t);
        let base = this.base.get(t.id);
        let table = TilemapSync.tableOf(y);
        if (!base) {
            // 这只角色还没和文档对过：文档里已经有地图，就等它落下来，不拿这边的去盖
            if (table && table.size > 0) {
                return 0;
            }
            base = new Map();
        }
        let wrote = 0;
        if (!table) {
            if (now.size === 0) {
                this.base.set(t.id, new Map());
                return 0;
            }
            table = new Y.Map();
            y.set('tilemap', table);
        }
        let sent = this.sent.get(t.id);
        if (!sent) {
            sent = new Map();
            this.sent.set(t.id, sent);
        }
        const at = Date.now();
        let merged = false;
        const note =(key: string, before: string | undefined, value: string): void => {
            // 接着在同一块里画：「改之前」还是最早那一次的
            const had = sent.get(key);
            sent.set(key, {before: had && at - had.at < ECHO_MS ? had.before : before, wrote: value, at});
        };
        const put = (key: string, was: string | undefined, mine: string | undefined): void => {
            const inDoc: Any = table.get(key);
            const theirs: string | undefined = typeof inDoc === 'string' ? inDoc : undefined;
            let value = mine;
            if (this.mergeable(t, key)) {
                if (theirs !== was) {
                    // 别人的改动先到了文档，这边还没落下来：按格合
                    const both = this.merge(was, mine, theirs);
                    if (both !== null) {
                        value = both || undefined;
                        merged = merged || value !== mine;
                    }
                }
                note(key, theirs !== was ? theirs : was, value ?? '');
            }
            if (value === theirs) {
                return;
            }
            if (typeof value === 'string') {
                table.set(key, value);
            } else {
                table.delete(key);
            }
            wrote++;
        };
        for (const [key, value] of now) {
            if (base.get(key) !== value) {
                put(key, base.get(key), value);
            }
        }
        for (const [key, value] of base) {
            if (!now.has(key)) {
                put(key, value, undefined);
            }
        }
        if (merged) {
            // 合过的块写进文档的不是这边现在的样子：把文档落回这边，底照落完的记
            tm.collabApply(t, TilemapSync.wanted(y));
            this.base.set(t.id, new Map(tm.collabRecord(t)));
        } else {
            this.base.set(t.id, new Map(now));
        }
        return wrote;
    }

    /** 文档 → 本地。本地没收的改动要先收（见同步引擎的 flush），这里照文档摆。 */
    apply (t: Any, y: Y.Map<Any>): boolean {
        const tm = this.manager;
        if (!tm || t.isStage) {
            return false;
        }
        const want = TilemapSync.wanted(y);
        const doc = new Map(want);
        // 刚写出去的块被别人的盖了：两边是同时改的，把这边改的格子合回去
        const sent = this.sent.get(t.id);
        const inDoc = new Map<string, string | undefined>();
        if (sent) {
            const now = Date.now();
            for (const [key, mine] of sent) {
                if (now - mine.at > ECHO_MS) {
                    sent.delete(key);
                    continue;
                }
                const theirs = want.get(key);
                if ((theirs ?? '') === mine.wrote) {
                    continue;
                }
                sent.delete(key);
                const merged = this.merge(mine.before, mine.wrote || undefined, theirs, true);
                if (merged === null || merged === (theirs ?? '')) {
                    continue;
                }
                inDoc.set(key, theirs);
                if (merged) {
                    want.set(key, merged);
                } else {
                    want.delete(key);
                }
            }
        }
        const changed: boolean = tm.collabApply(t, want);
        // 图块集的图是这只角色的造型：造型刚到的时候在这里补着装载
        if (t.sprite?.tilemap) {
            tm._syncAtlases(t.sprite);
        }
        /*
         * 落完以后这边和文档不一样的键（合回去的块、照规则重算过的生成层）：底记文档里的样子，
         * 下一次收的时候就会把这边的写出去。
         */
        const local: Map<string, string> = tm.collabRecord(t);
        const base = new Map<string, string>(local);
        let behind = false;
        for (const [key, value] of local) {
            if (doc.get(key) !== value) {
                behind = true;
                if (doc.has(key)) {
                    base.set(key, doc.get(key) as string);
                } else {
                    base.delete(key);
                }
            }
        }
        for (const [key, value] of doc) {
            if (!local.has(key)) {
                behind = true;
                base.set(key, value);
            }
        }
        this.base.set(t.id, base);
        if (behind) {
            this.rewrite?.(t.id);
        }
        return changed;
    }

    /** 文档里这只角色的地图，拼回存档里的那一段；没有就是 undefined。 */
    snapshot (y: Y.Map<Any>): Any {
        const collab = this.manager?.constructor?.collab;
        const want = TilemapSync.wanted(y);
        if (!collab || !want.has('meta')) {
            return undefined;
        }
        const store = collab.buildStore(want);
        return store ? store.toJSON() : undefined;
    }

    forget (id: string): void {
        this.base.delete(id);
        this.sent.delete(id);
    }
}
