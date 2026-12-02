/**
 * @fileoverview 性能探针：每帧、每条线程每一轮、（完整档）每一块的耗时，记进
 * 固定大小的环形缓冲，给编辑器的调试面板拉走归因。
 *
 * 关着（level 0）时热路径上只剩一次 `probe.level > 0` 的判断；轻量档（1）记帧、线程、
 * 事件；完整档（2）再记每一块的自耗时。所有记录都是 TypedArray，热路径上不分配对象、
 * 不拼字符串——名字都走字典索引，导出时再附上字典。
 *
 * 归因用的是 self 时间：解释器把一块的输入 reporter 当成独立的 op 逐个执行，每个 op
 * 自己计时天然就是 self；C 形积木的循环体在后面几轮才跑，过程调用只是把过程压栈，
 * 都不会嵌套进当前块的计时里。
 */

const now = () => (typeof performance === 'undefined' ? Date.now() : performance.now());

const FRAME_STRIDE = 8; // frame, t0, step, draw, threads, active, blocks, flags
const THREAD_STRIDE = 7; // frame, thread, target, topBlock, self, steps, status
const BLOCK_STRIDE = 5; // frame, block, target, self, hits
const EVENT_STRIDE = 6; // frame, kind, name, source, started, cost

/**
 * 字符串字典：热路径上只拿索引。
 */
class Dictionary {
    constructor () {
        this.index = new Map();
        this.list = [];
    }
    id (key) {
        let i = this.index.get(key);
        if (i === void 0) {
            i = this.list.length;
            this.index.set(key, i);
            this.list.push(key);
        }
        return i;
    }
    clear () {
        this.index.clear();
        this.list.length = 0;
    }
}

/**
 * 环形缓冲：定长 Float64Array，写满从头覆盖；`cursor` 单调递增，拉数据的人按它算增量。
 */
class Ring {
    constructor (stride, capacity) {
        this.stride = stride;
        this.capacity = capacity;
        this.data = new Float64Array(stride * capacity);
        /** 写过多少条（含被覆盖的） */
        this.cursor = 0;
    }
    push (a, b, c, d, e, f, g, h) {
        const at = (this.cursor % this.capacity) * this.stride;
        const s = this.stride;
        const dt = this.data;
        dt[at] = a; dt[at + 1] = b; dt[at + 2] = c;
        if (s > 3) dt[at + 3] = d;
        if (s > 4) dt[at + 4] = e;
        if (s > 5) dt[at + 5] = f;
        if (s > 6) dt[at + 6] = g;
        if (s > 7) dt[at + 7] = h;
        this.cursor++;
    }
    /**
     * 从第 `from` 条起的所有记录（按写入顺序，早于缓冲容量的已丢）。
     * @param {number} from 上次拉到的 cursor
     * @returns {{from: number, to: number, data: Float64Array}} 连续的一段拷贝
     */
    since (from) {
        const to = this.cursor;
        const start = Math.max(from, to - this.capacity);
        const count = to - start;
        const out = new Float64Array(count * this.stride);
        for (let i = 0; i < count; i++) {
            const src = ((start + i) % this.capacity) * this.stride;
            for (let k = 0; k < this.stride; k++) {
                out[(i * this.stride) + k] = this.data[src + k];
            }
        }
        return {from: start, to, data: out};
    }
    clear () {
        this.cursor = 0;
    }
}

class Probe {
    /**
     * @param {Runtime} runtime 所属运行时
     */
    constructor (runtime) {
        this.runtime = runtime;
        /** 0 关，1 轻量（帧 / 线程 / 事件），2 完整（再加每一块） */
        this.level = 0;
        /** 帧序号，从探针打开那一刻起算 */
        this.frame = 0;

        this.frames = new Ring(FRAME_STRIDE, 3600);
        this.threads = new Ring(THREAD_STRIDE, 60000);
        this.blocks = new Ring(BLOCK_STRIDE, 200000);
        this.events = new Ring(EVENT_STRIDE, 20000);

        /** 线程 id、目标 id、块 id、事件名 的字典 */
        this.threadIds = new Dictionary();
        this.targetIds = new Dictionary();
        this.blockIds = new Dictionary();
        this.names = new Dictionary();
        /** 块 id → opcode，导出时给面板翻译 */
        this.blockOpcodes = new Map();
        /** 线程 id → {targetId, topBlockId, compiled}，线程结束后面板还能翻译 */
        this.threadInfo = new Map();

        // 当帧的累加器
        this._frameT0 = 0;
        this._drawMs = 0;
        this._stepCount = 0;
        /** 本帧每条线程的累计：threadIdx → [self, steps, status, targetIdx, topIdx] */
        this._threadAcc = new Map();
        /** 本帧每块的累计（完整档）：blockIdx → [self, hits, targetIdx] */
        this._blockAcc = new Map();
        /** stepThread 期间的块计数（stepThread 前后差值就是这条线程这一轮跑了几块） */
        this.stepCount = 0;
        /** 上一帧算出来的探针自身开销（ms），面板显示「探针占多少」 */
        this.overheadMs = 0;
        this._overheadAcc = 0;
    }

    /**
     * 切档位。0 关；1 轻量；2 完整。切换不清数据，重新录制才清。
     * @param {number} level 档位
     */
    setLevel (level) {
        const next = Math.max(0, Math.min(2, level | 0));
        if (next === this.level) {
            return;
        }
        this.level = next;
        this.runtime.emit('PROBE_LEVEL_CHANGED', next);
    }

    /** 清空所有记录，帧号归零。 */
    reset () {
        this.frames.clear();
        this.threads.clear();
        this.blocks.clear();
        this.events.clear();
        this.threadIds.clear();
        this.targetIds.clear();
        this.blockIds.clear();
        this.names.clear();
        this.blockOpcodes.clear();
        this.threadInfo.clear();
        this._threadAcc.clear();
        this._blockAcc.clear();
        this.frame = 0;
    }

    /* ---- 挂点 ---------------------------------------------------------- */

    /** Runtime._step 开头。 */
    frameBegin () {
        this._frameT0 = now();
        this._drawMs = 0;
        this._stepCount = 0;
        this._overheadAcc = 0;
        this.stepCount = 0;
    }

    /**
     * 渲染那一下的耗时，_step 里 draw 前后量好塞进来。
     * @param {number} ms 毫秒
     */
    drawTook (ms) {
        this._drawMs = ms;
    }

    /**
     * Runtime._step 结尾。把本帧累加的线程 / 块记录写进缓冲，再写帧记录。
     * @param {number} threadCount 帧末还活着的线程数
     * @param {number} doneCount 本帧结束的线程数
     */
    frameEnd (threadCount, doneCount) {
        const t = now();
        const frame = this.frame;
        let active = 0;
        for (const [threadIdx, acc] of this._threadAcc) {
            this.threads.push(frame, threadIdx, acc[3], acc[4], acc[0], acc[1], acc[2]);
            active++;
        }
        this._threadAcc.clear();
        if (this.level > 1) {
            for (const [blockIdx, acc] of this._blockAcc) {
                this.blocks.push(frame, blockIdx, acc[2], acc[0], acc[1]);
            }
            this._blockAcc.clear();
        }
        const flags = (this.runtime.turboMode ? 1 : 0) | (this.runtime.redrawRequested ? 2 : 0) |
            (this.runtime.compilerOptions && this.runtime.compilerOptions.enabled ? 4 : 0);
        this.frames.push(frame, this._frameT0, t - this._frameT0, this._drawMs, threadCount, active,
            this._stepCount, flags);
        this.overheadMs = this._overheadAcc + (now() - t);
        this.frame = frame + 1;
        void doneCount;
    }

    /**
     * 一条线程被 stepThread 了一轮。同一帧里同一条线程可能来好几轮（多个 tick），
     * 累加到帧末再写。
     * @param {Thread} thread 线程
     * @param {number} ms 这一轮耗时
     * @param {number} steps 这一轮跑了几块
     */
    threadStep (thread, ms, steps) {
        const o0 = now();
        const key = thread.getId ? thread.getId() : thread.topBlock;
        const threadIdx = this.threadIds.id(key);
        let acc = this._threadAcc.get(threadIdx);
        if (acc === void 0) {
            const target = thread.target;
            const targetIdx = this.targetIds.id(target ? target.id : '');
            const topIdx = this.blockIds.id(thread.topBlock);
            acc = [0, 0, 0, targetIdx, topIdx];
            this._threadAcc.set(threadIdx, acc);
            // warp 是粘的：一条线程只要有一轮停在「不刷新屏幕」的过程里，就算它有 warp
            const warpNow = !!(thread.peekStackFrame && thread.peekStackFrame() && thread.peekStackFrame().warpMode);
            const known = this.threadInfo.get(key);
            if (known && warpNow && !known.warp) {
                known.warp = true;
            }
            if (!this.threadInfo.has(key)) {
                this.threadInfo.set(key, {
                    targetId: target ? target.id : null,
                    targetName: target ? target.getName() : '',
                    isOriginal: target ? target.isOriginal : true,
                    topBlockId: thread.topBlock,
                    compiled: !!thread.isCompiled,
                    warp: warpNow
                });
            }
        }
        acc[0] += ms;
        acc[1] += steps;
        acc[2] = thread.status;
        this._stepCount += steps;
        this._overheadAcc += now() - o0;
    }

    /**
     * 完整档：一块（一个 op）执行完。
     * @param {string} blockId 块 id
     * @param {string} opcode opcode
     * @param {Target} target 目标
     * @param {number} ms 自耗时
     */
    blockRan (blockId, opcode, target, ms) {
        const blockIdx = this.blockIds.id(blockId);
        let acc = this._blockAcc.get(blockIdx);
        if (acc === void 0) {
            acc = [0, 0, this.targetIds.id(target ? target.id : '')];
            this._blockAcc.set(blockIdx, acc);
            if (!this.blockOpcodes.has(blockId)) {
                this.blockOpcodes.set(blockId, opcode);
            }
        }
        acc[0] += ms;
        acc[1] += 1;
    }

    /**
     * 一件事：广播、按键、克隆、计时器……
     * @param {string} kind 种类：'broadcast' | 'hat' | 'clone' | 'clone-delete' | 'key' | 'timer' | 'stop'
     * @param {string} name 名字（广播名、hat opcode、按键名）
     * @param {Target|null} source 谁发的
     * @param {number} started 启动了几条线程
     * @param {number} cost 耗时（有的话）
     */
    event (kind, name, source, started, cost) {
        if (this.level === 0) {
            return;
        }
        this.events.push(this.frame, this.names.id(kind), this.names.id(String(name)),
            this.targetIds.id(source ? source.id : ''), started || 0, cost || 0);
    }

    /* ---- 拉数据 -------------------------------------------------------- */

    /**
     * 把 `since` 之后的新记录连同字典一起交出去。字典是全量（小），记录是增量。
     * @param {{frames: number, threads: number, blocks: number, events: number}} since 上次各缓冲的 cursor
     * @returns {object} 快照
     */
    snapshot (since) {
        const s = since || {frames: 0, threads: 0, blocks: 0, events: 0};
        const targets = {};
        for (const t of this.runtime.targets) {
            targets[t.id] = {name: t.getName(), isStage: t.isStage, isOriginal: t.isOriginal};
        }
        return {
            level: this.level,
            frame: this.frame,
            overheadMs: this.overheadMs,
            strides: {frames: FRAME_STRIDE, threads: THREAD_STRIDE, blocks: BLOCK_STRIDE, events: EVENT_STRIDE},
            frames: this.frames.since(s.frames),
            threads: this.threads.since(s.threads),
            blocks: this.blocks.since(s.blocks),
            events: this.events.since(s.events),
            dict: {
                threadIds: this.threadIds.list.slice(),
                targetIds: this.targetIds.list.slice(),
                blockIds: this.blockIds.list.slice(),
                names: this.names.list.slice()
            },
            blockOpcodes: Object.fromEntries(this.blockOpcodes),
            threadInfo: Object.fromEntries(this.threadInfo),
            targets
        };
    }
}

Probe.now = now;
module.exports = Probe;
