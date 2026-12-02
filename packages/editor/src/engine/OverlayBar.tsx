import React, {useSyncExternalStore} from 'react';
import * as reg from './registry';
import type {StageLayer} from './registry';
import {t, tm} from '@/i18n';
import './engine.css';

/**
 * 舞台辅助线（碰撞体、光照半径、发射器……）画不画、画给谁。
 *
 *     <StageGuides pluginId={page.id} />  // 装配台页头：这一页的层画不画、画给谁
 *     modeOf(layer)                       // StageOverlay 取层：'off' | 'selected' | 'on'
 *     showWhileRunning()                  // 运行时还画不画
 *     useLayerModes()                     // 组件里订阅
 *
 * 每层三档：关 / 选中（只画正在编辑的那个角色和它的克隆体）/ 全部。另有一个「运行时也显示」：
 * 默认运行时不画，作者要看的是作品；但调碰撞恰恰要在运行时看，所以给个开关。
 * 状态存 localStorage，盖过层自己报的 defaultOn；没存过的按 defaultOn。这是**看的人**的偏好，
 * 不跟作品走。
 *
 * 用一个小外部 store 而不是 context：读它的地方（这里、StageOverlay）隔着面板树，
 * 而且 StageOverlay 每帧都在读，不该为它重渲染整棵 StagePanel。
 */

export type LayerMode = 'off' | 'selected' | 'on';

const KEY = 'gandi3.engine.layers';
const RUNNING_KEY = 'gandi3.engine.layers.running';
const MODES: LayerMode[] = ['off', 'selected', 'on'];
const MODE_LABEL: Record<LayerMode, string> = {off: tm('关'), selected: tm('选中'), on: tm('全部')};

const load = <T, >(key: string, read: (raw: unknown) => T, fallback: T): T => {
    try {
        const raw = localStorage.getItem(key);
        return raw ? read(JSON.parse(raw)) : fallback;
    } catch {
        return fallback;
    }
};
const save = (key: string, value: unknown): void => {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        /* 记不住也得能切 */
    }
};

let table: Record<string, LayerMode> = load(KEY, v => {
    const out: Record<string, LayerMode> = {};
    for (const [k, m] of Object.entries(v as Record<string, unknown>)) {
        if (m === 'off' || m === 'selected' || m === 'on') {
            out[k] = m;
        }
    }
    return out;
}, {});
let running: boolean = load(RUNNING_KEY, v => v === true, false);
/** 两样合成一个版本号：useSyncExternalStore 比引用，换哪一样都要换它。 */
let version = 0;

const listeners = new Set<() => void>();
const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};
const changed = (): void => {
    version++;
    listeners.forEach(fn => fn());
};

/** 这一层现在哪一档：存过按存的，否则按它自己报的 defaultOn（不报就是关）。 */
export const layerMode = (id: string, fallback: LayerMode = 'off'): LayerMode => table[id] ?? fallback;

export const setLayerMode = (id: string, mode: LayerMode): void => {
    if (table[id] === mode) {
        return;
    }
    table = {...table, [id]: mode};
    save(KEY, table);
    changed();
};

/** 运行时也画不画。 */
export const showWhileRunning = (): boolean => running;

export const setShowWhileRunning = (on: boolean): void => {
    if (running === on) {
        return;
    }
    running = on;
    save(RUNNING_KEY, on);
    changed();
};

/** 组件里订阅；返回值变了就重渲染。 */
export const useLayerModes = (): number => useSyncExternalStore(subscribe, () => version, () => version);

/** 这一页有没有能在舞台上画的层（装配台页头要不要留出那一段）。 */
export const pageHasGuides = (pluginId?: string): boolean =>
    Boolean(pluginId) && reg.listStageLayers().some(l => l.pluginId === pluginId);

/** 按层定义算当前档（含 defaultOn 兜底）。 */
export const modeOf = (layer: Pick<StageLayer, 'id' | 'defaultOn'>): LayerMode => layerMode(layer.id, layer.defaultOn ?? 'off');

/**
 * 装配台页头里那一小段：这一页的辅助线在舞台上画不画、画给谁。
 *
 *     舞台显示 [关|选中|全部]  运行时
 *
 * 只管**当前这一页**的层：碰撞箱页管碰撞体，光照页管光照半径。页和层是同一个扩展注册的，
 * 按 pluginId 对上。放在装配台而不是舞台控制条上：辅助线是配这些数据时才看的东西，开关跟着
 * 数据走；控制条留给开始、停止和运行模式。
 * @param props.pluginId 当前这一页是哪个扩展的（listRigPages 里页的 id）。
 */
export const StageGuides: React.FC<{pluginId: string}> = ({pluginId}) => {
    reg.useEngine();
    useLayerModes();
    const layers = reg.listStageLayers().filter(l => l.pluginId === pluginId);
    if (layers.length === 0) {
        return null;
    }
    const running = showWhileRunning();
    return (
        <span className="eng-guides">
            {layers.map(l => {
                const mode = modeOf(l);
                return (
                    <span key={l.id} className="eng-guides-layer">
                        {/* 一页只有一层时说「舞台显示」，几层时各报各的名字 */}
                        <span className="eng-guides-label">{layers.length === 1 ? t('舞台显示') : l.label}</span>
                        <span className="eng-overlay-seg" role="radiogroup" aria-label={l.label}>
                            {MODES.map(m => (
                                <button
                                    key={m}
                                    type="button"
                                    role="radio"
                                    aria-checked={mode === m}
                                    className={mode === m ? 'is-on' : ''}
                                    data-layer={l.id}
                                    data-mode={m}
                                    onClick={() => setLayerMode(l.id, m)}
                                >{t(MODE_LABEL[m])}</button>
                            ))}
                        </span>
                    </span>
                );
            })}
            <button
                type="button"
                className={`eng-guides-run${running ? ' is-on' : ''}`}
                aria-pressed={running}
                title={t('运行时也显示')}
                onClick={() => setShowWhileRunning(!running)}
            >{t('运行时')}</button>
        </span>
    );
};

export default StageGuides;
