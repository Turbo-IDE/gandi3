/**
 * 绘制表、图层文件夹这类「次序有意义、元素不重复」的数组上的两个操作。和 scratch-vm 的
 * src/util/ordered-array.js 是同一份（两个包互不依赖，各放一份）。
 *
 * 粒子特效一次建几十个克隆体、用完就删：新的总在末尾附近（刚加进绘制表，或者刚放到本体身后），
 * 要删的（最早建的）总在开头附近。原来从头找、splice 搬整张表，几千个克隆体时每建 / 删一个
 * 就是几千次比较和搬动。
 */

/**
 * 在 [start, end) 里从两头往中间找。数组里不能有重复元素（有重复时返回的不一定是第一个）。
 * @param {Array} array 要找的数组。
 * @param {*} value 要找的元素。
 * @param {number} [start] 起点（含），默认 0。
 * @param {number} [end] 终点（不含），默认数组长度。
 * @returns {number} 下标；没有返回 -1。
 */
const indexOfFromEnds = function (array, value, start = 0, end = array.length) {
    for (let i = start, j = end - 1; i <= j; i++, j--) {
        if (array[i] === value) return i;
        if (array[j] === value) return j;
    }
    return -1;
};

/**
 * 删掉第 index 项，其余项保持原来的次序；效果和 array.splice(index, 1) 一样。
 * 删的位置靠前时把它前面那几项往后挪一格再 shift() —— V8 的 shift 是把数组头往后移，不搬元素；
 * 删的位置靠后时 splice 本来就只搬后半段。存对象的数组（图层文件夹里混着文件夹对象）进了老生代以后，
 * 搬一格还要过一次写屏障，这一步差得更多。
 * @param {Array} array 要改的数组（原地改）。
 * @param {number} index 要删的下标，必须在 [0, length) 里。
 */
const removeAt = function (array, index) {
    if (index < (array.length >> 1)) {
        for (let i = index; i > 0; i--) array[i] = array[i - 1];
        array.shift();
    } else {
        array.splice(index, 1);
    }
};

module.exports = {indexOfFromEnds, removeAt};
