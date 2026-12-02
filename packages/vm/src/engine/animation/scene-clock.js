/**
 * 按场景的引擎时钟：光照、粒子、物理、动画读同一个时间。
 *
 * 这是 gandi-engine 的 `fx-core/src/scene-clock.js` 的一份拷贝：引擎扩展是单独打的包，拿不到 VM 的模块，
 * VM 也不能反过来引用扩展。两份用同一个全局 Symbol 挂在 runtime 上，谁先要谁建，后来的拿到的是同一个对象，
 * 所以不会有两个起点不同的钟。规矩（改一边要改另一边）：
 *
 *  - 走的是真实流逝的时间，一步最多算十分之一秒；
 *  - 作品暂停时不走（VM 暂停时没有 BEFORE_EXECUTE）；
 *  - 场景暂停时那个场景不走；场景不在场上时不走。
 */

const KEY = Symbol.for('gandi.engine.sceneClock');
const MAX_STEP = 0.1;

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

const createClock = runtime => {
    const times = new WeakMap();
    const bare = {t: 0, dt: 0, at: 0};
    let last = 0;
    let step = 0;

    const entry = stage => {
        if (!stage) return bare;
        let e = times.get(stage);
        if (!e) {
            e = {t: 0, dt: 0, at: 0};
            times.set(stage, e);
        }
        return e;
    };
    const advance = (e, d) => {
        e.dt = d;
        e.t += d;
        e.at = step;
    };
    const deltaOf = e => (e.at === step ? e.dt : 0);
    const foreground = () => {
        if (typeof runtime.getForegroundStage === 'function') {
            const s = runtime.getForegroundStage();
            if (s) return s;
        }
        return typeof runtime.getTargetForStage === 'function' ? runtime.getTargetForStage() : null;
    };
    const stageOf = target => {
        const s = target && typeof runtime.getStageForTarget === 'function' ? runtime.getStageForTarget(target) : null;
        return s || (typeof runtime.getTargetForStage === 'function' ? runtime.getTargetForStage() : null);
    };

    const tick = () => {
        const now = nowMs();
        const dt = last ? Math.min((now - last) / 1000, MAX_STEP) : 0;
        last = now;
        step++;
        advance(bare, dt);
        const scenes = runtime.scenes;
        const list = scenes && Array.isArray(scenes.scenes) ? scenes.scenes : null;
        let any = false;
        if (list) {
            for (const scene of list) {
                if (!scene || scene.state !== 'live') continue;
                let stage = null;
                try {
                    stage = scenes.stageOfScene(scene);
                } catch (e) {
                    stage = null;
                }
                if (!stage) continue;
                any = true;
                advance(entry(stage), scene.paused ? 0 : dt);
            }
        }
        if (!any) {
            const stage = foreground();
            if (stage) advance(entry(stage), dt);
        }
    };
    runtime.on('BEFORE_EXECUTE', tick);

    const clock = {
        now: stage => entry(stage || foreground()).t,
        delta: stage => deltaOf(entry(stage || foreground())),
        nowFor: target => entry(stageOf(target)).t,
        deltaFor: target => deltaOf(entry(stageOf(target))),
        get step () {
            return step;
        },
        dispose () {
            runtime.off('BEFORE_EXECUTE', tick);
            if (runtime[KEY] === clock) delete runtime[KEY];
        }
    };
    return clock;
};

/**
 * 这个 runtime 的场景时钟（一个 runtime 共用一份）。
 * @param {Runtime} runtime 运行时
 * @returns {object} 时钟
 */
const sceneClockOf = runtime => {
    let clock = runtime[KEY];
    if (!clock) {
        clock = createClock(runtime);
        Object.defineProperty(runtime, KEY, {value: clock, configurable: true, enumerable: false, writable: true});
    }
    return clock;
};

module.exports = {sceneClockOf};
