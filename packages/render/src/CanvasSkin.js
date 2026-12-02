const twgl = require('twgl.js');

const Skin = require('./Skin');

/**
 * 画布类扩展（「高级画笔 v2」CCWCanvasV2 这一类）画画用的表面：一张整舞台大小的 2D canvas。
 *
 * 扩展建表面前会先看渲染器上有没有 `createCanvasSkin`，有就用渲染器的，没有才把自己那份装上来。
 * 它那份每次被标脏都要 getImageData 整张读回、再用 ImageData 预乘上传，并且画布建成
 * willReadFrequently（锁在 CPU 上）。1548×871 的一层一次 33 ms，作品每帧碰一下层级就是整帧的预算。
 * 这里接口和它一字不差（getCanvas / clearCanvas / setTransform / setTransformV2 / size / maxScale /
 * updateSkin / _resolutionScale），里面换成三件事：
 *
 * 1. **画布留在 GPU 上，直接上传画布对象**：不读回，同尺寸用 texSubImage2D。同样那张一次约 1 ms。
 * 2. **内容真变了才上传**：给这张画布的 2D 上下文记一笔，只有真往上画的调用才算脏。
 *    「移到最前面」这种只改层级的积木扩展也会喊 updateSkin，内容没动就不传、不发 WasAltered。
 * 3. **轮廓（碰撞数据）有人问才取**：和 MediaSkin 一样，缩到长边 512 读一次，下次变脏前一直用它。
 *
 * 分辨率：扩展原来的算法是「舞台缓冲 ÷ 原生尺寸」再乘 devicePixelRatio，而缓冲本身已经乘过
 * 设备像素比，于是乘了两遍；建表面那一刻缓冲大（全屏、面板拉大），画布就开到四倍面积。
 * 这里只取一次，并且封顶。
 */

/** 会改画布像素的 2D 上下文方法。不在表里的（路径、变换、样式）不改像素。 */
const MUTATORS = [
    'fillRect', 'strokeRect', 'clearRect', 'fillText', 'strokeText', 'fill', 'stroke',
    'drawImage', 'putImageData', 'reset', 'drawFocusIfNeeded'
];

/** 轮廓的长边最多这么多像素。碰撞用不着整张高清画布，读回是按面积算钱的。 */
const SILHOUETTE_MAX = 512;

/** 画布最多这么多像素（约 2560×1440）。再大上传和合成都按面积涨，画面也看不出区别。 */
const MAX_PIXELS = 2560 * 1440;

/**
 * 换分辨率时要带过去的 2D 上下文状态。改画布宽高会把上下文整个重置，扩展设好的颜色、线宽、字体
 * 之后不会再设一遍。剪切区域和 save() 的栈带不过去。
 */
const CONTEXT_STATE = [
    'fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'miterLimit', 'lineDashOffset',
    'font', 'textAlign', 'textBaseline', 'direction', 'globalAlpha', 'globalCompositeOperation',
    'imageSmoothingEnabled', 'imageSmoothingQuality', 'shadowBlur', 'shadowColor', 'shadowOffsetX',
    'shadowOffsetY', 'filter'
];

let scratchCanvas = null;
const scratch2d = (width, height) => {
    if (!scratchCanvas) {
        scratchCanvas = document.createElement('canvas');
    }
    scratchCanvas.width = width;
    scratchCanvas.height = height;
    return scratchCanvas.getContext('2d', {willReadFrequently: true});
};

class CanvasSkin extends Skin {
    /**
     * @param {int} id - 皮肤 id。
     * @param {RenderWebGL} renderer - 渲染器。
     * @param {boolean} [highResolution=false] - 扩展的「高清」开关：按舞台缓冲的分辨率画。
     */
    constructor (id, renderer, highResolution = false) {
        super(id);
        this._renderer = renderer;
        this._size = renderer.getNativeSize();
        /** 建的时候要没要高清；舞台大小变了按同一个要求重算分辨率（setResolution） */
        this._highResolution = Boolean(highResolution);

        const [nativeWidth, nativeHeight] = this._size;
        const scale = this._scaleFor(this._highResolution);

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(nativeWidth * scale));
        canvas.height = Math.max(1, Math.round(nativeHeight * scale));
        const ctx = canvas.getContext('2d');
        // 扩展照它自己那份的约定：底图的变换已经按倍数缩放好，它按舞台坐标画
        ctx.scale(scale, scale);
        this._canvas = canvas;
        this._resolutionScale = scale;
        this._texture = null;
        this._textureSize = [0, 0];
        /** 扩展喊过 updateSkin 了（它自己那份的字段名，兼容层按它认形状） */
        this._textureDirty = false;
        /** 上一次上传之后真往画布上画过 */
        this._contentDirty = true;
        this._silhouetteStale = true;
        this._watch(ctx);
    }

    /**
     * 画布相对原生尺寸开多大。
     * @param {boolean} highResolution - 要不要按舞台缓冲的分辨率画。
     * @returns {number} 倍数。
     * @private
     */
    _scaleFor (highResolution) {
        const [nativeWidth, nativeHeight] = this._size;
        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
        let scale = dpr;
        if (highResolution) {
            const buffer = this._renderer.canvas;
            scale = Math.max(scale, Math.min(buffer.width / nativeWidth, buffer.height / nativeHeight));
        }
        scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (nativeWidth * nativeHeight)));
        return Math.max(scale, 1 / Math.max(nativeWidth, nativeHeight));
    }

    /**
     * 按现在的舞台缓冲重开画布的分辨率（舞台变大变小、高清开关变了）。
     *
     * 原地改：还是这张画布、这个上下文、这个皮肤 id，扩展手里的东西一样都不用换。克隆体从本体那里
     * 抄了同一个 id，删掉重建的话它们手里的 id 就作废了；新建的绘制对象也会跑到图层最上面。
     * 旧画面缩放过去（放大的部分不会变清楚，之后画的是清楚的）；变换按新倍数换算，
     * 颜色、线宽、字体这些带过去。
     * @param {boolean} [highResolution] - 要不要高清；不给就照建的时候的要求。
     * @returns {boolean} 分辨率真变了。
     */
    setResolution (highResolution = this._highResolution) {
        this._highResolution = Boolean(highResolution);
        const canvas = this._canvas;
        if (!canvas) return false;
        const scale = this._scaleFor(this._highResolution);
        const [nativeWidth, nativeHeight] = this._size;
        const width = Math.max(1, Math.round(nativeWidth * scale));
        const height = Math.max(1, Math.round(nativeHeight * scale));
        if (width === canvas.width && height === canvas.height) return false;

        const ctx = canvas.getContext('2d');
        const keep = document.createElement('canvas');
        keep.width = canvas.width;
        keep.height = canvas.height;
        keep.getContext('2d').drawImage(canvas, 0, 0);
        const saved = {};
        for (const name of CONTEXT_STATE) saved[name] = ctx[name];
        const dash = typeof ctx.getLineDash === 'function' ? ctx.getLineDash() : null;
        const m = ctx.getTransform();
        // 变换把舞台坐标换到画布像素，里面已经乘着旧倍数：左乘一个新旧倍数之比
        const ratio = width / canvas.width;

        // 改宽高会清空画布、重置上下文（变换回到单位阵、状态回到默认）
        canvas.width = width;
        canvas.height = height;
        ctx.drawImage(keep, 0, 0, width, height);
        for (const name of CONTEXT_STATE) {
            try {
                ctx[name] = saved[name];
            } catch (e) {
                // 浏览器不认的那几项（比如老浏览器没有 filter）跳过
            }
        }
        if (dash) ctx.setLineDash(dash);
        ctx.setTransform(m.a * ratio, m.b * ratio, m.c * ratio, m.d * ratio, m.e * ratio, m.f * ratio);
        keep.width = 0;
        keep.height = 0;

        this._resolutionScale = scale;
        this._contentDirty = true;
        this._textureDirty = true;
        this._silhouetteStale = true;
        this.emit(Skin.Events.WasAltered);
        return true;
    }

    /**
     * 在这张画布的上下文实例上包一层，真画东西时记一笔。包在实例上，不碰原型：别的画布不受影响。
     * @param {CanvasRenderingContext2D} ctx - 画布的上下文（同一张画布永远是同一个对象）。
     */
    _watch (ctx) {
        for (const name of MUTATORS) {
            const original = ctx[name];
            if (typeof original !== 'function') continue;
            const skin = this;
            ctx[name] = function (...args) {
                skin._contentDirty = true;
                return original.apply(this, args);
            };
        }
    }

    dispose () {
        if (this._texture) {
            this._renderer.gl.deleteTexture(this._texture);
            this._texture = null;
        }
        this._canvas = null;
        super.dispose();
    }

    restoreContext () {
        super.restoreContext();
        this._textureSize = [0, 0];
        this._contentDirty = true;
    }

    get size () {
        return this._size;
    }

    get maxScale () {
        return 10;
    }

    getCanvas () {
        return this._canvas;
    }

    clearCanvas () {
        const canvas = this._canvas;
        const ctx = canvas.getContext('2d');
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.restore();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = 'black';
        ctx.fillStyle = 'black';
    }

    setTransform (a, b, c, d, e, f) {
        this._canvas.getContext('2d').setTransform(a, b, c, d, e, f);
    }

    setTransformV2 (a, b, c, d, e, f) {
        const k = this._resolutionScale;
        this._canvas.getContext('2d').setTransform(a * k, b * k, c * k, d * k, e * k, f * k);
    }

    /** 扩展画完一笔会喊这个。内容没变（只改了层级之类）就当没喊。 */
    updateSkin () {
        this._textureDirty = true;
        if (this._contentDirty) {
            this.emit(Skin.Events.WasAltered);
        }
    }

    // eslint-disable-next-line no-unused-vars
    getTexture (scale) {
        const canvas = this._canvas;
        if (!canvas || canvas.width === 0 || canvas.height === 0) {
            return super.getTexture();
        }
        if (this._texture && !(this._textureDirty && this._contentDirty)) {
            this._textureDirty = false;
            return this._texture;
        }
        const gl = this._renderer.gl;
        if (!this._texture) {
            this._texture = twgl.createTexture(gl, {auto: false, wrap: gl.CLAMP_TO_EDGE});
            this._textureSize = [0, 0];
        }
        gl.bindTexture(gl.TEXTURE_2D, this._texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        if (this._textureSize[0] === canvas.width && this._textureSize[1] === canvas.height) {
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
        } else {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
            this._textureSize = [canvas.width, canvas.height];
        }
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        this._textureDirty = false;
        this._contentDirty = false;
        this._silhouetteStale = true;
        return this._texture;
    }

    /** 碰撞、取色、凸包要逐像素问了：画面换过就读一次，缩到长边 512。 */
    updateSilhouette () {
        // 扩展喊过更新、还没轮到舞台画：先传上去，轮廓要和下一帧舞台上的一致。
        // 只画了没喊（autoDrawOnStage 关着）的不算，舞台上本来也还看不到。
        if (this._textureDirty) this.getTexture();
        if (!this._silhouetteStale) return;
        const canvas = this._canvas;
        if (!canvas || !canvas.width || !canvas.height) return;
        this._silhouetteStale = false;
        const k = Math.min(1, SILHOUETTE_MAX / Math.max(canvas.width, canvas.height));
        const w = Math.max(1, Math.round(canvas.width * k));
        const h = Math.max(1, Math.round(canvas.height * k));
        const ctx = scratch2d(w, h);
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(canvas, 0, 0, w, h);
        this._silhouette.update(ctx.getImageData(0, 0, w, h));
    }
}

module.exports = CanvasSkin;
