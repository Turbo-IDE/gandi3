const twgl = require('twgl.js');

const ShaderManager = require('../ShaderManager');
const LayerFolder = require('../LayerFolder');
const TileAtlas = require('./TileAtlas');
const TilemapSkin = require('./TilemapSkin');
const shaders = require('./shaders');

const {CHUNK_SIZE, SLOT_SHIFT, SLOT_MASK, INDEX_MASK} = TilemapSkin;
const CHUNK_CELLS = CHUNK_SIZE * CHUNK_SIZE;
/** 一格在实例缓冲里占的字节：块内列、行、翻转位、保留，加 32 位瓦片号。 */
const INSTANCE_BYTES = 8;
const FLIP_SHIFT = 22;

/** 绘制模式在着色器里的编号。 */
const MODE = {
    [ShaderManager.DRAW_MODE.default]: 0,
    [ShaderManager.DRAW_MODE.silhouette]: 1,
    [ShaderManager.DRAW_MODE.colorMask]: 2,
    [ShaderManager.DRAW_MODE.straightAlpha]: 3
};

/** 着色器里的 uniform；没用到的那些位置是 null，往 null 上设值是空操作。 */
const UNIFORMS = [
    'u_projectionMatrix', 'u_modelMatrix', 'u_rect', 'u_chunk', 'u_basis', 'u_anchor', 'u_stagger', 'u_unit',
    'u_atlasSize',
    'u_time',
    'u_atlas', 'u_table', 'u_tint', 'u_ghost', 'u_brightness', 'u_color', 'u_mode', 'u_silhouetteColor',
    'u_colorMask', 'u_colorMaskTolerance', 'u_receive', 'u_litLight', 'u_litSunMask', 'u_litViewport',
    'u_litAmbient', 'u_litSun', 'u_litSunShadow', 'u_palette', 'u_sheetSize', 'u_normalMap', 'u_normalOn',
    'u_normalFlip', 'u_litDir', 'u_litSunDir', 'u_litSpecular', 'u_upright'
];

/** 没有调色板的层用的：128 个白。 */
const WHITE_PALETTE = new Float32Array(512).fill(1);

const CLIP_CORNERS = [-1, -1, 1, -1, -1, 1, 1, 1];
const WHITE = [1, 1, 1];
const ONE = [1, 1];

/**
 * 画地图的瓦片层。`renderer.tilemap` 就是它。
 *
 * 画法：地图按 32×32 格分块，每块一个静态实例缓冲，只放非空的格子，一格 8 字节，一块一次
 * `drawArraysInstanced`。瓦片在图集里的位置、大小、原点、动画帧数都放在一张整数纹理（瓦片表）
 * 里，顶点着色器按瓦片号去查 —— 所以动画换帧、超出格子的大瓦片、翻转都不用动缓冲。每帧
 * CPU 上只算「画面里是哪几块」。
 *
 * 一个层就是一个普通的 drawable（皮肤是 TilemapSkin），排在角色那张绘制表里，所以前后顺序、
 * 显示隐藏、位置大小都走老路；这里只接管「画」这一步（_drawThese 里的一条分支），所有的
 * 绘制遍数（主画面、碰到颜色的离屏那一遍、图章、截图）都经过它。
 *
 * 没有地图的作品不付任何代价：`_drawThese` 里只多一次 `skin.isTilemap` 的读取。
 */
class TilemapRenderer {
    /**
     * @param {RenderWebGL} renderer 所属的渲染器。
     */
    constructor (renderer) {
        this._renderer = renderer;
        /** 场上的地图层皮肤。 */
        this._skins = new Set();
        this._atlases = new Set();
        /** chunk 对象 → 它的实例缓冲。 */
        this._chunks = new Map();
        this._programs = {};
        this._vao = null;
        this._quad = null;
        this._placeholder = null;
        /** 拾取（点选、碰到鼠标指针）进行中：TilemapSkin 这时按看得见的像素答，不按实心标志。 */
        this.picking = false;
        /** 动画时钟，毫秒。一帧里取一次，画和取色用同一个数。 */
        this.time = 0;
        /**
         * 动画看哪只钟：一个返回毫秒的函数。VM 把它接到作品的时钟上（作品暂停、场景暂停时不走），
         * 水面这类瓦片动画才会跟着停。不给就用真实时间（没有 VM 的地方：缩略图、导入预览）。
         * @type {?function(): number}
         */
        this.clock = null;
        this._frameId = -1;
        this._builtThisFrame = 0;
        this._buildDeadline = 0;
        this._slotCounts = new Uint16Array(SLOT_MASK + 1);
        this._slotRange = new Array(SLOT_MASK + 1);
        /** 迷雾 → 它的遮罩纹理。迷雾对象没人用了，纹理跟着被回收的那一刻由 _sweep 清。 */
        this._fogMasks = new Map();
        /** 按行遮挡用的暂存：重排过的绘制表、每一项画哪几行。 */
        this._sorted = {list: [], rows: [], run: []};
        this._slotStarts = new Uint16Array(SLOT_MASK + 1);
        // 按前后排的块：每段的图块集槽、起点、格数（一块最多 1024 段）
        this._runSlot = new Uint8Array(CHUNK_CELLS);
        this._runStart = new Uint16Array(CHUNK_CELLS);
        this._runCount = new Uint16Array(CHUNK_CELLS);
        this._scratch = {
            model: twgl.m4.identity(),
            combined: twgl.m4.identity(),
            inverse: twgl.m4.identity(),
            point: twgl.v3.create(),
            rect: new Float32Array(4),
            tint: new Float32Array(4),
            staging: new ArrayBuffer(CHUNK_CELLS * INSTANCE_BYTES)
        };
        this._stagingView = new DataView(this._scratch.staging);
        /** 探针看的计数；产品代码不读。 */
        this.stats = {layers: 0, draws: 0, tiles: 0, built: 0, deferred: 0, bufferBytes: 0, chunks: 0};
        this._warned = false;
    }

    /** @returns {boolean} 这个上下文画不画得了（整数纹理和整数顶点属性要 WebGL 2）。 */
    get supported () {
        const gl = this._renderer.gl;
        return typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    }

    /** @returns {number} 场上有几个地图层。 */
    get layerCount () {
        return this._skins.size;
    }

    /**
     * 新建一套图块集。
     * @returns {TileAtlas} 图块集，用 set() 给它图。
     */
    createAtlas () {
        const atlas = new TileAtlas(this._renderer);
        this._atlases.add(atlas);
        return atlas;
    }

    /**
     * @param {TileAtlas} atlas 不再用的图块集。
     */
    destroyAtlas (atlas) {
        if (!this._atlases.delete(atlas)) return;
        atlas.dispose();
        this._renderer.dirty = true;
    }

    /**
     * 新建一个地图层的皮肤。销毁用渲染器的 destroySkin。
     * @param {object} source 层的数据来源，见 TilemapSkin.setSource。
     * @returns {int} 皮肤 id。
     */
    createSkin (source) {
        const renderer = this._renderer;
        const skinId = renderer._nextSkinId++;
        const skin = new TilemapSkin(skinId, renderer);
        renderer._allSkins[skinId] = skin;
        if (source) skin.setSource(source);
        return skinId;
    }

    /**
     * @param {int} skinId 皮肤 id。
     * @returns {?TilemapSkin} 那张皮肤；不是地图层就是 null。
     */
    getSkin (skinId) {
        const skin = this._renderer._allSkins[skinId];
        return skin && skin.isTilemap ? skin : null;
    }

    _skinCreated (skin) {
        this._skins.add(skin);
    }

    _skinDisposed (skin) {
        this._skins.delete(skin);
    }

    /**
     * 让一个 drawable 跟着另一个走：位置、方向、大小、显示隐藏、特效都照抄。
     * 地图的第二层起各有自己的 drawable，但它们和角色本体是一个整体。
     * @param {int} followerID 跟随者。
     * @param {int} leaderID 被跟的那个（角色本体的 drawable）。
     */
    follow (followerID, leaderID) {
        const renderer = this._renderer;
        const follower = renderer._allDrawables[followerID];
        const leader = renderer._allDrawables[leaderID];
        if (!follower || !leader || follower === leader) return;
        this.unfollow(followerID);
        if (leader._followers === null) leader._followers = [];
        leader._followers.push(follower);
        follower._leader = leader;
        // 开着图层管理器时，跟随者接在本体后面画（LayerFolder 的 getItemsAndSeparators），表要重排
        LayerFolder.visualDirty = true;
        follower.updatePosition(leader._position);
        follower.updateDirection(leader._direction);
        follower.updateScale(leader._scale);
        follower.updateRotationCenterOffset(leader._rotationCenterOffset);
        follower.updateVisible(leader._visible);
        for (const name of ShaderManager.EFFECTS) {
            const info = ShaderManager.EFFECT_INFO[name];
            const on = (leader.enabledEffects & info.mask) !== 0;
            if (on || (follower.enabledEffects & info.mask) !== 0) {
                follower.enabledEffects = on ?
                    follower.enabledEffects | info.mask : follower.enabledEffects & ~info.mask;
                follower._uniforms[info.uniformName] = leader._uniforms[info.uniformName];
            }
        }
        follower.enabledShapeEffects = follower.enabledEffects & ShaderManager.EFFECT_SHAPE_CHANGES_MASK;
    }

    /**
     * @param {int} followerID 不再跟的那个。
     */
    unfollow (followerID) {
        const follower = this._renderer._allDrawables[followerID];
        if (!follower || !follower._leader) return;
        const list = follower._leader._followers;
        if (list) {
            const index = list.indexOf(follower);
            if (index >= 0) list.splice(index, 1);
            if (list.length === 0) follower._leader._followers = null;
        }
        follower._leader = null;
        LayerFolder.visualDirty = true;
    }

    /**
     * drawable 要销毁了：解开它身上的跟随关系。渲染器的 destroyDrawable 调。
     * @param {Drawable} drawable 要销毁的 drawable。
     */
    _drawableDestroyed (drawable) {
        if (drawable._leader) this.unfollow(drawable._id);
        if (drawable._followers) {
            for (const follower of drawable._followers) follower._leader = null;
            drawable._followers = null;
        }
    }

    /**
     * 一张 1×1 的透明纹理，只为了让「这张皮肤取得到纹理」成立。
     * @returns {WebGLTexture} 纹理。
     */
    placeholderTexture () {
        if (!this._placeholder) {
            const gl = this._renderer.gl;
            this._placeholder = twgl.createTexture(gl, {
                auto: false,
                wrap: gl.CLAMP_TO_EDGE,
                minMag: gl.NEAREST,
                src: new Uint8Array(4),
                width: 1,
                height: 1
            });
        }
        return this._placeholder;
    }

    /** 上下文丢了：显卡上的东西全没了，CPU 上的都还在，用到时再建。 */
    forgetContext () {
        this._programs = {};
        this._vao = null;
        this._quad = null;
        this._placeholder = null;
        this._chunks.clear();
        this._fogMasks.clear();
        this.stats.bufferBytes = 0;
        for (const atlas of this._atlases) atlas.forgetContext();
    }

    /**
     * 一帧开始：定下动画时钟和这一帧建新块的时间额度。渲染器的 draw() 调。
     * @param {number} frameId 渲染器的帧号。
     */
    beginFrame (frameId) {
        if (this._skins.size === 0) return;
        this._frameId = frameId;
        // 建新块的额度量的是真实耗时；动画看的是 clock（会暂停）
        const real = (typeof performance === 'undefined' ? Date.now() : performance.now());
        const clock = typeof this.clock === 'function' ? Number(this.clock()) : NaN;
        this.time = isFinite(clock) ? clock : real;
        this._builtThisFrame = 0;
        this._buildDeadline = real + TilemapRenderer.BUILD_BUDGET_MS;
        const stats = this.stats;
        stats.layers = 0;
        stats.draws = 0;
        stats.tiles = 0;
        stats.built = 0;
        stats.deferred = 0;
        if (frameId % TilemapRenderer.SWEEP_FRAMES === 0) this._sweep(frameId);
    }

    /**
     * 很久没画过的块：释放它的实例缓冲。格子数据还在 VM 那边，再进画面时重建。
     * @param {number} frameId 现在的帧号。
     * @private
     */
    _sweep (frameId) {
        const gl = this._renderer.gl;
        for (const [chunk, entry] of this._chunks) {
            if (frameId - entry.frame > TilemapRenderer.KEEP_FRAMES) {
                gl.deleteBuffer(entry.buffer);
                this.stats.bufferBytes -= entry.capacity;
                this._chunks.delete(chunk);
            }
        }
        this.stats.chunks = this._chunks.size;
        // 没有皮肤还指着的迷雾：纹理删掉
        if (this._fogMasks.size) {
            const live = new Set();
            for (const skin of this._skins) {
                if (skin.source && skin.source.fog) live.add(skin.source.fog);
            }
            for (const [fog, mask] of this._fogMasks) {
                if (!live.has(fog)) {
                    gl.deleteTexture(mask.texture);
                    this._fogMasks.delete(fog);
                }
            }
        }
    }

    _program (lit) {
        const key = lit ? 'lit' : 'plain';
        if (key in this._programs) return this._programs[key];
        const gl = this._renderer.gl;
        const receiver = lit ? this._renderer.lighting.constructor.RECEIVER_GLSL : '';
        let info = null;
        try {
            // 驱动拒绝、或者上下文丢了，twgl 一个返回 null 一个抛错，对这里是一回事
            const program = twgl.createProgramFromSources(gl, [shaders.vertex, shaders.fragment(lit, receiver)]);
            if (program) {
                const uniformLocations = {};
                for (const name of UNIFORMS) uniformLocations[name] = gl.getUniformLocation(program, name);
                info = {program, uniformLocations};
            }
        } catch (error) {
            info = null;
        }
        this._programs[key] = info;
        return info;
    }

    _ensureGeometry () {
        if (this._vao) return;
        const gl = this._renderer.gl;
        this._quad = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
        // 自己的 VAO：实例属性的除数、整数指针都留在它里面，不碰渲染器别处用的默认 VAO
        this._vao = gl.createVertexArray();
        gl.bindVertexArray(this._vao);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribDivisor(1, 1);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribDivisor(2, 1);
        gl.bindVertexArray(null);
    }

    /**
     * 给一块建（或重建）实例缓冲。两种排法：
     *  - 不会互相盖住的层（格子都不超出自己）：按图块集槽分段，段内按行、列。一块几套图就画几次。
     *  - 会互相盖住的层（大瓦片、立起来比格子高的图）：按前后排 —— 行（等距是「列 + 行」那条横线）从后往前，
     *    同一行从左往右；图块集换了就另起一段。这样不管瓦片来自哪套图块集，排在前面的总盖住后面的。
     *    每段记在第几行，跨块的前后由 draw 按行穿插（见 _drawOrdered）。
     * @param {object} chunk VM 的块 {ids, n, version}。
     * @param {?object} entry 已有的缓冲，没有就新建。
     * @param {object} source 层的数据来源。
     * @param {boolean} ordered 按前后排。
     * @returns {object} 缓冲。
     * @private
     */
    _buildChunk (chunk, entry, source, ordered) {
        const gl = this._renderer.gl;
        const ids = chunk.ids;
        /*
         * 等距：块里的格子按「列 + 行」从小到大排（同一条横线上的格子挨着放）。等距地图的前后就是
         * 这个数，和角色按深度穿插时一块只画其中几条横线。别的摆法按行排。
         */
        const iso = Boolean(source.iso);
        const bands = iso ? (CHUNK_SIZE * 2) - 1 : CHUNK_SIZE;
        const counts = this._slotCounts;
        const starts = this._slotStarts;
        counts.fill(0);
        let total = 0;
        // 离块的四条边最近的那一格隔着几格：大瓦片伸不出块的话，这一块和旁边的块谁先画都一样
        let edge = CHUNK_SIZE;
        for (let i = 0; i < CHUNK_CELLS; i++) {
            const id = ids[i];
            if (id === 0) continue;
            counts[(id >>> SLOT_SHIFT) & SLOT_MASK]++;
            total++;
            const c = i & (CHUNK_SIZE - 1);
            const r = i >>> 5;
            const d = Math.min(c, r, CHUNK_SIZE - 1 - c, CHUNK_SIZE - 1 - r);
            if (d < edge) edge = d;
        }
        let animated = false;
        for (let slot = 0; slot <= SLOT_MASK; slot++) {
            if (counts[slot] === 0) continue;
            const atlas = source.atlases[slot];
            if (atlas && atlas.hasAnimation) animated = true;
        }
        const view = this._stagingView;
        const order = iso ? TilemapRenderer.diagonalOrder() : null;
        const write = (o, i, id) => {
            view.setUint8(o, i & (CHUNK_SIZE - 1));
            view.setUint8(o + 1, i >>> 5);
            view.setUint8(o + 2, (id >>> FLIP_SHIFT) & 7);
            // 染色号：格子的位 25–31
            view.setUint8(o + 3, (id >>> 25) & 127);
            view.setUint32(o + 4, id & INDEX_MASK, true);
        };
        let ranges = null;
        let runs = null;
        if (ordered) {
            const runSlot = this._runSlot;
            const runStart = this._runStart;
            const runCount = this._runCount;
            // bandRuns[k] 是第 k 行的第一段；bandRuns[bands] 是段数
            const bandRuns = new Uint16Array(bands + 1);
            let at = 0;
            let n = 0;
            let band = -1;
            let lastBand = -1;
            for (let k = 0; k < CHUNK_CELLS; k++) {
                const i = order ? order[k] : k;
                const id = ids[i];
                if (id === 0) continue;
                const slot = (id >>> SLOT_SHIFT) & SLOT_MASK;
                const b = iso ? (i & (CHUNK_SIZE - 1)) + (i >>> 5) : i >>> 5;
                while (band < b) bandRuns[++band] = n;
                if (n === 0 || lastBand !== b || runSlot[n - 1] !== slot) {
                    runSlot[n] = slot;
                    runStart[n] = at;
                    runCount[n] = 0;
                    lastBand = b;
                    n++;
                }
                runCount[n - 1]++;
                write(at * INSTANCE_BYTES, i, id);
                at++;
            }
            while (band < bands) bandRuns[++band] = n;
            runs = {
                slot: runSlot.slice(0, n),
                start: runStart.slice(0, n),
                count: runCount.slice(0, n),
                bands: bandRuns
            };
        } else {
            ranges = [];
            const rangeOf = this._slotRange;
            let at = 0;
            for (let slot = 0; slot <= SLOT_MASK; slot++) {
                starts[slot] = at;
                if (counts[slot] === 0) continue;
                // rows[r] 是这一段里第 r 行之前有几格：按行遮挡时一块只画其中几行
                rangeOf[slot] = {slot, start: at, count: counts[slot], rows: new Uint16Array(bands + 1)};
                ranges.push(rangeOf[slot]);
                at += counts[slot];
            }
            for (let k = 0; k < CHUNK_CELLS; k++) {
                const i = order ? order[k] : k;
                const id = ids[i];
                if (id === 0) continue;
                const slot = (id >>> SLOT_SHIFT) & SLOT_MASK;
                rangeOf[slot].rows[(iso ? (i & (CHUNK_SIZE - 1)) + (i >>> 5) : i >>> 5) + 1]++;
                write(starts[slot]++ * INSTANCE_BYTES, i, id);
            }
            for (let k = 0; k < ranges.length; k++) {
                const rows = ranges[k].rows;
                for (let r = 1; r <= bands; r++) rows[r] += rows[r - 1];
            }
        }
        const bytes = total * INSTANCE_BYTES;
        if (!entry) {
            entry = {
                buffer: gl.createBuffer(),
                capacity: 0,
                count: 0,
                version: -1,
                ranges: null,
                runs: null,
                ordered: false,
                edge: 0,
                frame: 0,
                animated: false,
                iso: false
            };
            this._chunks.set(chunk, entry);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
        if (bytes > entry.capacity) {
            gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(this._scratch.staging, 0, bytes), gl.STATIC_DRAW);
            this.stats.bufferBytes += bytes - entry.capacity;
            entry.capacity = bytes;
        } else if (bytes > 0) {
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Uint8Array(this._scratch.staging, 0, bytes));
        }
        entry.count = total;
        entry.version = chunk.version;
        entry.iso = iso;
        entry.ranges = ranges;
        entry.runs = runs;
        entry.ordered = ordered;
        entry.edge = edge;
        entry.animated = animated;
        this.stats.built++;
        return entry;
    }

    /**
     * 会互相盖住的层：按前后画，排在前面（行大的；等距是「列 + 行」大的）的后画，同一行从左往右。
     *
     * 块各自按前后排好了（_buildChunk），难的是块和块之间：大瓦片伸过块的边，压在旁边那块的格子上。
     * 一块一块整块画的话，后画的那块整块盖在先画的上面，不管谁在前。所以：
     *  - 离四条边都比 reach 远的块，而且八个邻居也伸不过来：它的图只和自己的格子重叠，整块画，几段并成一次；
     *  - 其余的块按全局的行一行一行穿插着画（同一行里按块的列从左往右）。
     * 这样一张地图没有大瓦片压着块的边时和以前一样一块画一两次；有的话只在那几块上多画几次。
     * @param {Array<object>} items 要画的块 {entry, cx, cy, base}，base 是这一块第 0 行在全局是第几行。
     * @param {Array<?object>} grid 按位置放的块，查邻居用。
     * @param {number} gridW grid 一行几块。
     * @param {number} cx0 grid 左上角那块的列。
     * @param {number} cy0 grid 左上角那块的行。
     * @param {number} bands 一块里有几行（等距：几条横线）。
     * @param {number} rowFrom 只画这一行之后的（不含）。
     * @param {number} rowTo 只画到这一行（含）。
     * @param {function(object, number, number, number)} queue 画一段：块、图块集槽、起点、格数。
     * @param {object} layout 摆法：iso、staggered、reach（地图单位）、tileWidth、tileHeight、pitch。
     * @private
     */
    _drawOrdered (items, grid, gridW, cx0, cy0, bands, rowFrom, rowTo, queue, layout) {
        // 一格的图最多伸到几格外。等距一步在画面上至少走半格，交错的奇数行还往右错半格
        const {iso, staggered, reach, tileWidth, tileHeight, pitch} = layout;
        const step = iso ? Math.min(tileWidth, tileHeight) / 2 :
            staggered ? Math.min(tileWidth / 2, pitch) : Math.min(tileWidth, tileHeight);
        const spill = Math.ceil((reach / step) - 1e-6) + (iso || staggered ? 1 : 0);
        const gridH = grid.length / gridW;
        const crosses = item => item.entry.edge < spill;
        const near = item => {
            if (crosses(item)) return true;
            const gx = item.cx - cx0;
            const gy = item.cy - cy0;
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    if (dx === 0 && dy === 0) continue;
                    const x = gx + dx;
                    const y = gy + dy;
                    if (x < 0 || y < 0 || x >= gridW || y >= gridH) continue;
                    const other = grid[(y * gridW) + x];
                    if (other && crosses(other)) return true;
                }
            }
            return false;
        };
        const drawBands = (item, k0, k1) => {
            const runs = item.entry.runs;
            for (let r = runs.bands[k0]; r < runs.bands[k1 + 1]; r++) {
                queue(item, runs.slot[r], runs.start[r], runs.count[r]);
            }
        };
        const shared = [];
        for (const item of items) {
            if (near(item)) {
                shared.push(item);
                continue;
            }
            const k0 = Math.max(0, rowFrom + 1 - item.base);
            const k1 = Math.min(bands - 1, rowTo - item.base);
            if (k0 <= k1) drawBands(item, k0, k1);
        }
        if (!shared.length) return;
        // 同一行里从左往右：块按列排（等距同一条横线上，列大的在右边）
        shared.sort((p, q) => (p.cx - q.cx) || (p.cy - q.cy));
        let g0 = Infinity;
        let g1 = -Infinity;
        for (const item of shared) {
            if (item.base < g0) g0 = item.base;
            if (item.base + bands - 1 > g1) g1 = item.base + bands - 1;
        }
        g0 = Math.max(g0, rowFrom + 1);
        g1 = Math.min(g1, rowTo);
        for (let g = g0; g <= g1; g++) {
            for (const item of shared) {
                const k = g - item.base;
                if (k >= 0 && k < bands) drawBands(item, k, k);
            }
        }
    }

    /** @returns {boolean} 场上有没有按行遮挡的层。没有的话绘制表不用重排。 */
    get hasRowSort () {
        for (const skin of this._skins) {
            if (skin.source && skin.source.sort === 'row') return true;
        }
        return false;
    }

    /**
     * 按行遮挡：把绘制表里「按行」的地图层和紧跟在它后面的角色重排。
     *
     * 一个按行的层后面连着的那些角色（到下一个地图层为止）和它一起按脚底排：角色的脚底在
     * 哪一行，这一层就在那一行切开 —— 先画脚底以北的那些行，再画角色，再画剩下的行。站在树
     * 南边的角色挡住树干，走到树北边就被树冠挡住。几个角色的脚底在同一行时一起画，不多切。
     * @param {Array<int>} drawables 绘制表（不改它）。
     * @param {number} start 起点下标。
     * @param {number} end 终点下标（不含）。
     * @returns {?{list: Array<int>, rows: Array<?Array<number>>}} 重排后的表，rows[i] 是第 i 项
     *     （如果它是切开的地图层）要画的行 [从（不含）, 到（含）]；表里没有按行的层时是 null。
     */
    sortRows (drawables, start, end) {
        const renderer = this._renderer;
        const all = renderer._allDrawables;
        const sorted = this._sorted;
        const list = sorted.list;
        const rows = sorted.rows;
        list.length = 0;
        rows.length = 0;
        let any = false;
        for (let i = start; i < end; i++) {
            const id = drawables[i];
            const drawable = all[id];
            const skin = drawable && drawable.skin;
            if (!skin || !skin.isTilemap || !skin.source || skin.source.sort !== 'row' || !drawable.getVisible() ||
                !skin.source.visible) {
                list.push(id);
                rows.push(null);
                continue;
            }
            // 后面连着的、不是地图层的那一串
            let j = i + 1;
            while (j < end) {
                const next = all[drawables[j]];
                // 看不见的地图层（藏起来的另一张地图）不算数，不然它后面的角色就穿插不进来了
                if (next && next.skin && next.skin.isTilemap && next.getVisible() && next.skin.source &&
                    next.skin.source.visible) break;
                j++;
            }
            if (j === i + 1) {
                list.push(id);
                rows.push(null);
                continue;
            }
            any = true;
            const run = sorted.run;
            run.length = 0;
            const tileHeight = skin.source.tileHeight;
            const isoSort = Boolean(skin.source.iso);
            const pitch = skin.source.rowPitch || tileHeight;
            const inverse = twgl.m4.inverse(drawable.getUniforms().u_modelMatrix, this._scratch.inverse);
            const point = this._scratch.point;
            for (let k = i + 1; k < j; k++) {
                const other = all[drawables[k]];
                let row = Infinity;
                // 看不见的、没有大小的（对话气泡这类没有「脚」的）排在最后，照原来的先后
                if (other && other.skin && other.getVisible() && !other.skin.isBubble) {
                    /*
                     * 脚底要按看得见的像素算：凸包没算过时 getFastBounds 给的是整张造型画布的外框，
                     * 画布下面留白越多，「脚」就越往南，角色整个画到本该挡住它的瓦片上面。凸包按造型
                     * 缓存、克隆体共用，每张造型只算一次。
                     */
                    if (other.needsConvexHullPoints()) {
                        other.setConvexHullPoints(renderer._getConvexHullPointsForDrawable(drawables[k]));
                    }
                    // 凸包是空的（皮肤还没加载好）就退回造型方框
                    const bounds = other._convexHullPoints && other._convexHullPoints.length ?
                        other.getFastBounds() : other.getAABB();
                    if (bounds && Number.isFinite(bounds.bottom)) {
                        point[0] = (bounds.left + bounds.right) / 2;
                        point[1] = bounds.bottom;
                        point[2] = 0;
                        twgl.m4.transformPoint(inverse, point, point);
                        const y = skin.rect[1] + ((point[1] + 0.5) * skin.rect[3]);
                        /*
                         * 这一行以北（含）的瓦片，底边都不比角色的脚底更靠南：先画。
                         * 等距：「列 + 行」是 d 的那条横线，菱形的下顶点在 (d + 2) × 半格高。
                         */
                        row = isoSort ? Math.floor(y / (tileHeight / 2)) - 2 : Math.floor((y - tileHeight) / pitch);
                    }
                }
                run.push({id: drawables[k], row, at: k});
            }
            run.sort((a, b) => (a.row - b.row) || (a.at - b.at));
            let from = -Infinity;
            for (let k = 0; k < run.length; k++) {
                const item = run[k];
                if (item.row !== from && item.row !== Infinity) {
                    list.push(id);
                    rows.push([from, item.row]);
                    from = item.row;
                } else if (item.row === Infinity && from !== Infinity) {
                    list.push(id);
                    rows.push([from, Infinity]);
                    from = Infinity;
                }
                list.push(item.id);
                rows.push(null);
            }
            if (from !== Infinity) {
                list.push(id);
                rows.push([from, Infinity]);
            }
            i = j - 1;
        }
        return any ? sorted : null;
    }

    /**
     * 画迷雾：一张盖住整张地图的四边形，按遮罩纹理决定每一处多黑。
     * @param {Drawable} drawable 迷雾的 drawable。
     * @param {module:twgl/m4.Mat4} projection 投影矩阵。
     * @param {object} source 数据来源（带 fog：{cols, rows, data, version}）。
     * @param {number} mode 绘制模式的编号。
     * @private
     */
    _drawFog (drawable, projection, source, mode) {
        if (!this.supported) return;
        const gl = this._renderer.gl;
        const fog = source.fog;
        if (!(fog.cols > 0 && fog.rows > 0)) return;
        if (!('fog' in this._programs)) {
            let info = null;
            try {
                const program = twgl.createProgramFromSources(gl, [shaders.fogVertex, shaders.fogFragment]);
                if (program) {
                    info = {program, at: {}};
                    for (const name of ['u_projectionMatrix', 'u_modelMatrix', 'u_mask', 'u_tint', 'u_maskSize',
                        'u_iso', 'u_isoEdges', 'u_isoStart', 'u_isoPad', 'u_brick', 'u_kind']) {
                        info.at[name] = gl.getUniformLocation(program, name);
                    }
                }
            } catch (error) {
                info = null;
            }
            this._programs.fog = info;
        }
        const program = this._programs.fog;
        if (!program) return;
        this._ensureGeometry();
        // 遮罩纹理：一层迷雾一张，内容变了重传
        let mask = this._fogMasks.get(fog);
        if (!mask) {
            mask = {texture: gl.createTexture(), version: -1, cols: 0, rows: 0};
            this._fogMasks.set(fog, mask);
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, mask.texture);
        if (mask.version !== fog.version || mask.cols !== fog.cols || mask.rows !== fog.rows) {
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, fog.cols, fog.rows, 0, gl.RED, gl.UNSIGNED_BYTE, fog.data);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
            mask.version = fog.version;
            mask.cols = fog.cols;
            mask.rows = fog.rows;
        }
        gl.useProgram(program.program);
        gl.bindVertexArray(this._vao);
        gl.uniformMatrix4fv(program.at.u_projectionMatrix, false, projection);
        gl.uniformMatrix4fv(program.at.u_modelMatrix, false, drawable.getUniforms().u_modelMatrix);
        gl.uniform1i(program.at.u_mask, 0);
        gl.uniform2f(program.at.u_maskSize, fog.cols, fog.rows);
        if (source.iso) {
            // 遮罩的两条边（列方向、行方向）在皮肤外接框里各走多少
            const rect = drawable.skin.rect;
            const hw = source.tileWidth / 2;
            const hh = source.tileHeight / 2;
            gl.uniform1f(program.at.u_iso, 1);
            gl.uniform4f(program.at.u_isoEdges,
                fog.cols * hw / rect[2], fog.cols * hh / rect[3], -fog.rows * hw / rect[2], fog.rows * hh / rect[3]);
            gl.uniform2f(program.at.u_isoStart, -rect[0] / rect[2], -rect[1] / rect[3]);
            // 立着的东西高出菱形多少，就往上多盖多少格
            const pad = Math.ceil((source.overhang || 0) / source.tileHeight);
            gl.uniform2f(program.at.u_isoPad, pad / fog.cols, pad / fog.rows);
            gl.uniform4f(program.at.u_brick, 0, 0, 0, 0);
        } else if (source.orientation === 'stagger' || source.orientation === 'hex') {
            const rect = drawable.skin.rect;
            gl.uniform1f(program.at.u_iso, 0);
            gl.uniform2f(program.at.u_isoPad, 0, 0);
            gl.uniform4f(program.at.u_brick, rect[2], rect[3], source.tileWidth, source.tileHeight);
            gl.uniform1f(program.at.u_kind, source.orientation === 'hex' ? 2 : 1);
        } else {
            gl.uniform1f(program.at.u_iso, 0);
            gl.uniform2f(program.at.u_isoPad, 0, 0);
            gl.uniform4f(program.at.u_brick, 0, 0, 0, 0);
        }
        const colour = source.tint || WHITE;
        // 迷雾的颜色：默认黑。tint 是 [1,1,1]（没设）时当黑
        const plain = colour[0] === 1 && colour[1] === 1 && colour[2] === 1;
        gl.uniform4f(program.at.u_tint, plain ? 0 : colour[0], plain ? 0 : colour[1], plain ? 0 : colour[2],
            Math.max(0, Math.min(1, source.opacity)));
        gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.disableVertexAttribArray(1);
        gl.disableVertexAttribArray(2);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.enableVertexAttribArray(1);
        gl.enableVertexAttribArray(2);
        gl.bindVertexArray(null);
        this.stats.draws++;
        void mode;
    }

    /**
     * 画一个地图层。_drawThese 里遇到 TilemapSkin 就交到这里。
     * @param {Drawable} drawable 这一层的 drawable。
     * @param {module:twgl/m4.Mat4} projection 投影矩阵。
     * @param {ShaderManager.DRAW_MODE} drawMode 绘制模式。
     * @param {object} opts _drawThese 的选项。
     * @param {boolean} lit 是不是开着光照的主绘制。
     * @param {number} [rowFrom] 只画这一行之后的（不含）；按行遮挡时一层分几次画。
     * @param {number} [rowTo] 只画到这一行（含）。
     */
    draw (drawable, projection, drawMode, opts, lit, rowFrom = -Infinity, rowTo = Infinity) {
        const skin = drawable.skin;
        const source = skin.source;
        if (!source || !source.visible) return;
        const mode = MODE[drawMode];
        if (typeof mode === 'undefined') return;
        if (source.fog) {
            // 迷雾只在看得见的画面里画：碰到颜色、拾取都当它不存在
            if (mode === 0 || mode === 3) this._drawFog(drawable, projection, source, mode);
            return;
        }
        if (!this.supported) {
            if (!this._warned) {
                this._warned = true;
                // eslint-disable-next-line no-console
                console.warn('瓦片地图需要 WebGL 2，这个浏览器没有，地图不会显示。');
            }
            return;
        }
        const renderer = this._renderer;
        const gl = renderer.gl;
        const program = this._program(lit) || (lit ? this._program(false) : null);
        if (!program) return;
        this._ensureGeometry();
        if (this._frameId !== renderer._frameId) this.beginFrame(renderer._frameId);

        const scratch = this._scratch;
        const rect = skin.rect;
        const tileWidth = source.tileWidth;
        const tileHeight = source.tileHeight;

        // 模型矩阵：照抄 drawable 的，再加视差和像素对齐
        const model = scratch.model;
        twgl.m4.copy(drawable.getUniforms().u_modelMatrix, model);
        const parallax = source.parallax || ONE;
        if (parallax[0] !== 1 || parallax[1] !== 1) {
            model[12] += drawable._position[0] * (parallax[0] - 1);
            model[13] += drawable._position[1] * (parallax[1] - 1);
        }
        if (mode === 0 && source.snap !== false && model[1] === 0 && model[4] === 0) {
            // 舞台单位 → 帧缓冲像素。把这一层的左上角挪到整像素上，相邻的格子才不会差出半个像素
            const kx = Math.abs(projection[0]) * (opts.framebufferWidth || renderer._nativeSize[0]) / 2;
            const ky = Math.abs(projection[5]) * (opts.framebufferHeight || renderer._nativeSize[1]) / 2;
            if (kx > 0 && ky > 0 && projection[1] === 0 && projection[4] === 0) {
                const left = model[12] - (Math.abs(model[0]) / 2);
                const top = model[13] + (Math.abs(model[5]) / 2);
                model[12] += (Math.round(left * kx) / kx) - left;
                model[13] += (Math.round(top * ky) / ky) - top;
            }
        }

        // 画面在地图坐标里是哪一块：四个裁剪空间的角经（投影 × 模型）的逆变回去
        const combined = scratch.combined;
        twgl.m4.copy(model, combined);
        combined[10] = 1;
        twgl.m4.multiply(projection, combined, combined);
        const inverse = twgl.m4.inverse(combined, scratch.inverse);
        const point = scratch.point;
        let x0 = Infinity;
        let x1 = -Infinity;
        let y0 = Infinity;
        let y1 = -Infinity;
        for (let i = 0; i < 8; i += 2) {
            point[0] = CLIP_CORNERS[i];
            point[1] = CLIP_CORNERS[i + 1];
            point[2] = 0;
            twgl.m4.transformPoint(inverse, point, point);
            const x = rect[0] + ((0.5 - point[0]) * rect[2]);
            const y = rect[1] + ((point[1] + 0.5) * rect[3]);
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
        if (!Number.isFinite(x0 + x1 + y0 + y1)) return;
        const iso = Boolean(source.iso);
        // 行横排、奇数行右错半格的两种
        const staggered = source.orientation === 'stagger' || source.orientation === 'hex';
        const pitch = staggered ? source.rowPitch : tileHeight;
        /*
         * 大瓦片会伸出自己的格子。atlas.overhang 是图块集的单位，换成地图的：图块集的一格画成地图的一格
         * （等距、交错按宽对上）。reach 是一格的图最多盖到格子外多远，包括立起来比格子高的那截；
         * 大于 0 的层瓦片会互相盖住，要按前后画。
         */
        let overhang = 0;
        let reach = 0;
        for (const atlas of source.atlases) {
            if (!atlas) continue;
            const sx = tileWidth / atlas.tileWidth;
            const sy = iso || staggered ? sx : tileHeight / atlas.tileHeight;
            const big = atlas.overhang * Math.max(sx, sy);
            if (big > overhang) overhang = big;
            const tall = iso || staggered ?
                Math.max(0, (atlas.tileHeight / atlas.tileWidth * tileWidth) - tileHeight) : 0;
            if (big + tall > reach) reach = big + tall;
        }
        const ordered = reach > 0;
        const b = source.bounds;
        let cx0;
        let cx1;
        let cy0;
        let cy1;
        if (iso) {
            // 等距：立起来的图比格子高，往上伸出去
            for (const atlas of source.atlases) {
                if (!atlas) continue;
                const tall = (atlas.tileHeight / atlas.tileWidth * tileWidth) - tileHeight;
                if (tall > overhang) overhang = tall;
            }
            // 画面那块矩形的四个角换到格子平面上，取围住它们的格子范围
            let c0 = Infinity;
            let c1 = -Infinity;
            let r0 = Infinity;
            let r1 = -Infinity;
            for (let i = 0; i < 4; i++) {
                const px = (i & 1 ? x1 + overhang : x0 - overhang) / tileWidth;
                const py = (i & 2 ? y1 + overhang : y0 - overhang) / tileHeight;
                const cf = px + py;
                const rf = py - px;
                if (cf < c0) c0 = cf;
                if (cf > c1) c1 = cf;
                if (rf < r0) r0 = rf;
                if (rf > r1) r1 = rf;
            }
            cx0 = Math.max(Math.floor(c0 / CHUNK_SIZE), Math.floor(b.c0 / CHUNK_SIZE));
            cx1 = Math.min(Math.floor(c1 / CHUNK_SIZE), Math.floor((b.c1 - 1) / CHUNK_SIZE));
            cy0 = Math.max(Math.floor(r0 / CHUNK_SIZE), Math.floor(b.r0 / CHUNK_SIZE));
            cy1 = Math.min(Math.floor(r1 / CHUNK_SIZE), Math.floor((b.r1 - 1) / CHUNK_SIZE));
        } else {
            if (staggered) {
                // 图比行距高，还往右错半格
                for (const atlas of source.atlases) {
                    if (!atlas) continue;
                    const tall = (atlas.tileHeight / atlas.tileWidth * tileWidth) - pitch;
                    if (tall > overhang) overhang = tall;
                }
                overhang = Math.max(overhang, tileWidth / 2);
            }
            const chunkW = CHUNK_SIZE * tileWidth;
            const chunkH = CHUNK_SIZE * pitch;
            cx0 = Math.max(Math.floor((x0 - overhang) / chunkW), Math.floor(b.c0 / CHUNK_SIZE));
            cx1 = Math.min(Math.floor((x1 + overhang) / chunkW), Math.floor((b.c1 - 1) / CHUNK_SIZE));
            cy0 = Math.max(Math.floor((y0 - overhang) / chunkH), Math.floor(b.r0 / CHUNK_SIZE));
            cy1 = Math.min(Math.floor((y1 + overhang) / chunkH), Math.floor((b.r1 - 1) / CHUNK_SIZE));
        }
        if (cx0 > cx1 || cy0 > cy1) return;
        const sliced = rowFrom !== -Infinity || rowTo !== Infinity;

        // 特效：只支持不改形状的三样；别的遍数（碰到颜色）会屏蔽掉虚像
        const uniforms = drawable._uniforms;
        const mask = Object.prototype.hasOwnProperty.call(opts, 'effectMask') ? opts.effectMask : -1;
        const effects = drawable.enabledEffects & mask;
        const info = ShaderManager.EFFECT_INFO;
        const ghost = (effects & info.ghost.mask) === 0 ? 1 : uniforms.u_ghost;
        if (mode === 0 && ghost === 0) return;
        const opacity = Math.max(0, Math.min(1, source.opacity));
        const tintColour = source.tint || WHITE;
        const tint = scratch.tint;
        tint[0] = tintColour[0];
        tint[1] = tintColour[1];
        tint[2] = tintColour[2];
        tint[3] = opacity;

        gl.useProgram(program.program);
        gl.bindVertexArray(this._vao);
        gl.uniformMatrix4fv(program.uniformLocations.u_projectionMatrix, false, projection);
        gl.uniformMatrix4fv(program.uniformLocations.u_modelMatrix, false, model);
        const rectUniform = scratch.rect;
        rectUniform[0] = rect[0];
        rectUniform[1] = rect[1];
        rectUniform[2] = rect[2];
        rectUniform[3] = rect[3];
        gl.uniform4fv(program.uniformLocations.u_rect, rectUniform);
        const basis = scratch.basis || (scratch.basis = new Float32Array(4));
        if (iso) {
            // 两列：往右一列、往下一行在画面上各挪多少
            basis[0] = tileWidth / 2;
            basis[1] = tileHeight / 2;
            basis[2] = -tileWidth / 2;
            basis[3] = tileHeight / 2;
        } else {
            basis[0] = tileWidth;
            basis[1] = 0;
            basis[2] = 0;
            basis[3] = pitch;
        }
        gl.uniform1f(program.uniformLocations.u_stagger, staggered ? tileWidth / 2 : 0);
        gl.uniformMatrix2fv(program.uniformLocations.u_basis, false, basis);
        gl.uniform2f(program.uniformLocations.u_anchor, 0, 0);
        gl.uniform1f(program.uniformLocations.u_time, this.time % 16777216);
        gl.uniform1i(program.uniformLocations.u_mode, mode);
        gl.uniform4fv(program.uniformLocations.u_tint, tint);
        gl.uniform4fv(program.uniformLocations.u_palette, source.palette || WHITE_PALETTE);
        gl.uniform1f(program.uniformLocations.u_ghost, ghost);
        gl.uniform1f(program.uniformLocations.u_brightness,
            (effects & info.brightness.mask) === 0 ? 0 : uniforms.u_brightness);
        gl.uniform1f(program.uniformLocations.u_color, (effects & info.color.mask) === 0 ? 0 : uniforms.u_color);
        if (mode === 1) {
            gl.uniform4fv(program.uniformLocations.u_silhouetteColor, uniforms.u_silhouetteColor);
        } else if (mode === 2 && opts.extraUniforms) {
            gl.uniform3fv(program.uniformLocations.u_colorMask, opts.extraUniforms.u_colorMask);
            gl.uniform1f(program.uniformLocations.u_colorMaskTolerance, opts.extraUniforms.u_colorMaskTolerance);
        }
        gl.uniform1i(program.uniformLocations.u_atlas, 0);
        gl.uniform1i(program.uniformLocations.u_table, 1);
        if (lit && program === this._programs.lit) {
            const light = renderer.lighting.receiverUniforms();
            gl.activeTexture(gl.TEXTURE2);
            gl.bindTexture(gl.TEXTURE_2D, light.u_litLight);
            gl.activeTexture(gl.TEXTURE3);
            gl.bindTexture(gl.TEXTURE_2D, light.u_litSunMask);
            gl.uniform1i(program.uniformLocations.u_litLight, 2);
            gl.uniform1i(program.uniformLocations.u_litSunMask, 3);
            gl.uniform2fv(program.uniformLocations.u_litViewport, light.u_litViewport);
            gl.uniform3fv(program.uniformLocations.u_litAmbient, light.u_litAmbient);
            gl.uniform3fv(program.uniformLocations.u_litSun, light.u_litSun);
            gl.uniform1f(program.uniformLocations.u_litSunShadow, light.u_litSunShadow);
            gl.uniform1f(program.uniformLocations.u_receive,
                typeof source.receive === 'number' ? source.receive : 1);
            // 法线贴图：光的方向图放 4 号，法线图放 5 号（哪张图块集有就在换图集时绑）
            gl.activeTexture(gl.TEXTURE4);
            gl.bindTexture(gl.TEXTURE_2D, light.u_litDir);
            gl.uniform1i(program.uniformLocations.u_litDir, 4);
            gl.uniform1i(program.uniformLocations.u_normalMap, 5);
            gl.uniform3fv(program.uniformLocations.u_litSunDir, light.u_litSunDir);
            gl.uniform1f(program.uniformLocations.u_litSpecular, light.u_litSpecular || 0);
            gl.uniform1f(program.uniformLocations.u_normalOn, 0);
            gl.uniform1f(program.uniformLocations.u_upright, renderer.lighting.view === 'oblique' ? 1 : 0);
        }
        const normals = lit && program === this._programs.lit;
        // 材质上的「法线贴图强度」和「翻转 Y」听地图角色本体的
        const material = normals ? drawable._lighting || null : null;

        const stats = this.stats;
        stats.layers++;
        let animated = false;
        let pending = false;
        // 要画的块，按行、列的次序；grid 按位置放，查邻居用
        const gridW = cx1 - cx0 + 1;
        const grid = new Array(gridW * (cy1 - cy0 + 1)).fill(null);
        const items = [];
        for (let cy = cy0; cy <= cy1; cy++) {
            for (let cx = cx0; cx <= cx1; cx++) {
                const chunk = source.getChunk(cx, cy);
                if (!chunk || chunk.n === 0) continue;
                let entry = this._chunks.get(chunk);
                if (!entry || entry.version !== chunk.version || entry.iso !== iso || entry.ordered !== ordered) {
                    /*
                     * 没建过的块按时间额度建：相机一下扫进一大片新区域（缩小看全图）时，一帧里
                     * 建几百块会卡一下，摊到后面几帧。已经在画的块改了内容不等，当帧重建，
                     * 否则积木改的格子会晚一帧出现。
                     */
                    if (!entry && !sliced && this._builtThisFrame >= TilemapRenderer.BUILD_MIN_PER_FRAME &&
                        (typeof performance === 'undefined' ? Date.now() : performance.now()) > this._buildDeadline) {
                        pending = true;
                        stats.deferred++;
                        continue;
                    }
                    entry = this._buildChunk(chunk, entry, source, ordered);
                    this._builtThisFrame++;
                }
                entry.frame = this._frameId;
                if (entry.count === 0) continue;
                if (entry.animated) animated = true;
                const item = {entry, cx, cy, base: iso ? (cx + cy) * CHUNK_SIZE : cy * CHUNK_SIZE};
                items.push(item);
                grid[((cy - cy0) * gridW) + (cx - cx0)] = item;
            }
        }

        let boundSlot = -1;
        // 换图集：图集纹理、瓦片表，和跟着图集走的几个 uniform。图集还没好时返回 false，这一段不画
        const bindSlot = slot => {
            const atlas = source.atlases[slot];
            if (!atlas) return false;
            if (atlas.needsUpload) {
                // 上传在 0 号单元上做（别把整数的瓦片表留在光照图、法线图的单元里），传完重新绑
                gl.activeTexture(gl.TEXTURE0);
                boundSlot = -1;
            }
            if (!atlas.ensureGL()) return false;
            if (slot === boundSlot) return true;
            boundSlot = slot;
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, atlas.tableTexture);
            // 图集一个像素在地图上是多大：这套图块的一格正好铺满地图的一格
            if (iso || staggered) {
                // 等距、六边形：图按宽对上格子，不拉伸；比格子高的（立起来的东西）底边对齐
                const unit = tileWidth / (atlas.tileWidth * atlas.resolution);
                gl.uniform2f(program.uniformLocations.u_unit, unit, unit);
                gl.uniform2f(program.uniformLocations.u_anchor,
                    iso ? -tileWidth / 2 : 0, tileHeight - (atlas.tileHeight * atlas.resolution * unit));
            } else {
                gl.uniform2f(program.uniformLocations.u_unit,
                    tileWidth / (atlas.tileWidth * atlas.resolution),
                    tileHeight / (atlas.tileHeight * atlas.resolution));
            }
            gl.uniform2f(program.uniformLocations.u_atlasSize, atlas.atlasWidth, atlas.atlasHeight);
            gl.uniform2f(program.uniformLocations.u_sheetSize, atlas.imageWidth, atlas.imageHeight);
            if (normals) {
                const map = renderer.lighting.normalMapOf(atlas.skinId);
                gl.uniform1f(program.uniformLocations.u_normalOn,
                    map ? (material && typeof material.normal === 'number' ? material.normal : 1) : 0);
                gl.uniform1f(program.uniformLocations.u_normalFlip, material && material.flipY ? -1 : 1);
                if (map) {
                    gl.activeTexture(gl.TEXTURE5);
                    gl.bindTexture(gl.TEXTURE_2D, map);
                }
            }
            return true;
        };

        // 攒着的一段：同一块、同一套图、在缓冲里接着的几段并成一次画
        let held = null;
        let heldSlot = -1;
        let heldFirst = 0;
        let heldCount = 0;
        let chunkUniform = null;
        const flush = () => {
            const item = held;
            held = null;
            if (!item || heldCount <= 0 || !bindSlot(heldSlot)) return;
            if (chunkUniform !== item) {
                chunkUniform = item;
                gl.uniform2f(program.uniformLocations.u_chunk, item.cx * CHUNK_SIZE, item.cy * CHUNK_SIZE);
            }
            // ensureGL 可能刚绑过别的缓冲；块和块之间也要换
            gl.bindBuffer(gl.ARRAY_BUFFER, item.entry.buffer);
            const offset = heldFirst * INSTANCE_BYTES;
            gl.vertexAttribIPointer(1, 4, gl.UNSIGNED_BYTE, INSTANCE_BYTES, offset);
            gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, INSTANCE_BYTES, offset + 4);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, heldCount);
            stats.draws++;
            stats.tiles += heldCount;
        };
        const queue = (item, slot, first, count) => {
            if (count <= 0) return;
            if (held === item && heldSlot === slot && heldFirst + heldCount === first) {
                heldCount += count;
                return;
            }
            flush();
            held = item;
            heldSlot = slot;
            heldFirst = first;
            heldCount = count;
        };
        const bands = iso ? (CHUNK_SIZE * 2) - 1 : CHUNK_SIZE;

        if (ordered) {
            this._drawOrdered(items, grid, gridW, cx0, cy0, bands, rowFrom, rowTo, queue, {
                iso, staggered, reach, tileWidth, tileHeight, pitch
            });
        } else {
            for (const item of items) {
                const ranges = item.entry.ranges;
                for (let k = 0; k < ranges.length; k++) {
                    const range = ranges[k];
                    let first = range.start;
                    let count = range.count;
                    if (sliced) {
                        // 这一块里落在 (rowFrom, rowTo] 的那几行（等距：那几条「列 + 行」的横线）
                        const a = Math.max(0, rowFrom + 1 - item.base);
                        const last = Math.min(bands - 1, rowTo - item.base);
                        if (a > last) continue;
                        first += range.rows[a];
                        count = range.rows[last + 1] - range.rows[a];
                    }
                    queue(item, range.slot, first, count);
                }
            }
        }
        flush();
        gl.bindVertexArray(null);
        gl.activeTexture(gl.TEXTURE0);
        // 有块没来得及建、或者画面里有动画瓦片：下一帧还得画
        if (mode === 0 && (pending || animated)) renderer._tilesPending = true;
    }
}

/**
 * 一块里的 1024 格按「列 + 行」从小到大排的次序（同一条横线上按列）。
 * @returns {Uint16Array} 排第 n 的是块里的第几格。
 */
TilemapRenderer.diagonalOrder = () => {
    if (!TilemapRenderer._diagonal) {
        const order = new Uint16Array(CHUNK_CELLS);
        let n = 0;
        for (let d = 0; d <= (CHUNK_SIZE - 1) * 2; d++) {
            for (let x = Math.max(0, d - (CHUNK_SIZE - 1)); x <= Math.min(CHUNK_SIZE - 1, d); x++) {
                order[n++] = ((d - x) << 5) | x;
            }
        }
        TilemapRenderer._diagonal = order;
    }
    return TilemapRenderer._diagonal;
};

/** 一帧里建新块的时间额度，毫秒。 */
TilemapRenderer.BUILD_BUDGET_MS = 3;
/** 不管超没超时，一帧至少建这么多块（平常的视野一帧建完）。 */
TilemapRenderer.BUILD_MIN_PER_FRAME = 24;
/** 多少帧没画过的块释放缓冲，以及多久查一次。 */
TilemapRenderer.KEEP_FRAMES = 600;
TilemapRenderer.SWEEP_FRAMES = 120;
TilemapRenderer.TileAtlas = TileAtlas;
TilemapRenderer.TilemapSkin = TilemapSkin;

module.exports = TilemapRenderer;
