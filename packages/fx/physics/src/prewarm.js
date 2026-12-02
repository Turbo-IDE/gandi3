// Prewarming advances the real world solver in bounded, yielding batches.
// It never changes playback switches or replays historical Scratch hats.
export class WorldPrewarm {
    constructor(controller) {
        this.controller = controller;
        this.jobs = new Map();
        this.timer = null;
        this.processing = false;
    }
    start(id, seconds) {
        const c = this.controller,
            w = c.world(id),
            duration = Number(seconds);
        if (c.disposed) throw Error('物理扩展已卸载');
        if (!Number.isFinite(duration) || duration < 0 || duration > 20) throw Error('预热秒数必须在 0 到 20 之间');
        c.particleCoupling.sync();
        for (const link of c.particleCoupling.links.values())
            if (link.world === w && link.host.prewarmVersion !== 1) throw Error('请更新粒子系统以支持世界预热');
        let job = this.jobs.get(w);
        if (job) {
            job.total = Math.max(job.total, Math.ceil(duration / job.step));
            return job.ready;
        }
        if (!duration) return Promise.resolve({ok: true, seconds: 0, steps: 0});
        job = {
            world: w,
            step: w.config.step,
            total: Math.ceil(duration / w.config.step),
            done: 0,
            startTime: w.time,
            resolve: null
        };
        job.ready = new Promise(resolve => {
            job.resolve = resolve;
        });
        this.jobs.set(w, job);
        w.prewarmTask = job;
        w.prewarmResult = null;
        w.clock.reset();
        w.events.clear();
        c.requestDraw();
        this.schedule();
        return job.ready;
    }
    schedule() {
        if (this.timer !== null || !this.jobs.size || this.controller.disposed) return;
        this.timer = setTimeout(() => {
            this.timer = null;
            this.process();
            this.schedule();
        }, 8);
    }
    process({maxSteps = 60, maxMs = 4} = {}) {
        if (this.processing) return 0;
        const c = this.controller,
            start = performance.now();
        let steps = 0;
        this.processing = true;
        try {
            // Round-robin worlds so one large job cannot starve another world.
            while (this.jobs.size && steps < maxSteps && performance.now() - start < maxMs) {
                for (const job of [...this.jobs.values()]) {
                    if (steps >= maxSteps || performance.now() - start >= maxMs) break;
                    const w = job.world;
                    if (this.jobs.get(w) !== job) continue;
                    this.jobs.delete(w);
                    this.jobs.set(w, job);
                    if (w.disposed || c.worlds.get(w.id) !== w) {
                        this.finish(job, false, 'world-removed');
                        continue;
                    }
                    try {
                        if (w.config.step !== job.step) throw Error('世界步长已改变，请重新预热');
                        w.prewarmStepping = true;
                        w.advance(0, {single: true});
                        job.done++;
                        steps++;
                        if (job.cancelReason) {
                            this.finish(job, false, job.cancelReason);
                            continue;
                        }
                        const failed = [...c.particleCoupling.links.values()].find(
                            link => link.world === w && link.error
                        );
                        if (failed) throw Error(failed.error);
                        if (w._points?.contactTracker.error) throw Error(w._points.contactTracker.error);
                        if (job.done >= job.total) this.finish(job, true);
                    } catch (error) {
                        c.error(error);
                        this.finish(job, false, String(error?.message || error));
                    } finally {
                        w.prewarmStepping = false;
                        w.events.clear();
                    }
                }
            }
        } finally {
            this.processing = false;
        }
        if (steps) {
            c.revision++;
            c.requestDraw();
        }
        return steps;
    }
    finish(job, ok, reason) {
        const w = job.world;
        if (this.jobs.get(w) !== job) return;
        this.jobs.delete(w);
        w.prewarmTask = null;
        w.prewarmStepping = false;
        w.clock.reset();
        w.prewarmSkipFrame = true;
        // Paused sources were temporarily active in the solver. Restore their
        // point activity now, even when no subsequent real-time tick will run.
        if (!w.disposed)
            for (const link of this.controller.particleCoupling.links.values())
                if (link.world === w && !link.released) {
                    try {
                        link.synchronize();
                    } catch (error) {
                        link.fail(error);
                        ok = false;
                        reason = String(error?.message || error);
                    }
                }
        // Establish final liquid contact state without starting historical hats.
        if (!w.disposed && this.controller.worlds.get(w.id) === w) {
            try {
                w.events.clear();
                this.controller.liquidEvents.poll(w);
                if (this.controller.liquidEvents.last.error) throw Error(this.controller.liquidEvents.last.error);
            } catch (error) {
                this.controller.error(error);
                ok = false;
                reason = String(error?.message || error);
            } finally {
                w.events.clear();
            }
        }
        const result = {
            ok,
            ...(reason ? {reason} : {}),
            seconds: Math.max(0, w.time - job.startTime),
            steps: job.done,
            progress: job.done / job.total
        };
        w.prewarmResult = result;
        job.resolve(result);
        if (!this.jobs.size && this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.controller.requestDraw();
    }
    cancel(id, reason = 'cancelled') {
        const w = this.controller.worlds.get(String(id));
        if (!w) return false;
        for (const link of this.controller.particleCoupling.links.values())
            if (link.world === w) link.emitter.prewarmRequest = null;
        const job = this.jobs.get(w);
        if (!job) return false;
        if (w.prewarmStepping && this.processing) job.cancelReason = reason;
        else this.finish(job, false, reason);
        return true;
    }
    cancelAll(reason = 'cancelled') {
        for (const w of this.controller.worlds.values()) this.cancel(w.id, reason);
    }
}
