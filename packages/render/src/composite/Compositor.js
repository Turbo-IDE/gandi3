/* eslint-disable camelcase */
const twgl = require('twgl.js');

const ShaderManager = require('../ShaderManager');

/**
 * 舞台合成：造型里带混合模式、背景模糊的图层，和它后面已经画好的一切合成 —— 背景、画在前面
 * 的角色、同一张造型里画在它下面的图层都算。方案见 gandi-gui-3.0/docs/stage-compositing-design.md
 * 第 3 节。
 *
 * 皮肤把一张合成造型拆成按绘制顺序排好的几遍（Skin.getCompositePasses），这里一遍一遍画，每一遍
 * 都带着这个角色原本的特效（颜色、幽灵……）和光照：
 *
 *   - normal、没有背景模糊：换上这一遍的纹理，照常画。
 *   - multiply：blendFunc(DST_COLOR, ONE_MINUS_SRC_ALPHA)；目标是 8 位的时候 screen 也走固定管线：
 *     blendFunc(ONE, ONE_MINUS_SRC_COLOR)。背景不透明时这两个就是规范里的公式，一点误差都没有。
 *   - 其余（别的混合、带背景模糊、浮点目标上的 screen）：把这一遍在目标帧缓冲里的包围盒（背景模糊
 *     再外扩 3σ）拷进一张只增不减的草稿纹理；要模糊的，先 2×2 逐级降采样、再在低分辨率上做两遍
 *     一维高斯；然后用合成着色器（sprite.frag 的 ENABLE_composite）关掉混合直接写结果：
 *         Cb' = mix(Cb, 模糊后的 Cb, 遮罩覆盖率)
 *         结果 = (1 − αs)·Cb' + αs·B(Cb', cs)        cs 是去预乘的源色
 *     三个目标（this.fbo、光照的浮点场景目标、默认帧缓冲）都是不透明的，所以直接写是精确的。
 *
 * 只由 RenderWebGL._drawThese 调，而且只在 draw() 的主绘制带着 opts.composite、并且场上有合成造型
 * （renderer._compositeSkinCount > 0）的时候。碰颜色、图章、取色这些查询照旧画整张造型。
 *
 * 草稿纹理和模糊用的目标按需建、只增不减；上下文丢了由 forgetContext 忘掉，用时再建。
 */

/**
 * 混合模式的编号，和 sprite.frag 里 compositeBlend 的分支一一对应。
 * 没有原型：`MODES[名字] || 0` 查不到的一律当 normal。
 * @type {Object<string, number>}
 */
const MODES = Object.freeze(Object.assign(Object.create(null), {
    'normal': 0,
    'multiply': 1,
    'screen': 2,
    'overlay': 3,
    'darken': 4,
    'lighten': 5,
    'color-dodge': 6,
    'color-burn': 7,
    'hard-light': 8,
    'soft-light': 9,
    'difference': 10,
    'exclusion': 11,
    'hue': 12,
    'saturation': 13,
    'color': 14,
    'luminosity': 15
}));

const NORMAL = MODES.normal;
const MULTIPLY = MODES.multiply;
const SCREEN = MODES.screen;

const GHOST_MASK = ShaderManager.EFFECT_INFO.ghost.mask;
const LIT_MASK = ShaderManager.EXTRA_EFFECT_INFO.lit.mask;
const COMPOSITE_MASK = ShaderManager.EXTRA_EFFECT_INFO.composite.mask;
const NINE_SLICE_MASK = ShaderManager.EXTRA_EFFECT_INFO.nineSlice.mask;
const TILE_MASK = ShaderManager.EXTRA_EFFECT_INFO.tile.mask;

/** 帧缓冲像素里的 σ 小于它就当没有模糊：肉眼看不出来，不值得拷一次、糊四遍。 */
const MIN_SIGMA = 0.25;

/**
 * 低分辨率上的 σ 最多几个纹素：降采样的倍数按它挑。越小降得越狠，放大回去时线性插值的误差越大。
 */
const MAX_LOW_SIGMA = 3;

/**
 * 高斯核每边的采样数，和 BLUR_GAUSS_FRAGMENT 里的循环一致：3 × MAX_LOW_SIGMA，覆盖 3σ。
 * 循环次数写死，D3D 下的 ANGLE 才展得开。
 */
const GAUSS_RADIUS = 3 * MAX_LOW_SIGMA;

/** 降采样最多缩到几分之一。再大的 σ 就让高斯核截短一点，糊得略轻。 */
const MAX_DOWNSAMPLE = 64;

/** 草稿纹理和模糊目标的边长按这个粒度往上取整，免得每差一个像素就重建一次。 */
const SIZE_STEP = 128;

/* 模糊用的几段着色器，GLSL ES 1.00：WebGL 1 上也要能跑（那时所有角色直接画进默认帧缓冲）。 */

const PRECISION = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
varying highp vec2 v_pos;
#else
precision mediump float;
varying mediump vec2 v_pos;
#endif
`;

/*
 * 铺满视口的一个方块（渲染器自己的 a_position，±0.5），v_pos 是输出纹理里的纹素坐标：
 * 片元中心正好是 i + 0.5。
 */
const BLUR_VERTEX = `${PRECISION}
attribute vec2 a_position;
uniform vec2 u_outSize;
void main() {
    v_pos = (a_position + 0.5) * u_outSize;
    gl_Position = vec4(a_position * 2.0, 0.0, 1.0);
}
`;

/*
 * 2×2 降采样：四个源纹素中心各取一次再平均。取的都是纹素中心，所以源纹理用 NEAREST（草稿纹理）
 * 还是 LINEAR（模糊目标）都一样准。越过有效区域的一律夹回边上（边缘外延，和浏览器的
 * backdrop-filter 在视口边上的做法一样）。
 */
const BLUR_DOWN_FRAGMENT = `${PRECISION}
uniform sampler2D u_source;
uniform vec2 u_texel;
uniform vec2 u_max;
vec4 tap (vec2 at) {
    return texture2D(u_source, clamp(at, vec2(0.5), u_max) * u_texel);
}
void main() {
    vec2 c = v_pos * 2.0;
    gl_FragColor = 0.25 * (tap(c + vec2(-0.5, -0.5)) + tap(c + vec2(0.5, -0.5)) +
        tap(c + vec2(-0.5, 0.5)) + tap(c + vec2(0.5, 0.5)));
}
`;

/* 一维高斯，沿 u_dir 走 ±GAUSS_RADIUS 个纹素，权重现算、再归一。 */
const BLUR_GAUSS_FRAGMENT = `${PRECISION}
uniform sampler2D u_source;
uniform vec2 u_texel;
uniform vec2 u_max;
uniform vec2 u_dir;
uniform float u_sigma;
void main() {
    float k = -0.5 / (u_sigma * u_sigma);
    vec4 sum = vec4(0.0);
    float total = 0.0;
    for (int i = -${GAUSS_RADIUS}; i <= ${GAUSS_RADIUS}; i++) {
        float x = float(i);
        float w = exp(k * x * x);
        sum += texture2D(u_source, clamp(v_pos + u_dir * x, vec2(0.5), u_max) * u_texel) * w;
        total += w;
    }
    gl_FragColor = sum / total;
}
`;

class Compositor {
    /**
     * @param {RenderWebGL} renderer The renderer it draws for.
     */
    constructor (renderer) {
        this._renderer = renderer;
        this._gl = renderer._gl;
        const gl = this._gl;
        /** @type {boolean} */
        this._webgl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;

        /**
         * 拷背景用的草稿纹理，按目标格式各一张：{texture, width, height}。
         * @type {Object<string, ?object>}
         */
        this._scratch = {rgba8: null, rgb8: null, rgba16f: null};

        /**
         * 模糊时来回画的两张目标，8 位一对、浮点一对：[{texture, framebuffer, width, height}, …]。
         * @type {Object<string, ?Array<object>>}
         */
        this._blurTargets = {rgba8: null, rgba16f: null};

        /** 模糊的两个程序；null 是还没建，false 是建不出来。 */
        this._blurPrograms = null;

        /** 上一遍用的程序，同一个角色连着几遍时省掉重设属性。 */
        this._program = null;

        // 每遍都要改的几组 uniform，复用同一份数组（setUniforms 当场就上传了）。
        this._map = new Float32Array(4);
        this._blurMap = new Float32Array(4);
        this._blurClamp = new Float32Array(4);
        this._rect = {x: 0, y: 0, w: 0, h: 0};
        this._passUniforms = {
            u_outSize: new Float32Array(2),
            u_source: null,
            u_texel: new Float32Array(2),
            u_max: new Float32Array(2),
            u_dir: new Float32Array(2),
            u_sigma: 1
        };
    }

    /**
     * 上下文丢了又回来：原来的纹理、帧缓冲、程序都已经不在了，只忘掉不删（删旧上下文的对象
     * 会报错），用的时候再建。
     */
    forgetContext () {
        this._scratch = {rgba8: null, rgb8: null, rgba16f: null};
        this._blurTargets = {rgba8: null, rgba16f: null};
        this._blurPrograms = null;
        this._program = null;
    }

    /**
     * 按几遍画一个合成造型的角色。
     * @param {Drawable} drawable The drawable.
     * @param {Array<object>} passes 皮肤给的几遍，{texture, mode, backdropBlur, mask}。
     * @param {Array<number>} drawableScale 它在帧缓冲里的缩放（百分比），和取纹理用的同一个。
     * @param {module:twgl/m4.Mat4} projection 这一次绘制的投影。
     * @param {ShaderManager.DRAW_MODE} drawMode 绘制方式（只会是 default）。
     * @param {object} opts _drawThese 的参数。
     * @param {object} target opts.composite：{framebuffer, width, height, format}。
     * @param {boolean} lit 这一遍开着光照（画进浮点场景目标）。
     * @returns {boolean} false 表示这里画不了（绑着的不是 target 那个帧缓冲），调用方照常画整张。
     */
    drawDrawable (drawable, passes, drawableScale, projection, drawMode, opts, target, lit) {
        const renderer = this._renderer;
        const gl = this._gl;
        /*
         * 别处借了主绘制的参数、往自己的帧缓冲里画：从那里拷不到对的背景，画完也绑不回去。
         * 退回整张造型。绑定是浏览器那边记着的，读它不用等 GPU。
         */
        if (gl.getParameter(gl.FRAMEBUFFER_BINDING) !== target.framebuffer ||
            (this._webgl2 && gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) !== target.framebuffer)) {
            return false;
        }

        const skin = drawable.skin;
        let effectBits = drawable.enabledEffects;
        effectBits &= Object.prototype.hasOwnProperty.call(opts, 'effectMask') ? opts.effectMask : effectBits;
        const own = drawable.getUniforms();
        // 幽灵 100：什么都不画。背景模糊也跟着没了（覆盖率乘着幽灵，见 sprite.frag），两边是连续的。
        if ((effectBits & GHOST_MASK) !== 0 && own.u_ghost === 0) return true;

        // 和 _drawThese 里一个角色的 uniform 同样的顺序拼：特效、皮肤、角色、光照、调用方的。
        const uniforms = {};
        if (drawable.enabledExtraEffect !== 0) {
            effectBits |= drawable.enabledExtraEffect;
            drawable.injectExtraEffectUniforms(uniforms);
        }
        const litMask = lit ? LIT_MASK : 0;
        const drawProjection = drawable.customizedProjection && drawMode !== ShaderManager.DRAW_MODE.straightAlpha ?
            drawable.customizedProjection : projection;
        uniforms.u_projectionMatrix = drawProjection;
        uniforms.u_skin = null;
        uniforms.u_skinSize = skin.size;
        Object.assign(uniforms, own);
        if (lit) {
            Object.assign(uniforms, renderer.lighting.uniformsFor(drawable));
        }
        if (opts.extraUniforms) {
            Object.assign(uniforms, opts.extraUniforms);
        }

        // 像被画过一样记下这个尺寸（剪影跟着取纹理的尺寸走，见 SVGSkin._noteLevel），但不要整张
        // 造型的纹理：画的是切片。
        if (typeof skin.noteTextureRequest === 'function') {
            skin.noteTextureRequest(drawableScale);
        }
        const minMag = skin.useNearest(drawableScale, drawable) ? gl.NEAREST : gl.LINEAR;

        // 九宫格、平铺会把方块放大，包围盒要跟着放大。
        let extentX = 1;
        let extentY = 1;
        const extra = drawable.enabledExtraEffect;
        if ((extra & NINE_SLICE_MASK) !== 0 && uniforms.u_nineSliceMode && uniforms.u_nineSliceScale) {
            extentX *= Math.abs(Number(uniforms.u_nineSliceScale[0])) || 1;
            extentY *= Math.abs(Number(uniforms.u_nineSliceScale[1])) || 1;
        }
        if ((extra & TILE_MASK) !== 0 && uniforms.u_tileSize) {
            extentX *= Math.abs(Number(uniforms.u_tileSize[0])) || 1;
            extentY *= Math.abs(Number(uniforms.u_tileSize[1])) || 1;
        }

        renderer._doExitDrawRegion();
        renderer._regionId = null;
        this._program = null;
        const stats = renderer._compositeStats;
        stats.drawables++;
        const hdr = target.format === 'rgba16f';

        for (let i = 0; i < passes.length; i++) {
            const pass = passes[i];
            if (!pass || !pass.texture) continue;
            stats.passes++;
            const mode = MODES[pass.mode] || NORMAL;
            const sigma = pass.backdropBlur > 0 ?
                this._sigmaPixels(drawable, pass.backdropBlur, drawProjection, target) : 0;
            uniforms.u_skin = pass.texture;
            renderer._setTextureMinMag(pass.texture, minMag);
            if (sigma < MIN_SIGMA && (mode === NORMAL || mode === MULTIPLY || (mode === SCREEN && !hdr))) {
                stats.fixed++;
                this._drawFixed(mode, uniforms, drawMode, effectBits, litMask);
            } else if (!this._drawShaded(pass, mode, sigma, uniforms, drawMode, effectBits, litMask, minMag,
                own.u_modelMatrix, drawProjection, target, extentX, extentY)) {
                // 合成着色器编不出来：这一遍照 normal 画，总比不见了好。
                this._drawFixed(NORMAL, uniforms, drawMode, effectBits, litMask);
            }
        }
        return true;
    }

    /**
     * 这个角色用的精灵程序；开光照的编不出来就退回不受光的，和 _drawThese 一样。
     * @param {ShaderManager.DRAW_MODE} drawMode 绘制方式。
     * @param {number} bits 特效位（已经带上光照位）。
     * @param {number} litMask 光照位，没开光照是 0。
     * @returns {?ProgramInfo} 程序，或者 null。
     * @private
     */
    _spriteShader (drawMode, bits, litMask) {
        const shaders = this._renderer._shaderManager;
        let shader = shaders.getShader(drawMode, bits | litMask);
        if (!shader && litMask) {
            shader = shaders.getShader(drawMode, bits & ~litMask);
        }
        return shader;
    }

    /**
     * 画渲染器那个方块。
     * @param {ProgramInfo} shader 程序。
     * @param {object} uniforms 它的 uniform。
     * @private
     */
    _drawQuad (shader, uniforms) {
        const gl = this._gl;
        const bufferInfo = this._renderer._bufferInfo;
        if (this._program !== shader) {
            gl.useProgram(shader.program);
            twgl.setBuffersAndAttributes(gl, shader, bufferInfo);
            this._program = shader;
        }
        twgl.setUniforms(shader, uniforms);
        twgl.drawBufferInfo(gl, bufferInfo, gl.TRIANGLES);
    }

    /**
     * 固定管线能精确做的几遍：normal、multiply、8 位目标上的 screen。
     * @param {number} mode 混合模式编号。
     * @param {object} uniforms 这一遍的 uniform。
     * @param {ShaderManager.DRAW_MODE} drawMode 绘制方式。
     * @param {number} bits 特效位。
     * @param {number} litMask 光照位。
     * @private
     */
    _drawFixed (mode, uniforms, drawMode, bits, litMask) {
        const gl = this._gl;
        const shader = this._spriteShader(drawMode, bits, litMask);
        if (!shader) return;
        // 源色是预乘的：multiply 是 Cs·Cb + (1 − αs)·Cb，screen 是 Cs + (1 − Cs)·Cb。
        if (mode === MULTIPLY) {
            gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
        } else if (mode === SCREEN) {
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
        }
        this._drawQuad(shader, uniforms);
        if (mode !== NORMAL) {
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        }
    }

    /**
     * 要看背景的一遍：拷背景、按需模糊、用合成着色器写结果。
     * @param {object} pass 这一遍。
     * @param {number} mode 混合模式编号。
     * @param {number} sigma 背景模糊的 σ，帧缓冲像素；小于 MIN_SIGMA 是不模糊。
     * @param {object} uniforms 这一遍的 uniform。
     * @param {ShaderManager.DRAW_MODE} drawMode 绘制方式。
     * @param {number} bits 特效位。
     * @param {number} litMask 光照位。
     * @param {number} minMag 造型纹理的过滤方式，遮罩跟着用。
     * @param {Float32Array} matrix 角色的模型矩阵。
     * @param {module:twgl/m4.Mat4} projection 投影。
     * @param {object} target 目标。
     * @param {number} extentX 方块在 x 上被特效放大了几倍。
     * @param {number} extentY 方块在 y 上被特效放大了几倍。
     * @returns {boolean} false 表示合成着色器没有，调用方退回普通画法。
     * @private
     */
    _drawShaded (pass, mode, sigma, uniforms, drawMode, bits, litMask, minMag, matrix, projection, target,
        extentX, extentY) {
        const gl = this._gl;
        const renderer = this._renderer;
        const shader = this._spriteShader(drawMode, bits | COMPOSITE_MASK, litMask);
        if (!shader) return false;
        const blur = sigma >= MIN_SIGMA;
        // 降采样的倍数：让低分辨率上的 σ 不超过 MAX_LOW_SIGMA 个纹素（GAUSS_RADIUS 覆盖 3σ）。
        let down = 1;
        if (blur) {
            while (down < MAX_DOWNSAMPLE && sigma / down > MAX_LOW_SIGMA) down *= 2;
        }
        // 背景模糊要把 3σ 以内的背景都拷进来，形状边上才糊得对。
        const margin = blur ? Math.ceil(3 * sigma) + 1 : 1;
        const rect = this._passRect(matrix, projection, target, extentX, extentY, margin, down);
        if (rect === null) return true;
        const scratch = this._scratchTexture(target.format, rect.w, rect.h);
        if (!scratch) return false;

        const stats = renderer._compositeStats;
        stats.shaded++;
        stats.copiedPixels += rect.w * rect.h;
        gl.bindTexture(gl.TEXTURE_2D, scratch.texture);
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, rect.x, rect.y, rect.w, rect.h);

        // 片元在草稿纹理里的坐标 = 裁剪坐标 × xy + zw（顶点着色器里算，见 sprite.vert）。
        const map = this._map;
        map[0] = target.width / (2 * scratch.width);
        map[1] = target.height / (2 * scratch.height);
        map[2] = ((target.width / 2) - rect.x) / scratch.width;
        map[3] = ((target.height / 2) - rect.y) / scratch.height;
        uniforms.u_compositeMap = map;
        uniforms.u_compositeBackdrop = scratch.texture;
        uniforms.u_compositeMode = mode;

        const blurMap = this._blurMap;
        const blurClamp = this._blurClamp;
        let blurred = null;
        if (blur) {
            blurred = this._blur(scratch, rect, sigma, down, target.format === 'rgba16f');
            // 模糊画在自己的目标里，绑回来。
            gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
            gl.viewport(0, 0, target.width, target.height);
            this._program = null;
        }
        if (blurred) {
            stats.blurred++;
            // 草稿纹理坐标 → 低分辨率模糊纹理坐标：同一块区域，每个纹素是 down 个像素。
            blurMap[0] = scratch.width / (down * blurred.width);
            blurMap[1] = scratch.height / (down * blurred.height);
            blurClamp[0] = 0.5 / blurred.width;
            blurClamp[1] = 0.5 / blurred.height;
            blurClamp[2] = (blurred.w - 0.5) / blurred.width;
            blurClamp[3] = (blurred.h - 0.5) / blurred.height;
            uniforms.u_compositeBlurred = blurred.texture;
            // 没给遮罩就拿这一遍自己的 alpha 当覆盖率。
            const mask = pass.mask || pass.texture;
            if (mask !== pass.texture) renderer._setTextureMinMag(mask, minMag);
            uniforms.u_compositeMask = mask;
            uniforms.u_compositeBlur = 1;
        } else {
            // 不模糊：两个取样器也得绑着能用的纹理（绑着目标自己的附件就成了反馈环）。
            blurMap[0] = 1;
            blurMap[1] = 1;
            blurClamp[0] = 0;
            blurClamp[1] = 0;
            blurClamp[2] = 1;
            blurClamp[3] = 1;
            uniforms.u_compositeBlurred = scratch.texture;
            uniforms.u_compositeMask = pass.texture;
            uniforms.u_compositeBlur = 0;
        }
        uniforms.u_compositeBlurMap = blurMap;
        uniforms.u_compositeBlurClamp = blurClamp;

        gl.disable(gl.BLEND);
        this._drawQuad(shader, uniforms);
        gl.enable(gl.BLEND);
        return true;
    }

    /**
     * 背景模糊的 σ 换算成帧缓冲像素：造型坐标 × 角色大小 × 每个舞台单位几个帧缓冲像素（投影里
     * 带着镜头缩放）。x、y 缩放不一样时取几何平均，模糊只能是圆的。
     * @param {Drawable} drawable The drawable.
     * @param {number} backdropBlur 造型坐标里的 σ。
     * @param {module:twgl/m4.Mat4} projection 投影。
     * @param {object} target 目标。
     * @returns {number} 帧缓冲像素里的 σ。
     * @private
     */
    _sigmaPixels (drawable, backdropBlur, projection, target) {
        const s = drawable._scale;
        const scale = Math.sqrt(Math.abs(s[0] * s[1])) / 100;
        const halfWidth = target.width / 2;
        const halfHeight = target.height / 2;
        const unitX = Math.hypot(projection[0] * halfWidth, projection[1] * halfHeight);
        const unitY = Math.hypot(projection[4] * halfWidth, projection[5] * halfHeight);
        return backdropBlur * scale * Math.sqrt(unitX * unitY);
    }

    /**
     * 这一遍在目标帧缓冲里的包围盒，按整像素，外扩 margin，夹在目标里。要降采样的，左下角对齐到
     * down 的整数倍：低分辨率的格子钉在帧缓冲上，角色挪一个像素模糊不会跟着闪。
     * @param {Float32Array} matrix 模型矩阵。
     * @param {module:twgl/m4.Mat4} p 投影。
     * @param {object} target 目标。
     * @param {number} extentX 方块在 x 上放大几倍。
     * @param {number} extentY 方块在 y 上放大几倍。
     * @param {number} margin 外扩几个像素。
     * @param {number} down 降采样倍数。
     * @returns {?object} {x, y, w, h}（复用同一个对象），整个在目标外面是 null。
     * @private
     */
    _passRect (matrix, p, target, extentX, extentY, margin, down) {
        const width = target.width;
        const height = target.height;
        let xMin = Infinity;
        let xMax = -Infinity;
        let yMin = Infinity;
        let yMax = -Infinity;
        let whole = false;
        for (let i = 0; i < 4; i++) {
            const px = ((i & 1) ? 0.5 : -0.5) * extentX;
            const py = ((i & 2) ? 0.5 : -0.5) * extentY;
            const wx = (matrix[0] * px) + (matrix[4] * py) + matrix[12];
            const wy = (matrix[1] * px) + (matrix[5] * py) + matrix[13];
            const wz = (matrix[2] * px) + (matrix[6] * py) + matrix[14];
            const ww = (matrix[3] * px) + (matrix[7] * py) + matrix[15];
            const cx = (p[0] * wx) + (p[4] * wy) + (p[8] * wz) + (p[12] * ww);
            const cy = (p[1] * wx) + (p[5] * wy) + (p[9] * wz) + (p[13] * ww);
            const cw = (p[3] * wx) + (p[7] * wy) + (p[11] * wz) + (p[15] * ww);
            if (!(cw > 0)) {
                // 角落跑到了镜头后面（不会是舞台自己的投影）：整个目标都拷。
                whole = true;
                break;
            }
            const sx = (((cx / cw) * 0.5) + 0.5) * width;
            const sy = (((cy / cw) * 0.5) + 0.5) * height;
            if (sx < xMin) xMin = sx;
            if (sx > xMax) xMax = sx;
            if (sy < yMin) yMin = sy;
            if (sy > yMax) yMax = sy;
        }
        let x0 = 0;
        let y0 = 0;
        let x1 = width;
        let y1 = height;
        if (!whole) {
            if (!Number.isFinite(xMin + xMax + yMin + yMax)) return null;
            x0 = Math.max(0, Math.floor(xMin) - margin);
            y0 = Math.max(0, Math.floor(yMin) - margin);
            x1 = Math.min(width, Math.ceil(xMax) + margin);
            y1 = Math.min(height, Math.ceil(yMax) + margin);
        }
        if (down > 1) {
            x0 -= x0 % down;
            y0 -= y0 % down;
        }
        if (x1 <= x0 || y1 <= y0) return null;
        const rect = this._rect;
        rect.x = x0;
        rect.y = y0;
        rect.w = x1 - x0;
        rect.h = y1 - y0;
        return rect;
    }

    /**
     * 目标格式对应的草稿纹理，至少这么大。只增不减。
     *
     * 拷贝的目标格式必须和源帧缓冲对得上：浮点场景目标只能拷进 RGBA16F，默认帧缓冲没有 alpha
     * （alpha: false）只能拷进 RGB。
     * @param {string} format 'rgba8' | 'rgb8' | 'rgba16f'。
     * @param {number} width 至少多宽。
     * @param {number} height 至少多高。
     * @returns {?object} {texture, width, height}。
     * @private
     */
    _scratchTexture (format, width, height) {
        const had = this._scratch[format];
        if (had && had.width >= width && had.height >= height) return had;
        const gl = this._gl;
        if (format === 'rgba16f' && !this._webgl2) return null;
        const w = Math.max(had ? had.width : 0, Math.ceil(width / SIZE_STEP) * SIZE_STEP);
        const h = Math.max(had ? had.height : 0, Math.ceil(height / SIZE_STEP) * SIZE_STEP);
        if (had) gl.deleteTexture(had.texture);
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        // 按纹素中心取，NEAREST 才一个像素都不会被邻居带偏：形状外面写回去的必须是原值。
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (format === 'rgba16f') {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
        } else if (format === 'rgb8') {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, w, h, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
        } else {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        }
        const scratch = {texture, width: w, height: h};
        this._scratch[format] = scratch;
        return scratch;
    }

    /**
     * 模糊来回画的一对目标，至少这么大。只增不减。8 位的背景（this.fbo 和默认帧缓冲）用 RGBA8，
     * 光照的浮点背景用 RGBA16F，亮过 1 的地方糊完还是亮过 1。
     * @param {boolean} hdr 浮点。
     * @param {number} width 至少多宽。
     * @param {number} height 至少多高。
     * @returns {?Array<object>} 两个 {texture, framebuffer, width, height}；建不出来是 null。
     * @private
     */
    _blurPair (hdr, width, height) {
        const key = hdr ? 'rgba16f' : 'rgba8';
        const had = this._blurTargets[key];
        if (had && had[0].width >= width && had[0].height >= height) return had;
        const gl = this._gl;
        const w = Math.max(had ? had[0].width : 0, Math.ceil(width / SIZE_STEP) * SIZE_STEP);
        const h = Math.max(had ? had[0].height : 0, Math.ceil(height / SIZE_STEP) * SIZE_STEP);
        if (had) {
            for (const t of had) {
                gl.deleteFramebuffer(t.framebuffer);
                gl.deleteTexture(t.texture);
            }
            this._blurTargets[key] = null;
        }
        const pair = [];
        for (let i = 0; i < 2; i++) {
            const texture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, texture);
            // 低分辨率的结果放大回去时靠线性插值抹平。
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            if (hdr) {
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
            } else {
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
            }
            const framebuffer = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
            pair.push({texture, framebuffer, width: w, height: h});
        }
        // 建的时候查一次（同步查询，只在建的时候付）。
        const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        if (!complete) {
            for (const t of pair) {
                gl.deleteFramebuffer(t.framebuffer);
                gl.deleteTexture(t.texture);
            }
            return null;
        }
        this._blurTargets[key] = pair;
        return pair;
    }

    /**
     * 模糊用的两个程序。
     * @returns {?object} {down, gauss}；编不出来是 null（以后也不再试）。
     * @private
     */
    _programs () {
        if (this._blurPrograms === null) {
            const gl = this._gl;
            const make = fragment => {
                try {
                    return twgl.createProgramInfo(gl, [BLUR_VERTEX, fragment]);
                } catch (e) {
                    return null;
                }
            };
            const down = make(BLUR_DOWN_FRAGMENT);
            const gauss = make(BLUR_GAUSS_FRAGMENT);
            this._blurPrograms = down && gauss ? {down, gauss} : false;
        }
        return this._blurPrograms || null;
    }

    /**
     * 把拷出来的背景糊一遍：2×2 逐级降采样到 1/down，再横竖两遍一维高斯。
     *
     * 降采样本身相当于一个 down 宽的方框滤波，放大回去的线性插值相当于一个 down 宽的三角滤波，
     * 它们的方差从要的 σ² 里扣掉，剩下的交给高斯：合起来仍然接近要的 σ。
     * @param {object} scratch 草稿纹理。
     * @param {object} rect 拷进来的区域（在草稿纹理的左下角）。
     * @param {number} sigma 帧缓冲像素里的 σ。
     * @param {number} down 降采样倍数（2 的幂）。
     * @param {boolean} hdr 浮点背景。
     * @returns {?object} {texture, width, height, w, h}：糊好的纹理、它的大小、有效区域的大小。
     * @private
     */
    _blur (scratch, rect, sigma, down, hdr) {
        const gl = this._gl;
        const programs = this._programs();
        if (!programs) return null;
        const firstWidth = down > 1 ? Math.ceil(rect.w / 2) : rect.w;
        const firstHeight = down > 1 ? Math.ceil(rect.h / 2) : rect.h;
        const pair = this._blurPair(hdr, firstWidth, firstHeight);
        if (!pair) return null;

        gl.disable(gl.BLEND);
        /*
         * 剪裁测试是画面上的状态，管不到这几张自己的目标：「裁剪与混合」扩展在角色绘制前打开它、
         * 按舞台像素设好剪裁框，带着它画模糊，低分辨率目标里只有框住的那一角被写，其余还是上一个
         * 角色糊过的旧画面，合成出来就是背景上一片别处的影子（反馈 #403）。模糊时关掉，画完复原，
         * 最后写回舞台的那一遍照旧被剪裁。
         */
        const scissor = gl.isEnabled(gl.SCISSOR_TEST);
        if (scissor) gl.disable(gl.SCISSOR_TEST);
        let source = scratch;
        let width = rect.w;
        let height = rect.h;
        let into = pair[0];
        let spare = pair[1];
        for (let level = down; level > 1; level /= 2) {
            const w = Math.ceil(width / 2);
            const h = Math.ceil(height / 2);
            this._blurPass(programs.down, into, w, h, source, width, height, 0, 0, 1);
            source = into;
            width = w;
            height = h;
            into = spare;
            spare = source;
        }
        let variance = sigma * sigma;
        if (down > 1) {
            variance -= (((down * down) - 1) / 12) + ((down * down) / 6);
        }
        const sigmaLow = Math.sqrt(Math.max(variance, 0.25)) / down;
        this._blurPass(programs.gauss, into, width, height, source, width, height, 1, 0, sigmaLow);
        // 竖着那遍写回另一张：降采样过的话它就是刚才的源，已经用完了。
        const out = source === scratch ? spare : source;
        this._blurPass(programs.gauss, out, width, height, into, width, height, 0, 1, sigmaLow);
        gl.enable(gl.BLEND);
        if (scissor) gl.enable(gl.SCISSOR_TEST);
        return {texture: out.texture, width: out.width, height: out.height, w: width, h: height};
    }

    /**
     * 模糊的一遍。
     * @param {ProgramInfo} program 程序。
     * @param {object} into 画进哪个目标。
     * @param {number} width 输出多宽。
     * @param {number} height 输出多高。
     * @param {object} source 从哪张纹理读（{texture, width, height}）。
     * @param {number} sourceWidth 源的有效宽度。
     * @param {number} sourceHeight 源的有效高度。
     * @param {number} dirX 高斯方向 x。
     * @param {number} dirY 高斯方向 y。
     * @param {number} sigma 高斯的 σ（纹素）。
     * @private
     */
    _blurPass (program, into, width, height, source, sourceWidth, sourceHeight, dirX, dirY, sigma) {
        const gl = this._gl;
        const bufferInfo = this._renderer._bufferInfo;
        gl.bindFramebuffer(gl.FRAMEBUFFER, into.framebuffer);
        gl.viewport(0, 0, width, height);
        gl.useProgram(program.program);
        twgl.setBuffersAndAttributes(gl, program, bufferInfo);
        const u = this._passUniforms;
        u.u_outSize[0] = width;
        u.u_outSize[1] = height;
        u.u_source = source.texture;
        u.u_texel[0] = 1 / source.width;
        u.u_texel[1] = 1 / source.height;
        u.u_max[0] = sourceWidth - 0.5;
        u.u_max[1] = sourceHeight - 0.5;
        u.u_dir[0] = dirX;
        u.u_dir[1] = dirY;
        u.u_sigma = sigma;
        twgl.setUniforms(program, u);
        twgl.drawBufferInfo(gl, bufferInfo, gl.TRIANGLES);
    }
}

/** 混合模式编号，探针和 paint2 那边对照用。 */
Compositor.MODES = MODES;

module.exports = Compositor;
