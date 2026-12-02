/**
 * 作品有多大：积木数、角色数、造型 / 声音数、素材体积。
 *
 * 顶栏那个小读数和它展开的浮层用的几个数（见 ui/ProjectStats.tsx）。这里的全部心思
 * 都花在**别把编辑器拖慢**上：九千块积木、一百二十九个角色的作品上，一次全量扫描要
 * 走遍每个角色的 `_blocks`，随便挂在哪个高频事件上都会把主线程吃掉。
 *
 * 三道闸：
 *
 * 1. **没人看就不算。** 监听器是在第一个订阅者出现时才挂上的，最后一个走了就摘掉 ——
 *    顶栏读数在的时候才有一个订阅者，编辑器以别的形态跑（无顶栏的嵌入页）时这个模块
 *    一行都不跑。
 * 2. **按事件失效，不轮询。** 只听 PROJECT_CHANGED（Blockly 那边有动静才发，不是
 *    每帧）、PROJECT_LOADED 和素材加载进度。**不听 targetsUpdate** —— 作品跑起来
 *    它一秒发二十多次，useTargets 里那段注释记着裸订阅它曾吃掉 60% 的脚本时间。
 * 3. **攒一下再算，而且算在空闲里。** 事件先攒 400ms（拖一串积木会连着发好几次），
 *    然后进 requestIdleCallback —— 用户正忙的时候这件事可以往后排，它只是背景信息。
 *
 * 算出来的东西和上一次一样就不通知，React 那边连重渲染都省了。
 *
 * 代价是量过的：cs3（129 角色 / 9123 积木）上一次全量扫描 3~11ms；连着改 24 次作品，
 * 有没有这个模块的脚本时间差不到 20ms，主线程占用的差落在噪声里。
 */
import {engine} from './engine';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

export interface ProjectStats {
    /** 每个角色各有多少块积木，按 target id 查。 */
    byTarget: Record<string, number>;
    /** 全作品的积木数，不含影子块（输入槽里那些自带的圆积木）。 */
    blocks: number;
    /** 角色数，不含舞台。 */
    sprites: number;
    /** 造型数，按素材去重 —— 两个角色共用一张图只算一张。声音同理。 */
    costumes: number;
    sounds: number;
    /** 素材的未压缩字节数，同样按素材去重。 */
    bytes: number;
    /**
     * 还有素材没下下来。
     *
     * 异步加载素材时 asset.data 一开始是空的，这时候算出来的体积是个下限，
     * 读数会在后面加个省略号说明还没数完。
     */
    pending: boolean;
}

const EMPTY: ProjectStats = {
    byTarget: {}, blocks: 0, sprites: 0, costumes: 0, sounds: 0, bytes: 0, pending: false
};

let stats: ProjectStats = EMPTY;
const listeners = new Set<() => void>();

/** 素材还没下下来的时候 data 是空的，当 0；字符串素材（SVG）按 length 算。 */
const bytesOf = (asset: Any): number => {
    const d = asset && asset.data;
    if (!d) {
        return 0;
    }
    return d.byteLength || d.length || 0;
};

/** 含休眠场景里的角色 —— 它们也是作品的一部分。写法同 search/index.ts。 */
const allTargets = (): Any[] => {
    const runtime = (engine.vm as Any)?.runtime;
    if (!runtime) {
        return [];
    }
    const list: Any[] = runtime.scenes?.allOriginalTargets?.() ??
        runtime.targets?.filter?.((t: Any) => t.isOriginal) ?? [];
    return list.filter(t => t && t.isOriginal !== false);
};

const scan = (): ProjectStats => {
    const byTarget: Record<string, number> = {};
    let blocks = 0;
    let sprites = 0;
    let costumes = 0;
    let sounds = 0;
    let bytes = 0;
    let pending = false;
    // 同一张图挂在好几个角色上时只算一次；克隆体不在名单里（只走 isOriginal）。
    const seen = new Set<string>();
    for (const t of allTargets()) {
        let n = 0;
        const table = t.blocks && t.blocks._blocks;
        if (table) {
            for (const id of Object.keys(table)) {
                // 影子块是输入槽里那颗自带的圆积木，用户不会认为自己「放了」它。
                if (!table[id]?.shadow) {
                    n++;
                }
            }
        }
        byTarget[t.id] = n;
        blocks += n;
        if (!t.isStage) {
            sprites++;
        }
        const sprite = t.sprite;
        for (const c of sprite?.costumes ?? []) {
            const key = c.md5 || c.assetId;
            if (key && seen.has(key)) {
                continue;
            }
            if (key) {
                seen.add(key);
            }
            costumes++;
            const size = bytesOf(c.asset);
            bytes += size;
            pending = pending || size === 0;
        }
        for (const s of sprite?.sounds ?? []) {
            const key = s.md5 || s.assetId;
            if (key && seen.has(key)) {
                continue;
            }
            if (key) {
                seen.add(key);
            }
            sounds++;
            const size = bytesOf(s.asset);
            bytes += size;
            pending = pending || size === 0;
        }
    }
    return {byTarget, blocks, sprites, costumes, sounds, bytes, pending};
};

/** 一样就是一样：快照不换引用，订阅者也就不用重渲染。 */
const same = (a: ProjectStats, b: ProjectStats): boolean => {
    if (a.blocks !== b.blocks || a.sprites !== b.sprites || a.costumes !== b.costumes ||
        a.sounds !== b.sounds || a.bytes !== b.bytes || a.pending !== b.pending) {
        return false;
    }
    const ka = Object.keys(a.byTarget);
    const kb = Object.keys(b.byTarget);
    if (ka.length !== kb.length) {
        return false;
    }
    return ka.every(k => a.byTarget[k] === b.byTarget[k]);
};

let timer = 0;
let idle = 0;
/** 上面那个 idle 是 requestIdleCallback 的号还是 setTimeout 的号 —— 撤的时候要用对家伙。 */
let idleIsTimeout = false;

type IdleWindow = Window & {
    requestIdleCallback?: (cb: () => void, o?: {timeout: number}) => number;
    cancelIdleCallback?: (id: number) => void;
};

const cancelIdle = (): void => {
    if (!idle) {
        return;
    }
    if (idleIsTimeout) {
        window.clearTimeout(idle);
    } else {
        (window as IdleWindow).cancelIdleCallback?.(idle);
    }
    idle = 0;
};

const run = (): void => {
    idle = 0;
    const next = scan();
    if (same(stats, next)) {
        return;
    }
    stats = next;
    for (const fn of listeners) {
        fn();
    }
};

/** 攒 400ms，再等一个空闲片刻。空闲等不来就 1.5 秒后照算不误。 */
const bump = (): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
        if (idle) {
            return;
        }
        const w = window as IdleWindow;
        idleIsTimeout = !w.requestIdleCallback;
        idle = idleIsTimeout
            ? window.setTimeout(run, 0)
            : (w.requestIdleCallback as NonNullable<IdleWindow['requestIdleCallback']>)(run, {timeout: 1500});
    }, 400);
};

/**
 * 立刻把数算准，别等那 400ms 和空闲。
 *
 * 平时慢慢来是对的 —— 没人盯着一个背景数字。可鼠标停到读数上就是「我现在要看」，
 * 这时候它还显示着上一次拖积木之前的数就很蠢。多花一次扫描（大作品上几毫秒，而且
 * 是用户主动停下来的那一刻）换一个准的数，划算。
 *
 * 没人订阅时什么都不做：这个模块的第一条规矩是没人看就不算。
 */
export const primeProjectStats = (): void => {
    if (listeners.size === 0) {
        return;
    }
    window.clearTimeout(timer);
    timer = 0;
    cancelIdle();
    run();
};

let drop: (() => void) | null = null;

const install = (): void => {
    const runtime = (engine.vm as Any)?.runtime;
    if (!runtime?.on) {
        return;
    }
    /*
     * PROJECT_CHANGED 是 VM 对「作品被改了」的统一说法：Blockly 的增删改、造型和
     * 声音的增删、装扩展、场景变动都会发一次。它按用户动作发，不按帧发。
     */
    runtime.on('PROJECT_CHANGED', bump);
    runtime.on('PROJECT_LOADED', bump);
    // 素材是后补进来的，补完体积才是全的。
    const dropAssets = engine.onAssetProgress(bump);
    // events 的旧版本只有 removeListener，没有 off —— 摘不掉就是泄漏，不能只写一个。
    const unhook = (name: string): void => {
        (runtime.off ?? runtime.removeListener)?.call(runtime, name, bump);
    };
    drop = () => {
        unhook('PROJECT_CHANGED');
        unhook('PROJECT_LOADED');
        dropAssets();
    };
};

const subscribe = (fn: () => void): (() => void) => {
    if (listeners.size === 0) {
        install();
        // 第一个订阅者进来时先算一次，不然读数要等到下一次改动才有数。
        bump();
    }
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
        if (listeners.size === 0) {
            window.clearTimeout(timer);
            timer = 0;
            // 已经排上队的那次也撤掉：没人看了还去扫一遍全作品，正是这个模块要躲的事。
            cancelIdle();
            drop?.();
            drop = null;
            // 下次打开时重新算，别把上一份作品的数留着。
            stats = EMPTY;
        }
    };
};

const snapshot = (): ProjectStats => stats;

export const projectStatsStore = {subscribe, snapshot};
