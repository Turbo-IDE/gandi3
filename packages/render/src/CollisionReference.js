/**
 * @fileoverview
 * 像素级碰撞检测的**参考实现**——只给测试用，产品代码一律不走这里。
 *
 * ============================ 不要修改这个文件 ============================
 *
 * 这里是 `RenderWebGL.isTouchingDrawables` 和 `Drawable` 里那个 `getLocalPosition`
 * 在优化开始之前（commit 480e6d84，0.7.2）的**原样拷贝**。接下来几层重写都要拿它当
 * 判据：新路径和它必须对每一个查询返回**完全相同的布尔值**。
 *
 * 它的价值全在「没被动过」上。任何一次「顺手同步一下」都会让闸门失去意义：
 * 如果新实现有 bug，而你把同样的 bug 抄进了参考实现，差分测试就永远是绿的。
 * 要改碰撞检测，改 `RenderWebGL.js` / `Drawable.js` / `Silhouette.js`，不要改这里。
 *
 * ========================================================================
 *
 * 差分工具通过
 * `RenderWebGL.CollisionReference` 拿到它。
 *
 * ---------------------------------------------------------------------------
 * 给后面几层的几条红线。
 *
 * 背景：gandi-engine 的光照 / 粒子 / 物理三个扩展直接读写 Silhouette 和 Drawable 的内部
 * 字段——读 `_silhouette._colorData`（当像素数据用，也当「内容变没变」的指纹）、读写
 * `_width` / `_height`、整个替换 `_getColor` / `colorAtNearest` / `colorAtLinear` /
 * `isTouchingNearest` / `isTouchingLinear`、替换或暂存还原 `drawable.isTouching`。
 *
 * 1. **加速结构是独立对象，不挂在 Silhouette 上**（`src/CollisionMask.js` 之类）：按
 *    Silhouette 实例 + 它当时的 `_width` / `_height` 做键惰性构建，位图和占用金字塔都存在
 *    那里。Silhouette 继续只管颜色采样：`_colorData` / `_getColor` / `_width` / `_height` /
 *    `colorAt*` / `isTouching*` 一律原样不动。扩展的读取和猴补丁因此完全碰不到我们的东西，
 *    也不需要给它们写任何适配。
 *
 * 2. `_colorData` 删不掉，也不要改布局：RGBA，索引 `(y * _width + x) * 4`。`touching color?`
 *    本来就要它。位图是**并行新增**的，不是替换。
 *
 * 3. **快路径必须能被猴补丁关掉。** 扩展换掉 `isTouchingNearest` / `isTouchingLinear` /
 *    `_getColor` / `drawable.isTouching` 之后，融合内层循环如果直接读位图就会**静默绕过**
 *    它们：物理软体表面悄悄失效，画面不对但不报错。所以走加速之前要做身份检查
 *    （`silhouette.isTouchingNearest === Silhouette.prototype.isTouchingNearest`、
 *    `drawable.isTouching` 是不是原装的那两个之一），被换过就退回参考路径。这个检查是
 *    **每次查询一次**，不是每像素一次，所以它不在热路径上。
 *
 * 4. `_width` / `_height` 被外部写过之后，加速结构的缓存必须失效——所以缓存键里要带尺寸，
 *    用之前再校验一次。
 *
 * 另：`physics/point-surface.js` 替换的是**共享的** `_silhouette` 上的方法。Silhouette 是按
 * 皮肤共享的，所以一个软体角色会把穿同一造型的**所有**克隆体一起踢出快路径。差分里有一组
 * 专门放大这个场景（同一皮肤多个 drawable，只猴补丁其中一个）。
 * ---------------------------------------------------------------------------
 */

const twgl = require('twgl.js');

const Rectangle = require('./Rectangle');
const EffectTransform = require('./EffectTransform');

/** @type {twgl.v3} */
const __referenceLocalPosition = twgl.v3.create();
/** @type {twgl.v3} */
const __referencePoint = twgl.v3.create();
/** @type {Rectangle} */
const __referenceCandidatesBounds = new Rectangle();

const FLOATING_POINT_ERROR_ALLOWANCE = 1e-6;

/**
 * `Drawable.js` 里 `getLocalPosition` 的原样拷贝（优化前）。
 * @param {Drawable} drawable The drawable to get the inverse matrix and uniforms from
 * @param {twgl.v3} vec [x,y] scratch space vector
 * @return {twgl.v3} [x,y] texture space float vector - transformed by effects and matrix
 */
const referenceGetLocalPosition = (drawable, vec) => {
    // Transfrom from world coordinates to Drawable coordinates.
    const localPosition = __referenceLocalPosition;
    const v0 = vec[0];
    const v1 = vec[1];
    const m = drawable._inverseMatrix;
    // var v2 = v[2];
    const d = (v0 * m[3]) + (v1 * m[7]) + m[15];
    // The RenderWebGL quad flips the texture's X axis. So rendered bottom
    // left is 1, 0 and the top right is 0, 1. Flip the X axis so
    // localPosition matches that transformation.
    localPosition[0] = 0.5 - (((v0 * m[0]) + (v1 * m[4]) + m[12]) / d);
    localPosition[1] = (((v0 * m[1]) + (v1 * m[5]) + m[13]) / d) + 0.5;
    // Fix floating point issues near 0. Filed https://github.com/LLK/scratch-render/issues/688 that
    // they're happening in the first place.
    // TODO: Check if this can be removed after render pull 479 is merged
    if (Math.abs(localPosition[0]) < FLOATING_POINT_ERROR_ALLOWANCE) localPosition[0] = 0;
    if (Math.abs(localPosition[1]) < FLOATING_POINT_ERROR_ALLOWANCE) localPosition[1] = 0;
    // Apply texture effect transform if the localPosition is within the drawable's space,
    // and any effects are currently active.
    if (drawable.enabledEffects !== 0 &&
        (localPosition[0] >= 0 && localPosition[0] < 1) &&
        (localPosition[1] >= 0 && localPosition[1] < 1)) {

        EffectTransform.transformPoint(drawable, localPosition, localPosition);
    }
    return localPosition;
};

/**
 * `Drawable.isTouching` 的参考版本。
 *
 * `updateCPURenderAttributes` 会把 `drawable.isTouching` 指到 `_isTouchingNever` /
 * `_isTouchingNearest` / `_isTouchingLinear` 三者之一。这里按指到哪一个来分派，走的是
 * 上面那份原样拷贝的 `referenceGetLocalPosition`。
 *
 * 认不出来（被扩展换过了，见红线 3）就原样调用它——参考实现也必须尊重猴补丁，
 * 否则装了物理扩展的作品在差分里会假报不一致。
 *
 * @param {Drawable} drawable The drawable to sample.
 * @param {twgl.v3} vec World coordinate vector.
 * @return {boolean} True if the world position touches the skin.
 */
const referenceIsTouching = (drawable, vec) => {
    const fn = drawable.isTouching;
    if (fn === drawable._isTouchingNever) {
        return false;
    }
    if (fn === drawable._isTouchingNearest) {
        return drawable.skin.isTouchingNearest(referenceGetLocalPosition(drawable, vec));
    }
    if (fn === drawable._isTouchingLinear) {
        return drawable.skin.isTouchingLinear(referenceGetLocalPosition(drawable, vec));
    }
    return fn.call(drawable, vec);
};

/**
 * `RenderWebGL.isTouchingDrawables` 的原样拷贝（优化前），唯一的改动是把
 * `drawable.isTouching(point)` 换成上面的 `referenceIsTouching(drawable, point)`，
 * 并且用自己的临时向量 / 矩形，免得和产品路径共用的那几个模块级变量互相踩。
 *
 * `_candidatesTouching` / `_candidatesBounds` 故意仍然调渲染器上的那两个：这一层
 * （候选筛选、包围盒求交、snapToInt）不在重写范围内，参考实现和产品路径共用它才对。
 *
 * @param {RenderWebGL} renderer The renderer holding the drawables.
 * @param {int} drawableID The ID of the Drawable to check.
 * @param {?Array<int>} candidateIDs The Drawable IDs to check, otherwise all drawables in the renderer
 * @returns {boolean} True if the Drawable is touching one of candidateIDs.
 */
const referenceIsTouchingDrawables = (renderer, drawableID, candidateIDs = renderer._drawList) => {
    // A destroyed drawable leaves a hole in _allDrawables, and a caller can hand us its stale id
    // (or its own) after the drawable is gone. Reading _visible off the hole would throw.
    const self = renderer._allDrawables[drawableID];
    const candidates = renderer._candidatesTouching(drawableID,
        // even if passed an invisible drawable, we will NEVER touch it!
        candidateIDs.filter(id => renderer._allDrawables[id] && renderer._allDrawables[id]._visible));
    // if we are invisble we don't touch anything.
    if (candidates.length === 0 || !self || !self._visible) {
        return false;
    }

    // Get the union of all the candidates intersections.
    const bounds = candidates.reduce((memo, {intersection}) => {
        if (!memo) {
            return intersection;
        }
        return Rectangle.union(memo, intersection, __referenceCandidatesBounds);
    }, null);

    const drawable = renderer._allDrawables[drawableID];
    const point = __referencePoint;

    drawable.updateCPURenderAttributes();

    // This is an EXTREMELY brute force collision detector, but it is
    // still faster than asking the GPU to give us the pixels.
    for (let x = bounds.left; x <= bounds.right; x++) {
        // Scratch Space - +y is top
        point[0] = x;
        for (let y = bounds.bottom; y <= bounds.top; y++) {
            point[1] = y;
            if (referenceIsTouching(drawable, point)) {
                for (let index = 0; index < candidates.length; index++) {
                    if (referenceIsTouching(candidates[index].drawable, point)) {
                        return true;
                    }
                }
            }
        }
    }

    return false;
};

/**
 * 和 `referenceIsTouchingDrawables` 一样，但在第一个命中的像素处停下并把它报出来，
 * 给差分工具打最小复现用（「在哪个像素上两条路径答得不一样」）。
 * @param {RenderWebGL} renderer The renderer holding the drawables.
 * @param {int} drawableID The ID of the Drawable to check.
 * @param {?Array<int>} candidateIDs The Drawable IDs to check.
 * @returns {?object} `{x, y, candidateID}` of the first touching pixel, or null.
 */
const referenceFirstTouchingPixel = (renderer, drawableID, candidateIDs = renderer._drawList) => {
    const self = renderer._allDrawables[drawableID];
    const candidates = renderer._candidatesTouching(drawableID,
        candidateIDs.filter(id => renderer._allDrawables[id] && renderer._allDrawables[id]._visible));
    if (candidates.length === 0 || !self || !self._visible) {
        return null;
    }
    const bounds = candidates.reduce((memo, {intersection}) => (
        memo ? Rectangle.union(memo, intersection, __referenceCandidatesBounds) : intersection
    ), null);

    const drawable = renderer._allDrawables[drawableID];
    const point = __referencePoint;
    drawable.updateCPURenderAttributes();

    for (let x = bounds.left; x <= bounds.right; x++) {
        point[0] = x;
        for (let y = bounds.bottom; y <= bounds.top; y++) {
            point[1] = y;
            if (referenceIsTouching(drawable, point)) {
                for (let index = 0; index < candidates.length; index++) {
                    if (referenceIsTouching(candidates[index].drawable, point)) {
                        return {x, y, candidateID: candidates[index].id};
                    }
                }
            }
        }
    }
    return null;
};

module.exports = {
    referenceGetLocalPosition,
    referenceIsTouching,
    referenceIsTouchingDrawables,
    referenceFirstTouchingPixel
};
