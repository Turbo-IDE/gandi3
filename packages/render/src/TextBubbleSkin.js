const twgl = require('twgl.js');

const CanvasMeasurementProvider = require('./util/canvas-measurement-provider');
const Skin = require('./Skin');

let _TextWrapper;
const getTextWrapper = () => {
    if (!_TextWrapper) {
        // eslint-disable-next-line global-require
        _TextWrapper = require('./util/text-wrapper');
    }
    return _TextWrapper;
};

const BubbleStyle = {
    MAX_LINE_WIDTH: 170, // Maximum width, in Scratch pixels, of a single line of text

    MIN_WIDTH: 50, // Minimum width, in Scratch pixels, of a text bubble
    STROKE_WIDTH: 4, // Thickness of the stroke around the bubble. Only half's visible because it's drawn under the fill
    PADDING: 10, // Padding around the text area
    CORNER_RADIUS: 16, // Radius of the rounded corners
    TAIL_HEIGHT: 12, // Height of the speech bubble's "tail". Probably should be a constant.

    FONT: 'Helvetica', // Font to render the text with
    FONT_SIZE: 14, // Font size, in Scratch pixels
    FONT_HEIGHT_RATIO: 0.9, // Height, in Scratch pixels, of the text, as a proportion of the font's size
    LINE_HEIGHT: 16, // Spacing between each line of text

    COLORS: {
        BUBBLE_FILL: 'white',
        BUBBLE_STROKE: 'rgba(0, 0, 0, 0.15)',
        TEXT_FILL: '#575E75'
    }
};

/**
 * 对话框的几种预设（「将对话框样式设为 [ ]」）。
 *
 * radius 是圆角半径；null 表示半高（胶囊形）。stroke 为 null 时不描边。颜色都能被
 * 「将对话框 [背景/文字/边框] 颜色设为」单独覆盖。
 */
const BUBBLE_PRESETS = {
    default: {radius: BubbleStyle.CORNER_RADIUS, fill: 'white', stroke: 'rgba(0, 0, 0, 0.15)', text: '#575E75'},
    rounded: {radius: null, fill: 'white', stroke: 'rgba(0, 0, 0, 0.15)', text: '#575E75'},
    square: {radius: 0, fill: 'white', stroke: 'rgba(0, 0, 0, 0.15)', text: '#575E75'},
    borderless: {radius: BubbleStyle.CORNER_RADIUS, fill: 'white', stroke: null, text: '#575E75'},
    dark: {radius: BubbleStyle.CORNER_RADIUS, fill: '#2b2f3a', stroke: 'rgba(255, 255, 255, 0.2)', text: '#ffffff'}
};

class TextBubbleSkin extends Skin {
    /** 对话气泡没有「脚」：按行遮挡的地图层不拿它排序（tilemap/TilemapRenderer.js 的 sortRows）。 */
    get isBubble () {
        return true;
    }

    /**
     * Create a new text bubble skin.
     * @param {!int} id - The ID for this Skin.
     * @param {!RenderWebGL} renderer - The renderer which will use this skin.
     * @constructor
     * @extends Skin
     */
    constructor (id, renderer) {
        super(id);

        /** @type {RenderWebGL} */
        this._renderer = renderer;

        /** @type {HTMLCanvasElement} */
        this._canvas = document.createElement('canvas');

        /** @type {Array<number>} */
        this._size = [0, 0];

        /** @type {number} */
        this._renderedScale = 0;

        /** @type {boolean} 纹理换过、轮廓还是旧的（轮廓有人问才读，见 updateSilhouette） */
        this._silhouetteStale = true;

        /** @type {Array<string>} */
        this._lines = [];

        /** @type {object} */
        this._textAreaSize = {width: 0, height: 0};

        /** @type {string} */
        this._bubbleType = '';

        /** @type {boolean} */
        this._pointsLeft = false;

        /** @type {boolean} */
        this._textDirty = true;

        /** @type {boolean} */
        this._textureDirty = true;

        /**
         * 样式：预设名加三个可选的颜色覆盖。
         * @type {{preset: string, fill: ?string, text: ?string, stroke: ?string}}
         */
        this._style = {preset: 'default', fill: null, text: null, stroke: null};

        this.measurementProvider = new CanvasMeasurementProvider(this._canvas.getContext('2d'));
        this.textWrapper = new (getTextWrapper())(this.measurementProvider);

        this._restyleCanvas();
    }

    /**
     * Dispose of this object. Do not use it after calling this method.
     */
    /** The context came back: the bubble is drawn again the next time it is asked for. */
    restoreContext () {
        super.restoreContext();
        this._textureDirty = true;
    }

    dispose () {
        if (this._texture) {
            this._renderer.gl.deleteTexture(this._texture);
            this._texture = null;
        }
        this._canvas = null;
        super.dispose();
    }

    /**
     * @return {Array<number>} the dimensions, in Scratch units, of this skin.
     */
    get size () {
        if (this._textDirty) {
            this._reflowLines();
        }
        return this._size;
    }

    /**
     * Set parameters for this text bubble.
     * @param {!string} type - either "say" or "think".
     * @param {!string} text - the text for the bubble.
     * @param {!boolean} pointsLeft - which side the bubble is pointing.
     */
    setTextBubble (type, text, pointsLeft) {
        this._text = text;
        this._bubbleType = type;
        this._pointsLeft = pointsLeft;

        this._textDirty = true;
        this._textureDirty = true;
        this.emit(Skin.Events.WasAltered);
    }

    /**
     * 设置对话框样式。和上一次一样时什么都不做，免得每次说话都重画一遍。
     * @param {?object} style {preset, fill, text, stroke}；null 回到默认。
     */
    setBubbleStyle (style) {
        const next = style || {};
        const preset = BUBBLE_PRESETS[next.preset] ? next.preset : 'default';
        const fill = next.fill || null;
        const text = next.text || null;
        const stroke = next.stroke || null;
        const cur = this._style;
        if (cur.preset === preset && cur.fill === fill && cur.text === text && cur.stroke === stroke) {
            return;
        }
        this._style = {preset, fill, text, stroke};
        this._textureDirty = true;
        this.emit(Skin.Events.WasAltered);
    }

    /**
     * Re-style the canvas after resizing it. This is necessary to ensure proper text measurement.
     */
    _restyleCanvas () {
        this._canvas.getContext('2d').font = `${BubbleStyle.FONT_SIZE}px ${BubbleStyle.FONT}, sans-serif`;
    }

    /**
     * Update the array of wrapped lines and the text dimensions.
     */
    _reflowLines () {
        this._lines = this.textWrapper.wrapText(BubbleStyle.MAX_LINE_WIDTH, this._text);

        // Measure width of longest line to avoid extra-wide bubbles
        let longestLineWidth = 0;
        for (const line of this._lines) {
            longestLineWidth = Math.max(longestLineWidth, this.measurementProvider.measureText(line));
        }

        // Calculate the canvas-space sizes of the padded text area and full text bubble
        const paddedWidth = Math.max(longestLineWidth, BubbleStyle.MIN_WIDTH) + (BubbleStyle.PADDING * 2);
        const paddedHeight = (BubbleStyle.LINE_HEIGHT * this._lines.length) + (BubbleStyle.PADDING * 2);

        this._textAreaSize.width = paddedWidth;
        this._textAreaSize.height = paddedHeight;

        this._size[0] = paddedWidth + BubbleStyle.STROKE_WIDTH;
        this._size[1] = paddedHeight + BubbleStyle.STROKE_WIDTH + BubbleStyle.TAIL_HEIGHT;

        this._textDirty = false;
    }

    /**
     * Render this text bubble at a certain scale, using the current parameters, to the canvas.
     * @param {number} scale The scale to render the bubble at
     */
    _renderTextBubble (scale) {
        const ctx = this._canvas.getContext('2d');

        if (this._textDirty) {
            this._reflowLines();
        }

        // Calculate the canvas-space sizes of the padded text area and full text bubble
        const paddedWidth = this._textAreaSize.width;
        const paddedHeight = this._textAreaSize.height;

        // Resize the canvas to the correct screen-space size
        this._canvas.width = Math.ceil(this._size[0] * scale);
        this._canvas.height = Math.ceil(this._size[1] * scale);
        this._restyleCanvas();

        // Reset the transform before clearing to ensure 100% clearage
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);

        ctx.scale(scale, scale);
        ctx.translate(BubbleStyle.STROKE_WIDTH * 0.5, BubbleStyle.STROKE_WIDTH * 0.5);

        // If the text bubble points leftward, flip the canvas
        ctx.save();
        if (this._pointsLeft) {
            ctx.scale(-1, 1);
            ctx.translate(-paddedWidth, 0);
        }

        const preset = BUBBLE_PRESETS[this._style.preset] || BUBBLE_PRESETS.default;
        const radius = preset.radius === null ? paddedHeight / 2 : preset.radius;
        // 尾巴挂在右下角那段圆角的起点上；直角时没有这段圆角，尾巴要往里收一点，
        // 不然贴着边看起来是从角上长出来的
        const tailInset = Math.max(radius, BubbleStyle.CORNER_RADIUS);

        // Draw the bubble's rounded borders
        ctx.beginPath();
        ctx.moveTo(radius, paddedHeight);
        ctx.arcTo(0, paddedHeight, 0, paddedHeight - radius, radius);
        ctx.arcTo(0, 0, paddedWidth, 0, radius);
        ctx.arcTo(paddedWidth, 0, paddedWidth, paddedHeight, radius);
        ctx.arcTo(paddedWidth, paddedHeight, paddedWidth - radius, paddedHeight, radius);
        ctx.lineTo(paddedWidth - tailInset, paddedHeight);

        // Translate the canvas so we don't have to do a bunch of width/height arithmetic
        ctx.save();
        ctx.translate(paddedWidth - tailInset, paddedHeight);

        // Draw the bubble's "tail"
        if (this._bubbleType === 'say') {
            // For a speech bubble, draw one swoopy thing
            ctx.bezierCurveTo(0, 4, 4, 8, 4, 10);
            ctx.arcTo(4, 12, 2, 12, 2);
            ctx.bezierCurveTo(-1, 12, -11, 8, -16, 0);

            ctx.closePath();
        } else {
            // For a thinking bubble, draw a partial circle attached to the bubble...
            ctx.arc(-16, 0, 4, 0, Math.PI);

            ctx.closePath();

            // and two circles detached from it
            ctx.moveTo(-7, 7.25);
            ctx.arc(-9.25, 7.25, 2.25, 0, Math.PI * 2);

            ctx.moveTo(0, 9.5);
            ctx.arc(-1.5, 9.5, 1.5, 0, Math.PI * 2);
        }

        // Un-translate the canvas and fill + stroke the text bubble
        ctx.restore();

        const stroke = this._style.stroke || preset.stroke;
        ctx.fillStyle = this._style.fill || preset.fill;
        if (stroke) {
            ctx.strokeStyle = stroke;
            ctx.lineWidth = BubbleStyle.STROKE_WIDTH;
            ctx.stroke();
        }
        ctx.fill();

        // Un-flip the canvas if it was flipped
        ctx.restore();

        // Draw each line of text
        ctx.fillStyle = this._style.text || preset.text;
        ctx.font = `${BubbleStyle.FONT_SIZE}px ${BubbleStyle.FONT}, sans-serif`;
        const lines = this._lines;
        for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
            const line = lines[lineNumber];
            ctx.fillText(
                line,
                BubbleStyle.PADDING,
                BubbleStyle.PADDING + (BubbleStyle.LINE_HEIGHT * lineNumber) +
                    (BubbleStyle.FONT_HEIGHT_RATIO * BubbleStyle.FONT_SIZE)
            );
        }

        this._renderedScale = scale;
    }

    /**
     * 轮廓有人问（碰撞、取色、凸包）时才从画布读：气泡换字、换缩放时只上传纹理，不读回。
     * @param {Array<number>} [scale] - 缩放，和 getTexture 一样。
     */
    updateSilhouette (scale = [100, 100]) {
        this.getTexture(scale);
        if (!this._silhouetteStale) return;
        const canvas = this._canvas;
        if (!canvas.width || !canvas.height) return;
        this._silhouetteStale = false;
        this._silhouette.update(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height));
    }

    /**
     * @param {Array<number>} scale - The scaling factors to be used, each in the [0,100] range.
     * @return {WebGLTexture} The GL texture representation of this skin when drawing at the given scale.
     */
    getTexture (scale) {
        // The texture only ever gets uniform scale. Take the larger of the two axes.
        const scaleMax = scale ? Math.max(Math.abs(scale[0]), Math.abs(scale[1])) : 100;
        const requestedScale = scaleMax / 100;

        // If we already rendered the text bubble at this scale, we can skip re-rendering it.
        if (this._textureDirty || this._renderedScale !== requestedScale) {
            this._renderTextBubble(requestedScale);
            this._textureDirty = false;

            const gl = this._renderer.gl;

            if (this._texture === null) {
                const textureOptions = {
                    auto: false,
                    wrap: gl.CLAMP_TO_EDGE
                };

                this._texture = twgl.createTexture(gl, textureOptions);
            }

            // 直接传画布：以前先 getImageData 再按 ImageData 预乘上传，每换一次字都整张读回一遍
            gl.bindTexture(gl.TEXTURE_2D, this._texture);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this._canvas);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            this._silhouetteStale = true;
        }

        return this._texture;
    }
}

module.exports = TextBubbleSkin;
