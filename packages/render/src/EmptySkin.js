const Skin = require('./Skin');

/**
 * 空皮肤：一张造型都没有的角色（和没有背景的舞台）穿的那一张。
 *
 * 渲染器只有一张，所有零造型的 drawable 共用（见 RenderWebGL.getEmptySkinId）。它没有纹理，
 * 所以不占纹理预算，上下文丢了也没有东西要重建。各条路对它的答法：
 *
 * - 绘制：`getTexture` 给 null，`_drawThese` 见到就跳过；图章、提取、碰到颜色走的也是这一句。
 * - 碰撞与拾取：`_touchingBounds` 同样因为没有纹理答 null；剪影是一个透明像素，逐点问一律不碰。
 * - 包围盒：尺寸 0×0、旋转中心在原点，凸包是空的，`getBounds` 退到 AABB —— 角色位置上的一个点。
 *
 * 和「一张空白的造型」是同一种状态（0×0 的 SVG 走 `Skin.setEmptyImageData` 也是这几个数），
 * 所以别的代码不用为它另开分支。
 */
class EmptySkin extends Skin {
    /**
     * @param {!int} id - The ID for this Skin.
     * @param {!RenderWebGL} renderer - The renderer which will use this skin.
     */
    constructor (id, renderer) {
        super(id);

        /** @type {!RenderWebGL} */
        this._renderer = renderer;

        // 引擎扩展直接读 `_silhouette._colorData`，给它一个透明像素，和空白造型一样；
        // 没有 ImageData 的环境（node）里保持「没数据」的初始剪影，逐点问照样答不碰。
        if (typeof ImageData !== 'undefined') {
            this._silhouette.update(new ImageData(1, 1));
        }
    }

    /**
     * 认得出这是空皮肤，不用 instanceof（扩展和别的包拿不到这个类）。
     * @returns {boolean} 恒为 true
     */
    get isEmpty () {
        return true;
    }

    /**
     * @return {Array<number>} 0×0。
     */
    get size () {
        return [0, 0];
    }

    /**
     * 没有纹理：问的人据此跳过绘制和碰撞。
     * @return {null} 恒为 null
     */
    // eslint-disable-next-line no-unused-vars
    getTexture (scale) {
        return null;
    }

    /**
     * 没有纹理要重建。
     */
    restoreContext () {}
}

module.exports = EmptySkin;
