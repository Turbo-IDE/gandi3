const EventEmitter = require('events');

const twgl = require('twgl.js');

const RenderConstants = require('./RenderConstants');
const Silhouette = require('./Silhouette');

class Skin extends EventEmitter {
    /**
     * Create a Skin, which stores and/or generates textures for use in rendering.
     * @param {int} id - The unique ID for this Skin.
     * @constructor
     */
    constructor (id) {
        super();

        /**
         * The drawables showing this skin, told when it changes (see emit). They used to be ordinary
         * WasAltered listeners, but a costume shown by hundreds of clones then had hundreds of listeners,
         * and every costume switch -- several per sprite per frame in some projects -- searched and spliced
         * that array to take one off. Insertion order is kept, as the listener array kept it.
         * @type {Set<Drawable>}
         */
        this._alteredDrawables = new Set();

        /** @type {int} */
        this._id = id;

        /** @type {Vec3} */
        this._rotationCenter = twgl.v3.create(0, 0);

        /** @type {WebGLTexture} */
        this._texture = null;

        /**
         * The uniforms to be used by the vertex and pixel shaders.
         * Some of these are used by other parts of the renderer as well.
         * @type {Object.<string,*>}
         * @private
         */
        this._uniforms = {
            /**
             * The nominal (not necessarily current) size of the current skin.
             * @type {Array<number>}
             */
            u_skinSize: [0, 0],

            /**
             * The actual WebGL texture object for the skin.
             * @type {WebGLTexture}
             */
            u_skin: null
        };

        /**
         * A silhouette to store touching data, skins are responsible for keeping it up to date.
         * @private
         */
        this._silhouette = new Silhouette();

        this.setMaxListeners(RenderConstants.SKIN_SHARE_SOFT_LIMIT);
    }

    /**
     * Dispose of this object. Do not use it after calling this method.
     */
    dispose () {
        this._id = RenderConstants.ID_NONE;
    }

    /**
     * EventEmitter's emit, and for WasAltered, then every drawable showing this skin (see _alteredDrawables).
     * The drawables are told in the order they took the skin, from a copy, as an emit walks a copy of its
     * listener array.
     * @param {string} event The event.
     * @param {...*} args Its arguments.
     * @returns {boolean} Whether anything listened.
     */
    emit (event, ...args) {
        const listened = super.emit(event, ...args);
        if (event === Skin.Events.WasAltered && this._alteredDrawables.size !== 0) {
            for (const drawable of Array.from(this._alteredDrawables)) {
                drawable._skinWasAltered(...args);
            }
            return true;
        }
        return listened;
    }

    /**
     * @return {int} the unique ID for this Skin.
     */
    get id () {
        return this._id;
    }

    /**
     * @returns {Vec3} the origin, in object space, about which this Skin should rotate.
     */
    get rotationCenter () {
        return this._rotationCenter;
    }

    /**
     * @abstract
     * @return {Array<number>} the "native" size, in texels, of this skin.
     */
    get size () {
        return [0, 0];
    }

    /**
     * Should this skin's texture be filtered with nearest-neighbor or linear interpolation at the given scale?
     * @param {?Array<Number>} scale The screen-space X and Y scaling factors at which this skin's texture will be
     * displayed, as percentages (100 means 1 "native size" unit is 1 screen pixel; 200 means 2 screen pixels, etc).
     * @param {Drawable} drawable The drawable that this skin's texture will be applied to.
     * @return {boolean} True if this skin's texture, as returned by {@link getTexture}, should be filtered with
     * nearest-neighbor interpolation.
     */
    /**
     * 一个「原始单位」里有多少纹素。
     *
     * 1 表示纹理就是 size 那么大 —— 位图造型、文字气泡都是这样。画笔层和画布类扩展会
     * 按屏幕分辨率把自己那张底图开大（高清画笔），那时候一个单位里就不止一个纹素了。
     * useNearest 拿它当分母，才知道此刻是在放大还是在缩小。
     *
     * 基类这里按「有没有一张比 size 大的画布」现量，所以扩展自己写的画布皮肤不用改
     * 一行代码也能被正确采样；自己清楚倍数的皮肤（画笔层）覆盖掉这个取值。
     *
     * @return {number} 纹素 : 原始单位
     */
    get texelScale () {
        const canvas = typeof this.getCanvas === 'function' ? this.getCanvas() : null;
        const width = canvas && canvas.width;
        const native = this.size[0];
        return width && native ? width / native : 1;
    }

    /**
     * 这张皮肤是不是一块「画布」—— 画笔层、画布类扩展那种铺满舞台、由作品自己往上画
     * 的表面，区别于造型。两者该用的采样方式不一样，见 useNearest。
     *
     * 默认按「肯不肯把自己那张 canvas 交出来」认，扩展写的画布皮肤不用改一行就能被认出来。
     *
     * @return {boolean} 是画布还是造型
     */
    get isDrawingSurface () {
        return typeof this.getCanvas === 'function';
    }

    // eslint-disable-next-line no-unused-vars
    useNearest (scale, drawable) {
        /*
         * 造型（位图、文字气泡）保持原版行为：一律最近邻。
         *
         * 画布不一样。它铺满整个舞台，缩小显示时用最近邻等于把多出来的纹素直接扔掉，
         * 画出来全是锯齿 —— 高清开着也一样，因为被扔掉的正是高清多给的那部分。所以按
         * 「一个纹素还够不够铺满一个屏幕像素」来判：够就最近邻（放大时保持原版 2.0 那种
         * 硬边），不够就线性。
         */
        if (!this.isDrawingSurface) {
            return true;
        }
        return Math.max(scale[0], scale[1]) >= 100 * this.texelScale;
    }

    /**
     * Get the center of the current bounding box
     * @return {Array<number>} the center of the current bounding box
     */
    calculateRotationCenter () {
        return [this.size[0] / 2, this.size[1] / 2];
    }

    /**
     * Get ready to be drawn.
     *
     * A skin may put off part of its work until something actually wants to
     * draw it -- an SVG costume waits to become a picture, because a project
     * can hold thousands of costumes and wears one.  This says that moment has
     * come, and is called when a drawable is given the skin rather than when
     * the skin is drawn, so the picture is on its way one frame earlier.
     */
    prepare () {}

    /**
     * @abstract
     * @param {Array<number>} scale - The scaling factors to be used.
     * @return {WebGLTexture} The GL texture representation of this skin when drawing at the given size.
     */
    // eslint-disable-next-line no-unused-vars
    getTexture (scale) {
        return this._emptyImageTexture;
    }

    /**
     * Get the bounds of the drawable for determining its fenced position.
     * @param {Array<number>} drawable - The Drawable instance this skin is using.
     * @param {?Rectangle} result - Optional destination for bounds calculation.
     * @return {!Rectangle} The drawable's bounds. For compatibility with Scratch 2, we always use getAABB.
     */
    getFenceBounds (drawable, result) {
        return drawable.getAABB(result);
    }

    /**
     * Update and returns the uniforms for this skin.
     * @param {Array<number>} scale - The scaling factors to be used.
     * @returns {object.<string, *>} the shader uniforms to be used when rendering with this Skin.
     */
    getUniforms (scale) {
        this._uniforms.u_skin = this.getTexture(scale);
        this._uniforms.u_skinSize = this.size;
        return this._uniforms;
    }

    /**
     * 舞台合成：这张皮肤要不要拆成几遍、各自和它后面的一切混合着画（混合模式、背景模糊）。
     *
     * 普通皮肤一律 null，渲染器照常画 getUniforms 给的那一张。会拆的皮肤（SVGSkin 的合成造型）
     * 按绘制顺序给出几遍 `{texture, mode, backdropBlur, mask}`：texture 预乘 alpha，像素尺寸和 UV
     * 与 u_skin 同一级；mode 是 'normal' 或 CSS 混合模式名；backdropBlur 是造型坐标里的高斯 σ，
     * 0 表示没有；mask 是 backdropBlur > 0 时这一遍的覆盖范围（alpha 通道），否则 null。
     *
     * 渲染器只在 `_compositeSkinCount > 0` 时才问，见 docs/stage-compositing-design.md。
     * @param {Array<number>} scale - 和 getTexture 一样的缩放，百分数。
     * @returns {?Array<object>} 几遍，或者 null：照常画整张。
     */
    // eslint-disable-next-line no-unused-vars
    getCompositePasses (scale) {
        return null;
    }

    /**
     * If the skin defers silhouette operations until the last possible minute,
     * this will be called before isTouching uses the silhouette.
     * @abstract
     */
    updateSilhouette () {}

    /**
     * Set this skin's texture to the given image.
     * @param {ImageData|HTMLCanvasElement} textureData - The canvas or image data to set the texture to.
     */
    _setTexture (textureData) {
        const gl = this._renderer.gl;

        gl.bindTexture(gl.TEXTURE_2D, this._texture);
        // Premultiplied alpha is necessary for proper blending.
        // See http://www.realtimerendering.com/blog/gpus-prefer-premultiplication/
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, textureData);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

        this._silhouette.update(textureData);
    }

    /**
     * The GL context was lost and has come back: every texture this skin had is gone. Make again
     * whatever cannot be made on demand. Called by RenderWebGL.restoreContext; subclasses add their own.
     */
    restoreContext () {
        this._texture = null;
        // Skins that draw their picture themselves (text bubbles, the text extension's skins, which
        // extend this class) make the texture again when told it is dirty.
        if ('_textureDirty' in this) {
            this._textureDirty = true;
        }
        if (this._emptyImageData && this._renderer) {
            const gl = this._renderer.gl;
            this._emptyImageTexture = twgl.createTexture(gl, {
                auto: true,
                wrap: gl.CLAMP_TO_EDGE,
                src: this._emptyImageData
            });
        }
    }

    /**
     * Set the contents of this skin to an empty skin.
     * @fires Skin.event:WasAltered
     */
    setEmptyImageData () {
        // Free up the current reference to the _texture
        this._texture = null;

        if (!this._emptyImageData) {
            // Create a transparent pixel
            this._emptyImageData = new ImageData(1, 1);

            // Create a new texture and update the silhouette
            const gl = this._renderer.gl;

            const textureOptions = {
                auto: true,
                wrap: gl.CLAMP_TO_EDGE,
                src: this._emptyImageData
            };

            // Note: we're using _emptyImageTexture here instead of _texture
            // so that we can cache this empty texture for later use as needed.
            // this._texture can get modified by other skins (e.g. BitmapSkin
            // and SVGSkin, so we can't use that same field for caching)
            this._emptyImageTexture = twgl.createTexture(gl, textureOptions);
        }

        this._rotationCenter[0] = 0;
        this._rotationCenter[1] = 0;

        this._silhouette.update(this._emptyImageData);
        this.emit(Skin.Events.WasAltered);
    }

    /**
     * Does this point touch an opaque or translucent point on this skin?
     * Nearest Neighbor version
     * The caller is responsible for ensuring this skin's silhouette is up-to-date.
     * @see updateSilhouette
     * @see Drawable.updateCPURenderAttributes
     * @param {twgl.v3} vec A texture coordinate.
     * @return {boolean} Did it touch?
     */
    isTouchingNearest (vec) {
        return this._silhouette.isTouchingNearest(vec);
    }

    /**
     * Does this point touch an opaque or translucent point on this skin?
     * Linear Interpolation version
     * The caller is responsible for ensuring this skin's silhouette is up-to-date.
     * @see updateSilhouette
     * @see Drawable.updateCPURenderAttributes
     * @param {twgl.v3} vec A texture coordinate.
     * @return {boolean} Did it touch?
     */
    isTouchingLinear (vec) {
        return this._silhouette.isTouchingLinear(vec);
    }

}

/**
 * These are the events which can be emitted by instances of this class.
 * @enum {string}
 */
Skin.Events = {
    /**
     * Emitted when anything about the Skin has been altered, such as the appearance or rotation center.
     * @event Skin.event:WasAltered
     */
    WasAltered: 'WasAltered'
};

module.exports = Skin;
