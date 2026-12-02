/**
 * 图集里每块瓦片四周外扩的像素数：把边缘像素往外复制一圈。
 *
 * 舞台常被放大到任意倍数，相机也常停在半个像素上；不外扩的话，瓦片边上那一排片元会采到
 * 图集里隔壁那块的颜色，每一格边上都漏一条线。作者给的图不用自己留边。
 * @const {number}
 */
const PAD = 1;

/** 瓦片表纹理一行放多少块（每块三个纹素，所以纹理宽是它的三倍）。 */
const TABLE_TILES_PER_ROW = 128;

/** 瓦片表的表项号是 16 位的：图块集本身的块加上虚拟帧不能超过它。 */
const MAX_ENTRIES = 65535;

/** 瓦片表第三个纹素 .z 的位：1 立着的、2 立着的墙（standing），4 错开播放。 */
const PHASE_BIT = 4;

/**
 * 错开播放时这一格的起始相位，0–1。和 scratch-vm 的 engine/tilemap/frames.js 的 cellPhase、
 * shaders.js 里的 cellPhase 逐位相同，改一处要改三处。
 * @param {number} c 地图上的列。
 * @param {number} r 地图上的行。
 * @returns {number} [0, 1)。
 */
const cellPhase = (c, r) => {
    let h = (Math.imul(c | 0, 0x9E3779B1) ^ Math.imul(r | 0, 0x85EBCA77)) >>> 0;
    h = (h ^ (h >>> 15)) >>> 0;
    h = Math.imul(h, 0x2C1B3C6D) >>> 0;
    h = (h ^ (h >>> 12)) >>> 0;
    return (h >>> 8) / 16777216;
};

/**
 * 碰撞形状，下标是编号（和 scratch-vm 的 engine/tilemap/shapes.js 是约定）。
 * [种类, a, b, c, d]：种类 0 方块 [x0, y0, x1, y1]；1 地面斜面（左高 a、右高 b，实心在线下面）；
 * 2 顶面斜面（左深 a、右深 b，实心在线上面）。编号 0 是整格。
 */
const SHAPES = [
    [0, 0, 0, 1, 1],
    [0, 0, 0, 1, 1],
    [0, 0, 0.5, 1, 1],
    [0, 0, 0, 1, 0.5],
    [0, 0, 0, 0.5, 1],
    [0, 0.5, 0, 1, 1],
    [1, 0, 1],
    [1, 1, 0],
    [1, 0, 0.5],
    [1, 0.5, 1],
    [1, 1, 0.5],
    [1, 0.5, 0],
    [2, 0, 1],
    [2, 1, 0],
    // 14：作者自己画的凸多边形，顶点在 polys 里
    [3]
];

const __canvasFor = (width, height) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
};

/**
 * 一套图块集在渲染器里的样子：切好格的像素、外扩过的图集纹理、给着色器查的瓦片表。
 *
 * 瓦片号从 1 起，0 是空。第 i 块是原图上按行数的第 i 个格子。CPU 这边留着原图的像素
 * （「碰到颜色」、拾取要逐点取色），显卡那边是另外拼的一张带外扩的图集。
 */
class TileAtlas {
    /**
     * @param {RenderWebGL} renderer 所属的渲染器。
     */
    constructor (renderer) {
        this._renderer = renderer;
        /** 每次 set 加一；实例缓冲里记着建它时的版本，对不上就重建。 */
        this.version = 0;
        this.columns = 0;
        this.rows = 0;
        this.count = 0;
        /** 原图一个单位几个像素（位图造型是 2）。 */
        this.resolution = 1;
        /** 一格的大小，单位（舞台单位）。 */
        this.tileWidth = 16;
        this.tileHeight = 16;
        this.smooth = false;
        /** 原图像素，非预乘 RGBA。 */
        this.pixels = null;
        this.imageWidth = 0;
        this.imageHeight = 0;
        /** 每块在原图里的矩形 [x, y, w, h]，像素。下标乘 4。 */
        this.rects = new Uint16Array(4);
        /** 每块的标志位（实心、平台……），由 VM 给。 */
        this.flags = new Uint32Array(1);
        /** 每块的碰撞形状编号，0 是整格。 */
        this.shapes = new Uint8Array(1);
        /** 自己画的碰撞多边形：瓦片号 → [x, y, …]（格内 0–1，顺时针）。 */
        this.polys = new Map();
        /** 每块的动画帧数（1 = 不动）和每帧毫秒。 */
        this.frames = new Uint16Array(1);
        this.durations = new Uint16Array(1);
        /** 动画的帧距：下一帧是往后数第几块（平常是 1；自动图块的动画是隔一整套模板）。 */
        this.steps = new Uint8Array(1);
        /** 立着的瓦片：0 不是；1 立着的东西（树、柱子），按脚下的光算；3 立着的墙，按墙根前面的光算。 */
        this.standing = new Uint8Array(1);
        /**
         * 按二维排列的动画（大瓦片的动画）：第 0 帧的虚拟表项号，0 是没有（按帧距线性往后数）。
         * 虚拟表项排在图块集的块后面（count + 1 起），每帧一项，大小和脚底都是首块的；
         * 帧那几块自己的表项不动，它们作为普通瓦片照常能用。
         */
        this.frameBase = new Uint16Array(1);
        /** 每格错开起始帧的动画。 */
        this.phased = new Uint8Array(1);
        /** 表项一共几项：图块集的块加上虚拟帧。 */
        this.entries = 0;
        /** 每个表项的脚底偏移（原点），原图像素。取色按它对到脚底那一格上。 */
        this.originX = new Int16Array(1);
        this.originY = new Int16Array(1);
        /** 图块集那张造型的皮肤 id：有法线贴图的话按它去光照管线里取。VM 给。 */
        this.skinId = -1;
        /** 每块是不是一个不透明像素都没有。 */
        this.blank = new Uint8Array(1);
        this.hasAnimation = false;
        /** 大瓦片最多伸出格子多少单位，剔除时往外多取这么多。 */
        this.overhang = 0;

        this.atlasWidth = 0;
        this.atlasHeight = 0;
        this._atlasPixels = null;
        this._table = null;
        this._tableHeight = 0;
        this._texture = null;
        this._tableTexture = null;
        this._glDirty = false;
    }

    /**
     * 换图或换切法。
     * @param {object} source 图块集。
     * @param {ImageData|HTMLCanvasElement|HTMLImageElement|ImageBitmap} source.image 原图。
     * @param {number} [source.resolution=1] 原图一个单位几个像素。
     * @param {number} source.tileWidth 一格宽，单位。
     * @param {number} source.tileHeight 一格高，单位。
     * @param {number} [source.margin=0] 图的四周留的边，单位。
     * @param {number} [source.spacing=0] 格子之间的间距，单位。
     * @param {boolean} [source.smooth=false] 线性过滤（高清图块用）；默认最近邻。
     * @param {object} [source.tiles] 稀疏的逐块信息 {[瓦片号]: {flags, frames, duration, step, grid, phase, span, origin}}。
     *     grid 为真的动画按二维排列，帧由 source.frameTiles 给；phase 是 'random' 时每格错开。
     * @param {function(number, number, number, number): Array<number>} [source.frameTiles] 按二维排列的动画的每一帧
     *     （首块号, 列数, 行数, 块数）→ 每帧左上角那一格的瓦片号。规则在 scratch-vm 的 engine/tilemap/frames.js。
     */
    set (source) {
        const image = source.image;
        let data;
        if (typeof ImageData !== 'undefined' && image instanceof ImageData) {
            data = image;
        } else {
            const width = image.naturalWidth || image.width;
            const height = image.naturalHeight || image.height;
            const canvas = __canvasFor(width, height);
            const context = canvas.getContext('2d', {willReadFrequently: true});
            context.drawImage(image, 0, 0);
            data = context.getImageData(0, 0, width, height);
        }
        const res = Math.max(1, Math.round(source.resolution || 1));
        const tw = Math.max(1, Math.round(source.tileWidth * res));
        const th = Math.max(1, Math.round(source.tileHeight * res));
        const margin = Math.max(0, Math.round((source.margin || 0) * res));
        const spacing = Math.max(0, Math.round((source.spacing || 0) * res));

        this.resolution = res;
        this.tileWidth = source.tileWidth;
        this.tileHeight = source.tileHeight;
        this.smooth = Boolean(source.smooth);
        this.pixels = data.data;
        this.imageWidth = data.width;
        this.imageHeight = data.height;
        this.columns = Math.max(0, Math.floor((data.width - (2 * margin) + spacing) / (tw + spacing)));
        this.rows = Math.max(0, Math.floor((data.height - (2 * margin) + spacing) / (th + spacing)));
        // 瓦片号在格子里占 16 位
        const count = this.count = Math.min(65535, this.columns * this.rows);

        const rects = this.rects = new Uint16Array((count + 1) * 4);
        this.flags = new Uint32Array(count + 1);
        this.shapes = new Uint8Array(count + 1);
        this.frames = new Uint16Array(count + 1).fill(1);
        this.durations = new Uint16Array(count + 1);
        this.steps = new Uint8Array(count + 1).fill(1);
        this.standing = new Uint8Array(count + 1);
        this.blank = new Uint8Array(count + 1);
        this.frameBase = new Uint16Array(count + 1);
        this.phased = new Uint8Array(count + 1);
        const originX = new Int16Array(count + 1);
        const originY = new Int16Array(count + 1);
        for (let i = 1; i <= count; i++) {
            const c = (i - 1) % this.columns;
            const r = Math.floor((i - 1) / this.columns);
            rects[i * 4] = margin + (c * (tw + spacing));
            rects[(i * 4) + 1] = margin + (r * (th + spacing));
            rects[(i * 4) + 2] = tw;
            rects[(i * 4) + 3] = th;
        }

        // 逐块信息：标志、动画、跨几格的大瓦片
        this.polys = new Map();
        this.hasAnimation = false;
        this.overhang = 0;
        const tiles = source.tiles || {};
        const spans = [];
        for (const key of Object.keys(tiles)) {
            const i = Number(key);
            const info = tiles[key];
            if (!(i >= 1 && i <= count) || !info) continue;
            if (info.flags) this.flags[i] = info.flags >>> 0;
            if (info.shape > 0 && info.shape < SHAPES.length) this.shapes[i] = info.shape;
            if (Array.isArray(info.poly) && info.poly.length >= 6) this.polys.set(i, info.poly);
            this.standing[i] = Number(info.standing) & 3;
            if (info.frames > 1) {
                // 帧是隔 step 块的几块（平常连着），不许跨出图块集
                const step = Math.max(1, Math.min(255, Math.round(info.step || 1)));
                this.steps[i] = step;
                this.frames[i] = Math.max(1, Math.min(info.frames, 255, Math.floor((count - i) / step) + 1));
                this.durations[i] = Math.max(1, Math.min(65535, Math.round(info.duration || 100)));
                this.hasAnimation = true;
            }
            if (info.span && (info.span[0] > 1 || info.span[1] > 1)) {
                const c = (i - 1) % this.columns;
                const r = Math.floor((i - 1) / this.columns);
                const sw = Math.max(1, Math.min(info.span[0], this.columns - c));
                const sh = Math.max(1, Math.min(info.span[1], this.rows - r));
                rects[(i * 4) + 2] = (sw * tw) + ((sw - 1) * spacing);
                rects[(i * 4) + 3] = (sh * th) + ((sh - 1) * spacing);
                spans.push(i);
            }
            if (info.origin) {
                originX[i] = Math.round(info.origin[0] * res);
                originY[i] = Math.round(info.origin[1] * res);
            }
            if (rects[(i * 4) + 2] !== tw || rects[(i * 4) + 3] !== th || info.origin) {
                const reachX = Math.max(-originX[i], originX[i] + rects[(i * 4) + 2] - tw, 0);
                const reachY = Math.max(-originY[i], originY[i] + rects[(i * 4) + 3] - th, 0);
                this.overhang = Math.max(this.overhang, reachX / res, reachY / res);
            }
        }

        // 按二维排列的动画：每一帧切成首块那么大，放进虚拟表项
        const virtual = [];
        if (typeof source.frameTiles === 'function') {
            for (const key of Object.keys(tiles)) {
                const i = Number(key);
                const info = tiles[key];
                if (!(i >= 1 && i <= count) || !info || !info.grid || !(info.frames > 1)) continue;
                const list = source.frameTiles(i, this.columns, this.rows, count);
                if (!Array.isArray(list) || list.length < 2) continue;
                if (count + virtual.length + list.length > MAX_ENTRIES) continue;
                this.frameBase[i] = count + virtual.length + 1;
                this.frames[i] = Math.min(255, list.length);
                this.steps[i] = 1;
                this.durations[i] = Math.max(1, Math.min(65535, Math.round(info.duration || 100)));
                this.hasAnimation = true;
                for (let k = 0; k < this.frames[i]; k++) virtual.push([i, list[k]]);
            }
        }
        for (const key of Object.keys(tiles)) {
            const i = Number(key);
            const info = tiles[key];
            if (i >= 1 && i <= count && info && info.phase === 'random' && this.frames[i] > 1) this.phased[i] = 1;
        }
        const total = this.entries = count + virtual.length;
        if (virtual.length) {
            const grown = new Uint16Array((total + 1) * 4);
            grown.set(rects);
            this.rects = grown;
            const ox = new Int16Array(total + 1);
            const oy = new Int16Array(total + 1);
            ox.set(originX);
            oy.set(originY);
            const standing = new Uint8Array(total + 1);
            standing.set(this.standing);
            for (let v = 0; v < virtual.length; v++) {
                const [head, at] = virtual[v];
                const e = count + v + 1;
                grown[e * 4] = rects[at * 4];
                grown[(e * 4) + 1] = rects[(at * 4) + 1];
                grown[(e * 4) + 2] = rects[(head * 4) + 2];
                grown[(e * 4) + 3] = rects[(head * 4) + 3];
                ox[e] = originX[head];
                oy[e] = originY[head];
                standing[e] = this.standing[head];
                spans.push(e);
            }
            this.standing = standing;
            this.originX = ox;
            this.originY = oy;
        } else {
            this.originX = originX;
            this.originY = originY;
        }
        this.blank = new Uint8Array(total + 1);

        this._buildAtlas(tw, th, spans, this.originX, this.originY);
        this.version++;
        this._glDirty = true;
    }

    /**
     * 拼带外扩的图集和瓦片表。
     * @param {number} tw 一格宽，像素。
     * @param {number} th 一格高，像素。
     * @param {Array<number>} spans 跨格的大瓦片的瓦片号。
     * @param {Int16Array} originX 每块的绘制原点偏移 x，像素。
     * @param {Int16Array} originY 每块的绘制原点偏移 y，像素。
     * @private
     */
    _buildAtlas (tw, th, spans, originX, originY) {
        const count = this.count;
        const total = Math.max(count, this.entries);
        const rects = this.rects;
        const cellW = tw + (PAD * 2);
        const cellH = th + (PAD * 2);
        const limit = this._renderer.maxTextureSize || 4096;
        // 图集的列数不一定等于原图的：原图太宽就折行
        const columns = Math.max(1, Math.min(this.columns || 1, Math.floor(limit / cellW)));
        const gridRows = Math.ceil(count / columns);
        const where = new Uint16Array((total + 1) * 2);
        let width = Math.max(1, columns * cellW);
        let height = Math.max(1, gridRows * cellH);
        for (let i = 1; i <= count; i++) {
            where[i * 2] = (((i - 1) % columns) * cellW) + PAD;
            where[(i * 2) + 1] = (Math.floor((i - 1) / columns) * cellH) + PAD;
        }
        // 大瓦片整块另放在格子区下面：留在格子区里的话，它跨过的那几条外扩边会被画出来
        let shelfX = 0;
        let shelfY = height;
        let shelfH = 0;
        for (const i of spans) {
            const w = rects[(i * 4) + 2] + (PAD * 2);
            const h = rects[(i * 4) + 3] + (PAD * 2);
            if (shelfX + w > Math.max(width, w)) {
                shelfX = 0;
                shelfY += shelfH;
                shelfH = 0;
            }
            where[i * 2] = shelfX + PAD;
            where[(i * 2) + 1] = shelfY + PAD;
            shelfX += w;
            shelfH = Math.max(shelfH, h);
            width = Math.max(width, shelfX);
        }
        height = shelfY + shelfH;
        this.atlasWidth = width;
        this.atlasHeight = height;

        const src = this.pixels;
        const srcW = this.imageWidth;
        const srcH = this.imageHeight;
        const out = this._atlasPixels = new Uint8Array(width * height * 4);
        for (let i = 1; i <= total; i++) {
            const sx = rects[i * 4];
            const sy = rects[(i * 4) + 1];
            const sw = rects[(i * 4) + 2];
            const sh = rects[(i * 4) + 3];
            const dx = where[i * 2];
            const dy = where[(i * 2) + 1];
            let opaque = false;
            for (let y = -PAD; y < sh + PAD; y++) {
                const fromY = Math.min(srcH - 1, sy + Math.max(0, Math.min(sh - 1, y)));
                for (let x = -PAD; x < sw + PAD; x++) {
                    const fromX = Math.min(srcW - 1, sx + Math.max(0, Math.min(sw - 1, x)));
                    const s = ((fromY * srcW) + fromX) * 4;
                    const d = (((dy + y) * width) + dx + x) * 4;
                    const a = src[s + 3];
                    if (a === 0) continue;
                    opaque = true;
                    // 预乘：和别的皮肤一个混合方式（ONE, ONE_MINUS_SRC_ALPHA）
                    out[d] = (src[s] * a) / 255;
                    out[d + 1] = (src[s + 1] * a) / 255;
                    out[d + 2] = (src[s + 2] * a) / 255;
                    out[d + 3] = a;
                }
            }
            this.blank[i] = opaque ? 0 : 1;
        }

        /*
         * 瓦片表：一块三个纹素 —— [图集 x, y, w, h]、[原点 x, y（加 32768）, 帧数 + 帧距 × 256, 每帧毫秒]、
         * [原图 x, y, 立着的（1）, 0]（法线贴图是照着原图那张造型画的，要按原图上的位置取）。
         */
        const tableH = this._tableHeight = Math.max(1, Math.ceil((total + 1) / TABLE_TILES_PER_ROW));
        const table = this._table = new Uint16Array(TABLE_TILES_PER_ROW * 3 * tableH * 4);
        for (let i = 1; i <= total; i++) {
            const t = i * 12;
            table[t] = where[i * 2];
            table[t + 1] = where[(i * 2) + 1];
            table[t + 2] = rects[(i * 4) + 2];
            table[t + 3] = rects[(i * 4) + 3];
            table[t + 4] = originX[i] + 32768;
            table[t + 5] = originY[i] + 32768;
            // 虚拟表项只是一帧的图：不再往下轮
            table[t + 6] = i <= count ? this.frames[i] + (this.steps[i] << 8) : 1;
            table[t + 7] = i <= count ? this.durations[i] : 0;
            table[t + 8] = rects[i * 4];
            table[t + 9] = rects[(i * 4) + 1];
            table[t + 10] = this.standing[i] | (i <= count && this.phased[i] ? PHASE_BIT : 0);
            table[t + 11] = i <= count ? this.frameBase[i] : 0;
        }
    }

    /**
     * 只改标志位和碰撞形状（往图块上刷「实心」不用重拼图集）。
     * @param {number} index 瓦片号。
     * @param {number} flags 标志位。
     * @param {number} [shape] 形状编号；不给就不动。
     * @param {?Array<number>} [poly] 自己画的多边形的顶点；给了形状编号就一起换。
     */
    setFlags (index, flags, shape, poly) {
        if (!(index >= 1 && index <= this.count)) return;
        this.flags[index] = flags >>> 0;
        if (typeof shape === 'number') {
            this.shapes[index] = shape > 0 && shape < SHAPES.length ? shape : 0;
            if (Array.isArray(poly) && poly.length >= 6) this.polys.set(index, poly);
            else this.polys.delete(index);
        }
    }

    /**
     * 改一块瓦片是不是立着的。只动瓦片表，图集不重拼。
     * @param {number} index 瓦片号。
     * @param {number} standing 0 不是、1 立着的东西、3 立着的墙。
     */
    setStanding (index, standing) {
        if (!(index >= 1 && index <= this.count) || !this._table) return;
        const value = Number(standing) & 3;
        if (this.standing[index] === value) return;
        this.standing[index] = value;
        this._table[(index * 12) + 10] = value | (this.phased[index] ? PHASE_BIT : 0);
        this._glDirty = true;
    }

    /**
     * 一块瓦片的碰撞形状里有没有这一点。
     * @param {number} index 瓦片号。
     * @param {number} fx 格子内 x，0–1（已经按格子的翻转换回原图方向）。
     * @param {number} fy 格子内 y，0–1，向下。
     * @returns {boolean} 在不在实心的那部分里。
     */
    solidAt (index, fx, fy) {
        const code = this.shapes[index];
        if (code === 0) return true;
        const s = SHAPES[code];
        if (s[0] === 3) {
            const p = this.polys.get(index);
            if (!p) return true;
            for (let i = 0; i < p.length; i += 2) {
                const j = (i + 2) % p.length;
                // 顺时针绕（y 向下）：里面的点在每条边的右手边
                if (((p[j] - p[i]) * (fy - p[i + 1])) - ((p[j + 1] - p[i + 1]) * (fx - p[i])) < 0) return false;
            }
            return true;
        }
        if (s[0] === 0) return fx >= s[1] && fx <= s[3] && fy >= s[2] && fy <= s[4];
        const h = s[1] + ((s[2] - s[1]) * fx);
        return s[0] === 1 ? fy >= 1 - h : fy <= h;
    }

    /**
     * 显卡上的两张纹理，没有或者过期了就建。
     * @returns {boolean} 能不能画。
     */
    ensureGL () {
        if (!this._atlasPixels) return false;
        const gl = this._renderer.gl;
        if (this._texture && !this._glDirty) return true;
        if (!this._texture) this._texture = gl.createTexture();
        if (!this._tableTexture) this._tableTexture = gl.createTexture();
        const filter = this.smooth ? gl.LINEAR : gl.NEAREST;
        gl.bindTexture(gl.TEXTURE_2D, this._texture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.atlasWidth, this.atlasHeight, 0,
            gl.RGBA, gl.UNSIGNED_BYTE, this._atlasPixels);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        // 渲染器按纹理记着上次设的过滤方式（_setTextureMinMag），这张不归它管
        gl.bindTexture(gl.TEXTURE_2D, this._tableTexture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16UI, TABLE_TILES_PER_ROW * 3, this._tableHeight, 0,
            gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, this._table);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        this._glDirty = false;
        return true;
    }

    /** @returns {boolean} 下一次 ensureGL 要不要往显卡上传（会占用当前的纹理单元）。 */
    get needsUpload () {
        return Boolean(this._atlasPixels) && (!this._texture || this._glDirty);
    }

    get texture () {
        return this._texture;
    }

    get tableTexture () {
        return this._tableTexture;
    }

    /** @returns {number} 图集和瓦片表在显存里占多少字节。 */
    get gpuBytes () {
        return this._texture ? (this.atlasWidth * this.atlasHeight * 4) +
            (TABLE_TILES_PER_ROW * 3 * this._tableHeight * 8) : 0;
    }

    /**
     * 这一帧画的是这块动画的第几帧。和着色器（shaders.js）算的是同一个数。
     * @param {number} index 瓦片号。
     * @param {number} time 毫秒。
     * @param {number} [c] 这一格在地图上的列（错开播放的动画要）。
     * @param {number} [r] 这一格在地图上的行。
     * @returns {number} 实际要画的表项号：普通瓦片号，或者虚拟帧的表项号（大于 count）。
     */
    frameAt (index, time, c, r) {
        const frames = index >= 1 && index <= this.count ? this.frames[index] : 1;
        if (!(frames > 1)) return index;
        // 着色器拿到的时钟是对 2^24 取过余的（float 精度）：这里也一样，两边才轮到同一帧
        time %= 16777216;
        let k = Math.floor(time / this.durations[index]);
        if (this.phased[index]) k = Math.floor((time / this.durations[index]) + (cellPhase(c, r) * frames));
        k = ((k % frames) + frames) % frames;
        const base = this.frameBase[index];
        return base > 0 ? base + k : index + (k * this.steps[index]);
    }

    /**
     * 取一块瓦片上一点的颜色（预乘），格子内坐标 0–1。
     * @param {number} index 瓦片号。
     * @param {number} fx 格子内 x，0–1。
     * @param {number} fy 格子内 y，0–1。
     * @param {Uint8ClampedArray} dst 写到这里。
     * @returns {Uint8ClampedArray} dst。
     */
    sample (index, fx, fy, dst) {
        if (!(index >= 1 && index <= Math.max(this.count, this.entries))) {
            dst[0] = dst[1] = dst[2] = dst[3] = 0;
            return dst;
        }
        const tw = Math.round(this.tileWidth * this.resolution);
        const th = Math.round(this.tileHeight * this.resolution);
        // 大瓦片画到地图上占的是脚底那一格：按原点对到图上的那一格，不是矩形左上角
        const x = Math.max(0, Math.min(this.imageWidth - 1,
            this.rects[index * 4] - this.originX[index] + Math.min(tw - 1, Math.floor(fx * tw))));
        const y = Math.max(0, Math.min(this.imageHeight - 1,
            this.rects[(index * 4) + 1] - this.originY[index] + Math.min(th - 1, Math.floor(fy * th))));
        const s = ((y * this.imageWidth) + x) * 4;
        const a = this.pixels[s + 3];
        dst[0] = (this.pixels[s] * a) / 255;
        dst[1] = (this.pixels[s + 1] * a) / 255;
        dst[2] = (this.pixels[s + 2] * a) / 255;
        dst[3] = a;
        return dst;
    }

    /**
     * 一块瓦片上一点是不是有东西（alpha > 0）。
     * @param {number} index 瓦片号。
     * @param {number} fx 格子内 x，0–1。
     * @param {number} fy 格子内 y，0–1。
     * @returns {boolean} 有没有。
     */
    opaqueAt (index, fx, fy) {
        if (!(index >= 1 && index <= Math.max(this.count, this.entries))) return false;
        if (this.blank[index]) return false;
        const tw = Math.round(this.tileWidth * this.resolution);
        const th = Math.round(this.tileHeight * this.resolution);
        // 大瓦片画到地图上占的是脚底那一格：按原点对到图上的那一格，不是矩形左上角
        const x = Math.max(0, Math.min(this.imageWidth - 1,
            this.rects[index * 4] - this.originX[index] + Math.min(tw - 1, Math.floor(fx * tw))));
        const y = Math.max(0, Math.min(this.imageHeight - 1,
            this.rects[(index * 4) + 1] - this.originY[index] + Math.min(th - 1, Math.floor(fy * th))));
        return this.pixels[(((y * this.imageWidth) + x) * 4) + 3] > 0;
    }

    /** 上下文丢了：纹理没了，像素还在，用到时重传。 */
    forgetContext () {
        this._texture = null;
        this._tableTexture = null;
        this._glDirty = true;
    }

    dispose () {
        const gl = this._renderer.gl;
        if (this._texture) gl.deleteTexture(this._texture);
        if (this._tableTexture) gl.deleteTexture(this._tableTexture);
        this._texture = null;
        this._tableTexture = null;
        this._atlasPixels = null;
        this._table = null;
        this.pixels = null;
        this.count = 0;
    }
}

TileAtlas.PAD = PAD;
TileAtlas.SHAPES = SHAPES;
TileAtlas.TABLE_TILES_PER_ROW = TABLE_TILES_PER_ROW;

module.exports = TileAtlas;
