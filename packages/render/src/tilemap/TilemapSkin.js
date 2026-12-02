const Skin = require('../Skin');

/** 格子里的位：低 16 位瓦片号、6 位图块集槽、3 位翻转、7 位自定义标记。 */
const INDEX_MASK = 0xFFFF;
const SLOT_SHIFT = 16;
const SLOT_MASK = 0x3F;
const FLIP_H = 1 << 22;
const FLIP_V = 1 << 23;
const TRANSPOSE = 1 << 24;

/** 块的边长（格）。和 VM 那边的约定，必须是 2 的幂。 */
const CHUNK_SHIFT = 5;
const CHUNK_SIZE = 1 << CHUNK_SHIFT;
const CHUNK_MASK = CHUNK_SIZE - 1;

/**
 * 地图的一个瓦片层。
 *
 * 它是一张普通的皮肤：有大小、有旋转中心，所以角色的位置、方向、大小、图层、显示隐藏
 * 都按老办法作用在它身上；不同的是它没有一张整图 —— 画的时候按块画（见 TilemapRenderer），
 * 「碰到」和取色直接按格子算。
 *
 * 格子数据不在这里，在 `source` 上（VM 给的一个对象，见 setSource）。渲染器只读不写。
 */
class TilemapSkin extends Skin {
    /**
     * @param {int} id 皮肤 id。
     * @param {RenderWebGL} renderer 所属的渲染器。
     */
    constructor (id, renderer) {
        super(id);
        this._renderer = renderer;
        /** _drawThese 靠它认出这是地图层。 */
        this.isTilemap = true;
        this.source = null;
        /** 这一层在地图坐标里占的矩形 [左, 上, 宽, 高]，单位；皮肤的大小就是它的宽高。 */
        this.rect = [0, 0, 1, 1];
        this._size = [1, 1];
        const skin = this;
        /*
         * 取色那条路（Drawable.sampleColor4b）不经过皮肤，直接读 `_silhouette.colorAtNearest`，
         * 所以给它一个长得像剪影的东西。碰撞的位图快路径看到方法不是原装的会自己让开
         * （CollisionMask.fillPlan / fillColorPlan）。
         */
        this._silhouette = {
            _width: 1,
            _height: 1,
            _colorData: null,
            update () {},
            colorAtNearest: (vec, dst) => skin.colorAt(vec, dst),
            colorAtLinear: (vec, dst) => skin.colorAt(vec, dst),
            isTouchingNearest: vec => skin.isTouchingNearest(vec),
            isTouchingLinear: vec => skin.isTouchingNearest(vec)
        };
        renderer.tilemap._skinCreated(this);
    }

    dispose () {
        this._renderer.tilemap._skinDisposed(this);
        this.source = null;
        super.dispose();
    }

    get size () {
        return this._size;
    }

    /**
     * 这一层的数据来源。约定（VM 的 TileLayer 视图实现它）：
     *   tileWidth / tileHeight  一格多大，单位
     *   iso                     是不是等距：一格画成宽 tileWidth、高 tileHeight 的菱形，
     *                           (列, 行) 的上顶点在 ((列 - 行) × 半宽, (列 + 行) × 半高)
     *   orientation             'ortho' | 'iso' | 'stagger' | 'hex'；后两种的行是横排的，奇数行右错半格
     *   rowPitch                后两种的行距（交错等距是半个格高，六边形是四分之三个格高）
     *   bounds {c0, r0, c1, r1} 这一层占的格子范围（右下不含）
     *   origin [x, y]           画面坐标里哪一点落在角色的位置上，单位
     *   getChunk(cx, cy)        → {ids: Uint32Array(1024), n, version} 或 undefined
     *   atlases                 按图块集槽排的 TileAtlas（可以有空位）
     *   visible、opacity（0–1）、tint [r, g, b]、parallax [x, y]
     *   collide                 参不参与「碰到」
     *   solidMask               哪些标志位算实心
     *   snap                    位置对不对齐到设备像素（默认对齐）
     *   receive                 受光的比例（开着光照时）
     * @param {?object} source 数据来源。
     */
    setSource (source) {
        this.source = source;
        this.refresh();
    }

    /**
     * 层的范围或原点变了之后叫一声：大小、旋转中心跟着变，角色的包围盒和碰撞缓存也作废。
     * 只改了格子内容不用叫（块自己有版本号），但要让渲染器重画：`renderer.dirty = true`。
     */
    refresh () {
        const s = this.source;
        if (!s) return;
        const tw = s.tileWidth;
        const th = s.tileHeight;
        const b = s.bounds;
        let left = b.c0 * tw;
        let top = b.r0 * th;
        let width = Math.max(1, (b.c1 - b.c0) * tw);
        let height = Math.max(1, (b.r1 - b.r0) * th);
        if (s.iso) {
            // 这片格子压成菱形之后的外接框
            left = (b.c0 - b.r1) * tw / 2;
            top = (b.c0 + b.r0) * th / 2;
            width = Math.max(1, ((b.c1 - b.r0) * tw / 2) - left);
            height = Math.max(1, ((b.c1 + b.r1) * th / 2) - top);
        } else if (s.orientation === 'stagger' || s.orientation === 'hex') {
            // 行横排、奇数行右错半格：右边多出半格，最后一行整格高
            const pitch = s.rowPitch;
            top = b.r0 * pitch;
            width = Math.max(1, ((b.c1 - b.c0) * tw) + (tw / 2));
            height = Math.max(1, ((b.r1 - b.r0 - 1) * pitch) + th);
        }
        const rect = this.rect;
        const centerX = s.origin[0] - left;
        const centerY = s.origin[1] - top;
        if (rect[0] === left && rect[1] === top && rect[2] === width && rect[3] === height &&
            this._rotationCenter[0] === centerX && this._rotationCenter[1] === centerY) {
            return;
        }
        rect[0] = left;
        rect[1] = top;
        rect[2] = width;
        rect[3] = height;
        this._size = [width, height];
        this._silhouette._width = width;
        this._silhouette._height = height;
        this._rotationCenter[0] = centerX;
        this._rotationCenter[1] = centerY;
        this.emit(Skin.Events.WasAltered);
    }

    /** 内容变了（格子、显示、透明度）：让画面重画，碰撞的备忘录作废。 */
    touch () {
        this._renderer.dirty = true;
        for (const drawable of this._alteredDrawables) {
            drawable._collisionGen++;
        }
    }

    // eslint-disable-next-line no-unused-vars
    getTexture (scale) {
        // 有些地方拿「取得到纹理」当「这张皮肤可用」的判据（_touchingBounds）；真正画的不是它
        return this._renderer.tilemap.placeholderTexture();
    }

    useNearest () {
        return true;
    }

    /**
     * 凸包就是矩形的四个角。默认的做法是把整张皮肤逐像素扫一遍，地图有几千像素见方，扫不起。
     * @returns {Array<Array<number>>} 皮肤像素坐标里的四个角。
     */
    getConvexHullPoints () {
        const w = this._size[0];
        const h = this._size[1];
        return [[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]];
    }

    /**
     * 一个格子里存的数。
     * @param {number} c 列。
     * @param {number} r 行。
     * @returns {number} 格子的值，0 是空。
     */
    cellAt (c, r) {
        const chunk = this.source.getChunk(c >> CHUNK_SHIFT, r >> CHUNK_SHIFT);
        return chunk ? chunk.ids[((r & CHUNK_MASK) << CHUNK_SHIFT) | (c & CHUNK_MASK)] : 0;
    }

    /**
     * 皮肤上一点是不是「碰得到」。
     *
     * 平常问的是碰撞：这一层参与碰撞、那一格的瓦片带实心标志才算。拾取（点选、拖动、
     * 「碰到鼠标指针」）问的是看得见的像素，不看标志。
     * @param {twgl.v3} vec 皮肤坐标，0–1。
     * @returns {boolean} 碰不碰得到。
     */
    isTouchingNearest (vec) {
        const s = this.source;
        if (!s || !s.visible) return false;
        const picking = this._renderer.tilemap.picking;
        if (!picking && !s.collide) return false;
        const x = this.rect[0] + (vec[0] * this.rect[2]);
        const y = this.rect[1] + (vec[1] * this.rect[3]);
        if (s.iso || s.orientation === 'stagger' || s.orientation === 'hex') return this._isoTouching(s, x, y, picking);
        const c = Math.floor(x / s.tileWidth);
        const r = Math.floor(y / s.tileHeight);
        const cell = this.cellAt(c, r);
        if (cell === 0) return false;
        const atlas = s.atlases[(cell >>> SLOT_SHIFT) & SLOT_MASK];
        if (!atlas) return false;
        const index = cell & INDEX_MASK;
        if (!picking && (atlas.flags[index] & s.solidMask) === 0) return false;
        let fx = (x / s.tileWidth) - c;
        let fy = (y / s.tileHeight) - r;
        if (cell & TRANSPOSE) {
            const t = fx;
            fx = fy;
            fy = t;
        }
        if (cell & FLIP_H) fx = 1 - fx;
        if (cell & FLIP_V) fy = 1 - fy;
        // 碰撞看形状（半格、斜坡）；拾取看像素
        if (!picking) return atlas.solidAt(index, fx, fy);
        return atlas.opaqueAt(atlas.frameAt(index, this._renderer.tilemap.time, c, r), fx, fy);
    }

    isTouchingLinear (vec) {
        return this.isTouchingNearest(vec);
    }

    /**
     * 等距：画面上一点落在哪一格的菱形里、在那一格的图上是哪儿。只看地面那块菱形，
     * 高出格子的部分（树、墙的上半截）碰不到也取不到色。
     * @param {object} s 数据来源。
     * @param {number} x 画面 x，单位。
     * @param {number} y 画面 y，单位。
     * @returns {?{cell: number, u: number, v: number, fx: number, fy: number}} 格子的值、格子平面上
     *     这一格里的位置（0–1）、这一格的图上的位置（0–1，可能超出）。
     */
    _isoCell (s, x, y) {
        if (s.orientation === 'stagger' || s.orientation === 'hex') return this._offsetCell(s, x, y);
        const a = x / s.tileWidth;
        const b = y / s.tileHeight;
        const cf = a + b;
        const rf = b - a;
        const c = Math.floor(cf);
        const r = Math.floor(rf);
        const cell = this.cellAt(c, r);
        if (cell === 0) return null;
        const out = this._isoHit || (this._isoHit = {cell: 0, c: 0, r: 0, u: 0, v: 0, fx: 0, fy: 0});
        out.cell = cell;
        out.c = c;
        out.r = r;
        out.u = cf - c;
        out.v = rf - r;
        // 这一格的图：左上角在菱形外接框的左上角
        out.fx = (x - ((c - r - 1) * s.tileWidth / 2)) / s.tileWidth;
        out.fy = (y - ((c + r) * s.tileHeight / 2)) / s.tileHeight;
        return out;
    }

    /**
     * 交错等距、六边形：画面上一点落在哪一格（和 scratch-vm 的 engine/tilemap/grid.js 同一套算法）。
     * 这两种摆法不认碰撞形状，整格算实心。
     * @param {object} s 图层的数据源。
     * @param {number} x 地图 x。
     * @param {number} y 地图 y。
     * @returns {object} 写好的格子 {c, r, fx, fy}。
     */
    _offsetCell (s, x, y) {
        const tw = s.tileWidth;
        const th = s.tileHeight;
        let c;
        let r;
        if (s.orientation === 'stagger') {
            const a = Math.round((x / tw) + (y / th));
            const b = Math.round((y / th) - (x / tw));
            if ((a + b) & 1) {
                const k = (a + b - 1) / 2;
                c = k - b;
                r = 2 * k;
            } else {
                const k = (a + b - 2) / 2;
                c = k - b;
                r = (2 * k) + 1;
            }
        } else {
            const rf = (y - (th / 2)) / (th * 0.75);
            const qf = ((x - (tw / 2)) / tw) - (rf / 2);
            let q = Math.round(qf);
            r = Math.round(rf);
            const t = Math.round(-qf - rf);
            const dq = Math.abs(q - qf);
            const dr = Math.abs(r - rf);
            const dt = Math.abs(t + qf + rf);
            if (dq > dr && dq > dt) q = -r - t;
            else if (dr > dt) r = -q - t;
            c = q + ((r - (r & 1)) / 2);
        }
        const cell = this.cellAt(c, r);
        if (cell === 0) return null;
        const out = this._isoHit || (this._isoHit = {cell: 0, c: 0, r: 0, u: 0, v: 0, fx: 0, fy: 0});
        out.cell = cell;
        out.c = c;
        out.r = r;
        out.fx = (x - ((c * tw) + ((r & 1) ? tw / 2 : 0))) / tw;
        out.fy = (y - (r * s.rowPitch)) / th;
        // 整格都算在形状里
        out.u = 0.5;
        out.v = 0.5;
        return out;
    }

    _isoTouching (s, x, y, picking) {
        const hit = this._isoCell(s, x, y);
        if (!hit) return false;
        const atlas = s.atlases[(hit.cell >>> SLOT_SHIFT) & SLOT_MASK];
        if (!atlas) return false;
        const index = hit.cell & INDEX_MASK;
        if (!picking) {
            if ((atlas.flags[index] & s.solidMask) === 0) return false;
            // 碰撞形状是格子平面上的；交错等距、六边形不认形状
            return s.iso ? atlas.solidAt(index, hit.u, hit.v) : true;
        }
        return atlas.opaqueAt(atlas.frameAt(index, this._renderer.tilemap.time, hit.c, hit.r),
            this._isoU(atlas, hit), this._isoV(s, atlas, hit));
    }

    // 图块集的一格比地图的一格高时（立起来的东西），图是底边对齐的：地面菱形在图的最下面那一截
    _isoU (atlas, hit) {
        void atlas;
        return hit.cell & FLIP_H ? 1 - hit.fx : hit.fx;
    }

    _isoV (s, atlas, hit) {
        const tall = (atlas.tileHeight / atlas.tileWidth) * s.tileWidth;
        return ((tall - s.tileHeight) + (hit.fy * s.tileHeight)) / tall;
    }

    /**
     * 皮肤上一点的颜色（预乘），「碰到颜色」用。
     * @param {twgl.v3} vec 皮肤坐标，0–1。
     * @param {Uint8ClampedArray} dst 写到这里。
     * @returns {Uint8ClampedArray} dst。
     */
    colorAt (vec, dst) {
        const s = this.source;
        dst[0] = dst[1] = dst[2] = dst[3] = 0;
        if (!s || !s.visible) return dst;
        const x = this.rect[0] + (vec[0] * this.rect[2]);
        const y = this.rect[1] + (vec[1] * this.rect[3]);
        if (s.iso) {
            const hit = this._isoCell(s, x, y);
            const isoAtlas = hit ? s.atlases[(hit.cell >>> SLOT_SHIFT) & SLOT_MASK] : null;
            if (!isoAtlas) return dst;
            isoAtlas.sample(isoAtlas.frameAt(hit.cell & INDEX_MASK, this._renderer.tilemap.time, hit.c, hit.r),
                this._isoU(isoAtlas, hit), this._isoV(s, isoAtlas, hit), dst);
            if (s.opacity < 1) {
                dst[0] *= s.opacity;
                dst[1] *= s.opacity;
                dst[2] *= s.opacity;
                dst[3] *= s.opacity;
            }
            return dst;
        }
        const c = Math.floor(x / s.tileWidth);
        const r = Math.floor(y / s.tileHeight);
        const cell = this.cellAt(c, r);
        if (cell === 0) return dst;
        const atlas = s.atlases[(cell >>> SLOT_SHIFT) & SLOT_MASK];
        if (!atlas) return dst;
        let fx = (x / s.tileWidth) - c;
        let fy = (y / s.tileHeight) - r;
        if (cell & TRANSPOSE) {
            const t = fx;
            fx = fy;
            fy = t;
        }
        if (cell & FLIP_H) fx = 1 - fx;
        if (cell & FLIP_V) fy = 1 - fy;
        atlas.sample(atlas.frameAt(cell & INDEX_MASK, this._renderer.tilemap.time, c, r), fx, fy, dst);
        const opacity = s.opacity;
        if (opacity < 1) {
            dst[0] *= opacity;
            dst[1] *= opacity;
            dst[2] *= opacity;
            dst[3] *= opacity;
        }
        return dst;
    }
}

TilemapSkin.INDEX_MASK = INDEX_MASK;
TilemapSkin.SLOT_SHIFT = SLOT_SHIFT;
TilemapSkin.SLOT_MASK = SLOT_MASK;
TilemapSkin.FLIP_H = FLIP_H;
TilemapSkin.FLIP_V = FLIP_V;
TilemapSkin.TRANSPOSE = TRANSPOSE;
TilemapSkin.CHUNK_SHIFT = CHUNK_SHIFT;
TilemapSkin.CHUNK_SIZE = CHUNK_SIZE;

module.exports = TilemapSkin;
