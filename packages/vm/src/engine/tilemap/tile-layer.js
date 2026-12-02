/*
 * 地图的一个瓦片层：一张稀疏的格子表。
 *
 * 格子按 32×32 分块存，一块一个 Uint32Array，整块为空就不分配；坐标可以是负数，没有固定边界。
 * 渲染器直接读这些块（scratch-render 的 tilemap/TilemapSkin.js、TilemapRenderer.js），块上的
 * `version` 每改一次加一，渲染器靠它知道哪一块的实例缓冲要重建 —— 所以改格子只能走这里的
 * 方法，不能自己去写 `ids`。
 *
 * 一个格子是一个 32 位数：
 *   位  0–15  图块集里第几块（0 是空）
 *   位 16–21  地图用到的第几套图块集
 *   位 22–24  水平翻转、垂直翻转、转置
 *   位 25–31  染色号（0–127）：0 是不染，别的指向角色的调色板（TilemapStore.tints）
 * 这套位和块的边长是和渲染器的约定，改了两边都要改。
 */

const CHUNK_SHIFT = 5;
const CHUNK_SIZE = 1 << CHUNK_SHIFT;
const CHUNK_MASK = CHUNK_SIZE - 1;
const CHUNK_CELLS = CHUNK_SIZE * CHUNK_SIZE;

const INDEX_MASK = 0xFFFF;
const SLOT_SHIFT = 16;
const SLOT_MASK = 0x3F;
const FLIP_H = 1 << 22;
const FLIP_V = 1 << 23;
const TRANSPOSE = 1 << 24;
const TAG_SHIFT = 25;
const TAG_MASK = 0x7F;

/** 「是哪块瓦片」的那几位：瓦片号 + 瓦片集槽。比两格是不是同一块瓦片只比它们。 */
const TILE_BITS = (INDEX_MASK | (SLOT_MASK << SLOT_SHIFT)) >>> 0;

/** 格子坐标的上下限。块坐标要塞进 16 位。 */
const COORD_LIMIT = 1 << 20;

/**
 * 块在表里的键。
 * @param {number} cx 块的列。
 * @param {number} cy 块的行。
 * @returns {number} 键。
 */
const chunkKey = (cx, cy) => ((cx + 32768) * 65536) + (cy + 32768);

/**
 * 拼一个格子的值。
 * @param {number} index 图块集里第几块，0 是空。
 * @param {number} [slot=0] 第几套图块集。
 * @param {number} [flip=0] 翻转位（1 水平、2 垂直、4 转置）。
 * @param {number} [tag=0] 自定义标记。
 * @returns {number} 格子的值。
 */
const makeCell = (index, slot = 0, flip = 0, tag = 0) => {
    if (!(index > 0)) return 0;
    return (((index & INDEX_MASK) | ((slot & SLOT_MASK) << SLOT_SHIFT) |
        ((flip & 7) << 22) | ((tag & TAG_MASK) << TAG_SHIFT)) >>> 0);
};

class TileLayer {
    /**
     * @param {string} id 层的 id，地图内唯一。
     * @param {string} name 名字，积木按它点。
     */
    constructor (id, name) {
        this.id = id;
        this.name = name;
        this.kind = 'tiles';
        this.visible = true;
        /** 0–1。 */
        this.opacity = 1;
        /** 染色，[r, g, b] 各 0–1；null 是不染。 */
        this.tint = null;
        /** 参不参与碰撞和标志查询。关掉的层是纯装饰，上面的瓦片带什么标志都不算。 */
        this.collide = true;
        /** 视差：地图挪 1 它挪多少。[1, 1] 是跟着地图走。 */
        this.parallax = [1, 1];
        /** 这一层排在哪个角色的前面（名字）；null 是紧贴着地图的上一层。 */
        this.above = null;
        /** 编辑器里锁住不让画；运行时不看。 */
        this.locked = false;
        /**
         * 和角色怎么互相遮挡：'layer' 整层在前或在后；'row' 按行 —— 这一层和排在它前面的角色按
         * 脚底的位置穿插，站在树南边的挡住树干，走到树北边被树冠挡住。
         */
        this.sort = 'layer';
        /** 开着光照时这一层受不受光。 */
        this.receive = 100;
        /** 开着光照时这一层的实心瓦片挡不挡光（墙体那样，影子落在地面上）。 */
        this.cast = false;
        /**
         * 这一层是照着别的层自动生成的（rules.js）：{source: 源层的 id, rules: 规则集的 id}。
         * null 是手画的层。
         */
        this.auto = null;

        /** @type {Map<number, {cx: number, cy: number, ids: Uint32Array, n: number, version: number, owner: TileLayer}>} */
        this.chunks = new Map();
        /** 非空格子的个数。 */
        this.count = 0;
        /** 内容每改一次加一。 */
        this.version = 0;
        /** 占的范围每变一次加一。 */
        this.boundsVersion = 0;
        this._bounds = null;
        this._boundsDirty = false;

        /**
         * 运行时的那一份：积木改格子改的是它，停止时丢掉。没被积木改过时是 null。
         * 它和原件共用没改过的块（见 fork），改到哪一块才复制哪一块。
         * @type {?TileLayer}
         */
        this.runtime = null;
        /** 积木临时改的显示属性 {visible, opacity, tint, parallax}，停止时清掉。 */
        this.live = null;
        /** 「每种瓦片有几格」的统计表（countOf），照哪个版本数的。 */
        this._tally = null;
        this._tallyVersion = -1;
    }

    /**
     * 读一个格子。
     * @param {number} c 列。
     * @param {number} r 行。
     * @returns {number} 格子的值，0 是空。
     */
    get (c, r) {
        const chunk = this.chunks.get(chunkKey(c >> CHUNK_SHIFT, r >> CHUNK_SHIFT));
        return chunk ? chunk.ids[((r & CHUNK_MASK) << CHUNK_SHIFT) | (c & CHUNK_MASK)] : 0;
    }

    /**
     * @param {number} cx 块的列。
     * @param {number} cy 块的行。
     * @returns {?object} 那一块，没有就是 undefined。
     */
    getChunk (cx, cy) {
        return this.chunks.get(chunkKey(cx, cy));
    }

    /**
     * 写一个格子。
     * @param {number} c 列。
     * @param {number} r 行。
     * @param {number} value 新的值，0 是擦掉。
     * @returns {boolean} 真的变了没有。
     */
    set (c, r, value) {
        if (!(c >= -COORD_LIMIT && c < COORD_LIMIT && r >= -COORD_LIMIT && r < COORD_LIMIT)) return false;
        value >>>= 0;
        const cx = c >> CHUNK_SHIFT;
        const cy = r >> CHUNK_SHIFT;
        const key = chunkKey(cx, cy);
        let chunk = this.chunks.get(key);
        const i = ((r & CHUNK_MASK) << CHUNK_SHIFT) | (c & CHUNK_MASK);
        if (!chunk) {
            if (value === 0) return false;
            chunk = {cx, cy, ids: new Uint32Array(CHUNK_CELLS), n: 0, version: 0, owner: this};
            this.chunks.set(key, chunk);
        } else {
            if (chunk.ids[i] === value) return false;
            if (chunk.owner !== this) {
                // 这一块还是和原件共用的：先复制一份自己的再改
                chunk = {cx, cy, ids: chunk.ids.slice(), n: chunk.n, version: chunk.version, owner: this};
                this.chunks.set(key, chunk);
            }
        }
        const old = chunk.ids[i];
        chunk.ids[i] = value;
        chunk.version++;
        this.version++;
        if (this._tally !== null) {
            // 统计表是照上一个版本数的：跟着这一格改，不用整张重数
            if (this._tallyVersion === this.version - 1) {
                const was = old & TILE_BITS;
                const now = value & TILE_BITS;
                if (was !== now) {
                    if (was !== 0) this._tally.set(was, (this._tally.get(was) || 1) - 1);
                    if (now !== 0) this._tally.set(now, (this._tally.get(now) || 0) + 1);
                }
                this._tallyVersion = this.version;
            } else {
                this._tally = null;
            }
        }
        if (old === 0) {
            chunk.n++;
            this.count++;
            this._grow(c, r);
        } else if (value === 0) {
            chunk.n--;
            this.count--;
            const b = this._bounds;
            // 擦掉的是边上的格子：范围可能缩了，等有人问再重算
            if (b && (c === b.c0 || c === b.c1 - 1 || r === b.r0 || r === b.r1 - 1)) this._boundsDirty = true;
        }
        return true;
    }

    _grow (c, r) {
        const b = this._bounds;
        if (!b) {
            this._bounds = {c0: c, r0: r, c1: c + 1, r1: r + 1};
            this.boundsVersion++;
            return;
        }
        if (c < b.c0 || c >= b.c1 || r < b.r0 || r >= b.r1) {
            if (c < b.c0) b.c0 = c;
            if (c >= b.c1) b.c1 = c + 1;
            if (r < b.r0) b.r0 = r;
            if (r >= b.r1) b.r1 = r + 1;
            this.boundsVersion++;
        }
    }

    /**
     * 填一个矩形（含两端）。
     * @param {number} c0 起点列。
     * @param {number} r0 起点行。
     * @param {number} c1 终点列。
     * @param {number} r1 终点行。
     * @param {number} value 填成什么。
     * @returns {number} 变了几格。
     */
    fill (c0, r0, c1, r1, value) {
        const left = Math.max(-COORD_LIMIT, Math.min(c0, c1));
        const right = Math.min(COORD_LIMIT - 1, Math.max(c0, c1));
        const top = Math.max(-COORD_LIMIT, Math.min(r0, r1));
        const bottom = Math.min(COORD_LIMIT - 1, Math.max(r0, r1));
        let changed = 0;
        for (let r = top; r <= bottom; r++) {
            for (let c = left; c <= right; c++) {
                if (this.set(c, r, value)) changed++;
            }
        }
        return changed;
    }

    /**
     * 把所有瓦片是 from 的格子换成 to（只比图块集和瓦片号，翻转和标记留着）。
     * @param {number} from 要换掉的（槽 + 瓦片号）。
     * @param {number} to 换成的（槽 + 瓦片号），0 是擦掉。
     * @returns {number} 换了几格。
     */
    replace (from, to) {
        const mask = INDEX_MASK | (SLOT_MASK << SLOT_SHIFT);
        from &= mask;
        to &= mask;
        if (from === 0 || from === to) return 0;
        let changed = 0;
        for (const chunk of Array.from(this.chunks.values())) {
            if (chunk.n === 0) continue;
            for (let i = 0; i < CHUNK_CELLS; i++) {
                const value = chunk.ids[i];
                if ((value & mask) !== from) continue;
                const c = (chunk.cx << CHUNK_SHIFT) + (i & CHUNK_MASK);
                const r = (chunk.cy << CHUNK_SHIFT) + (i >> CHUNK_SHIFT);
                if (this.set(c, r, to === 0 ? 0 : ((value & ~mask) | to) >>> 0)) changed++;
            }
        }
        return changed;
    }

    /**
     * 有几格放的是这块瓦片（只比瓦片集和瓦片号，翻转和染色不管）。
     * 头一次问要扫一遍所有的块，之后记着整张统计表：格子一格一格改时跟着改，别处整块换过内容
     * （清空、协作落下来的块）就重数。所以每帧问一次「金币还剩几个」不贵。
     * @param {number} value 槽 + 瓦片号。
     * @returns {number} 格数；空（0）不数，给 0。
     */
    countOf (value) {
        value &= TILE_BITS;
        if (value === 0) return 0;
        if (this._tally === null || this._tallyVersion !== this.version) {
            const tally = new Map();
            for (const chunk of this.chunks.values()) {
                if (chunk.n === 0) continue;
                const ids = chunk.ids;
                for (let i = 0; i < CHUNK_CELLS; i++) {
                    const id = ids[i] & TILE_BITS;
                    if (id !== 0) tally.set(id, (tally.get(id) || 0) + 1);
                }
            }
            this._tally = tally;
            this._tallyVersion = this.version;
        }
        return this._tally.get(value) || 0;
    }

    /** 清空。 */
    clear () {
        if (this.count === 0 && this.chunks.size === 0) return;
        this.chunks = new Map();
        this.count = 0;
        this.version++;
        this._bounds = null;
        this._boundsDirty = false;
        this.boundsVersion++;
    }

    /**
     * 非空格子占的范围（右下不含）；一个格子都没有时是 null。
     * @returns {?{c0: number, r0: number, c1: number, r1: number}} 范围。
     */
    bounds () {
        if (this._boundsDirty) {
            this._boundsDirty = false;
            let c0 = Infinity;
            let r0 = Infinity;
            let c1 = -Infinity;
            let r1 = -Infinity;
            for (const chunk of this.chunks.values()) {
                if (chunk.n === 0) continue;
                const baseC = chunk.cx << CHUNK_SHIFT;
                const baseR = chunk.cy << CHUNK_SHIFT;
                // 整块落在已知范围里面的不用逐格看
                if (baseC >= c0 && baseC + CHUNK_SIZE <= c1 && baseR >= r0 && baseR + CHUNK_SIZE <= r1) continue;
                for (let i = 0; i < CHUNK_CELLS; i++) {
                    if (chunk.ids[i] === 0) continue;
                    const c = baseC + (i & CHUNK_MASK);
                    const r = baseR + (i >> CHUNK_SHIFT);
                    if (c < c0) c0 = c;
                    if (c >= c1) c1 = c + 1;
                    if (r < r0) r0 = r;
                    if (r >= r1) r1 = r + 1;
                }
            }
            const next = c0 === Infinity ? null : {c0, r0, c1, r1};
            const old = this._bounds;
            if (!next || !old || next.c0 !== old.c0 || next.r0 !== old.r0 || next.c1 !== old.c1 || next.r1 !== old.r1) {
                this.boundsVersion++;
            }
            this._bounds = next;
        }
        return this._bounds;
    }

    /**
     * 逐个非空格子叫一次。
     * @param {function(number, number, number): void} callback (列, 行, 值)。
     */
    forEach (callback) {
        for (const chunk of this.chunks.values()) {
            if (chunk.n === 0) continue;
            const baseC = chunk.cx << CHUNK_SHIFT;
            const baseR = chunk.cy << CHUNK_SHIFT;
            for (let i = 0; i < CHUNK_CELLS; i++) {
                if (chunk.ids[i] !== 0) callback(baseC + (i & CHUNK_MASK), baseR + (i >> CHUNK_SHIFT), chunk.ids[i]);
            }
        }
    }

    /**
     * 分出一份共用块的副本：读是同一份，写到哪一块才复制哪一块。运行时那一份就是这么来的。
     * @returns {TileLayer} 副本。
     */
    fork () {
        const copy = new TileLayer(this.id, this.name);
        copy.chunks = new Map(this.chunks);
        copy.count = this.count;
        const b = this.bounds();
        copy._bounds = b ? {c0: b.c0, r0: b.r0, c1: b.c1, r1: b.r1} : null;
        return copy;
    }

    /**
     * 这一层此刻给人看、给人碰的那一份数据：运行时改过就是运行时那一份，否则是原件。
     * @returns {TileLayer} 数据。
     */
    data () {
        return this.runtime || this;
    }

    /**
     * 完整复制（复制地图、复制角色用）。
     * @param {string} [id] 新的 id。
     * @returns {TileLayer} 新的层。
     */
    clone (id) {
        const copy = new TileLayer(id || this.id, this.name);
        copy.visible = this.visible;
        copy.opacity = this.opacity;
        copy.tint = this.tint ? this.tint.slice() : null;
        copy.collide = this.collide;
        copy.parallax = this.parallax.slice();
        copy.above = this.above;
        copy.locked = this.locked;
        copy.sort = this.sort;
        copy.receive = this.receive;
        copy.cast = this.cast;
        copy.auto = this.auto ? {source: this.auto.source, rules: this.auto.rules} : null;
        for (const [key, chunk] of this.chunks) {
            if (chunk.n === 0) continue;
            copy.chunks.set(key, {
                cx: chunk.cx, cy: chunk.cy, ids: chunk.ids.slice(), n: chunk.n, version: 0, owner: copy
            });
        }
        copy.count = this.count;
        const b = this.bounds();
        copy._bounds = b ? {c0: b.c0, r0: b.r0, c1: b.c1, r1: b.r1} : null;
        return copy;
    }
}

module.exports = {
    TileLayer,
    makeCell,
    chunkKey,
    CHUNK_SHIFT,
    CHUNK_SIZE,
    chunkKey,
    CHUNK_MASK,
    CHUNK_CELLS,
    INDEX_MASK,
    SLOT_SHIFT,
    SLOT_MASK,
    FLIP_H,
    FLIP_V,
    TRANSPOSE,
    TAG_SHIFT,
    TAG_MASK,
    TILE_BITS,
    COORD_LIMIT
};
