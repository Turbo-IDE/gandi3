const twgl = require('twgl.js');

const RenderConstants = require('./RenderConstants');
const Skin = require('./Skin');

const ShaderManager = require('./ShaderManager');

/**
 * Attributes to use when drawing with the pen
 * @typedef {object} PenSkin#PenAttributes
 * @property {number} [diameter] - The size (diameter) of the pen.
 * @property {Array<number>} [color4f] - The pen color as an array of [r,g,b,a], each component in the range [0,1].
 */

/**
 * The pen attributes to use when unspecified.
 * @type {PenSkin#PenAttributes}
 * @memberof PenSkin
 * @private
 * @const
 */
const DefaultPenAttributes = {
    color4f: [0, 0, 1, 1],
    diameter: 1
};

/**
 * Reused memory location for storing a premultiplied pen color.
 * @type {FloatArray}
 */
const __premultipliedColor = [0, 0, 0, 0];

const PEN_BUFFER_SIZE_LARGER = 65520;
const PEN_BUFFER_SIZE_SMALLER = 32760;

class PenSkin extends Skin {
    /**
     * Create a Skin which implements a Scratch pen layer.
     * @param {int} id - The unique ID for this Skin.
     * @param {RenderWebGL} renderer - The renderer which will use this Skin.
     * @extends Skin
     * @listens RenderWebGL#event:NativeSizeChanged
     */
    constructor (id, renderer) {
        super(id);

        /**
         * @private
         * @type {RenderWebGL}
         */
        this._renderer = renderer;

        /** @type {Array<number>} */
        this._size = null;

        /** @type {WebGLFramebuffer} */
        this._framebuffer = null;

        /** @type {boolean} */
        this._silhouetteDirty = false;

        /** @type {Uint8Array} */
        this._silhouettePixels = null;

        /** @type {ImageData} */
        this._silhouetteImageData = null;

        /** @type {object} */
        this._lineOnBufferDrawRegionId = {
            enter: () => this._enterDrawLineOnBuffer(),
            exit: () => this._exitDrawLineOnBuffer()
        };

        /** @type {object} */
        this._usePenBufferDrawRegionId = {
            enter: () => this._enterUsePenBuffer(),
            exit: () => this._exitUsePenBuffer()
        };

        // tw: renderQuality attribute
        this.renderQuality = 1;

        // tw: keep track of native size
        this._nativeSize = renderer.getNativeSize();

        // 舞台外绘制（#363）：默认画布与原舞台完全一致，仅在笔迹/图章落到舞台外时按需扩展并记录世界原点偏移
        this._canvasNativeSize = [this._nativeSize[0], this._nativeSize[1]];
        this._originOffset = [0, 0];
        this._maxTextureSize = Math.min(renderer.gl.getParameter(renderer.gl.MAX_TEXTURE_SIZE) || 4096, 4096);

        // tw: create the extra data structures needed to buffer pen
        this._resetAttributeIndexes();
        this.a_lineColor = new Float32Array(PEN_BUFFER_SIZE_LARGER);
        this.a_lineThicknessAndLength = new Float32Array(PEN_BUFFER_SIZE_SMALLER);
        this.a_penPoints = new Float32Array(PEN_BUFFER_SIZE_LARGER);
        this.a_position = new Float32Array(PEN_BUFFER_SIZE_SMALLER);
        for (let i = 0; i < this.a_position.length; i += 12) {
            this.a_position[i + 0] = 1;
            this.a_position[i + 1] = 0;
            this.a_position[i + 2] = 0;
            this.a_position[i + 3] = 0;
            this.a_position[i + 4] = 1;
            this.a_position[i + 5] = 1;
            this.a_position[i + 6] = 1;
            this.a_position[i + 7] = 1;
            this.a_position[i + 8] = 0;
            this.a_position[i + 9] = 0;
            this.a_position[i + 10] = 0;
            this.a_position[i + 11] = 1;
        }
        this._createGLObjects();
        /** @type {object} */
        this._drawTextureRegionId = {
            enter: () => this._enterDrawTexture(),
            exit: () => this._exitDrawTexture()
        };

        this.onNativeSizeChanged = this.onNativeSizeChanged.bind(this);
        this._renderer.on(RenderConstants.Events.NativeSizeChanged, this.onNativeSizeChanged);

        this._setCanvasSize(renderer.getNativeSize());
    }

    /**
     * The line buffers and the two programs this skin draws with. Made in the constructor, and again
     * when the context comes back.
     * @private
     */
    _createGLObjects () {
        /** @type {twgl.BufferInfo} */
        this._lineBufferInfo = twgl.createBufferInfoFromArrays(this._renderer.gl, {
            a_position: {
                numComponents: 2,
                data: this.a_position
            },
            a_lineColor: {
                numComponents: 4,
                drawType: this._renderer.gl.STREAM_DRAW,
                data: this.a_lineColor
            },
            a_lineThicknessAndLength: {
                numComponents: 2,
                drawType: this._renderer.gl.STREAM_DRAW,
                data: this.a_lineThicknessAndLength
            },
            a_penPoints: {
                numComponents: 4,
                drawType: this._renderer.gl.STREAM_DRAW,
                data: this.a_penPoints
            }
        });

        const NO_EFFECTS = 0;
        /** @type {twgl.ProgramInfo} */
        this._lineShader = this._renderer._shaderManager.getShader(ShaderManager.DRAW_MODE.line, NO_EFFECTS);

        // tw: draw region used to preserve texture when resizing
        this._drawTextureShader = this._renderer._shaderManager.getShader(ShaderManager.DRAW_MODE.default, NO_EFFECTS);
    }

    /**
     * The context came back: make the buffers, programs, texture and framebuffer again, and put back
     * what was drawn as of the last time the silhouette was read back (touching tests read it back
     * whenever the pen layer changed), which is the most recent picture there is.
     */
    restoreContext () {
        super.restoreContext();
        const gl = this._renderer.gl;
        this._createGLObjects();
        const size = this._size;
        const silhouette = this._silhouette;
        const pixels = silhouette._colorData;
        this._size = null;
        this._framebuffer = null;
        this._setCanvasSize(size);
        if (pixels && silhouette._width === size[0] && silhouette._height === size[1]) {
            gl.bindTexture(gl.TEXTURE_2D, this._texture);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            // Read back from the framebuffer: already premultiplied, rows in texture order.
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size[0], size[1], gl.RGBA, gl.UNSIGNED_BYTE,
                new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
        }
        this._silhouetteDirty = true;
    }

    /**
     * Dispose of this object. Do not use it after calling this method.
     */
    dispose () {
        this._renderer.removeListener(RenderConstants.Events.NativeSizeChanged, this.onNativeSizeChanged);
        this._renderer.gl.deleteTexture(this._texture);
        this._texture = null;
        super.dispose();
    }

    /**
     * @return {Array<number>} the "native" size, in texels, of this skin. [width, height]
     */
    get size () {
        // 扩展到舞台外时返回实际画布逻辑尺寸；未扩展时与 _nativeSize 完全一致（#363）
        return this._canvasNativeSize;
    }

    /** 画笔层就是一块画布。它没有 2D canvas 可交，所以直接说明身份。 */
    get isDrawingSurface () {
        return true;
    }

    /**
     * 画笔层自己知道开了几倍（高清画笔），不用去量画布 —— 它根本没有 2D 画布。
     * @return {number} 纹素 : 原始单位
     */
    get texelScale () {
        return this.renderQuality;
    }

    /**
     * @param {Array<number>} scale The X and Y scaling factors to be used, as percentages of this skin's "native" size.
     * @return {WebGLTexture} The GL texture representation of this skin when drawing at the given size.
     */
    // eslint-disable-next-line no-unused-vars
    getTexture (scale) {
        return this._texture;
    }

    /**
     * Clear the pen layer.
     */
    clear () {
        /*
         * 只擦内容，画布的大小和位置不动（它跟着镜头，见 setView）。以前这里会把按笔迹扩大的画布缩回去，
         * 每帧「清空 → 重画到舞台外」的作品于是每帧缩一次、扩一次：画面闪，全屏时显存撑爆丢上下文。
         */
        this._renderer.enterDrawRegion(this._usePenBufferDrawRegionId);

        /* Reset framebuffer to transparent black */
        const gl = this._renderer.gl;
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        this._silhouetteDirty = true;
    }

    /**
     * 画笔层对着镜头看着的那一块（#363）：中心 (cx, cy)、逻辑宽高 (w, h)，都是舞台坐标。
     *
     * 画笔层只有「屏幕内」那么大，不跟着笔迹往外扩：G 相机这类扩展挪了镜头，就把这张画布挪到
     * 镜头下面，旧内容跟着平移过去（还在视野里的都留着），挪出去的那部分丢掉。镜头没动时它就是
     * 原来那张和舞台一样大的画布，位置分毫不差。渲染器每帧画之前调一次（RenderWebGL.syncPenViews）。
     * @param {number} cx 中心 x。
     * @param {number} cy 中心 y。
     * @param {number} w 宽。
     * @param {number} h 高。
     */
    setView (cx, cy, w, h) {
        const q = this.renderQuality || 1;
        const limit = Math.floor(this._maxTextureSize / q);
        w = Math.max(1, Math.min(limit, Math.ceil(w / 2) * 2));
        h = Math.max(1, Math.min(limit, Math.ceil(h / 2) * 2));
        cx = Math.round(cx);
        cy = Math.round(cy);
        const [cw, ch] = this._canvasNativeSize;
        const [ox, oy] = this._originOffset;
        if (cw === w && ch === h && ox === cx && oy === cy) return;
        // 先把已缓冲的线段刷进旧画布，再挪
        this._renderer._doExitDrawRegion();
        this._canvasNativeSize = [w, h];
        this._originOffset = [cx, cy];
        this._setCanvasSize([Math.round(w * q), Math.round(h * q)], true, [cw, ch], [ox, oy]);
        this.emit(Skin.Events.WasAltered);
    }

    /**
     * Draw a point on the pen layer.
     * @param {PenAttributes} penAttributes - how the point should be drawn.
     * @param {number} x - the X coordinate of the point to draw.
     * @param {number} y - the Y coordinate of the point to draw.
     */
    drawPoint (penAttributes, x, y) {
        this.drawLine(penAttributes, x, y, x, y);
    }

    /**
     * Draw a line on the pen layer.
     * @param {PenAttributes} penAttributes - how the line should be drawn.
     * @param {number} x0 - the X coordinate of the beginning of the line.
     * @param {number} y0 - the Y coordinate of the beginning of the line.
     * @param {number} x1 - the X coordinate of the end of the line.
     * @param {number} y1 - the Y coordinate of the end of the line.
     */
    drawLine (penAttributes, x0, y0, x1, y1) {
        // For compatibility with Scratch 2.0, offset pen lines of width 1 and 3 so they're pixel-aligned.
        // See https://github.com/LLK/scratch-render/pull/314
        const diameter = penAttributes.diameter || DefaultPenAttributes.diameter;
        const offset = (diameter === 1 || diameter === 3) ? 0.5 : 0;

        this._drawLineOnBuffer(
            penAttributes,
            x0 + offset, y0 + offset,
            x1 + offset, y1 + offset
        );

        this._silhouetteDirty = true;
    }

    /**
     * Prepare to draw lines in the _lineOnBufferDrawRegionId region.
     */
    _enterDrawLineOnBuffer () {
        // tw: reset attributes when starting pen drawing
        this._resetAttributeIndexes();
        const gl = this._renderer.gl;

        twgl.bindFramebufferInfo(gl, this._framebuffer);

        gl.viewport(0, 0, this._size[0], this._size[1]);

        const currentShader = this._lineShader;
        gl.useProgram(currentShader.program);
        twgl.setBuffersAndAttributes(gl, currentShader, this._lineBufferInfo);

        const uniforms = {
            u_skin: this._texture,
            u_stageSize: this._size
        };

        twgl.setUniforms(currentShader, uniforms);
    }

    /**
     * Return to a base state from _lineOnBufferDrawRegionId.
     */
    _exitDrawLineOnBuffer () {
        // tw: flush when exiting pen rendering
        if (this.a_lineColorIndex) {
            this._flushLines();
        }

        const gl = this._renderer.gl;

        twgl.bindFramebufferInfo(gl, null);
    }

    /**
     * Prepare to do things with this PenSkin's framebuffer
     */
    _enterUsePenBuffer () {
        twgl.bindFramebufferInfo(this._renderer.gl, this._framebuffer);
    }

    /**
     * Return to a base state
     */
    _exitUsePenBuffer () {
        twgl.bindFramebufferInfo(this._renderer.gl, null);
    }

    // tw: draw region used to preserve texture when resizing
    _enterDrawTexture () {
        this._enterUsePenBuffer();
        const gl = this._renderer.gl;
        gl.viewport(0, 0, this._size[0], this._size[1]);
        gl.useProgram(this._drawTextureShader.program);
        twgl.setBuffersAndAttributes(gl, this._drawTextureShader, this._renderer._bufferInfo);
    }
    _exitDrawTexture () {
        this._exitUsePenBuffer();
    }
    _drawPenTexture (texture, oldCanvasNativeSize, oldOriginOffset) {
        this._renderer.enterDrawRegion(this._drawTextureRegionId);
        const gl = this._renderer.gl;
        const width = this._size[0];
        const height = this._size[1];

        let modelMatrix;
        if (oldCanvasNativeSize && oldOriginOffset) {
            const q = this.renderQuality || 1;
            const oldW = oldCanvasNativeSize[0] * q;
            const oldH = oldCanvasNativeSize[1] * q;
            const tx = -(oldOriginOffset[0] - this._originOffset[0]) * q;
            const ty = -(oldOriginOffset[1] - this._originOffset[1]) * q;
            modelMatrix = twgl.m4.scale(
                twgl.m4.translation(twgl.v3.create(tx, ty, 0)),
                twgl.v3.create(oldW, oldH, 1)
            );
        } else {
            modelMatrix = twgl.m4.scaling(twgl.v3.create(
                width,
                height,
                0
            ), twgl.m4.identity());
        }

        const uniforms = {
            u_skin: texture,
            u_projectionMatrix: twgl.m4.ortho(
                width / 2,
                width / -2,
                height / -2,
                height / 2,
                -1,
                1,
                twgl.m4.identity()
            ),
            u_modelMatrix: modelMatrix
        };

        // Always use NEAREST because this most closely matches Scratch behavior.
        // Through the renderer so its record of each texture's filtering stays right; see
        // RenderWebGL._setTextureMinMag.
        this._renderer._setTextureMinMag(texture, gl.NEAREST);
        twgl.setUniforms(this._drawTextureShader, uniforms);
        twgl.drawBufferInfo(gl, this._renderer._bufferInfo, gl.TRIANGLES);
    }

    /**
     * Draw a line on the framebuffer.
     * Note that the point coordinates are in the following coordinate space:
     * +y is down, (0, 0) is the center, and the coords range from (-width / 2, -height / 2) to (height / 2, width / 2).
     * @param {PenAttributes} penAttributes - how the line should be drawn.
     * @param {number} x0 - the X coordinate of the beginning of the line.
     * @param {number} y0 - the Y coordinate of the beginning of the line.
     * @param {number} x1 - the X coordinate of the end of the line.
     * @param {number} y1 - the Y coordinate of the end of the line.
     */
    _drawLineOnBuffer (penAttributes, x0, y0, x1, y1) {
        this._renderer.enterDrawRegion(this._lineOnBufferDrawRegionId);

        // tw: flush if this line would overflow buffers
        // For some reason, looking up the size of a_lineColor with .length is very slow in some browsers.
        // We see measurable performance improvements by comparing to a constant instead.
        if (this.a_lineColorIndex + 24 > PEN_BUFFER_SIZE_LARGER) {
            this._flushLines();
        }

        // Premultiply pen color by pen transparency
        const penColor = penAttributes.color4f || DefaultPenAttributes.color4f;
        __premultipliedColor[0] = penColor[0] * penColor[3];
        __premultipliedColor[1] = penColor[1] * penColor[3];
        __premultipliedColor[2] = penColor[2] * penColor[3];
        __premultipliedColor[3] = penColor[3];

        // 转为相对当前画布中心的坐标，再乘以 renderQuality（#363）
        x0 = (x0 - this._originOffset[0]) * this.renderQuality;
        y0 = (y0 - this._originOffset[1]) * this.renderQuality;
        x1 = (x1 - this._originOffset[0]) * this.renderQuality;
        y1 = (y1 - this._originOffset[1]) * this.renderQuality;

        // Fun fact: Doing this calculation in the shader has the potential to overflow the floating-point range.
        // 'mediump' precision is only required to have a range up to 2^14 (16384), so any lines longer than 2^7 (128)
        // can overflow that, because you're squaring the operands, and they could end up as "infinity".
        // Even GLSL's `length` function won't save us here:
        // https://asawicki.info/news_1596_watch_out_for_reduced_precision_normalizelength_in_opengl_es
        const lineDiffX = x1 - x0;
        const lineDiffY = y1 - y0;
        const lineLength = Math.sqrt((lineDiffX * lineDiffX) + (lineDiffY * lineDiffY));

        // tw: apply renderQuality
        const lineThickness = (penAttributes.diameter || DefaultPenAttributes.diameter) * this.renderQuality;
        // tw: write pen draws to buffers where they will be flushed later
        for (let i = 0; i < 6; i++) {
            this.a_lineColor[this.a_lineColorIndex] = __premultipliedColor[0];
            this.a_lineColorIndex++;
            this.a_lineColor[this.a_lineColorIndex] = __premultipliedColor[1];
            this.a_lineColorIndex++;
            this.a_lineColor[this.a_lineColorIndex] = __premultipliedColor[2];
            this.a_lineColorIndex++;
            this.a_lineColor[this.a_lineColorIndex] = __premultipliedColor[3];
            this.a_lineColorIndex++;

            this.a_lineThicknessAndLength[this.a_lineThicknessAndLengthIndex] = lineThickness;
            this.a_lineThicknessAndLengthIndex++;

            this.a_lineThicknessAndLength[this.a_lineThicknessAndLengthIndex] = lineLength;
            this.a_lineThicknessAndLengthIndex++;

            this.a_penPoints[this.a_penPointsIndex] = x0;
            this.a_penPointsIndex++;
            this.a_penPoints[this.a_penPointsIndex] = -y0;
            this.a_penPointsIndex++;
            this.a_penPoints[this.a_penPointsIndex] = lineDiffX;
            this.a_penPointsIndex++;
            this.a_penPoints[this.a_penPointsIndex] = -lineDiffY;
            this.a_penPointsIndex++;
        }
    }

    // tw: resets indexes in the pen drawing buffers
    _resetAttributeIndexes () {
        this.a_lineColorIndex = 0;
        this.a_lineThicknessAndLengthIndex = 0;
        this.a_penPointsIndex = 0;
    }

    // tw: flushes buffered pen lines to the GPU
    _flushLines () {
        const gl = this._renderer.gl;

        const currentShader = this._lineShader;

        // If only a small amount of data needs to be uploaded, only upload part of the data.
        // todo: need to see if this helps and fine tune this number
        if (this.a_lineColorIndex < 1000) {
            twgl.setAttribInfoBufferFromArray(
                gl,
                this._lineBufferInfo.attribs.a_lineColor,
                new Float32Array(this.a_lineColor.buffer, 0, this.a_lineColorIndex),
                0
            );
            twgl.setAttribInfoBufferFromArray(
                gl,
                this._lineBufferInfo.attribs.a_penPoints,
                new Float32Array(this.a_penPoints.buffer, 0, this.a_penPointsIndex),
                0
            );
            twgl.setAttribInfoBufferFromArray(
                gl,
                this._lineBufferInfo.attribs.a_lineThicknessAndLength,
                new Float32Array(this.a_lineThicknessAndLength.buffer, 0, this.a_lineThicknessAndLengthIndex),
                0
            );
        } else {
            twgl.setAttribInfoBufferFromArray(
                gl,
                this._lineBufferInfo.attribs.a_lineColor,
                this.a_lineColor
            );
            twgl.setAttribInfoBufferFromArray(
                gl,
                this._lineBufferInfo.attribs.a_penPoints,
                this.a_penPoints
            );
            twgl.setAttribInfoBufferFromArray(
                gl,
                this._lineBufferInfo.attribs.a_lineThicknessAndLength,
                this.a_lineThicknessAndLength
            );
        }
        // todo: if we skip twgl and do all this buffer stuff ourselves, we can skip some unneeded gl calls
        twgl.setBuffersAndAttributes(gl, currentShader, this._lineBufferInfo);

        twgl.drawBufferInfo(gl, this._lineBufferInfo, gl.TRIANGLES, this.a_lineThicknessAndLengthIndex / 2);

        this._resetAttributeIndexes();

        this._silhouetteDirty = true;
    }

    /**
     * React to a change in the renderer's native size.
     * @param {object} event - The change event.
     */
    onNativeSizeChanged (event) {
        // tw: keep track of native size
        this._nativeSize = event.newSize;
        this._canvasNativeSize = [event.newSize[0], event.newSize[1]];
        this._originOffset = [0, 0];
        this._setCanvasSize([
            Math.round(event.newSize[0] * this.renderQuality),
            Math.round(event.newSize[1] * this.renderQuality)
        ]);
        this.emit(Skin.Events.WasAltered);
    }

    /**
     * Set the size of the pen canvas.
     * @param {Array<int>} canvasSize - the new width and height for the canvas.
     * @param {boolean} [preserve=true] - whether to copy the old texture into the new canvas.
     * @param {Array<number>} [oldCanvasNativeSize] - previous logical canvas size for offset migration.
     * @param {Array<number>} [oldOriginOffset] - previous world center offset for offset migration.
     * @private
     */
    _setCanvasSize (canvasSize, preserve = true, oldCanvasNativeSize = null, oldOriginOffset = null) {
        const [width, height] = canvasSize;

        // tw: do not resize if new size === old size and no origin shift
        if (this._size && this._size[0] === width && this._size[1] === height && !oldOriginOffset) {
            return;
        }

        this._size = canvasSize;
        // 旋转中心按当前画布逻辑尺寸与世界原点偏移计算（皮肤 Y 向下，世界 Y 向上，#363）
        this._rotationCenter[0] = (this._canvasNativeSize[0] / 2) - this._originOffset[0];
        this._rotationCenter[1] = (this._canvasNativeSize[1] / 2) + this._originOffset[1];

        const gl = this._renderer.gl;

        // tw: store current texture to redraw it later
        const oldTexture = this._texture;

        this._texture = twgl.createTexture(
            gl,
            {
                mag: gl.NEAREST,
                min: gl.NEAREST,
                wrap: gl.CLAMP_TO_EDGE,
                width,
                height
            }
        );

        const attachments = [
            {
                format: gl.RGBA,
                attachment: this._texture
            }
        ];

        if (this._framebuffer) {
            // tw: resize framebuffer info doesn't work here, so always make a new framebuffer
            // twgl.resizeFramebufferInfo(gl, this._framebuffer, attachments, width, height);
            this._framebuffer = twgl.createFramebufferInfo(gl, attachments, width, height);
        } else {
            this._framebuffer = twgl.createFramebufferInfo(gl, attachments, width, height);
        }

        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        // tw: preserve old texture when resizing
        if (oldTexture && preserve) {
            this._drawPenTexture(oldTexture, oldCanvasNativeSize, oldOriginOffset);
        }
        if (oldTexture) {
            gl.deleteTexture(oldTexture);
        }

        this._silhouettePixels = new Uint8Array(Math.floor(width * height * 4));
        this._silhouetteImageData = new ImageData(width, height);

        this._silhouetteDirty = true;
    }

    // tw: sets the "quality" of the pen skin
    setRenderQuality (quality) {
        /*
         * 镜头拉远时画布（跟着镜头，见 setView）比舞台大，再乘全屏的高清倍数可能超出显卡的纹理上限。
         * 倍数压到画布最长边刚好放得下为止，大不了这一层没那么清晰。
         */
        const longest = Math.max(this._canvasNativeSize[0], this._canvasNativeSize[1]);
        if (longest > 0) {
            quality = Math.max(1, Math.min(quality, this._maxTextureSize / longest));
        }
        if (this.renderQuality === quality) {
            return;
        }
        this.renderQuality = quality;
        this._setCanvasSize([
            Math.round(this._canvasNativeSize[0] * quality),
            Math.round(this._canvasNativeSize[1] * quality)
        ]);
    }

    /**
     * If there have been pen operations that have dirtied the canvas, update
     * now before someone wants to use our silhouette.
     */
    updateSilhouette () {
        if (this._silhouetteDirty) {
            this._renderer.enterDrawRegion(this._usePenBufferDrawRegionId);
            // Sample the framebuffer's pixels into the silhouette instance
            const gl = this._renderer.gl;
            gl.readPixels(
                0, 0,
                this._size[0], this._size[1],
                gl.RGBA, gl.UNSIGNED_BYTE, this._silhouettePixels
            );

            this._silhouetteImageData.data.set(this._silhouettePixels);
            this._silhouette.update(this._silhouetteImageData, true /* isPremultiplied */);

            this._silhouetteDirty = false;
        }
    }
}

module.exports = PenSkin;
