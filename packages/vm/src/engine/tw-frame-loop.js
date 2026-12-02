// Due to the existence of features such as interpolation and "0 FPS" being treated as "screen refresh rate",
// The VM loop logic has become much more complex

// Use setTimeout to polyfill requestAnimationFrame in Node.js environments
const _requestAnimationFrame = typeof requestAnimationFrame === 'function' ?
    requestAnimationFrame :
    (f => setTimeout(f, 1000 / 60));
const _cancelAnimationFrame = typeof requestAnimationFrame === 'function' ?
    cancelAnimationFrame :
    clearTimeout;

/*
 * 页面在后台时浏览器不再调 requestAnimationFrame，帧率 0（不限）的作品会整个停住 ——
 * 包括舞台开着画中画、网页切到别的标签页这种情况。后台时改用定时器接着跑。
 */
const pageHidden = () => typeof document !== 'undefined' && document.hidden === true;

/**
 * 页面切到后台的那一刻已经排着的 requestAnimationFrame 不会再被调用：只在「下一次排程」时看
 * document.hidden 不够，循环会停在那一帧，直到切回来（声音扩展的音符因此卡在一个音上）。
 * 所以切到后台时把排着的 rAF 撤掉，改排定时器。
 * @param {function} onHidden 页面刚切到后台。
 * @returns {function} 取消监听。
 */
const watchHidden = onHidden => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return () => {};
    const listener = () => {
        if (pageHidden()) onHidden();
    };
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
};

const animationFrameWrapper = callback => {
    let id = null;
    let timeout = null;
    const schedule = () => {
        if (pageHidden()) {
            id = null;
            timeout = setTimeout(handle, 1000 / 60);
        } else {
            timeout = null;
            id = _requestAnimationFrame(handle);
        }
    };
    const handle = () => {
        schedule();
        callback();
    };
    const unwatch = watchHidden(() => {
        if (id === null) return;
        _cancelAnimationFrame(id);
        schedule();
    });
    const cancel = () => {
        unwatch();
        if (id !== null) _cancelAnimationFrame(id);
        if (timeout !== null) {
            clearTimeout(timeout);
        }
        id = null;
        timeout = null;
    };
    schedule();
    return {
        cancel
    };
};

/*
 * 定帧率的作品跟着屏幕刷新走，不再用 setInterval。
 *
 * setInterval(1000 / 120) 的回调排在浏览器每 16.7 ms 一次的页面渲染后面，晚到就丢一步、不补：
 * 每步只要 1.5 ms 的作品也只跑到 100 步。这里每次 requestAnimationFrame 按过去了多少时间算该跑
 * 几步（时间累计，固定步长），连着跑完，只有最后一步画画和通知编辑器 —— 60 Hz 屏幕上 120 帧的
 * 作品每次跑两步、画一次（多画的那一帧屏幕也显示不出来），120 Hz 屏幕上每次一步。
 *
 * 一次最多补 MAX_STEPS_PER_FRAME 步：作品本身跑不动时宁可整体变慢，也不越欠越多。
 * 页面在后台时 rAF 停了，退回定时器。
 */
const MAX_STEPS_PER_FRAME = 4;
/** 屏幕节拍有抖动：差这么多（占一步的比例）也算到点，免得 60 帧在 60 Hz 上一会儿 0 步一会儿 2 步 */
const STEP_SLACK = 0.25;

const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

class VsyncStepper {
    constructor (interval, step) {
        this.interval = interval;
        this.step = step;
        this.acc = interval;
        this.last = now();
        /** 一步平均花多少毫秒、两次 rAF 平均隔多久（都是滑动平均），决定一次刷新补几步 */
        this.stepCost = 0;
        this.refresh = 0;
        this.id = null;
        this.timeout = null;
        this.cancelled = false;
        this.tick = this.tick.bind(this);
        this._unwatch = watchHidden(() => {
            if (this.id === null) return;
            _cancelAnimationFrame(this.id);
            this.schedule();
        });
        this.schedule();
    }

    schedule () {
        if (pageHidden()) {
            this.id = null;
            this.timeout = setTimeout(this.tick, this.interval);
        } else {
            this.timeout = null;
            this.id = _requestAnimationFrame(this.tick);
        }
    }

    tick () {
        this.schedule();
        const t = now();
        const interval = this.interval;
        const elapsed = t - this.last;
        this.acc = Math.min(this.acc + elapsed, interval * MAX_STEPS_PER_FRAME);
        this.last = t;
        let n = Math.floor((this.acc + (interval * STEP_SLACK)) / interval);
        if (n <= 0) return;
        // 补步只在步子便宜时做：一次刷新里跑的步加起来不超过一次刷新的时间。作品一步就要
        // 几十毫秒时（一万个克隆体），原来每次 rAF 补满 4 步、只画最后一步，逻辑 23 步/秒，
        // 画面只剩 6 帧；而且越补每次 rAF 隔得越久，补的就越多。跑不动时宁可整体变慢，
        // 一步一画，和原来 setInterval 时一样。
        if (n > 1 && this.stepCost > 0) {
            const refresh = Math.min(this.refresh, interval * MAX_STEPS_PER_FRAME);
            const affordable = Math.max(1, Math.floor(refresh / this.stepCost));
            if (n > affordable) {
                n = affordable;
                this.acc = 0;
            }
        }
        if (elapsed > 0 && elapsed < 100) {
            this.refresh = this.refresh > 0 ? (this.refresh * 0.9) + (elapsed * 0.1) : elapsed;
        }
        this.acc = Math.max(this.acc - (n * interval), -interval * STEP_SLACK);
        // 多步补帧在同一宏任务内同步执行，不插入微任务检查点：保证已 resolve 的 Promise
        // （如翻译积木纯数字快路径 Promise.resolve(args.WORDS)）在本次 rAF 结束、浏览器真实绘制
        // 后才恢复线程，与 Scratch / TurboWarp / 02Engine 的微任务语义保持一致（反馈 #677）。
        for (let i = 0; i < n; i++) {
            this.step(i < n - 1);
        }
        const cost = (now() - t) / n;
        this.stepCost = this.stepCost > 0 ? (this.stepCost * 0.8) + (cost * 0.2) : cost;
    }

    cancel () {
        this.cancelled = true;
        this._unwatch();
        if (this.id !== null) _cancelAnimationFrame(this.id);
        if (this.timeout !== null) clearTimeout(this.timeout);
        this.id = null;
        this.timeout = null;
    }
}

class FrameLoop {
    constructor (runtime) {
        this.runtime = runtime;
        this.running = false;
        this.setFramerate(30);
        this.setInterpolation(false);

        this.stepCallback = this.stepCallback.bind(this);
        this.interpolationCallback = this.interpolationCallback.bind(this);
        this.vsyncStepCallback = this.vsyncStepCallback.bind(this);

        this._stepInterval = null;
        this._interpolationAnimation = null;
        this._stepAnimation = null;
    }

    setFramerate (fps) {
        this.framerate = fps;
        this._restart();
    }

    setInterpolation (interpolation) {
        this.interpolation = interpolation;
        this._restart();
    }

    stepCallback () {
        this.runtime._step();
    }

    /**
     * @param {boolean} more 这一轮后面还有步要跑：这一步不画、不通知编辑器，留给最后一步。
     */
    vsyncStepCallback (more) {
        const runtime = this.runtime;
        runtime._stepWithoutPresent = more;
        try {
            runtime._step();
        } finally {
            runtime._stepWithoutPresent = false;
        }
    }

    interpolationCallback () {
        this.runtime._renderInterpolatedPositions();
    }

    _restart () {
        if (this.running) {
            this.stop();
            this.start();
        }
    }

    start () {
        this.running = true;
        if (this.framerate === 0) {
            this._stepAnimation = animationFrameWrapper(this.stepCallback);
            this.runtime.currentStepTime = 1000 / 60;
        } else {
            // Interpolation should never be enabled when framerate === 0 as that's just redundant
            if (this.interpolation) {
                // 补帧：逻辑按定时器走，画面由 rAF 插值，两者本来就是分开的
                this._interpolationAnimation = animationFrameWrapper(this.interpolationCallback);
                this._stepInterval = setInterval(this.stepCallback, 1000 / this.framerate);
            } else if (typeof requestAnimationFrame === 'function') {
                this._stepAnimation = new VsyncStepper(1000 / this.framerate, this.vsyncStepCallback);
            } else {
                this._stepInterval = setInterval(this.stepCallback, 1000 / this.framerate);
            }
            this.runtime.currentStepTime = 1000 / this.framerate;
        }
    }

    stop () {
        this.running = false;
        clearInterval(this._stepInterval);
        if (this._interpolationAnimation) {
            this._interpolationAnimation.cancel();
        }
        if (this._stepAnimation) {
            this._stepAnimation.cancel();
        }
        this._interpolationAnimation = null;
        this._stepAnimation = null;
    }
}

module.exports = FrameLoop;
