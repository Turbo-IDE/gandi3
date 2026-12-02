/**
 * @fileoverview 帧计量：每一步记几个帧级的数，给编辑器的舞台性能仪表用。
 *
 * 和性能探针（probe.js）分开。探针的轻量档要逐条线程记账（每条线程每轮多读几次时钟、
 * 查一次字典），一万个克隆体时它自己就要十几毫秒，开着仪表看到的是被仪表拖慢的作品。
 * 仪表只要每一步的总账，这里每步只读五六次时钟、写一行数，线程再多也是这些。
 *
 * 关着（enabled 为假）时 _step 里只多几次布尔判断。
 */

const now = () => (typeof performance === 'undefined' ? Date.now() : performance.now());

/** 一行的字段，按这个顺序存。 */
const FIELDS = Object.freeze([
    't0', // 这一步开始的时刻（performance.now）
    'total', // 整步耗时 ms
    'script', // 其中跑脚本（stepThreads）
    'draw', // 其中绘制；这一步没画是 0
    'drawn', // 这一步画了没有（1 / 0）：一次屏幕刷新里补跑的几步只画最后一步
    'threads', // 步末的线程数
    'targets', // 步末在场的角色数（含克隆体和舞台）
    'clones', // 步末的克隆体数
    'passes', // 脚本这一步轮了几遍（不刷新屏幕的作品、加速模式会轮好几遍）
    'batches', // 这一步合批画了几批
    'batched' // 这一步合批画了几个角色
]);
const STRIDE = FIELDS.length;
const CAPACITY = 1200;
/** 出图时刻留多少个：两秒 240 Hz 也够 */
const PRESENT_CAPACITY = 600;

class FrameMeter {
    /**
     * @param {Runtime} runtime 所属运行时
     */
    constructor (runtime) {
        this.runtime = runtime;
        this.enabled = false;
        /** 开着它的人数：编辑器里可能不止一处要看，最后一个关掉才真关 */
        this._users = 0;
        this.rows = new Float64Array(STRIDE * CAPACITY);
        /** 一共写过几行（含已经被覆盖的） */
        this.written = 0;
        /**
         * 每次真的画到屏幕上的时刻。帧率要数的是这个，不是「哪一步画了」：开了补帧时步里一律不画，
         * 画面由 rAF 另画（Runtime._renderInterpolatedPositions），只看步的话帧率永远是 0。
         */
        this.presentTimes = new Float64Array(PRESENT_CAPACITY);
        this.presentsWritten = 0;

        this._t0 = 0;
        this._script = 0;
        this._draw = 0;
        this._drawn = 0;
        this._batches0 = 0;
        this._batched0 = 0;
    }

    static get FIELDS () {
        return FIELDS;
    }

    static get STRIDE () {
        return STRIDE;
    }

    static now () {
        return now();
    }

    /**
     * 多一个人要看。返回一个函数，调用它就是这个人不看了。
     * @returns {function(): void} 撤销
     */
    acquire () {
        this._users++;
        this.enabled = true;
        let released = false;
        return () => {
            if (released) return;
            released = true;
            this._users = Math.max(0, this._users - 1);
            if (this._users === 0) this.enabled = false;
        };
    }

    /* ---- _step 里的挂点 ---------------------------------------------------- */

    begin () {
        this._t0 = now();
        this._script = 0;
        this._draw = 0;
        this._drawn = 0;
        const stats = this._batchStats();
        this._batches0 = stats ? stats.batches : 0;
        this._batched0 = stats ? stats.sprites : 0;
    }

    /**
     * @param {number} ms 跑脚本那一段的耗时
     */
    scriptTook (ms) {
        this._script += ms;
    }

    /**
     * @param {number} ms 绘制耗时
     */
    drawTook (ms) {
        this._draw += ms;
        this._drawn = 1;
        this.presented(now() - ms);
    }

    /**
     * 画到屏幕上一次。步里的绘制由 drawTook 记；补帧时步外的那次绘制直接调这个。
     * @param {number} t 开始画的时刻（performance.now）
     */
    presented (t) {
        this.presentTimes[this.presentsWritten % PRESENT_CAPACITY] = t;
        this.presentsWritten++;
    }

    end () {
        const runtime = this.runtime;
        const t = now();
        const stats = this._batchStats();
        const row = (this.written % CAPACITY) * STRIDE;
        const rows = this.rows;
        rows[row] = this._t0;
        rows[row + 1] = t - this._t0;
        rows[row + 2] = this._script;
        rows[row + 3] = this._draw;
        rows[row + 4] = this._drawn;
        rows[row + 5] = runtime.threads.length;
        rows[row + 6] = runtime.targets.length;
        rows[row + 7] = runtime._cloneCounter || 0;
        rows[row + 8] = runtime.sequencer.lastPasses || 0;
        rows[row + 9] = stats ? stats.batches - this._batches0 : 0;
        rows[row + 10] = stats ? stats.sprites - this._batched0 : 0;
        this.written++;
    }

    _batchStats () {
        const renderer = this.runtime.renderer;
        return renderer && renderer._batchStats ? renderer._batchStats : null;
    }

    /* ---- 读 ---------------------------------------------------------------- */

    /**
     * 从第 from 行（written 的计数）以后写的行，最多到缓冲容量。
     * @param {number} from 上次读到的 written
     * @returns {{rows: Float64Array, count: number, to: number, stride: number}} 这几行（拷贝）和新的游标
     */
    since (from) {
        const to = this.written;
        const start = Math.max(from, to - CAPACITY);
        const count = Math.max(0, to - start);
        const out = new Float64Array(count * STRIDE);
        for (let i = 0; i < count; i++) {
            const src = ((start + i) % CAPACITY) * STRIDE;
            out.set(this.rows.subarray(src, src + STRIDE), i * STRIDE);
        }
        return {rows: out, count, to, stride: STRIDE};
    }

    /**
     * 第 from 次（presentsWritten 的计数）以后的出图时刻。
     * @param {number} from 上次读到的 presentsWritten
     * @returns {{times: Float64Array, to: number}} 这几个时刻（拷贝）和新的游标
     */
    presentsSince (from) {
        const to = this.presentsWritten;
        const start = Math.max(from, to - PRESENT_CAPACITY);
        const count = Math.max(0, to - start);
        const out = new Float64Array(count);
        for (let i = 0; i < count; i++) {
            out[i] = this.presentTimes[(start + i) % PRESENT_CAPACITY];
        }
        return {times: out, to};
    }
}

module.exports = FrameMeter;
