/**
 * @fileoverview 原版增强第二批积木的算法（反馈 #597 #600），解释器（scratch3_*.js）和编译器
 * （jsexecute 的运行时函数）调的是这同一份，两边的结果逐位一致。
 *
 * 参数都已经是数（调用方先 Cast.toNumber），这里不再转换。
 */

const MathUtil = require('./math-util');

/**
 * 结果离某个整数只差浮点误差、而且那个整数代回去正好对得上时，取那个整数。
 * `Math.log(27) / Math.log(3)` 是 3.0000000000000004，`Math.pow(27, 1 / 3)` 也是；用户要的是 3。
 * @param {number} value 算出来的结果。
 * @param {function(number): boolean} exact 这个整数代回去对不对得上。
 * @returns {number} 修正后的结果。
 */
const snapToInteger = (value, exact) => {
    if (!isFinite(value)) return value;
    const n = Math.round(value);
    if (n !== value && Math.abs(value - n) <= 1e-9 * Math.max(1, Math.abs(n)) && exact(n)) {
        return n;
    }
    return value;
};

/**
 * 取符号：正数 1、负数 -1、0 是 0（-0 也算 0）。
 * @param {number} value 数。
 * @returns {number} 1、0 或 -1。
 */
const sign = value => (Math.sign(value) || 0);

/**
 * 限制在两个数之间。两头谁大谁小都行。
 * @param {number} value 数。
 * @param {number} a 一头。
 * @param {number} b 另一头。
 * @returns {number} 夹进去之后的数。
 */
const clamp = (value, a, b) => {
    const low = Math.min(a, b);
    const high = Math.max(a, b);
    return Math.min(Math.max(value, low), high);
};

/**
 * 从一个范围按比例映射到另一个范围，不夹在目标范围里（要夹再套一块「限制」）。
 * 原范围两头相同时没有比例可言，结果是目标范围的起点。
 * @param {number} value 数。
 * @param {number} fromLow 原范围起点。
 * @param {number} fromHigh 原范围终点。
 * @param {number} toLow 目标范围起点。
 * @param {number} toHigh 目标范围终点。
 * @returns {number} 映射后的数。
 */
const mapRange = (value, fromLow, fromHigh, toLow, toHigh) => {
    if (fromHigh === fromLow) return toLow;
    return toLow + ((value - fromLow) * (toHigh - toLow) / (fromHigh - fromLow));
};

/**
 * 任意底数的对数。底数 10、2、e 用 Math 自带的那几个（更准），其余用换底公式。
 * 真数、底数不合法时和「数学运算」的 ln 一样给出 NaN 或无穷。
 * @param {number} value 真数。
 * @param {number} base 底数。
 * @returns {number} 对数。
 */
const logBase = (value, base) => {
    if (base === 10) return Math.log10(value);
    if (base === 2) return Math.log2(value);
    if (base === Math.E) return Math.log(value);
    const result = Math.log(value) / Math.log(base);
    return snapToInteger(result, n => Math.pow(base, n) === value);
};

/**
 * N 次方根。负数只有奇数次方根（-8 的 3 次方根是 -2），偶数次、非整数次是 NaN。
 * 0 次方根没有意义，是 NaN。
 * @param {number} n 根指数。
 * @param {number} value 被开方数。
 * @returns {number} 方根。
 */
const nthRoot = (n, value) => {
    if (n === 0 || isNaN(n) || isNaN(value)) return NaN;
    if (n === 2) return Math.sqrt(value);
    if (n === 3) return Math.cbrt(value);
    if (value < 0) {
        if (!Number.isInteger(n) || n % 2 === 0) return NaN;
        return -nthRoot(n, -value);
    }
    const result = Math.pow(value, 1 / n);
    return snapToInteger(result, k => Math.pow(k, n) === value);
};

/**
 * 从 (x1, y1) 看 (x2, y2) 的方向，和「面向」同一个约定：0 向上、90 向右、-90 向左、180 向下，
 * 范围 (-180, 180]。两点重合时是 90 —— 角色「面向」自己所在的位置时就朝 90。
 * 算法照抄 motion_pointtowards + setDirection，所以面向那个点之后的方向正好等于它。
 * @param {number} x1 起点 x。
 * @param {number} y1 起点 y。
 * @param {number} x2 终点 x。
 * @param {number} y2 终点 y。
 * @returns {number} 方向。
 */
const directionBetween = (x1, y1, x2, y2) => {
    const direction = 90 - MathUtil.radToDeg(Math.atan2(y2 - y1, x2 - x1));
    return MathUtil.wrapClamp(direction, -179, 180);
};

/**
 * 两点之间的距离，算法和「到 [角色] 的距离」一样。
 * @param {number} x1 起点 x。
 * @param {number} y1 起点 y。
 * @param {number} x2 终点 x。
 * @param {number} y2 终点 y。
 * @returns {number} 距离。
 */
const distanceBetween = (x1, y1, x2, y2) => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    return Math.sqrt((dx * dx) + (dy * dy));
};

module.exports = {
    sign,
    clamp,
    mapRange,
    logBase,
    nthRoot,
    directionBetween,
    distanceBetween
};
