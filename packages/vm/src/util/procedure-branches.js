/**
 * 一块 C 型自制积木的 proccode 里，积木堆（`%c`）和积木堆参数（`%p`）排在哪。
 *
 * proccode 里的占位符就是参数的类型表：`%s` 数字或文本、`%b` 布尔、`%c` 积木堆（一个 C 口），
 * `%p` 积木堆参数 —— 调用块上一颗能拖出来的椭圆，身体里读到的是定义里「执行 (身体)」这一次交的值。
 *
 * 积木堆参数属于哪个口，按位置定：**它后面最近的那个口**；后面没有口时归前面最近的那个。
 * 积木上看就是「口上面那一行字里的椭圆归这个口」，所以不用另外存一份对应关系，也不会和
 * 看到的对不上。和 gandi-blocks 的 `ProcedureUtils.branchArgumentOwner` 是同一条规则。
 *
 * 一个作品里 proccode 的种类是有限的，按 proccode 记一份。
 */

/**
 * @typedef {object} BranchLayout
 * @property {Array<string>} types 每个参数的类型字母（n / b / s / c / p），按参数序号。
 * @property {Object<number, Array<number>>} owned 口的参数序号 → 归它的积木堆参数序号（按出现顺序）。
 */

/** @type {Map<string, ?BranchLayout>} */
const cache = new Map();

const PLACEHOLDER = /(?:^|[^\\])%([nbscp])/g;

/**
 * 这个 proccode 的积木堆布局。
 * @param {string} procedureCode 自制积木的 proccode。
 * @returns {?BranchLayout} 一个口都没有时是 null（绝大多数积木，不多分配任何东西）。
 */
const branchLayoutOf = function (procedureCode) {
    if (cache.has(procedureCode)) {
        return cache.get(procedureCode);
    }
    let layout = null;
    // 便宜的先判：没有 %c 就一个字符串都不用扫。
    if (typeof procedureCode === 'string' && procedureCode.indexOf('%c') !== -1) {
        const types = (procedureCode.match(PLACEHOLDER) || []).map(hole => hole.charAt(hole.length - 1));
        const owned = {};
        types.forEach((type, i) => {
            if (type === 'c') owned[i] = [];
        });
        types.forEach((type, i) => {
            if (type !== 'p') return;
            const owner = branchArgumentOwner(types, i);
            if (owner !== -1) owned[owner].push(i);
        });
        layout = {types, owned};
    }
    cache.set(procedureCode, layout);
    return layout;
};

/**
 * 第 index 个参数（积木堆参数）归哪个口。
 * @param {Array<string>} types 参数类型表。
 * @param {number} index 参数序号。
 * @returns {number} 那个口的参数序号；一个口都没有时是 -1。
 */
const branchArgumentOwner = function (types, index) {
    for (let i = index + 1; i < types.length; i++) {
        if (types[i] === 'c') return i;
    }
    for (let i = index - 1; i >= 0; i--) {
        if (types[i] === 'c') return i;
    }
    return -1;
};

module.exports = {
    branchLayoutOf,
    branchArgumentOwner
};
