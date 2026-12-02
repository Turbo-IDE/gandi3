import {useEffect, useState} from 'react';
import {engine} from '@/vm/engine';

/**
 * The readouts on the stage.
 *
 * A monitor is not part of the project's blocks: the runtime keeps a state of
 * its own, keyed by block id, and announces it after every step.  Ticking a
 * checkbox in the palette adds one, and everything about it after that -- where
 * it sits, whether it is a slider, what its slider allows -- is stored there
 * and nowhere else.
 *
 * The records are immutable ones from the VM's own copy of immutable.js.  This
 * module hands React plain objects and sends changes back through the record,
 * so nothing here has to agree with the VM about which copy of immutable is
 * the real one.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type MonitorMode = 'default' | 'large' | 'slider' | 'list';

export interface MonitorView {
    id: string;
    opcode: string;
    mode: MonitorMode;
    /** What the label reads: the sprite's name, if it is a sprite's own. */
    spriteName: string | null;
    targetId: string | null;
    params: Record<string, string>;
    /**
     * 读数。列表监视器的是 VM 里那张列表本身（不是副本，脚本原地改它这里跟着变），
     * 改没改看 `listVersion`；要哪段取哪段，别整张复制。
     */
    value: Any;
    /** 列表改一次换一个号（VM 的 getListContents）；别的监视器恒为 0。 */
    listVersion: number;
    sliderMin: number;
    sliderMax: number;
    isDiscrete: boolean;
    width: number;
    height: number;
    x: number | null;
    y: number | null;
    visible: boolean;
}

const state = (): Any => engine.vm.runtime._monitorState;

const toView = (record: Any): MonitorView => ({
    id: record.get('id'),
    opcode: record.get('opcode'),
    mode: record.get('mode'),
    spriteName: record.get('spriteName') ?? null,
    targetId: record.get('targetId') ?? null,
    params: record.get('params') ? record.get('params').toJS?.() ?? record.get('params') : {},
    // 普通数组没有 toJS，原样交出去；老路子来的 immutable List 才转一次（结果按记录缓存）
    value: record.get('value')?.toJS?.() ?? record.get('value'),
    listVersion: record.get('listVersion') || 0,
    sliderMin: record.get('sliderMin') ?? 0,
    sliderMax: record.get('sliderMax') ?? 100,
    isDiscrete: record.get('isDiscrete') !== false,
    width: record.get('width') || 0,
    height: record.get('height') || 0,
    x: record.get('x'),
    y: record.get('y'),
    visible: record.get('visible') !== false
});

/**
 * 这个监视器是不是前台场景的。
 *
 * 监视器状态是整个作品一份：别的场景里角色的监视器记录还在，只是运行时不再更新它
 * （runAllMonitored 只对前台场景求值），不该画在这个场景的舞台上。
 *
 * 两条判据：
 *
 * 1. **角色专属的**看 target 在不在前台场景。要问 SceneManager，不能只看「target 在不在
 *    runtime.targets 里」：后台运行的场景的角色也在 runtime.targets 里（它在跑，只是没有
 *    drawable），照旧判会把它的监视器连同一个冻住不动的读数画到前台画面上。
 * 2. **舞台变量的** targetId 为空，上一条挡不住它 —— 而「仅本场景」的变量只属于建它的那个
 *    场景，在别的场景里既不该更新也不该显示。看一眼这个 id 在不在当前场景的舞台表里就够了
 *    （VM 那边 runAllMonitored 用的是同一条判据）。
 */
export const inActiveScene = (monitor: MonitorView): boolean => {
    const runtime = engine.vm.runtime;
    if (!monitor.targetId) {
        // 变量 / 列表监视器的 id 就是变量 id；别的（计时器、音量……）问不着，一律留着
        return runtime.isMonitoredVariableInScene?.(monitor.id) ?? true;
    }
    const target = runtime.getTargetById(monitor.targetId);
    return !!target && (!runtime.scenes || runtime.scenes.isForeground(target));
};

/**
 * 记录 → 界面对象，按记录本身缓存。
 *
 * 作品一跑起来 MONITORS_UPDATE 每帧一次，可每次真变的往往只有一两个读数（分数在涨）。
 * immutable 的记录没变就是同一个对象，于是没变的监视器拿到的还是上一次那个界面对象，
 * MonitorLayer 里 memo 过的 Monitor 就不重画 —— 一张几万项的列表不该因为分数加 1 重画一遍。
 */
const views = new WeakMap<object, MonitorView>();

const viewOf = (record: Any): MonitorView => {
    let view = views.get(record);
    if (!view) {
        view = toView(record);
        views.set(record, view);
    }
    return view;
};

const read = (monitors: Any): MonitorView[] => {
    const out: MonitorView[] = [];
    monitors?.forEach?.((record: Any) => {
        const view = viewOf(record);
        if (inActiveScene(view)) {
            out.push(view);
        }
    });
    return out;
};

const sameViews = (a: MonitorView[], b: MonitorView[]): boolean =>
    a.length === b.length && a.every((view, i) => view === b[i]);

/** The monitors as they stand, kept current as the runtime steps. */
export const useMonitors = (): MonitorView[] => {
    const [monitors, setMonitors] = useState<MonitorView[]>(() => read(state()));

    useEffect(() => {
        // 一个都没变（比如切场景的通知来了、归属其实没动）就不换快照，整层都不重画
        const take = (next: MonitorView[]): void => setMonitors(prev => (sameViews(prev, next) ? prev : next));
        const onUpdate = (next: Any): void => take(read(next));
        /*
         * 切场景不一定跟着一次 MONITORS_UPDATE（记录本身没变，变的是谁在场上），
         * 所以归属要在这里重算一遍。
         *
         * 换前台（showScene）连 SCENE_SWITCHED 都没有，只发 SCENES_UPDATE /
         * SCENE_STATE_UPDATE；而把一个**已暂停**的场景切到前台时，新场景一条监视器
         * 线程都不跑，_monitorState 一个字都不变（它只在真变了的时候发），旧场景的
         * 监视器就会一直挂在画面上。所以这三个事件都要强制重画一次。
         */
        const onScene = (): void => take(read(state()));
        engine.vm.on('MONITORS_UPDATE', onUpdate);
        engine.vm.on('SCENE_SWITCHED', onScene);
        engine.vm.on('SCENES_UPDATE', onScene);
        engine.vm.runtime.on('SCENE_STATE_UPDATE', onScene);
        return () => {
            engine.vm.off('MONITORS_UPDATE', onUpdate);
            engine.vm.off('SCENE_SWITCHED', onScene);
            engine.vm.off('SCENES_UPDATE', onScene);
            engine.vm.runtime.off('SCENE_STATE_UPDATE', onScene);
        };
    }, []);

    return monitors;
};

/**
 * Change one monitor.
 *
 * The runtime wants something it can call `get` on and merge; its own record
 * is the safest thing to hand back, so the change is made on that.
 */
const update = (id: string, changes: Record<string, unknown>): void => {
    const record = state()?.get(id);
    if (!record) {
        return;
    }
    engine.vm.runtime.requestUpdateMonitor(record.merge(changes));
};

export const moveMonitor = (id: string, x: number, y: number): void =>
    update(id, {x: Math.round(x), y: Math.round(y)});

export const setMonitorMode = (id: string, mode: MonitorMode): void =>
    update(id, {mode});

/**
 * `isDiscrete` 由调用方按用户输入的字符串定：「0.0」解析成数字后是整数，只看数值会把
 * 想要浮点滑块的人变成整数滑块。不传时退回按数值判断。
 */
export const setSliderRange = (id: string, min: number, max: number, isDiscrete?: boolean): void =>
    update(id, {
        sliderMin: min,
        sliderMax: max,
        isDiscrete: isDiscrete ?? (Number.isInteger(min) && Number.isInteger(max))
    });

/** Untick the monitor, which is what its right-click "hide" does. */
export const hideMonitor = (id: string): void => {
    update(id, {visible: false});
    // The palette's checkbox reads the block, not the monitor state.
    const block = engine.vm.runtime.monitorBlocks.getBlock(id);
    if (block) {
        block.isMonitored = false;
    }
};

/** Resizing a list monitor, which the runtime remembers with the rest. */
export const resizeMonitor = (id: string, width: number, height: number): void =>
    update(id, {width: Math.round(width), height: Math.round(height)});

/**
 * Editing a list on the stage.
 *
 * The readout is a view of a variable, so a row typed into a list monitor is
 * written back to the variable the monitor is showing rather than to the
 * monitor itself.
 */
export const setListValue = (monitor: MonitorView, rows: unknown[]): void => {
    const targetId = monitor.targetId ?? engine.vm.runtime.getTargetForStage()?.id;
    if (targetId) {
        engine.vm.setVariableValue(targetId, monitor.id, rows);
    }
};

/** Writing through a slider: the variable itself changes, not the readout. */
export const setMonitorValue = (monitor: MonitorView, value: number): void => {
    const targetId = monitor.targetId ?? engine.vm.runtime.getTargetForStage()?.id;
    if (!targetId) {
        return;
    }
    // For a variable monitor the block id is the variable id.
    engine.vm.setVariableValue(targetId, monitor.id, value);
};

/**
 * Where a monitor sits when it has never been placed.
 *
 * The runtime stores null for "wherever it fits"; the layout is the editor's
 * business.  Monitors are stacked down the left in the order they appear and
 * start a new column when they run out of stage.
 */
export const placeMonitors = (monitors: MonitorView[]): Map<string, {x: number; y: number}> => {
    const placed = new Map<string, {x: number; y: number}>();
    const PAD = 5;
    let x = PAD;
    let y = PAD;
    let columnWidth = 0;
    for (const monitor of monitors) {
        if (!monitor.visible) {
            continue;
        }
        if (monitor.x !== null && monitor.y !== null) {
            placed.set(monitor.id, {x: monitor.x, y: monitor.y});
            continue;
        }
        const width = monitor.width || 100;
        const height = monitor.height || (monitor.mode === 'list' ? 200 : 22);
        if (y + height > engine.stageHeight - PAD && y > PAD) {
            x += columnWidth + PAD;
            y = PAD;
            columnWidth = 0;
        }
        if (x + width > engine.stageWidth) {
            x = PAD;
        }
        placed.set(monitor.id, {x, y});
        y += height + PAD;
        columnWidth = Math.max(columnWidth, width);
    }
    return placed;
};
