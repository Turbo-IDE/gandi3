/**
 * 积木在协作文档里的形状，以及它和 VM 积木表之间的来回。
 *
 * 文档里每块积木一条记录，**只记它自己挂在哪儿**（父积木 + 插槽 + 同槽次序），不记
 * `next` 和 `inputs` 里指向谁 —— 那两样是从"谁挂在我这儿"反推出来的。这样两个人同时
 * 往同一个口子里接积木，文档里是两条各自完好的记录，而不是互相覆盖的一个指针；谁接在
 * 前面由派生规则说了算，各端算出来一样（见 {@link deriveBlocks}）。
 *
 * 派生只在读的时候做，**不回写文档**（评审意见 2.2）：修正出来的形状只存在于 VM 里。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 文档里的一块积木。字段名取短，一个作品上万块。 */
export interface BlockRecord {
    /** opcode */
    op: string;
    /** 父积木 id；顶层为 null */
    p: string | null;
    /** 插槽：`'next'` 或输入名；顶层为 null */
    s: string | null;
    /** 这是某个输入口里的 shadow */
    sh?: 1;
    /** 同一插槽里有好几块时的先后（只在并发时出现，平时省略） */
    o?: string;
    /** fields：name → [value, id?, variableType?] */
    f?: Record<string, [unknown, (string | null)?, string?]>;
    /** mutation（VM 的对象形状，原样） */
    m?: Any;
    /** 顶层坐标 */
    x?: number;
    y?: number;
    /** 挂着的注释 id */
    c?: string;
    /** Gandi：隐藏、锁定、折叠 */
    hd?: 1;
    lk?: 1;
    cl?: 1;
}

/** VM 里的一块积木（`target.blocks._blocks[id]`）。 */
export interface VmBlock {
    id: string;
    opcode: string;
    inputs: Record<string, {name: string; block: string | null; shadow: string | null}>;
    fields: Record<string, {name: string; value: unknown; id?: string | null; variableType?: string}>;
    next: string | null;
    topLevel: boolean;
    parent: string | null;
    shadow: boolean;
    mutation?: Any;
    x?: number | string;
    y?: number | string;
    comment?: string;
    hidden?: boolean;
    locked?: boolean;
    collapsed?: boolean;
}

const num = (v: unknown): number | undefined => {
    const n = typeof v === 'string' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : undefined;
};

/**
 * VM 积木表 → 每块积木的记录。
 *
 * 插槽从父积木那一侧读：父积木的 `next` 指向它就是 `'next'`，`inputs[k].block` 或
 * `.shadow` 指向它就是 `k`。被真积木盖住的 shadow 也要记下来（它的插槽照样是那个输入
 * 名，只是多一个 `sh`），不然拖走盖着的积木后 shadow 就没了。
 */
export const recordsFromVm = (blocks: Record<string, VmBlock>): Record<string, BlockRecord> => {
    const slotOf = new Map<string, string>();
    /*
     * 被真积木盖住的 shadow：它挂在哪块积木上，只能从那块积木的输入口读。
     *
     * VM 在把一块返回值积木接进参数口时，会把被盖住的那个 shadow 的 `parent` 清成 null（它此刻不在
     * 积木树上，只是记在 `inputs[k].shadow` 里等着被放回来）。按它自己的 parent 判断，它就成了"顶层"，
     * 记进文档后跟那个口子断了关系 —— 别人那边派生出来的口子只有返回值积木、没有 shadow；等返回值积木
     * 被拖走，口子里什么都不剩，画出来是一块没有输入框的纯色空槽。
     */
    const coveredBy = new Map<string, string>();
    for (const id in blocks) {
        const b = blocks[id];
        if (b.next) {
            slotOf.set(b.next, 'next');
        }
        for (const name in b.inputs) {
            const input = b.inputs[name];
            if (input.block) {
                slotOf.set(input.block, name);
            }
            if (input.shadow && input.shadow !== input.block) {
                slotOf.set(input.shadow, name);
                coveredBy.set(input.shadow, id);
            }
        }
    }
    const out: Record<string, BlockRecord> = {};
    for (const id in blocks) {
        const b = blocks[id];
        if (!b || typeof b.opcode !== 'string') {
            continue;
        }
        /*
         * 父积木没有指回来的，按顶层记：插槽只能从父积木那一侧读，读不到就没有"挂在哪"可言。
         * 记成 {p: 父, s: null} 的话派生时会被当成接在 next 上，积木跳到别处去。
         */
        // 被盖住的 shadow 以输入口那一侧为准（见上）
        const parent = b.shadow && coveredBy.has(id) ? coveredBy.get(id)! : b.parent;
        const top = !parent || !blocks[parent] || !slotOf.has(id);
        const rec: BlockRecord = {
            op: b.opcode,
            p: top ? null : parent,
            s: top ? null : (slotOf.get(id) ?? null)
        };
        if (b.shadow) {
            rec.sh = 1;
        }
        const fields = Object.keys(b.fields || {});
        if (fields.length) {
            rec.f = {};
            for (const name of fields) {
                const field = b.fields[name];
                const entry: [unknown, (string | null)?, string?] = [field.value];
                if (field.id !== undefined || field.variableType) {
                    entry.push(field.id ?? null);
                }
                if (field.variableType) {
                    entry.push(field.variableType);
                }
                rec.f[name] = entry;
            }
        }
        if (b.mutation) {
            rec.m = b.mutation;
        }
        if (top) {
            const x = num(b.x);
            const y = num(b.y);
            if (x !== undefined) {
                rec.x = x;
            }
            if (y !== undefined) {
                rec.y = y;
            }
        }
        if (b.comment) {
            rec.c = b.comment;
        }
        if (b.hidden) {
            rec.hd = 1;
        }
        if (b.locked) {
            rec.lk = 1;
        }
        if (b.collapsed) {
            rec.cl = 1;
        }
        out[id] = rec;
    }
    return out;
};

/** 比较两条记录（字段顺序无关）。 */
export const sameRecord = (a: unknown, b: unknown): boolean => stableJson(a) === stableJson(b);

export const stableJson = (v: unknown): string => {
    if (v === null || typeof v !== 'object') {
        return JSON.stringify(v) ?? 'null';
    }
    if (Array.isArray(v)) {
        return `[${v.map(stableJson).join(',')}]`;
    }
    const keys = Object.keys(v as object).filter(k => (v as Any)[k] !== undefined).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson((v as Any)[k])}`).join(',')}}`;
};

const byOrder = (records: Record<string, BlockRecord>) => (a: string, b: string): number => {
    const oa = records[a].o ?? '';
    const ob = records[b].o ?? '';
    if (oa !== ob) {
        return oa < ob ? -1 : 1;
    }
    return a < b ? -1 : a > b ? 1 : 0;
};

/**
 * 记录 → VM 积木表。确定性：同一份记录，各端得到同一张表。
 *
 * 修正规则（design §4；合法性见 docs/collaboration/block-legality-design.md §4.2）：
 *  1. 父积木不存在 → 成为顶层。
 *  2. 成环 → 环上 id 最小的那块断开，成为顶层。
 *  R3–R7、R9. 挂不上的（口不存在、连接种类不对、类型检查不过、影子下挂真积木、自制积木原型、帽子挂在
 *     下面）→ 连同下面整串成为顶层。按积木库的真实形状判断（setShapeOracle）；哪边形状未知就不按
 *     那边判断，原样保留。
 *  3. 同一个 `next` 或 C 口里挂了好几块 → 按 (o, id) 排，依次接在前一段的末尾，一块不丢。
 *  4. 同一个值口里有好几块非 shadow → 排第一的留下，其余成为顶层；shadow 各口留一块。
 *  5. 缺 shadow 不补（补出来的 id 各端不同）。
 * 断开成为顶层的积木放在原来那串脚本的根旁边，依次错开。原始记录不动，条件恢复后下一次派生自动回原位。
 */
/**
 * 这块积木底下能不能再接积木（有没有 next 口）。
 *
 * 文档不知道积木的形状，只有 opcode 和 mutation。两个人同时往同一个 next 口接积木时，派生规则
 * 把它们一个接一个串起来（规则 3）—— 串到一块"帽尾"积木（重复执行、停止全部脚本……）下面，
 * 积木库画不出来（"next statement does not exist"），整串脚本就从工作区上消失了。
 *
 * 编辑器启动时用积木库 / 扩展信息把判断换成准的（setHasNext）；这里的默认值覆盖 Scratch 自带的
 * 那几块。
 */
let hasNextImpl = (op: string, mutation: Any): boolean => {
    if (op === 'control_forever' || op === 'control_delete_this_clone' || op === 'procedures_return') {
        return false;
    }
    if (op === 'control_stop') {
        // "停止 其他脚本"底下能接，"全部 / 这个脚本"不能：看 mutation 里的 hasnext
        return String(mutation?.hasnext) === 'true';
    }
    return true;
};

export const setHasNext = (fn: (op: string, mutation: Any) => boolean): void => {
    hasNextImpl = fn;
};

/**
 * 一块积木的形状：有哪些口、每个口收什么、上下能不能接、自己能不能插进值口。
 *
 * 由积木库的真实定义算出来（编辑器里装的是 session.ts 的 installShapes：在屏幕外的工作区里建一块、
 * 套上 mutation，读它的连接），和画积木用的是同一份定义，所以「派生认为合法」就等于「画得出来」。
 * 见 docs/collaboration/block-legality-design.md §4.1。
 */
export interface BlockShape {
    previous: boolean;
    next: boolean;
    /** 能插进值口：null 表示没有输出；check 为 null 表示什么口都能插 */
    output: {check: string[] | null} | null;
    /** 口名 → 语句口 / 值口，以及值口的类型检查 */
    inputs: Record<string, {statement: boolean; check: string[] | null}>;
}

/** 形状未知（定义没加载、建不出来、是占位积木）时返回 null：这时不据此断开任何连接。 */
let shapeImpl: (op: string, mutation: Any) => BlockShape | null = () => null;

export const setShapeOracle = (fn: (op: string, mutation: Any) => BlockShape | null): void => {
    shapeImpl = fn;
};

/** 积木库 Connection.checkType_：任一边没有检查就通过，否则要有交集。 */
const checksMatch = (a: string[] | null, b: string[] | null): boolean =>
    !a || !b || a.some(x => b.includes(x));

/** 派生时断开的积木，以及断开的原因（给界面提示用，见 §5.3）。每次 deriveBlocks 覆盖。 */
export type DetachReason = 'missing-parent' | 'cycle' | 'no-input' | 'wrong-kind' | 'type' | 'shadow-parent' |
    'prototype' | 'crowded' | 'no-next';
let lastDetached = new Map<string, DetachReason>();
/** 最近一次 deriveBlocks 断开了哪些积木。 */
export const detachedByLastDerive = (): ReadonlyMap<string, DetachReason> => lastDetached;

export const deriveBlocks = (records: Record<string, BlockRecord>): Record<string, VmBlock> => {
    const ids = Object.keys(records).sort();
    const parent = new Map<string, string | null>();
    for (const id of ids) {
        const r = records[id];
        parent.set(id, r.p && records[r.p] && r.p !== id ? r.p : null);
    }
    // 2. 环：沿父链走，回到走过的点就是环
    const state = new Map<string, 1 | 2>();
    for (const start of ids) {
        const path: string[] = [];
        let cur: string | null = start;
        while (cur && !state.has(cur)) {
            state.set(cur, 1);
            path.push(cur);
            cur = parent.get(cur) ?? null;
        }
        if (cur && state.get(cur) === 1) {
            const loop = path.slice(path.indexOf(cur));
            const cut = loop.slice().sort()[0];
            parent.set(cut, null);
        }
        for (const p of path) {
            state.set(p, 2);
        }
    }
    // 按插槽分组
    const children = new Map<string, Map<string, string[]>>();
    for (const id of ids) {
        const p = parent.get(id);
        if (!p) {
            continue;
        }
        const slot = records[id].s || 'next';
        let slots = children.get(p);
        if (!slots) {
            slots = new Map();
            children.set(p, slots);
        }
        const list = slots.get(slot) ?? [];
        list.push(id);
        slots.set(slot, list);
    }
    const out: Record<string, VmBlock> = {};
    for (const id of ids) {
        const r = records[id];
        const b: VmBlock = {
            id,
            opcode: r.op,
            inputs: {},
            fields: {},
            next: null,
            topLevel: false,
            parent: parent.get(id) ?? null,
            shadow: !!r.sh
        };
        for (const name in r.f || {}) {
            const [value, fid, vtype] = r.f![name];
            const field: VmBlock['fields'][string] = {name, value};
            if (fid !== undefined) {
                field.id = fid;
            }
            if (vtype) {
                field.variableType = vtype;
            }
            b.fields[name] = field;
        }
        if (r.m !== undefined) {
            b.mutation = r.m;
        }
        if (r.c) {
            b.comment = r.c;
        }
        if (r.hd) {
            b.hidden = true;
        }
        if (r.lk) {
            b.locked = true;
        }
        if (r.cl) {
            b.collapsed = true;
        }
        out[id] = b;
    }
    const detached = new Map<string, DetachReason>();
    for (const id of ids) {
        const p = records[id].p;
        if (p && parent.get(id) === null && !records[id].sh) {
            detached.set(id, records[p] && p !== id ? 'cycle' : 'missing-parent');
        }
    }
    const detach = (id: string, why: DetachReason): void => {
        out[id].parent = null;
        if (!out[id].shadow) {
            detached.set(id, why);
        }
    };
    const shapes = new Map<string, BlockShape | null>();
    const shapeOf = (id: string): BlockShape | null => {
        if (!shapes.has(id)) {
            let s: BlockShape | null = null;
            try {
                s = shapeImpl(out[id].opcode, out[id].mutation);
            } catch {
                s = null;
            }
            shapes.set(id, s);
        }
        return shapes.get(id)!;
    };
    /** 底下能不能再接：形状已知按形状，未知按默认表（帽尾积木那几块）。 */
    const canHaveNext = (id: string): boolean => {
        const s = shapeOf(id);
        return s ? s.next : hasNextImpl(out[id].opcode, out[id].mutation);
    };
    /**
     * 这块积木能不能挂在父积木的这个口上（设计 §4.2 R3–R7、R9）。能就返回 null，不能就返回原因。
     * 哪一边的形状未知，就不按那一边判断（U）：宁可原样保留，也不因为不知道而把积木挪走。
     */
    const refuse = (p: string, slot: string, id: string): DetachReason | null => {
        const pb = out[p];
        const cb = out[id];
        if (pb.shadow && !cb.shadow) {
            return 'shadow-parent';
        }
        // 自制积木：原型里不许接真积木，定义的原型口只收原型（积木库 connection.js 同样两条）
        if ((pb.opcode === 'procedures_prototype' || pb.opcode === 'procedures_declaration') && !cb.shadow) {
            return 'prototype';
        }
        if (slot === 'custom_block' && pb.opcode === 'procedures_definition' && cb.opcode !== 'procedures_prototype') {
            return 'prototype';
        }
        if (cb.opcode === 'procedures_prototype' && pb.opcode !== 'procedures_definition') {
            return 'prototype';
        }
        const ps = shapeOf(p);
        const cs = shapeOf(id);
        if (slot === 'next') {
            if (!canHaveNext(p)) {
                return 'no-next';
            }
            return cs && !cs.previous ? 'wrong-kind' : null;
        }
        if (!ps) {
            return null;
        }
        const input = ps.inputs[slot];
        if (!input) {
            return 'no-input';
        }
        if (!cs) {
            return null;
        }
        if (input.statement) {
            return !cs.previous || cs.output ? 'wrong-kind' : null;
        }
        if (!cs.output) {
            return 'wrong-kind';
        }
        return checksMatch(input.check, cs.output.check) ? null : 'type';
    };
    /**
     * 3. 把一串积木依次接在 start 这一段的末尾。末尾是一块底下不能接的积木（重复执行、停止全部……）
     *    时接不上：剩下的都成为顶层（放在原脚本旁边），一块不丢。
     */
    const chainAfter = (start: string, list: string[]): void => {
        let tail = start;
        for (const id of list) {
            const t = out[tail];
            if (t.next) {
                // 前一段的末尾：沿 next 走到底
                let end = t.next;
                const seen = new Set<string>([tail]);
                while (out[end].next && !seen.has(end)) {
                    seen.add(end);
                    end = out[end].next!;
                }
                tail = end;
            }
            if (!canHaveNext(tail)) {
                detach(id, 'no-next');
                continue;
            }
            out[tail].next = id;
            out[id].parent = tail;
            // 下一块接在这一段的末尾
            tail = id;
        }
    };
    /** 被真积木盖住的 shadow（见下面输入口那一段） */
    const covered = new Set<string>();
    const order = byOrder(records);
    for (const [p, slots] of children) {
        const pb = out[p];
        if (!pb) {
            // 父积木是一块被挤掉删了的 shadow（见下面值口那段）：它底下的积木交给后面「父积木不在」那一步
            continue;
        }
        for (const [slot, all] of slots) {
            all.sort(order);
            // 先排除挂不上的：不合法的积木不能占住这个口，把合法的挤走
            const list: string[] = [];
            for (const id of all) {
                const why = refuse(p, slot, id);
                if (why) {
                    detach(id, why);
                } else {
                    list.push(id);
                }
            }
            if (!list.length) {
                continue;
            }
            if (slot === 'next') {
                chainAfter(p, list);
                continue;
            }
            /*
             * C 口（语句口）里同时挂了好几串（几个人同时往同一个空 C 里放）：第一串放进口里，其余依次
             * 接在它后面，都留在 C 里（设计 §4.2 R8）。口里有 shadow 的（自制积木定义的原型口）照值口办。
             */
            const statement = shapeOf(p)?.inputs[slot]?.statement === true;
            if (statement && !list.some(id => out[id].shadow)) {
                const [first, ...rest] = list;
                pb.inputs[slot] = {name: slot, block: first, shadow: null};
                chainAfter(first, rest);
                continue;
            }
            {
                const shadows = list.filter(id => out[id].shadow);
                const real = list.filter(id => !out[id].shadow);
                const shadow = shadows[0] ?? null;
                for (const extra of shadows.slice(1)) {
                    detach(extra, 'crowded');
                    delete out[extra];
                }
                const block = real[0] ?? shadow;
                for (const extra of real.slice(1)) {
                    detach(extra, 'crowded');
                }
                if (block) {
                    pb.inputs[slot] = {name: slot, block, shadow};
                }
                /*
                 * 被真积木盖住的 shadow：和 VM 自己的样子一致，parent 是 null（它不在积木树上，只记在
                 * 输入口的 shadow 上）。派生结果要和 VM 本地拖出来的形状一模一样，不然两边一比就是
                 * 差别，同步引擎会来回改它。
                 */
                if (shadow && block && block !== shadow) {
                    covered.add(shadow);
                }
            }
        }
    }
    // 挂在被删掉的 shadow 上的：父积木不在了
    for (const id in out) {
        const pid = out[id].parent;
        if (pid && !out[pid]) {
            detach(id, 'missing-parent');
        }
    }
    // 1./2./4. 顶层：坐标
    for (const id of covered) {
        if (out[id]) {
            out[id].parent = null;
        }
    }
    /** 记录里这块积木所在脚本的根（沿记录的父积木往上走，不看派生后的样子） */
    const recordRoot = (id: string): string => {
        let cur = id;
        const seen = new Set<string>();
        while (records[cur]?.p && records[records[cur].p!] && !seen.has(cur)) {
            seen.add(cur);
            cur = records[cur].p!;
        }
        return cur;
    };
    /** 同一串脚本旁边已经放了几串被断开的：依次错开，不叠在一起 */
    const placed = new Map<string, number>();
    for (const id of ids) {
        const b = out[id];
        if (!b || b.parent || covered.has(id)) {
            continue;
        }
        if (b.shadow && records[id].p) {
            // 失去父积木的 shadow 没有意义
            delete out[id];
            continue;
        }
        b.topLevel = true;
        const r = records[id];
        if (r.x !== undefined && r.y !== undefined) {
            b.x = r.x;
            b.y = r.y;
        } else {
            // 落脚点：它原来所在那串脚本（按记录往上找）的根旁边；同一串里挪出来的依次错开
            const homeId = r.p && out[r.p] ? recordRoot(r.p) : '';
            const home = homeId ? records[homeId] : null;
            const k = placed.get(homeId) ?? 0;
            placed.set(homeId, k + 1);
            b.x = (num(home?.x) ?? 0) + 40 + (k * 32);
            b.y = (num(home?.y) ?? 0) + 40 + (k * 32);
        }
    }
    lastDetached = new Map([...detached].filter(([id]) => out[id]));
    // shadow 被删了但输入口还指着它
    for (const id in out) {
        const b = out[id];
        for (const name in b.inputs) {
            const input = b.inputs[name];
            if (input.shadow && !out[input.shadow]) {
                input.shadow = null;
            }
            if (input.block && !out[input.block]) {
                input.block = input.shadow;
            }
            if (!input.block && !input.shadow) {
                delete b.inputs[name];
            }
        }
    }
    return out;
};
