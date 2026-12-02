import {DebugStage} from './debug-stage.js';
import {debugDefaults, DEBUG_TYPES} from './debug-data.js';

export const PERFORMANCE_PROPERTIES = [
    ['simulationMs', '最近求解耗时（毫秒）'],
    ['activeBodies', '活跃物体数量'],
    ['sleepingBodies', '休眠物体数量'],
    ['contacts', '接触记录数量'],
    ['points', '物理点数量'],
    ['events', '待分发事件数量'],
    ['droppedTime', '丢弃的追赶时间（秒）'],
    ['bodies', '物体总数'],
    ['worlds', '世界数量']
];
export class PhysicsDebug {
    constructor(controller) {
        this.controller = controller;
        this.settings = new WeakMap();
        this.revision = 0;
        this.stage = new DebugStage(this);
        this.cache = new Map();
    }
    options(world) {
        let options = this.settings.get(world);
        if (!options) {
            options = {...debugDefaults(), stage: false};
            this.settings.set(world, options);
        }
        return options;
    }
    enabled(world) {
        const o = this.options(world);
        return DEBUG_TYPES.some(([key]) => o[key]);
    }
    stageWorlds() {
        return [...this.controller.worlds.values()].filter(w => this.options(w).stage && this.enabled(w));
    }
    set(worldId, type, visible, {stage = false} = {}) {
        const w = this.controller.world(worldId),
            options = this.options(w);
        if (type !== 'all' && !DEBUG_TYPES.some(([key]) => key === type)) throw Error('未知物理调试类型');
        for (const [key] of DEBUG_TYPES) if (type === 'all' || key === type) options[key] = !!visible;
        if (stage) options.stage = true;
        this.changed();
        return {...options};
    }
    setStage(worldId, enabled) {
        this.options(this.controller.world(worldId)).stage = !!enabled;
        this.changed();
    }
    visible(worldId, type) {
        if (type !== 'all' && !DEBUG_TYPES.some(([key]) => key === type)) throw Error('未知物理调试类型');
        const o = this.options(this.controller.world(worldId));
        return !!o.stage && (type === 'all' ? DEBUG_TYPES.every(([key]) => o[key]) : !!o[type]);
    }
    inspect() {
        return {
            stageAvailable: !!this.controller.runtime.renderer?._gl?.createVertexArray,
            worlds: [...this.controller.worlds.values()].map(w => ({world: w.id, ...this.options(w)})),
            frames: this.stage.frames,
            error: this.stage.error,
            markers: this.stage.last.reduce((n, v) => n + v.markers, 0),
            visits: this.stage.last.reduce((n, v) => n + v.visits, 0)
        };
    }
    changed() {
        this.revision++;
        this.stage.sync();
        this.controller.requestDraw();
    }
    performance(property, worldId = '@all') {
        if (!PERFORMANCE_PROPERTIES.some(([key]) => key === property)) throw Error('未知物理性能属性');
        const c = this.controller,
            worlds = worldId === '@all' ? [...c.worlds.values()] : [c.world(worldId)],
            now = c.now(),
            key = worlds.map(w => [w.id, w.bodies.size, w._points?.pool.count || 0, w.joints.size].join(':')).join('|'),
            cached = this.cache.get(worldId);
        if (cached && cached.key === key && now - cached.time < 100) return cached.values[property];
        const values = {
            simulationMs: 0,
            activeBodies: 0,
            sleepingBodies: 0,
            contacts: 0,
            points: 0,
            events: 0,
            droppedTime: 0,
            bodies: 0,
            worlds: worlds.length
        };
        for (const w of worlds) {
            values.simulationMs += w.lastMs || 0;
            values.bodies += w.bodies.size;
            values.contacts += w.contacts.size + (w._points?.contactTracker.previous.size || 0);
            values.points += w._points?.pool.count || 0;
            values.events += w.events.count;
            values.droppedTime += w.clock.droppedTime;
            for (const r of w.bodies.values()) {
                const b = r.native;
                if (!b.isActive() || b.getType() === 'static') continue;
                if (b.isAwake()) values.activeBodies++;
                else values.sleepingBodies++;
            }
        }
        this.cache.set(worldId, {key, time: now, values});
        return values[property];
    }
    forget(world) {
        this.settings.delete(world);
        this.cache.clear();
        this.changed();
    }
    reset() {
        this.settings = new WeakMap();
        this.cache.clear();
        this.changed();
    }
    dispose() {
        this.stage.dispose();
        this.settings = new WeakMap();
        this.cache.clear();
    }
}
