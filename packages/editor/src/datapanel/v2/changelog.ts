/**
 * 改动记录：检查器里选中的那一个变量，每次被写都记一条（什么时候、从多少改成多少、哪个角色的
 * 哪一块积木写的）。
 *
 * 做法和 VM 的数据断点一样：在变量对象上把 `value` 换成存取器（编译过的脚本也是写 `.value`，
 * 一样拦得到）。只给选中的那一个装，切走就拆，所以作品里其它变量的读写一点不受影响。
 *
 * 和数据断点叠着装时：装的时候把原来的存取器（断点的）接在后面；拆的时候，如果最外层还是自己，
 * 就把原来的放回去；不是自己（之后又有人装了断点），就只把自己停掉、原样透传 —— 断点拆掉时
 * 会 `delete value` 再写回值，连自己那一层一起清掉。
 */
import {engine} from '@/vm/engine';
import {displayName} from '@/vm/displayName';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface Change {
    /** performance.now。 */
    at: number;
    prev: unknown;
    next: unknown;
    /** 写它的角色（克隆体算本体的名字）；舞台是空串；不是积木写的（面板、监视器）是 null。 */
    who: string | null;
    targetId: string | null;
    /**
     * 写它的那块积木。编译过的脚本不逐块记栈（栈顶是上一次让出的那块，比如「等待」），
     * 这时是 null，由界面按 `topBlockId` 在那段脚本里找写这个变量的积木。
     */
    blockId: string | null;
    opcode: string | null;
    /** 那段脚本的顶块。 */
    topBlockId: string | null;
}

const CAP = 300;

interface Logger {
    variable: Any;
    host: Any;
    prop: 'v' | 'value';
    changes: Change[];
    total: number;
    active: boolean;
    mine: PropertyDescriptor;
    prevDesc: PropertyDescriptor | undefined;
}

let logger: Logger | null = null;
const subs = new Set<() => void>();
let notifyQueued = false;

/** 写得再快，界面一帧最多通知一次。 */
const notify = (): void => {
    if (notifyQueued) {
        return;
    }
    notifyQueued = true;
    requestAnimationFrame(() => {
        notifyQueued = false;
        for (const fn of [...subs]) {
            fn();
        }
    });
};

const WRITES = new Set(['data_setvariableto', 'data_changevariableby']);

const writerOf = (): Pick<Change, 'who' | 'targetId' | 'blockId' | 'opcode' | 'topBlockId'> => {
    const rt = (engine.vm as Any)?.runtime;
    const thread = rt?.sequencer?.activeThread;
    if (!thread || !thread.target) {
        return {who: null, targetId: null, blockId: null, opcode: null, topBlockId: null};
    }
    const target = thread.target;
    const original = target.isOriginal === false ? target.sprite?.clones?.[0] ?? target : target;
    let blockId: string | null = null;
    try {
        blockId = thread.peekStack?.() ?? thread.topBlock ?? null;
    } catch {
        blockId = thread.topBlock ?? null;
    }
    const block = blockId ? original.blocks?.getBlock?.(blockId) ?? target.blocks?.getBlock?.(blockId) : null;
    const exact = !!block && WRITES.has(block.opcode);
    return {
        who: target.isStage ? '' : displayName(target.sprite?.name ?? '', true),
        targetId: original.id ?? null,
        blockId: exact ? blockId : null,
        opcode: exact ? block.opcode : null,
        topBlockId: thread.topBlock ?? null
    };
};

/**
 * 编译器把「整个作品只写数字」的变量放进数字槽（scratch-vm `compiler/numeric-variables.js`）：
 * 编译过的脚本直接写 `variable._slot.v`，不经过 `value`。这种变量要在槽对象上装存取器，
 * 解释执行、监视器、面板的写入经 `value` 的存取器最后也落到 `_slot.v`，一处全拦到。
 */
const hookHost = (variable: Any): {host: Any; prop: 'v' | 'value'} =>
    (variable._slot && typeof variable._slot === 'object' ? {host: variable._slot, prop: 'v'} : {host: variable, prop: 'value'});

/** 给这个变量对象装上记录；之前装着的另一个先拆掉。 */
export const startLog = (variable: Any): void => {
    if (logger?.variable === variable) {
        return;
    }
    stopLog();
    if (!variable || typeof variable !== 'object') {
        return;
    }
    const {host, prop} = hookHost(variable);
    const prevDesc = Object.getOwnPropertyDescriptor(host, prop);
    let raw = host[prop];
    const rec: Logger = {variable, host, prop, changes: [], total: 0, active: true, mine: {} as PropertyDescriptor, prevDesc};
    const mine: PropertyDescriptor = {
        configurable: true,
        enumerable: true,
        get () {
            return prevDesc?.get ? prevDesc.get.call(host) : raw;
        },
        set (next) {
            const prev = prevDesc?.get ? prevDesc.get.call(host) : raw;
            if (prevDesc?.set) {
                prevDesc.set.call(host, next);
            } else {
                raw = next;
            }
            if (!rec.active || Object.is(prev, next)) {
                return;
            }
            rec.total++;
            rec.changes.push({at: performance.now(), prev, next, ...writerOf()});
            if (rec.changes.length > CAP) {
                rec.changes.splice(0, rec.changes.length - CAP);
            }
            notify();
        }
    };
    rec.mine = mine;
    Object.defineProperty(host, prop, mine);
    logger = rec;
    notify();
};

export const stopLog = (): void => {
    const rec = logger;
    logger = null;
    if (!rec) {
        return;
    }
    rec.active = false;
    const {host, prop} = rec;
    const now = Object.getOwnPropertyDescriptor(host, prop);
    if (now && now.set === rec.mine.set) {
        const value = host[prop];
        if (rec.prevDesc && (rec.prevDesc.get || rec.prevDesc.set)) {
            Object.defineProperty(host, prop, rec.prevDesc);
        } else {
            delete host[prop];
            host[prop] = value;
        }
    }
    notify();
};

/** 数据断点要装 / 拆之前先停记录，装完再接上，免得两层存取器互相拆错。 */
export const withLogPaused = (fn: () => void): void => {
    const variable = logger?.variable;
    stopLog();
    fn();
    if (variable) {
        startLog(variable);
    }
};

export const clearLog = (): void => {
    if (logger) {
        logger.changes = [];
        logger.total = 0;
        notify();
    }
};

export const logFor = (variable: Any): {changes: Change[]; total: number} | null =>
    (logger && logger.variable === variable ? {changes: logger.changes, total: logger.total} : null);

export const subscribeLog = (fn: () => void): (() => void) => {
    subs.add(fn);
    return () => {
        subs.delete(fn);
    };
};
