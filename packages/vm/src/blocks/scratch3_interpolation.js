const Cast = require('../util/cast');
const MathUtil = require('../util/math-util');

/**
 * 补帧控制积木。
 *
 * 补帧本身在 `engine/tw-interpolate.js`：脚本按作品帧率跑，画面按屏幕刷新率重画，中间
 * 那些帧把角色画在「帧初」和「当前值」之间。补不补由引擎按一套启发式猜 —— 位移够大就
 * 当成瞬移、虚像变化够大就当成瞬变。猜错的时候，这几块积木是作者纠正它的办法。
 *
 * 命名规则：**带「我的」= 只管这个角色**，不带就是整个作品。所以下面只有 `enabled`
 * 没有「我的」—— 它读的确实是作品级的总闸。
 */
class Scratch3InterpolationBlocks {
    constructor (runtime) {
        /**
         * The runtime instantiating this block package.
         * @type {Runtime}
         */
        this.runtime = runtime;
    }

    getPrimitives () {
        return {
            interpolation_setmode: this.setMode,
            interpolation_snap: this.snap,
            interpolation_gotoxy: this.goToXY,
            interpolation_pointindirection: this.pointInDirection,
            interpolation_setsize: this.setSize,
            interpolation_seteffect: this.setEffect,
            interpolation_settolerance: this.setTolerance,
            interpolation_enabled: this.enabled,
            interpolation_projectframerate: this.projectFramerate
        };
    }

    getMonitored () {
        return {
            interpolation_enabled: {
                getId: () => 'interpolationenabled'
            },
            interpolation_projectframerate: {
                getId: () => 'projectframerate'
            }
        };
    }

    /** 菜单值和内部值一一对应，菜单里传什么都不该让角色进到一个没定义的档。 */
    static get MODES () {
        return ['auto', 'on', 'off'];
    }

    /** `我的 [ ] 本帧不插值` 的菜单。 */
    static get SNAP_TARGETS () {
        return ['all', 'position', 'direction', 'size', 'effects'];
    }

    setMode (args, util) {
        const mode = Cast.toString(args.MODE);
        if (Scratch3InterpolationBlocks.MODES.indexOf(mode) === -1) {
            return;
        }
        util.target.interpolationMode = mode;
        /*
         * 关掉要立刻生效，不能等下一步。
         *
         * 快照还在的话，这一帧剩下的动画帧仍然会按它把角色画在半路上 —— 作者刚说「别补」，
         * 画面却还在补，看着像积木没生效。
         */
        if (mode === 'off') {
            util.target.interpolationData = null;
        }
    }

    snap (args, util) {
        const what = Cast.toString(args.WHAT);
        if (Scratch3InterpolationBlocks.SNAP_TARGETS.indexOf(what) === -1) {
            return;
        }
        util.target.snapInterpolation(what);
    }

    goToXY (args, util) {
        const x = Cast.toNumber(args.X);
        const y = Cast.toNumber(args.Y);
        util.target.setXY(x, y);
        // 移完把快照的位置也挪过来：起点等于终点，这一次移动就是硬切。
        // 同一帧里的转向、变大、变淡照常补。
        util.target.snapInterpolation('position');
    }

    pointInDirection (args, util) {
        util.target.setDirection(Cast.toNumber(args.DIRECTION));
        util.target.snapInterpolation('direction');
    }

    setSize (args, util) {
        util.target.setSize(Cast.toNumber(args.SIZE));
        util.target.snapInterpolation('size');
    }

    /**
     * 原版「将 [ ] 特效设定为 ( )」夹紧虚像和亮度，这里照着夹 —— 同一个特效，
     * 两块积木给出不同的上下限只会让人以为其中一块坏了。
     * @param {object} args 积木参数
     * @param {object} util 执行上下文
     */
    setEffect (args, util) {
        const effect = Cast.toString(args.EFFECT).toLowerCase();
        let value = Cast.toNumber(args.VALUE);
        if (effect === 'ghost') {
            value = MathUtil.clamp(value, 0, 100);
        } else if (effect === 'brightness') {
            value = MathUtil.clamp(value, -100, 100);
        }
        util.target.setEffect(effect, value);
        util.target.snapInterpolation('effects');
    }

    setTolerance (args, util) {
        const raw = args.TOLERANCE;
        // 留空 = 恢复自动（按角色尺寸算）
        if (raw === '' || raw === null || typeof raw === 'undefined') {
            util.target.interpolationTolerance = null;
            return;
        }
        const value = Cast.toNumber(raw);
        util.target.interpolationTolerance = Math.max(0, value);
    }

    enabled () {
        return Boolean(this.runtime.interpolationEnabled);
    }

    /**
     * 作品设置里的帧率（理论值），不是「实际帧率」那块量出来的画面帧率。
     *
     * 帧率设成 0 是「跟着屏幕刷新」，没有固定数可报，按 60 算 —— 和
     * `Runtime._nominalStepSeconds` 的口径一致。
     * @return {number} 每秒帧数
     */
    projectFramerate () {
        const framerate = this.runtime.frameLoop && this.runtime.frameLoop.framerate;
        return framerate > 0 ? framerate : 60;
    }
}

module.exports = Scratch3InterpolationBlocks;
