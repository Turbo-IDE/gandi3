const test = require('tap').test;
const terrainLib = require('../../src/engine/tilemap/terrain');
const {makeCell} = require('../../src/engine/tilemap/tile-layer');

const {MODES, TEMPLATES, makeTerrain, tableOf, terrainEdits, placeTemplate, expandLegacy} = terrainLib;

/*
 * 地形的连接记在每块瓦片上（terrain.tiles）：老作品只有 at，按固定排法推出来要和以前逐块一样；
 * 模板只是把一片瓦片的掩码填好；缺某种连接时选最接近的那块，不是退成整块。
 * 图块集 12 列 × 10 行，没有图集（不判透明）。
 */

const COLS = 12;
const ROWS = 10;
const sheet = terrains => ({columns: COLS, count: COLS * ROWS, atlas: null, terrains, terrainRevision: 0});

/** 以前的 tableOf（从 at 起按表逐格推），抄在这里当对照。 */
const oldTable = terrain => {
    const mode = MODES[terrain.mode];
    const map = new Map();
    const col0 = (terrain.at - 1) % COLS;
    const row0 = Math.floor((terrain.at - 1) / COLS);
    for (let i = 0; i < mode.masks.length; i++) {
        const mask = mode.masks[i];
        if (terrain.mode === 'corner' && mask === 0) continue;
        const col = col0 + (i % mode.width);
        const row = row0 + Math.floor(i / mode.width);
        if (col >= COLS) continue;
        const index = (row * COLS) + col + 1;
        if (index > COLS * ROWS) continue;
        if (!map.has(mask)) map.set(mask, []);
        map.get(mask).push(index);
    }
    return map;
};

const dump = map => JSON.stringify([...map.entries()].sort((a, b) => a[0] - b[0]));

test('老作品：只有 at 的地形，查表和以前逐块一样（三种排法、贴着右边伸出去的）', t => {
    for (const mode of ['corner', 'edge', 'blob']) {
        for (const at of [1, 3, 15, 10]) {
            const terrain = makeTerrain({id: `${mode}${at}`, mode, at});
            t.equal(terrain.tiles, null, '没写 tiles 就是 null');
            const table = tableOf(sheet([terrain]));
            t.equal(dump(table.tiles.get(terrain.id)), dump(oldTable(terrain)), `${mode} at ${at}`);
        }
    }
    t.end();
});

test('老作品伸出图块集的那几格照旧算缺', t => {
    const terrain = makeTerrain({id: 'b', mode: 'blob', at: 10});
    t.ok(tableOf(sheet([terrain])).missing.get('b').length > 0);
    t.end();
});

test('模板：九宫格放在第 2 块上，九块各是该有的连接', t => {
    const nine = TEMPLATES.find(item => item.id === 'nine');
    const tiles = placeTemplate(nine, 2, COLS, COLS * ROWS);
    t.same(tiles, {2: 28, 3: 124, 4: 112, 14: 31, 15: 255, 16: 241, 26: 7, 27: 199, 28: 193});
    // 老的三种排法做成的模板，放下去和按 at 推的一样
    for (const mode of ['corner', 'edge', 'blob']) {
        const template = TEMPLATES.find(item => item.id === mode);
        t.same(placeTemplate(template, 5, COLS, COLS * ROWS), expandLegacy({mode, at: 5}, COLS, COLS * ROWS), mode);
    }
    t.end();
});

test('每个内置模板的掩码都是这种匹配方式认得的', t => {
    for (const template of TEMPLATES) {
        const known = new Set(MODES[template.mode].masks);
        for (const [, , mask] of template.cells) t.ok(known.has(mask), `${template.id} ${mask}`);
    }
    t.end();
});

/** 在一张小地图上刷地形，返回每格是第几块瓦片。 */
const paint = (tileset, terrain, cells, cols = 8, rows = 6) => {
    const grid = new Map();
    const read = (c, r) => grid.get(`${c},${r}`) || 0;
    const edits = terrainEdits(read, tileset, terrain, 0, cells, true, {cols, rows});
    for (const [c, r, v] of edits) grid.set(`${c},${r}`, v);
    return (c, r) => read(c, r) & 0xffff;
};

test('只画了九宫格：正方形里每块都对；内角处取只差一个角的中间那块', t => {
    const terrain = makeTerrain({id: 'g', mode: 'blob', outside: 'empty'});
    terrain.tiles = placeTemplate(TEMPLATES.find(item => item.id === 'nine'), 1, COLS, COLS * ROWS);
    const tileset = sheet([terrain]);
    // 3×3 的方块：正好是九宫格的九块
    const square = [];
    for (let r = 1; r <= 3; r++) for (let c = 1; c <= 3; c++) square.push([c, r]);
    const at = paint(tileset, terrain, square);
    t.same([at(1, 1), at(2, 1), at(3, 1), at(1, 2), at(2, 2), at(3, 2), at(1, 3), at(2, 3), at(3, 3)],
        [1, 2, 3, 13, 14, 15, 25, 26, 27]);
    // L 形：(2,2) 是内角（右下的对角空着、右边和下边都连着）
    const ell = [[1, 1], [2, 1], [3, 1], [1, 2], [2, 2], [3, 2], [1, 3], [2, 3]];
    const at2 = paint(tileset, terrain, ell);
    // 要的是 255 去掉右下角 = 247；九宫格里没有，最接近的是中间那块（只差一个角）
    t.equal(at2(2, 2), 14, '内角只差一个角：中间那块');
    t.end();
});

test('横条平台：刷一行，两端是端头，中间是中段；只刷一格时取最接近的', t => {
    const terrain = makeTerrain({id: 'p', mode: 'edge', outside: 'empty'});
    terrain.tiles = placeTemplate(TEMPLATES.find(item => item.id === 'strip-h'), 1, COLS, COLS * ROWS);
    const tileset = sheet([terrain]);
    const at = paint(tileset, terrain, [[1, 2], [2, 2], [3, 2], [4, 2]]);
    t.same([at(1, 2), at(2, 2), at(3, 2), at(4, 2)], [1, 2, 2, 3]);
    const one = paint(tileset, terrain, [[5, 5]]);
    t.ok([1, 2, 3].includes(one(5, 5)), '单独一格：没有单块，取三块里最接近的一块，不是空着');
    t.end();
});

test('地图名义大小外面（负坐标）画的地形照样互相连着，和画在里面一样', t => {
    for (const mode of ['edge', 'blob']) {
        for (const outside of ['empty', 'same']) {
            const terrain = makeTerrain({id: 'x', mode, outside});
            terrain.tiles = placeTemplate(TEMPLATES.find(item => item.id === (mode === 'edge' ? 'edge' : 'blob')), 1, COLS, COLS * ROWS);
            const tileset = sheet([terrain]);
            // 一个 4×4 的环加一条竖条：横的、竖的、拐角、单独伸出去的都有
            const shape = [];
            for (let i = 0; i < 4; i++) shape.push([i, 0], [i, 3], [0, i], [3, i]);
            shape.push([5, 0], [5, 1], [5, 2]);
            const at = (dx, dy) => {
                const got = paint(tileset, terrain, shape.map(([c, r]) => [c + dx, r + dy]), 30, 30);
                return shape.map(([c, r]) => got(c + dx, r + dy));
            };
            // 离地图四条边都远的地方是对照
            const inside = at(10, 10);
            t.same(at(-20, -20), inside, `${mode} / 地图外${outside}：整个画在负坐标`);
            t.same(at(-2, 10), inside, `${mode} / 地图外${outside}：跨着左边`);
            t.same(at(10, -1), inside, `${mode} / 地图外${outside}：跨着上边`);
            t.same(at(28, 27), inside, `${mode} / 地图外${outside}：跨着右下`);
        }
    }
    t.end();
});

test('地图外算同类：贴着地图边、本身在里面的那格，朝外那一侧不画边', t => {
    const terrain = makeTerrain({id: 'p', mode: 'edge', outside: 'same'});
    terrain.tiles = placeTemplate(TEMPLATES.find(item => item.id === 'edge'), 1, COLS, COLS * ROWS);
    const tileset = sheet([terrain]);
    const maskOf = index => tableOf(tileset).byIndex.get(index).mask;
    // 左上角那格：上、左都在地图外，算连着；右、下是空的
    t.equal(maskOf(paint(tileset, terrain, [[0, 0]])(0, 0)), 1 | 8);
    // 在地图外面的一格：四周的空格不算同类，是单独一块
    t.equal(maskOf(paint(tileset, terrain, [[-3, -3]])(-3, -3)), 0);
    t.end();
});

test('存档：tiles 原样写出、读回；老作品不多写 tiles', t => {
    const {Tileset} = require('../../src/engine/tilemap/tilemap');
    const set = new Tileset({name: 'a', tileWidth: 16, tileHeight: 16, terrains: [
        {id: 'x', name: '草', mode: 'blob', at: 1, tiles: {1: 28, 2: 124, 999: 300, bad: 1}},
        {id: 'y', name: '老', mode: 'corner', at: 5}
    ]});
    const json = set.toJSON();
    t.same(json.terrains[0].tiles, {1: 28, 2: 124}, '不合法的号和掩码丢掉');
    t.notOk('tiles' in json.terrains[1]);
    t.same(new Tileset(json).terrains[0].tiles, {1: 28, 2: 124});
    t.end();
});

test('格子里的值带着槽号', t => {
    const terrain = makeTerrain({id: 's', mode: 'edge'});
    terrain.tiles = {1: 0};
    const grid = new Map();
    const edits = terrainEdits((c, r) => grid.get(`${c},${r}`) || 0, sheet([terrain]), terrain, 2, [[0, 0]], true, {cols: 4, rows: 4});
    t.equal(edits[0][2], makeCell(1, 2));
    t.end();
});
