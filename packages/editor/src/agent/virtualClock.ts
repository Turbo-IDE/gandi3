/**
 * 运行器的模拟时间。
 *
 * 两层：
 * 1. 扩展控制器自己的 `controller.now`：按扩展 id 登记（见 VIRTUAL_CLOCK_EXTENSIONS），逐帧换成虚拟钟。
 * 2. 第三方扩展直接读的 `Date.now` / `performance.now`：只在 run 的 `_step` 那段**同步**代码里包一层，
 *    出来就还原（正常、异常、取消都一样）。包的方式是「平移」而不是「冻结」：读到的值 = 这一帧的虚拟时刻 +
 *    这一步里真实流逝的时间。这样帧与帧之间恰好差一个标称帧长（可复现），而一步之内的差值仍是真实的，
 *    VM 排程器的时间预算、卡死检测、调试探针量的耗时都不受影响。
 *
 * 模块加载时先缓存原函数；运行器自己的计时一律用缓存的，不会被这里的包装看到。
 */

/** 缓存的原函数。运行器计时用它们，不经过任何包装。 */
export const realPerfNow: () => number = performance.now.bind(performance);
export const realDateNow: () => number = Date.now.bind(Date);

/** 控制器带 `controller.now` 的扩展 id（runtime[id].controller）。可用 registerVirtualClockExtension 追加。 */
export const VIRTUAL_CLOCK_EXTENSIONS: string[] = ['ext_gandiPhysics', 'ext_gandiParticles'];

export const registerVirtualClockExtension = (id: string): void => {
    if (!VIRTUAL_CLOCK_EXTENSIONS.includes(id)) VIRTUAL_CLOCK_EXTENSIONS.push(id);
};

export const unregisterVirtualClockExtension = (id: string): void => {
    const index = VIRTUAL_CLOCK_EXTENSIONS.indexOf(id);
    if (index >= 0) VIRTUAL_CLOCK_EXTENSIONS.splice(index, 1);
};

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface VirtualClockExtensions {
    /** 登记了、也确实带着可替换的 now 的扩展 id */
    virtualized: string[];
    /** 作品里已加载、但不在登记表里的扩展 id（它们读墙钟时只靠全局包装覆盖） */
    loadedUnregistered: string[];
    clocks: Array<{id: string; controller: Any; now: Any}>;
}

const bare = (id: string): string => id.replace(/^ext_/, '');

/** 在 runtime 上找出要换钟的扩展控制器，并点名哪些已加载的扩展不在表里。 */
export const findVirtualClocks = (vm: Any): VirtualClockExtensions => {
    const runtime = vm.runtime;
    const clocks = VIRTUAL_CLOCK_EXTENSIONS.map(id => ({id, controller: runtime?.[id]?.controller}))
        .filter(item => item.controller && typeof item.controller.now === 'function')
        .map(item => ({...item, now: item.controller.now}));
    const registered = new Set(VIRTUAL_CLOCK_EXTENSIONS.map(bare));
    let loaded: string[] = [];
    try { loaded = [...(vm.extensionManager?._loadedExtensions?.keys?.() ?? [])].map(String); } catch { /* optional */ }
    return {virtualized: clocks.map(item => item.id), clocks,
        loadedUnregistered: [...new Set(loaded)].filter(id => !registered.has(bare(id))).sort()};
};

/** 平移段之间共享的账：已经对外报过的最晚虚拟时刻（perf 域），下一帧起点不得早于它，时间才单调不减。 */
export interface WallClockTrack {
    lastPerf: number;
}

/**
 * 在 `fn` 同步执行期间把 Date.now / performance.now 平移到虚拟时刻。无论 fn 怎么结束都还原。
 * `base` 是这一帧开始时的虚拟时刻（perf 域和 Date 域各一份）。
 * `track` 记下这一步里报出的最晚时刻（含步末），调用方用它保证下一帧的 base 不小于它。
 */
export const withVirtualWallClock = <T>(base: {perf: number; date: number}, fn: () => T, track?: WallClockTrack): T => {
    const startPerf = realPerfNow();
    const previousDate = Date.now;
    const previousPerf = performance.now;
    const perfWasOwn = Object.prototype.hasOwnProperty.call(performance, 'now');
    let active = true;
    const mark = (elapsed: number): void => {
        if (track && base.perf + elapsed > track.lastPerf) track.lastPerf = base.perf + elapsed;
    };
    // 失效后（还原失败、或别人把我们包在了里面）一律退回到包装之前的函数，绝不继续报虚拟时间
    const dateWrapper = (): number => {
        if (!active) return previousDate.call(Date);
        const elapsed = realPerfNow() - startPerf;
        mark(elapsed);
        return base.date + elapsed;
    };
    const perfWrapper = (): number => {
        if (!active) return previousPerf.call(performance);
        const elapsed = realPerfNow() - startPerf;
        mark(elapsed);
        return base.perf + elapsed;
    };
    Date.now = dateWrapper;
    (performance as Any).now = perfWrapper;
    try {
        return fn();
    } finally {
        active = false;
        // 步末时刻也算：步内存下的时间戳最晚就到这
        mark(realPerfNow() - startPerf);
        if (Date.now === dateWrapper) Date.now = previousDate;
        if ((performance as Any).now === perfWrapper) {
            if (perfWasOwn) (performance as Any).now = previousPerf;
            else delete (performance as Any).now;
        }
    }
};
