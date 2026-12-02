const twgl = require('twgl.js');


class ShaderManager {
    /**
     * @param {WebGLRenderingContext} gl WebGL rendering context to create shaders for
     * @constructor
     */
    constructor (gl) {
        this._gl = gl;

        /**
         * The cache of all shaders compiled so far, filled on demand.
         * @type {Object<ShaderManager.DRAW_MODE, Array<ProgramInfo>>}
         * @private
         */
        this._shaderCache = {};
        for (const modeName in ShaderManager.DRAW_MODE) {
            if (Object.prototype.hasOwnProperty.call(ShaderManager.DRAW_MODE, modeName)) {
                this._shaderCache[modeName] = [];
            }
        }
    }

    /**
     * Fetch the shader for a particular set of active effects.
     * Build the shader if necessary.
     * @param {ShaderManager.DRAW_MODE} drawMode Draw normally, silhouette, etc.
     * @param {int} effectBits Bitmask representing the enabled effects.
     * @param {boolean|string} [variant] A variant of the program: `'instanced'` (or `true`) takes
     * the model matrix per instance, `'tiled'` draws one tile of a big costume.
     * @returns {?ProgramInfo} The shader's program info, or null if it could not be built (the
     * driver refused it, or the context is lost). A failure is remembered: asked again it would
     * only fail again, and a compile costs milliseconds and a console error each time.
     */
    getShader (drawMode, effectBits, variant = false) {
        if (drawMode === ShaderManager.DRAW_MODE.silhouette) {
            // Silhouette mode isn't affected by these effects.
            effectBits &= ~(ShaderManager.EFFECT_INFO.color.mask | ShaderManager.EFFECT_INFO.brightness.mask |
                ShaderManager.EFFECT_INFO.saturation.mask | ShaderManager.EFFECT_INFO.lightness.mask);
        }
        if (variant) {
            const name = variant === true ? 'instanced' : variant;
            // Kept apart from the ordinary cache: same draw mode and effects, different program.
            if (!this._variantShaderCache) {
                this._variantShaderCache = {};
            }
            let byMode = this._variantShaderCache[name];
            if (!byMode) {
                byMode = this._variantShaderCache[name] = {};
            }
            let cache = byMode[drawMode];
            if (!cache) {
                cache = byMode[drawMode] = [];
            }
            let shader = cache[effectBits];
            if (typeof shader === 'undefined') {
                shader = cache[effectBits] = this._buildVariantShader(drawMode, effectBits, name) || null;
            }
            return shader;
        }
        const cache = this._shaderCache[drawMode];
        let shader = cache[effectBits];
        if (typeof shader === 'undefined') {
            shader = cache[effectBits] = this._buildShader(drawMode, effectBits) || null;
        }
        return shader;
    }

    /**
     * Build the shader for a particular set of active effects.
     *
     * 这个方法的签名要和 Gandi 2 一样只有两个参数，不能再加。社区扩展（遮罩、描边一类）用
     * Patcher 包住它，给自己的效果位换一套片元着色器，没有自己的位时调 `next(drawMode,
     * effectBits)` —— 只转发这两个参数。变体要是也从这里走，第三个参数在扩展那一层就丢了：
     * 成批画的程序编成了普通程序，一批里只剩第一张纹理画在一个位置上，其余角色全不见。
     * 所以变体走 _buildVariantShader，不经过这里。
     * @param {ShaderManager.DRAW_MODE} drawMode Draw normally, silhouette, etc.
     * @param {int} effectBits Bitmask representing the enabled effects.
     * @returns {?ProgramInfo} The new shader's program info, or null if it could not be built.
     * @private
     */
    _buildShader (drawMode, effectBits) {
        return this._compileShader(drawMode, effectBits, null);
    }

    /**
     * Build one of the renderer's own program variants (see getShader). Kept apart from
     * _buildShader on purpose; see there.
     * @param {ShaderManager.DRAW_MODE} drawMode Draw normally, silhouette, etc.
     * @param {int} effectBits Bitmask representing the enabled effects.
     * @param {string} variant `'instanced'`, `'instancedOpaque'` or `'tiled'`.
     * @returns {?ProgramInfo} The new shader's program info, or null if it could not be built.
     * @private
     */
    _buildVariantShader (drawMode, effectBits, variant) {
        return this._compileShader(drawMode, effectBits, variant);
    }

    /**
     * @param {ShaderManager.DRAW_MODE} drawMode Draw normally, silhouette, etc.
     * @param {int} effectBits Bitmask representing the enabled effects.
     * @param {?string} variant A variant, or null for the plain program.
     * @returns {?ProgramInfo} The new shader's program info, or null if it could not be built.
     * @private
     */
    _compileShader (drawMode, effectBits, variant) {
        const numEffects = ShaderManager.EFFECTS.length;

        const defines = [
            `#define DRAW_MODE_${drawMode}`
        ];
        if (variant === 'instanced') {
            defines.push('#define ENABLE_instancing');
        } else if (variant === 'instancedOpaque') {
            defines.push('#define ENABLE_instancing');
            defines.push('#define ENABLE_opaqueDepth');
        } else if (variant === 'tiled') {
            defines.push('#define ENABLE_tiled');
        }
        for (let index = 0; index < numEffects; ++index) {
            if ((effectBits & (1 << index)) !== 0) {
                defines.push(`#define ENABLE_${ShaderManager.EFFECTS[index]}`);
            }
        }
        for (const name in ShaderManager.EXTRA_EFFECT_INFO) {
            if ((effectBits & ShaderManager.EXTRA_EFFECT_INFO[name].mask) !== 0) {
                defines.push(`#define ENABLE_${name}`);
            }
        }

        const definesText = `${defines.join('\n')}\n`;

        /* eslint-disable global-require */
        const vsFullText = definesText + require('raw-loader!./shaders/sprite.vert');
        const fsFullText = definesText + require('raw-loader!./shaders/sprite.frag');
        /* eslint-enable global-require */

        /*
         * twgl answers null for a program the driver refuses, but throws for one asked of a lost
         * context: it reads the attached shaders back to report errors, and a lost context has
         * none to give. Both mean the same thing to a caller.
         */
        try {
            return twgl.createProgramInfo(this._gl, [vsFullText, fsFullText]);
        } catch (error) {
            return null;
        }
    }
}

/**
 * @typedef {object} ShaderManager.Effect
 * @prop {int} mask - The bit in 'effectBits' representing the effect.
 * @prop {function} converter - A conversion function which takes a Scratch value (generally in the range
 *   0..100 or -100..100) and maps it to a value useful to the shader. This
 *   mapping may not be reversible.
 * @prop {boolean} shapeChanges - Whether the effect could change the drawn shape.
 */

/**
 * Mapping of each effect name to info about that effect.
 * @enum {ShaderManager.Effect}
 */
ShaderManager.EFFECT_INFO = {
    /** Color effect */
    color: {
        uniformName: 'u_color',
        mask: 1 << 0,
        converter: x => (x / 200) % 1,
        shapeChanges: false
    },
    /** Fisheye effect */
    fisheye: {
        uniformName: 'u_fisheye',
        mask: 1 << 1,
        converter: x => Math.max(0, (x + 100) / 100),
        shapeChanges: true
    },
    /** Whirl effect */
    whirl: {
        uniformName: 'u_whirl',
        mask: 1 << 2,
        converter: x => -x * Math.PI / 180,
        shapeChanges: true
    },
    /** Pixelate effect */
    pixelate: {
        uniformName: 'u_pixelate',
        mask: 1 << 3,
        converter: x => Math.abs(x) / 10,
        shapeChanges: true
    },
    /** Mosaic effect */
    mosaic: {
        uniformName: 'u_mosaic',
        mask: 1 << 4,
        converter: x => {
            x = Math.round((Math.abs(x) + 10) / 10);
            /** @todo cap by Math.min(srcWidth, srcHeight) */
            return Math.max(1, Math.min(x, 512));
        },
        shapeChanges: true
    },
    /** Brightness effect */
    brightness: {
        uniformName: 'u_brightness',
        mask: 1 << 5,
        converter: x => Math.max(-100, Math.min(x, 100)) / 100,
        shapeChanges: false
    },
    /** Ghost effect */
    ghost: {
        uniformName: 'u_ghost',
        mask: 1 << 6,
        converter: x => 1 - (Math.max(0, Math.min(x, 100)) / 100),
        shapeChanges: false
    },
    /**
     * Saturation effect: -100 is grey, 0 unchanged, 100 twice as saturated.
     * mask 必须等于 1 << 它在这张表里的序号（_buildShader 按序号拼 define），
     * 所以新效果只能往后加。
     */
    saturation: {
        uniformName: 'u_saturation',
        mask: 1 << 7,
        converter: x => 1 + (Math.max(-100, Math.min(x, 100)) / 100),
        shapeChanges: false
    },
    /** Lightness (HSV value) effect: moves V towards 0 or 1 and leaves S alone. */
    lightness: {
        uniformName: 'u_lightness',
        mask: 1 << 8,
        converter: x => Math.max(-100, Math.min(x, 100)) / 100,
        shapeChanges: false
    }
};

ShaderManager.EXTRA_EFFECT_INFO = {
    nineSlice: {
        mask: 1 << 11,
        shapeChanges: true
    },
    gaussianBlur: {
        mask: 1 << 12,
        shapeChanges: false
    },
    tint: {
        mask: 1 << 13,
        shapeChanges: false
    },
    tile: {
        mask: 1 << 14,
        shapeChanges: true
    },
    clipBox: {
        mask: 1 << 15,
        shapeChanges: true
    },
    /*
     * 下面两个是渲染器自己用的位，故意离开 16 往上那一段：Gandi 2 的表到 1 << 15 为止，社区扩展
     * 往这张表里加自己的效果时就从 1 << 16、1 << 17 接着排（「遮罩」扩展的 mask / outline 正是
     * 这两个）。撞上了，扩展包住 _buildShader 时会把光照、合成那几遍当成自己的效果，换上它那套
     * 着色器。
     */
    // Never set on a drawable: added by the renderer to every sprite of a lit frame's scene pass.
    lit: {
        mask: 1 << 24,
        shapeChanges: false
    },
    // 同样不设在角色上：舞台合成（composite/Compositor.js）画要看背景的那几遍时加上。混合模式是
    // uniform，所以所有模式、开不开背景模糊都是这一个位，变体只多一倍。
    composite: {
        mask: 1 << 25,
        shapeChanges: false
    }
};

/**
 * 渲染器自己认识的附加效果位，在扩展往 EXTRA_EFFECT_INFO 里添东西之前算好。不在里面的位是扩展的，
 * 渲染器自己的着色器变体（切瓦片那一种）画不出它们。
 * @const {int}
 */
ShaderManager.OWN_EXTRA_EFFECTS_MASK = Object.keys(ShaderManager.EXTRA_EFFECT_INFO).reduce(
    (mask, name) => mask | ShaderManager.EXTRA_EFFECT_INFO[name].mask, 0);

/**
 * The name of each supported effect.
 * @type {Array}
 */
ShaderManager.EFFECTS = Object.keys(ShaderManager.EFFECT_INFO);

/**
 * The bits of the effect bitmask whose effects actually move pixels around
 * (mosaic / pixelate / whirl / fisheye).
 *
 * 为什么要单独存一份：碰撞检测每个像素都要判断一次「要不要走 EffectTransform.transformPoint」。
 * ghost / color / brightness 在几何上是恒等变换，但它们也会把 enabledEffects 置位，于是
 * 每个像素都白白付一次函数调用 + v3.copy + getUniforms()。从 EFFECT_INFO 里把 shapeChanges
 * 的位算出来，判断就能只看这几位。这里算而不是写死，是为了以后加效果时不会忘了同步。
 * @const {int}
 */
ShaderManager.EFFECT_SHAPE_CHANGES_MASK = ShaderManager.EFFECTS.reduce(
    (mask, name) => (ShaderManager.EFFECT_INFO[name].shapeChanges ? mask | ShaderManager.EFFECT_INFO[name].mask : mask),
    0
);

/**
 * The available draw modes.
 * @readonly
 * @enum {string}
 */
ShaderManager.DRAW_MODE = {
    /**
     * Draw normally. Its output will use premultiplied alpha.
     */
    default: 'default',

    /**
     * Draw with non-premultiplied alpha. Useful for reading pixels from GL into an ImageData object.
     */
    straightAlpha: 'straightAlpha',

    /**
     * Draw a silhouette using a solid color.
     */
    silhouette: 'silhouette',

    /**
     * Draw only the parts of the drawable which match a particular color.
     */
    colorMask: 'colorMask',

    /**
     * Draw a line with caps.
     */
    line: 'line',

    /**
     * Draw the background in a certain color. Must sometimes be used instead of gl.clear.
     */
    background: 'background'
};

module.exports = ShaderManager;
