/*
 * 规则式地形：一层照着另一层自动生成。
 *
 * 手画的那一层（源层）只管「哪儿有东西」：拿一块纯色瓦片涂出地面的范围就行。生成的那一层
 * 挂着一套规则，每条规则说「周围长这样的格子，铺这块瓦片」。源层一改，生成层跟着重算 ——
 * 编辑器里画、积木在运行时改都一样。
 *
 * 一条规则：
 *   size    看多大一圈：1、3、5（正中间是这一格自己）。
 *   cells   size × size 个条件，一行一行排。每个条件是一个数：
 *             0  不管
 *             1  源层这一格有东西
 *             2  源层这一格是空的
 *             3 + 2k  源层这一格正好是第 k 号瓦片
 *             4 + 2k  源层这一格不是第 k 号瓦片（空的也算不是）
 *   out     铺哪一块（瓦片号）；写了几块就按位置随机挑一块。空的规则是「这儿什么都不铺」。
 *   chance  条件对上以后有百分之几铺（撒花草用）；没轮上的接着看下面的规则。
 *   flipX / flipY  条件左右、上下翻过来也算对上，铺的时候瓦片跟着翻（一条规则管两个、四个方向）。
 *
 * 规则从上往下看，第一条对上的说了算；一条都对不上的格子是空的。
 *
 * 随机是按格子的位置算的：同一个位置永远是同一个结果，重算多少次、谁来算都一样（协作的两边、
 * 存档再打开）。纯函数，不知道地图和层，只认一个 `read(c, r)`。
 */
const uid = require('../../util/uid');
const {makeCell, INDEX_MASK, SLOT_SHIFT, SLOT_MASK, FLIP_H, FLIP_V} = require('./tile-layer');

const ANY = 0;
const FILLED = 1;
const EMPTY = 2;
/** @param {number} index 瓦片号。 @returns {number} 条件「正好是这一块」。 */
const isTile = index => 3 + (2 * index);
/** @param {number} index 瓦片号。 @returns {number} 条件「不是这一块」。 */
const notTile = index => 4 + (2 * index);

const SIZES = [1, 3, 5];
/** 一套规则最多几条。 */
const MAX_RULES = 200;
/** 一条规则最多写几块输出。 */
const MAX_OUT = 16;

/**
 * 整理一条规则（读存档、编辑器传进来的都过这里）。
 * @param {object} json 规则。
 * @returns {object} 干净的规则。
 */
const makeRule = (json = {}) => {
    const size = SIZES.includes(json.size) ? json.size : 3;
    const cells = new Array(size * size).fill(ANY);
    if (Array.isArray(json.cells) && json.cells.length === cells.length) {
        for (let i = 0; i < cells.length; i++) {
            const v = Math.round(Number(json.cells[i]));
            cells[i] = v >= 0 && v <= 4 + (2 * INDEX_MASK) ? v : ANY;
        }
    }
    const out = (Array.isArray(json.out) ? json.out : []).slice(0, MAX_OUT)
        .map(n => Math.round(Number(n))).filter(n => n >= 1 && n <= INDEX_MASK);
    const chance = Number(json.chance);
    return {
        id: json.id || uid(),
        size,
        cells,
        out,
        chance: chance >= 0 && chance <= 100 ? chance : 100,
        flipX: Boolean(json.flipX),
        flipY: Boolean(json.flipY)
    };
};

/**
 * @param {object} json 规则集 {id, name, tilesetId, rules}。
 * @returns {object} 干净的规则集。revision 是运行时的：规则每改一次加一。
 */
const makeRuleset = (json = {}) => ({
    id: json.id || uid(),
    name: String(json.name || '规则'),
    tilesetId: json.tilesetId || null,
    rules: (Array.isArray(json.rules) ? json.rules : []).slice(0, MAX_RULES).map(makeRule),
    revision: 0
});

/** @param {object} ruleset 规则集。 @returns {object} 存进作品的样子。 */
const rulesetJson = ruleset => ({
    id: ruleset.id,
    name: ruleset.name,
    tilesetId: ruleset.tilesetId,
    rules: ruleset.rules.map(rule => {
        const out = {id: rule.id, size: rule.size, cells: rule.cells, out: rule.out};
        if (rule.chance !== 100) out.chance = rule.chance;
        if (rule.flipX) out.flipX = true;
        if (rule.flipY) out.flipY = true;
        return out;
    })
});

/** @param {object} ruleset 规则集。 @returns {number} 一格的结果最远看到几格以外。 */
const radiusOf = ruleset => {
    let radius = 0;
    for (const rule of ruleset.rules) radius = Math.max(radius, (rule.size - 1) >> 1);
    return radius;
};

/** 按位置算的随机数，0–1。同一组数永远是同一个结果。 */
const hash = (c, r, salt) => {
    let h = (Math.imul(c | 0, 0x27d4eb2d) ^ Math.imul(r | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1)) | 0;
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d);
    h ^= h >>> 12;
    h = Math.imul(h, 0x297a2d39);
    h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
};

/** 一条规则在 (c, r) 对不对得上。mx、my：条件左右、上下翻过来看。 */
const matches = (rule, read, slot, c, r, mx, my) => {
    const size = rule.size;
    const half = (size - 1) >> 1;
    const cells = rule.cells;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const want = cells[((my ? size - 1 - y : y) * size) + (mx ? size - 1 - x : x)];
            if (want === ANY) continue;
            const cell = read(c + x - half, r + y - half);
            if (want === FILLED) {
                if (cell === 0) return false;
            } else if (want === EMPTY) {
                if (cell !== 0) return false;
            } else {
                const index = (want - 3) >> 1;
                const same = cell !== 0 && (cell & INDEX_MASK) === index && ((cell >>> SLOT_SHIFT) & SLOT_MASK) === slot;
                // 奇数是「正好是」，偶数是「不是」
                if (((want - 3) & 1) === 0 ? !same : same) return false;
            }
        }
    }
    return true;
};

/**
 * 一格该铺什么。
 * @param {object} ruleset 规则集。
 * @param {function(number, number): number} read (列, 行) → 源层那一格的值。
 * @param {number} slot 规则集的图块集在这张地图里是第几个槽。
 * @param {number} c 列。
 * @param {number} r 行。
 * @returns {number} 格子的值；0 是空的。
 */
const cellAt = (ruleset, read, slot, c, r) => {
    const rules = ruleset.rules;
    for (let i = 0; i < rules.length; i++) {
        const rule = rules[i];
        let flip = -1;
        if (matches(rule, read, slot, c, r, false, false)) flip = 0;
        else if (rule.flipX && matches(rule, read, slot, c, r, true, false)) flip = FLIP_H;
        else if (rule.flipY && matches(rule, read, slot, c, r, false, true)) flip = FLIP_V;
        else if (rule.flipX && rule.flipY && matches(rule, read, slot, c, r, true, true)) flip = FLIP_H | FLIP_V;
        if (flip < 0) continue;
        if (rule.chance < 100 && hash(c, r, i * 2) * 100 >= rule.chance) continue;
        if (rule.out.length === 0) return 0;
        const pick = rule.out.length === 1 ? 0 : Math.floor(hash(c, r, (i * 2) + 1) * rule.out.length);
        return (makeCell(rule.out[pick], slot) | flip) >>> 0;
    }
    return 0;
};

module.exports = {
    ANY, FILLED, EMPTY, isTile, notTile, SIZES, MAX_RULES, MAX_OUT,
    makeRule, makeRuleset, rulesetJson, radiusOf, cellAt, hash
};
