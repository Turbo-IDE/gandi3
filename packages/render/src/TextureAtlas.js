/**
 * 造型图集：一大群角色穿着几十上百种造型时，让它们还能成批画。
 *
 * 成批绘制（RenderWebGL._drawInstancedRun）一批最多同时绑 8 张纹理，图层上挨着的角色一旦凑出第 9 种
 * 造型就得断开。两万个克隆体随机穿 96 种造型，每批平均只有八九个，一帧两千多批，每批几十次状态切换，
 * 绘制一帧三十多毫秒；全部同一个造型时一批画完，五毫秒。
 *
 * 这里把小造型的纹理在显卡上拷进几张大纹理（页），一批里的角色只要落在同一页上就算同一张纹理。
 * 每个角色带着自己在页上的矩形（a_instanceUV，单位是页上的像素），片元着色器把纹理坐标换到那块矩形里，
 * 并夹在矩形边上的像素中心以内：双线性采样在边上取到的正是边上那个像素，和原纹理 CLAMP_TO_EDGE 一样，
 * 相邻的造型不会渗进来。要最近邻的角色在着色器里对齐到像素中心再采样（页本身总是线性过滤），
 * 所以同一页上一个要最近邻、一个要线性也不用断开。
 *
 * 只收内容定下来就不再改的纹理：皮肤写完纹理后调用 markAtlasable，以后再往同一张纹理里写就得再调一次
 * （版本号跟着变，图集里那份作废、下次用到时重拷）。没标过的纹理（画笔、画布、视频、文字气泡……）
 * 一概照原来的办法自己占一个槽。
 *
 * 页满了先开新页，开到 MAX_PAGES 张还放不下，这一遍里放不下的照原来画，等下一遍开始前
 * （beginPass）整个清空重来（图集里的位置都作废，用到谁拷谁）。不在一遍中途清：一批里已经排进去的
 * 角色还指着旧位置，新拷进来的会盖掉它们。清空之后 CLEAR_INTERVAL 帧以内不再清：要的造型比图集
 * 还大时，免得每帧清空、拷个没完。
 */

const twgl = require('twgl.js');

let nextVersion = 1;
let nextAtlasId = 1;

/**
 * 标记一张纹理的内容已经写定，可以进图集。以后再往里写，写完要再调一次。
 * @param {WebGLTexture} texture 纹理。
 * @param {number} width 纹理宽（像素）。
 * @param {number} height 纹理高（像素）。
 */
const markAtlasable = (texture, width, height) => {
    if (!texture) return;
    texture._atlasInfo = {width, height, version: nextVersion++};
};

/**
 * 一张纹理在图集里的位置。
 * @typedef {object} AtlasEntry
 * @property {number} atlas 哪个图集（上下文丢了重建，旧的作废）。
 * @property {number} generation 图集清空一次加一，旧的位置作废。
 * @property {number} version 拷的是纹理的哪一版。
 * @property {WebGLTexture} page 所在的页。
 * @property {number} x 左上角 x（页上的像素）。
 * @property {number} y 左上角 y。
 * @property {number} width 宽。
 * @property {number} height 高。
 */

class TextureAtlas {
    /**
     * @param {RenderWebGL} renderer 渲染器。
     */
    constructor (renderer) {
        this._renderer = renderer;
        this._id = nextAtlasId++;
        const gl = renderer.gl;
        this._webgl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
        const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048;
        /** 页的边长 */
        this.pageSize = Math.min(TextureAtlas.PAGE_SIZE, maxSize);
        /** 1 / 页边长，着色器用 */
        this.invPageSize = [1 / this.pageSize, 1 / this.pageSize];
        /**
         * 每页一组货架：从上往下一层一层排，每层从左往右放。
         * @type {Array<{texture: WebGLTexture, shelves: Array<{y: number, height: number, x: number}>, top: number}>}
         */
        this._pages = [];
        this._generation = 0;
        this._clearedFrame = -1;
        /** 这一遍有放不下的，下一遍开始前清空 */
        this._full = false;
        this._framebuffer = null;
        /** 拷过几次、清空过几次，查问题用 */
        this.stats = {copies: 0, clears: 0};
    }

    /**
     * 一遍绘制开始前调：上一遍满了、离上次清空也够久了，就在这里清空。
     */
    beginPass () {
        if (!this._full) return;
        const frame = this._renderer._frameId;
        if (this._clearedFrame >= 0 && frame - this._clearedFrame < TextureAtlas.CLEAR_INTERVAL) return;
        this._full = false;
        this._clearedFrame = frame;
        this._clear();
    }

    /**
     * 这张纹理在图集里的位置，没拷过就现在拷。进不了图集（没标过、太大、这一遍放不下）就是 null。
     * 一遍里拿到的位置在这一遍里一直作数：只有 beginPass 会清空。
     * @param {WebGLTexture} texture 纹理。
     * @returns {?AtlasEntry} 位置。
     */
    place (texture) {
        const info = texture._atlasInfo;
        if (!info) return null;
        const had = texture._atlasEntry;
        if (had && had.atlas === this._id && had.generation === this._generation && had.version === info.version) {
            return had;
        }
        const {width, height} = info;
        if (!(width > 0 && height > 0) || width > TextureAtlas.MAX_ITEM || height > TextureAtlas.MAX_ITEM) {
            return null;
        }
        const spot = this._allocate(width, height);
        if (spot === null) {
            this._full = true;
            return null;
        }
        this._copy(texture, spot.page.texture, spot.x, spot.y, width, height);
        const entry = {
            atlas: this._id,
            generation: this._generation,
            version: info.version,
            page: spot.page.texture,
            x: spot.x,
            y: spot.y,
            width,
            height
        };
        texture._atlasEntry = entry;
        return entry;
    }

    /**
     * 在某页上找一块地方，现有的页都放不下、还能开新页就开一页。
     * @param {number} width 宽。
     * @param {number} height 高。
     * @returns {?{page: object, x: number, y: number}} 位置，放不下是 null。
     * @private
     */
    _allocate (width, height) {
        // 两块之间空一个像素：着色器已经夹在边上的像素中心以内，这一格只是保险
        const w = width + TextureAtlas.GAP;
        const h = height + TextureAtlas.GAP;
        const size = this.pageSize;
        for (const page of this._pages) {
            const spot = this._allocateOn(page, w, h, size);
            if (spot !== null) return spot;
        }
        if (this._pages.length >= TextureAtlas.MAX_PAGES) return null;
        const page = this._newPage();
        if (page === null) return null;
        return this._allocateOn(page, w, h, size);
    }

    /**
     * 在一页上按货架放。
     * @param {object} page 页。
     * @param {number} w 宽（含间隔）。
     * @param {number} h 高（含间隔）。
     * @param {number} size 页边长。
     * @returns {?{page: object, x: number, y: number}} 位置。
     * @private
     */
    _allocateOn (page, w, h, size) {
        let best = null;
        for (const shelf of page.shelves) {
            // 放得进、而且不太浪费：矮东西不占高货架的大半
            if (h <= shelf.height && h * 2 > shelf.height && shelf.x + w <= size &&
                (best === null || shelf.height < best.height)) {
                best = shelf;
            }
        }
        if (best === null) {
            if (page.top + h > size || w > size) return null;
            best = {y: page.top, height: h, x: 0};
            page.shelves.push(best);
            page.top += h;
        }
        const x = best.x;
        best.x += w;
        return {page, x, y: best.y};
    }

    /**
     * 开一页：透明、线性过滤、边上夹住。
     * @returns {?object} 页，建不出来是 null。
     * @private
     */
    _newPage () {
        const gl = this._renderer.gl;
        const texture = twgl.createTexture(gl, {
            auto: false,
            wrap: gl.CLAMP_TO_EDGE,
            minMag: gl.LINEAR,
            width: this.pageSize,
            height: this.pageSize
        });
        if (!texture) return null;
        const page = {texture, shelves: [], top: 0};
        this._pages.push(page);
        return page;
    }

    /**
     * 所有位置作废，页留着重新排。
     * @private
     */
    _clear () {
        this._generation++;
        this.stats.clears++;
        for (const page of this._pages) {
            page.shelves.length = 0;
            page.top = 0;
        }
    }

    /**
     * 在显卡上把整张纹理拷到页上 (x, y)。用一个只读的帧缓冲挂着源纹理，不碰正在画的那个帧缓冲
     * （WebGL 1 没有单独的读帧缓冲，拷完换回去）。
     * @param {WebGLTexture} source 源纹理。
     * @param {WebGLTexture} page 页。
     * @param {number} x 目标 x。
     * @param {number} y 目标 y。
     * @param {number} width 宽。
     * @param {number} height 高。
     * @private
     */
    _copy (source, page, x, y, width, height) {
        const gl = this._renderer.gl;
        if (this._framebuffer === null) this._framebuffer = gl.createFramebuffer();
        const target = this._webgl2 ? gl.READ_FRAMEBUFFER : gl.FRAMEBUFFER;
        const had = gl.getParameter(this._webgl2 ? gl.READ_FRAMEBUFFER_BINDING : gl.FRAMEBUFFER_BINDING);
        gl.bindFramebuffer(target, this._framebuffer);
        gl.framebufferTexture2D(target, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, source, 0);
        gl.bindTexture(gl.TEXTURE_2D, page);
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, x, y, 0, 0, width, height);
        // 摘下来：源纹理以后删掉时不必管这个帧缓冲
        gl.framebufferTexture2D(target, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
        gl.bindFramebuffer(target, had);
        this.stats.copies++;
    }

    /**
     * 删掉所有页。上下文丢了的时候不用调（东西已经没了），直接扔掉这个对象。
     */
    dispose () {
        const gl = this._renderer.gl;
        for (const page of this._pages) gl.deleteTexture(page.texture);
        this._pages.length = 0;
        if (this._framebuffer) gl.deleteFramebuffer(this._framebuffer);
        this._framebuffer = null;
        this._generation++;
    }
}

/** 页的边长（不超过显卡的上限） */
TextureAtlas.PAGE_SIZE = 2048;
/** 最多几页：四页 2048² 是 64 MB */
TextureAtlas.MAX_PAGES = 4;
/** 宽或高超过这个的纹理不进图集（大造型本来就少，各占一个槽就够了） */
TextureAtlas.MAX_ITEM = 256;
/** 两块之间空几个像素 */
TextureAtlas.GAP = 1;
/** 清空一次之后至少隔几帧才能再清 */
TextureAtlas.CLEAR_INTERVAL = 60;

TextureAtlas.markAtlasable = markAtlasable;

module.exports = TextureAtlas;
