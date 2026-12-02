/**
 * 瓦片地图拆成一个文件：<角色>/瓦片地图.json。
 *
 *   {"tags": ["水"],
 *    "tilesets": [{"name": "地形", "costume": "tiles", "tileWidth": 32, "tileHeight": 32,
 *                  "tiles": {"1": {"collide": "solid"}, "2": {"collide": "solid", "shape": "slope-r"}}}],
 *    "maps": [{"name": "第一关", "cols": 8, "rows": 3, "tileWidth": 32, "tileHeight": 32,
 *              "layers": [{"name": "地面", "legend": {"#": 1, "/": 2, "%": {"tile": 2, "flipH": true}},
 *                          "rows": ["........", ".../##%.", "########"]}],
 *              "markers": [{"type": "出生点", "x": 48, "y": 16}]}]}
 *
 * 一格一个字符的字符画，图例说每个字符是哪块瓦片；`.` 和空格永远是空。瓦片号从 1 数，
 * 按瓦片集从左到右、从上到下。
 *
 * 瓦片集、地图、层都按名字认：同名的改原来那件（id、地形、规则跟着留下），新名字新加，
 * 没写的删掉。写入走 runtime.tilemaps 的正规方法，地图页和协作都收得到 TILEMAP_CHANGED。
 */
import {FileError, type FileSource} from './virtualFiles';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const INDEX_MASK = 0xFFFF;
const SLOT_SHIFT = 16;
const SLOT_MASK = 0x3F;
const FLIP_H = 1 << 22;
const FLIP_V = 1 << 23;
const TRANSPOSE = 1 << 24;
const EMPTY = new Set(['.', ' ']);
/** 读出来配图例用的字符：瓦片再多就接着用汉字区，一格总是一个字符 */
const SYMBOLS = '#=+*%@&ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const symbolAt = (index: number): string => index < SYMBOLS.length ? SYMBOLS[index] :
    String.fromCharCode(0x4E00 + index - SYMBOLS.length);

const FIELDS = {
    tags: 'Your own tag names; tiles refer to them by name (the built-in solid and platform are written as collide).',
    'tilesets[]': '{name, costume (a costume of this sprite; a .pixels.txt sheet works), tileWidth, tileHeight, margin, spacing, smooth, tiles, terrains}',
    'tilesets[].terrains[]': '{name, mode: "blob"|"edge"|"corner", tiles: {tile number: "n ne e se s sw w nw" (the sides and corners where this tile connects to the same terrain; "" for none)}, layout + at (instead of tiles: put a built-in layout with its top-left on tile at: nine 3x3, nine-inner 5x3, strip-h 3x1, strip-h4 4x1, strip-v 1x3, corner 4x4, edge 4x4, blob 7x7), outside: "same"|"empty", joins: [tile numbers that count as this terrain]}. mode blob looks at all eight neighbours (a corner only counts when both its sides connect); edge uses n e s w; corner uses nw ne sw se. Missing connections fall back to the closest tile. Listing terrains replaces them all.',
    'tilesets[].tiles': 'Sparse, by tile number (1 = top-left of the sheet): {name, collide: "solid"|"platform", shape, tags:[names], cast: "wall"|"object"|"none", props, span: [w,h] (a big tile covering w×h cells; it occupies one map cell, its foot), origin: [x,y] (offset of the foot, in pixels, e.g. [-32,-64]), frames, duration (ms per frame), step (1×1 tiles: next frame is this many tiles on), animColumns (big tiles: frames per row, 1 = vertical strip; default all in one row), animGap: [x,y] (cells between frames), phase: "random" (each map cell starts on a different frame; default all in sync)}. The frames of a big tile are same-sized blocks laid out from it like an atlas animation in Godot: a 2×1 plant with frames 4 uses tiles 1, 3, 5, 7. Shapes: full, half-b, half-t, half-l, half-r, slope-r, slope-l, slope-r-low, slope-r-high, slope-l-high, slope-l-low, ceil-r, ceil-l.',
    'maps[]': '{name, cols, rows, tileWidth, tileHeight, orientation: "ortho"|"iso"|"stagger"|"hex", origin: [x,y] (map point placed on the sprite, map units from the top-left, y down; may be negative or past the map edge; default map centre), props, layers, markers}',
    'maps[].layers[]': '{name, legend, rows, visible, opacity 0-1, collide, parallax: [x,y], receive 0-100 (how much light it takes), cast (blocks light), tint, sort: "layer"|"row" ("row" interleaves this layer with the sprites in front of it by foot row, so characters walk behind trees and in front of each other)}. First layer is drawn lowest.',
    'maps[].layers[].legend': 'char -> tile number (1 to the number of tiles the sheet cuts into, counted left to right, top to bottom; tiles need no entry in tilesets[].tiles), or {tile, tileset (name; default the first), flipH, flipV, transpose}, or {terrain (name), tileset}: those cells are painted with the terrain and its edges and corners join up by themselves.',
    'maps[].layers[].rows': 'One string per map row, one character per cell. "." and space are empty. Leave rows out to keep the cells already there.',
    'maps[].markers[]': '{type, name, x, y, width, height, props, sprite}; x and y are map units from the top-left, y down. Listing markers replaces them all.'
};

const fail = (message: string, path: string): never => {
    throw new FileError('E_TILEMAP', message, path);
};

const managerOf = (target: Any): Any => target.runtime.tilemaps;

/** 地形的连接写成方位词：整套 n ne e se s sw w nw，四边 n e s w，四角 nw ne sw se。位序和 scratch-vm 的 terrain.js 一样。 */
const TERRAIN_DIRS: Record<string, Array<[string, number]>> = {
    blob: [['n', 1], ['ne', 2], ['e', 4], ['se', 8], ['s', 16], ['sw', 32], ['w', 64], ['nw', 128]],
    edge: [['n', 1], ['e', 2], ['s', 4], ['w', 8]],
    corner: [['nw', 1], ['ne', 2], ['sw', 4], ['se', 8]]
};
const dirsOf = (mode: string, mask: number): string => (TERRAIN_DIRS[mode] ?? []).filter(([, bit]) => mask & bit).map(([name]) => name).join(' ');
/** 方位词 → 掩码；有不认识的词返回那个词。 */
const maskOfDirs = (mode: string, text: unknown): number | string => {
    if (typeof text === 'number') return text;
    let mask = 0;
    for (const word of String(text ?? '').trim().toLowerCase().split(/[\s,]+/).filter(Boolean)) {
        if (word === 'none') continue;
        if (word === 'all') {
            mask |= (TERRAIN_DIRS[mode] ?? []).reduce((all, [, bit]) => all | bit, 0);
            continue;
        }
        const hit = (TERRAIN_DIRS[mode] ?? []).find(([name]) => name === word);
        if (!hit) return word;
        mask |= hit[1];
    }
    return mask;
};
const terrainLibOf = (target: Any): Any => managerOf(target).constructor.terrain;

const tagNames = (store: Any, tile: Any): Any => {
    if (!Array.isArray(tile?.tags)) return tile;
    const {tags, ...rest} = tile;
    const names = tags.map((id: string) => store.tags.find((tag: Any) => tag.id === id)?.name).filter(Boolean);
    return names.length ? {...rest, tags: names} : rest;
};

const layerText = (map: Any, layer: Any, tilesets: Any[]): {legend: Record<string, unknown>; rows: string[]} => {
    const symbols = new Map<number, string>();
    const legend: Record<string, unknown> = {};
    const rows: string[] = [];
    for (let r = 0; r < map.rows; r++) {
        let row = '';
        for (let c = 0; c < map.cols; c++) {
            const cell = layer.get(c, r);
            const tile = cell & INDEX_MASK;
            if (!tile) {
                row += '.';
                continue;
            }
            // 格子上的自定义标记不进字符画
            const key = (cell & (TRANSPOSE * 2 - 1)) >>> 0;
            let symbol = symbols.get(key);
            if (!symbol) {
                symbol = symbolAt(symbols.size);
                symbols.set(key, symbol);
                const slot = (cell >>> SLOT_SHIFT) & SLOT_MASK;
                const name = tilesets.find(set => set.id === map.tilesets[slot])?.name;
                const flips = {
                    ...(cell & FLIP_H ? {flipH: true} : {}),
                    ...(cell & FLIP_V ? {flipV: true} : {}),
                    ...(cell & TRANSPOSE ? {transpose: true} : {})
                };
                legend[symbol] = slot === 0 && !Object.keys(flips).length ? tile :
                    {tile, ...(slot === 0 ? {} : {tileset: name}), ...flips};
            }
            row += symbol;
        }
        rows.push(row);
    }
    return {legend, rows};
};

const readValue = (target: Any): Any => {
    const store = managerOf(target).storeOf(target);
    if (!store) return {tags: [], tilesets: [], maps: []};
    return {
        tags: store.tags.map((tag: Any) => tag.name),
        tilesets: store.tilesets.map((set: Any) => ({
            name: set.name,
            costume: set.costumeName,
            tileWidth: set.tileWidth,
            tileHeight: set.tileHeight,
            ...(set.margin ? {margin: set.margin} : {}),
            ...(set.spacing ? {spacing: set.spacing} : {}),
            ...(set.smooth ? {smooth: true} : {}),
            tiles: Object.fromEntries(Object.keys(set.tiles).map(key => [key, tagNames(store, set.tiles[key])])),
            ...(set.terrains.length ? {terrains: set.terrains.map((terrain: Any) => {
                const own = terrainLibOf(target).tilesOfTerrain(terrain, set.columns, set.count);
                return {
                    name: terrain.name,
                    mode: terrain.mode,
                    tiles: Object.fromEntries(Object.keys(own).map(key => [key, dirsOf(terrain.mode, own[key])])),
                    ...(terrain.outside === 'empty' ? {outside: 'empty'} : {}),
                    ...(terrain.joins?.length ? {joins: terrain.joins} : {})
                };
            })} : {})
        })),
        maps: store.maps.map((map: Any) => ({
            name: map.name,
            cols: map.cols,
            rows: map.rows,
            tileWidth: map.tileWidth,
            tileHeight: map.tileHeight,
            ...(map.orientation !== 'ortho' ? {orientation: map.orientation} : {}),
            ...(map.origin ? {origin: map.origin} : {}),
            ...(Object.keys(map.props || {}).length ? {props: map.props} : {}),
            layers: map.layers.map((layer: Any) => ({
                name: layer.name,
                ...(layer.visible ? {} : {visible: false}),
                ...(layer.opacity !== 1 ? {opacity: layer.opacity} : {}),
                ...(layer.collide ? {} : {collide: false}),
                ...(layer.parallax[0] !== 1 || layer.parallax[1] !== 1 ? {parallax: layer.parallax} : {}),
                ...(layer.receive !== 100 ? {receive: layer.receive} : {}),
                ...(layer.cast ? {cast: true} : {}),
                ...(layer.tint ? {tint: layer.tint} : {}),
                ...(layer.sort === 'row' ? {sort: 'row'} : {}),
                // 生成层的格子是规则算的，写不回去
                ...(layer.auto ? {generated: true} : layerText(map, layer, store.tilesets))
            })),
            ...(map.markers.length ? {markers: map.markers.map(({id: _id, w, h, ...marker}: Any) => ({
                ...marker, ...(w ? {width: w} : {}), ...(h ? {height: h} : {})
            }))} : {})
        }))
    };
};

const isName = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** 一处不对整份不写，所以先查完 */
/**
 * 一张瓦片集切出来几块：和渲染器的切法（scratch-render TileAtlas.set）同一个算式，按造型的舞台尺寸算。
 * 瓦片号只是「图上第几格」，tiles 里没写的块也是合法的；超出这个数的块渲染器当透明，一点提示都没有，
 * 所以写进来时就要拦。造型尺寸取不到（还没解出来）时返回 0，不拦。
 * 矢量造型是栅格化后再切，边上会多出不到一个像素：留半个单位的余量，别把最后一列误判成超出。
 */
const gridOf = (target: Any, set: Any): {columns: number; rows: number} => {
    const size = target.getCostumes().find((item: Any) => item.name === set?.costume)?.size;
    if (!Array.isArray(size) || !(size[0] > 0) || !(size[1] > 0)) return {columns: 0, rows: 0};
    const margin = Math.max(0, Number(set.margin) || 0);
    const spacing = Math.max(0, Number(set.spacing) || 0);
    const along = (length: number, tile: number): number =>
        Math.max(0, Math.floor((length + 0.5 - 2 * margin + spacing) / (tile + spacing)));
    return {columns: along(size[0], set.tileWidth), rows: along(size[1], set.tileHeight)};
};
const tileCountOf = (target: Any, set: Any): number => {
    const {columns, rows} = gridOf(target, set);
    return Math.min(65535, columns * rows);
};

const validate = (target: Any, next: Any, path: string): void => {
    if (!next || typeof next !== 'object' || Array.isArray(next)) fail('Write {tags, tilesets, maps}', path);
    const errors: string[] = [];
    const known = new Set(['tags', 'tilesets', 'maps']);
    for (const key of Object.keys(next)) if (!known.has(key)) errors.push(`Unknown key ${key}`);
    const tags = new Set<string>([...(next.tags ?? []),
        ...(managerOf(target).storeOf(target)?.tags ?? []).map((tag: Any) => tag.name)]);
    const costumes = target.getCostumes().map((item: Any) => item.name);
    const sets = new Map<string, Any>();
    (next.tilesets ?? []).forEach((set: Any, i: number) => {
        const at = `tilesets[${i}]`;
        if (!isName(set?.name)) return void errors.push(`${at}.name is required`);
        if (sets.has(set.name)) errors.push(`${at}: duplicate name ${set.name}`);
        sets.set(set.name, set);
        if (!costumes.includes(set.costume)) errors.push(`${at}: this sprite has no costume "${set.costume}" (has: ${costumes.join(', ')})`);
        for (const key of ['tileWidth', 'tileHeight']) if (!(set[key] > 0)) errors.push(`${at}.${key} must be above 0`);
        for (const [key, tile] of Object.entries<Any>(set.tiles ?? {})) {
            if (!(Number(key) >= 1)) errors.push(`${at}.tiles: tile numbers start at 1, got ${key}`);
            if (tile.collide !== undefined && tile.collide !== 'solid' && tile.collide !== 'platform') {
                errors.push(`${at}.tiles.${key}.collide must be solid or platform`);
            }
            for (const tag of tile.tags ?? []) if (!tags.has(tag)) errors.push(`${at}.tiles.${key}: unknown tag ${tag}; add it to tags`);
        }
        const terrainNames = new Set<string>();
        (set.terrains ?? []).forEach((terrain: Any, j: number) => {
            const here = `${at}.terrains[${j}]`;
            if (!isName(terrain?.name)) return void errors.push(`${here}.name is required`);
            if (terrainNames.has(terrain.name)) errors.push(`${here}: duplicate name ${terrain.name}`);
            terrainNames.add(terrain.name);
            const layoutId = terrain.layout;
            const layout = layoutId ? terrainLibOf(target).TEMPLATES.find((item: Any) => item.id === layoutId) : null;
            if (layoutId && !layout) errors.push(`${here}.layout: unknown layout ${layoutId}`);
            if (layoutId && !(terrain.at >= 1)) errors.push(`${here}.at: the tile number of the layout's top-left, from 1`);
            const mode = terrain.mode ?? layout?.mode;
            if (!TERRAIN_DIRS[mode]) return void errors.push(`${here}.mode must be blob, edge or corner`);
            if (!layoutId && !terrain.tiles) errors.push(`${here}: give tiles, or layout and at`);
            for (const [key, text] of Object.entries<Any>(terrain.tiles ?? {})) {
                if (!(Number(key) >= 1)) errors.push(`${here}.tiles: tile numbers start at 1, got ${key}`);
                const mask = maskOfDirs(mode, text);
                if (typeof mask === 'string') errors.push(`${here}.tiles.${key}: "${mask}" is not a direction for mode ${mode} (${TERRAIN_DIRS[mode].map(([name]) => name).join(' ')})`);
            }
            if (terrain.outside !== undefined && terrain.outside !== 'same' && terrain.outside !== 'empty') errors.push(`${here}.outside must be same or empty`);
        });
    });
    // 地图引用的瓦片集：文件里写了就按文件，没写（只改地图）就是角色身上现有的那几套
    const usable: Any[] = next.tilesets ?? (managerOf(target).storeOf(target)?.tilesets ?? []).map((set: Any) => ({
        name: set.name, costume: set.costumeName, tileWidth: set.tileWidth, tileHeight: set.tileHeight,
        margin: set.margin, spacing: set.spacing}));
    const counts = new Map<string, number>(usable.filter(set => isName(set?.name))
        .map(set => [set.name, tileCountOf(target, set)]));
    (next.tilesets ?? []).forEach((set: Any, i: number) => {
        const count = counts.get(set?.name) ?? 0;
        if (!count) return;
        for (const key of Object.keys(set.tiles ?? {})) {
            if (Number(key) > count) errors.push(`tilesets[${i}].tiles: tile ${key} is not on the sheet; "${set.name}" has tiles 1-${count}`);
        }
    });
    const seen = new Set<string>();
    (next.maps ?? []).forEach((map: Any, i: number) => {
        const at = `maps[${i}]`;
        if (!isName(map?.name)) return void errors.push(`${at}.name is required`);
        if (seen.has(map.name)) errors.push(`${at}: duplicate name ${map.name}`);
        seen.add(map.name);
        for (const key of ['cols', 'rows', 'tileWidth', 'tileHeight']) if (!(map[key] > 0)) errors.push(`${at}.${key} must be above 0`);
        const names = new Set<string>();
        (map.layers ?? []).forEach((layer: Any, j: number) => {
            const here = `${at}.layers[${j}]`;
            if (!isName(layer?.name)) return void errors.push(`${here}.name is required`);
            if (names.has(layer.name)) errors.push(`${here}: duplicate name ${layer.name}`);
            names.add(layer.name);
            if (!layer.rows) return;
            if (!Array.isArray(layer.rows)) return void errors.push(`${here}.rows is a list of strings`);
            if (layer.rows.length > map.rows) errors.push(`${here}: ${layer.rows.length} rows, the map has ${map.rows}`);
            const legend = layer.legend ?? {};
            layer.rows.forEach((row: string, r: number) => {
                const chars = Array.from(row);
                if (chars.length > map.cols) errors.push(`${here}.rows[${r}]: ${chars.length} cells, the map has ${map.cols}`);
                for (const char of new Set(chars)) {
                    if (!EMPTY.has(char) && !(char in legend)) errors.push(`${here}.rows[${r}]: "${char}" is not in the legend`);
                }
            });
            for (const [char, item] of Object.entries<Any>(legend)) {
                if (Array.from(char).length !== 1 || EMPTY.has(char)) errors.push(`${here}.legend: "${char}" must be one character other than . and space`);
                if (item && typeof item === 'object' && 'terrain' in item) {
                    const setName = item.tileset ?? usable[0]?.name;
                    const fileSet = (next.tilesets ?? []).find((set: Any) => set?.name === setName);
                    const liveSet = (managerOf(target).storeOf(target)?.tilesets ?? []).find((set: Any) => set.name === setName);
                    const names = fileSet ? (fileSet.terrains ?? []).map((terrain: Any) => terrain?.name) :
                        (liveSet?.terrains ?? []).map((terrain: Any) => terrain.name);
                    if (!names.includes(item.terrain)) errors.push(`${here}.legend["${char}"]: tileset "${setName}" has no terrain ${item.terrain}`);
                    continue;
                }
                const tile = typeof item === 'number' ? item : item?.tile;
                if (!(tile >= 1)) errors.push(`${here}.legend["${char}"]: tile numbers start at 1`);
                if (item?.tileset && !sets.has(item.tileset)) errors.push(`${here}.legend["${char}"]: no tileset ${item.tileset}`);
                const setName = item?.tileset ?? usable[0]?.name;
                if (!usable.length) errors.push(`${here}.legend["${char}"]: there is no tileset to take tile ${tile} from; add one to tilesets`);
                const count = counts.get(setName) ?? 0;
                // 超出图的块渲染器当透明画（整片地方空着、没有任何报错），和 rows 里写了图例没有的字一样当错
                if (tile >= 1 && count && tile > count) {
                    errors.push(`${here}.legend["${char}"]: tile ${tile} is not on the sheet; tileset "${setName}" has tiles 1-${count}`);
                }
            }
        });
    });
    if (errors.length) fail(errors.slice(0, 12).join('\n'), path);
};

const cellOf = (map: Any, store: Any, item: Any): number => {
    const spec = typeof item === 'number' ? {tile: item} : item;
    const tileset = spec.tileset ? store.tilesets.find((set: Any) => set.name === spec.tileset) : store.tilesets[0];
    const slot = tileset ? map.slotOf(tileset.id) : 0;
    return ((spec.tile & INDEX_MASK) | (Math.max(0, slot) << SLOT_SHIFT) | (spec.flipH ? FLIP_H : 0) |
        (spec.flipV ? FLIP_V : 0) | (spec.transpose ? TRANSPOSE : 0)) >>> 0;
};

const LAYER_KEYS = ['visible', 'opacity', 'collide', 'parallax', 'receive', 'cast', 'tint', 'sort'];
const LAYER_DEFAULTS: Record<string, unknown> = {visible: true, opacity: 1, collide: true, parallax: [1, 1],
    receive: 100, cast: false, tint: null, sort: 'layer'};

/** 照文件把一套瓦片集的地形换掉：按名字对上的就地改（地图上已经拼好的格子还认得它），没写的删掉。 */
const writeTerrains = (target: Any, tileset: Any, specs: Any[]): void => {
    const tm = managerOf(target);
    const lib = terrainLibOf(target);
    // 刚加的瓦片集图还没解出来（列数是 0）：照造型的尺寸先算好，排法和拼地形都要它；图解出来后算出来是同一个数
    if (!(tileset.columns > 0)) {
        const grid = gridOf(target, {costume: tileset.costumeName, tileWidth: tileset.tileWidth, tileHeight: tileset.tileHeight,
            margin: tileset.margin, spacing: tileset.spacing});
        if (grid.columns > 0) {
            tileset.columns = grid.columns;
            tileset.rows = grid.rows;
            tileset.count = Math.min(65535, grid.columns * grid.rows);
        }
    }
    for (const old of [...tileset.terrains]) {
        if (!specs.some(spec => spec.name === old.name)) tm.removeTerrain(target, tileset, old);
    }
    for (const spec of specs) {
        const layout = spec.layout ? lib.TEMPLATES.find((item: Any) => item.id === spec.layout) : null;
        const mode = spec.mode ?? layout?.mode;
        const tiles: Record<string, number> = layout ?
            lib.placeTemplate(layout, spec.at, tileset.columns, tileset.count) : {};
        for (const [key, text] of Object.entries<Any>(spec.tiles ?? {})) {
            const mask = maskOfDirs(mode, text);
            if (typeof mask === 'number') tiles[key] = mask;
        }
        const fields = {mode, tiles, at: spec.at ?? 1, outside: spec.outside ?? 'same', joins: spec.joins ?? []};
        const old = tileset.terrains.find((terrain: Any) => terrain.name === spec.name);
        if (old) tm.updateTerrain(target, tileset, old, fields);
        else tm.addTerrain(target, tileset, {name: spec.name, ...fields});
    }
};

const writeValue = (target: Any, next: Any): void => {
    const tm = managerOf(target);
    const store = tm.ensureStore(target);
    for (const name of next.tags ?? []) {
        if (!store.tags.some((tag: Any) => tag.name === name)) tm.addTag(target, name);
    }
    const tagId = (name: string): string => store.tags.find((tag: Any) => tag.name === name).id;
    const tileInfo = (tile: Any): Any => Array.isArray(tile.tags) ? {...tile, tags: tile.tags.map(tagId)} : tile;

    const wantedSets = next.tilesets ?? [];
    /** 地形要等瓦片集切好（知道列数）才放得下排法：先记着，图解出来以后再写。 */
    const pending: Array<[Any, Any]> = [];
    for (const old of [...store.tilesets]) {
        if (next.tilesets && !wantedSets.some((set: Any) => set.name === old.name)) tm.removeTileset(target, old);
    }
    for (const spec of wantedSets) {
        const fields = {
            tileWidth: spec.tileWidth,
            tileHeight: spec.tileHeight,
            margin: spec.margin ?? 0,
            spacing: spec.spacing ?? 0,
            smooth: Boolean(spec.smooth)
        };
        const old = store.tilesets.find((set: Any) => set.name === spec.name);
        if (!old) {
            const made = tm.addTileset(target, {name: spec.name, costumeName: spec.costume, ...fields});
            for (const [key, tile] of Object.entries(spec.tiles ?? {})) tm.setTile(target, made, Number(key), tileInfo(tile));
            pending.push([made, spec]);
            continue;
        }
        pending.push([old, spec]);
        tm.updateTileset(target, old, old.costumeName === spec.costume ? fields :
            {...fields, costumeId: null, costumeName: spec.costume});
        if (!spec.tiles) continue;
        for (const key of Object.keys(old.tiles)) if (!(key in spec.tiles)) tm.setTile(target, old, Number(key), blank(old.tiles[key]));
        for (const [key, tile] of Object.entries(spec.tiles)) {
            tm.setTile(target, old, Number(key), {...blank(old.tiles[key]), ...tileInfo(tile)});
        }
    }

    for (const [set, spec] of pending) {
        if (spec.terrains) writeTerrains(target, set, spec.terrains);
    }

    if (!next.maps) return;
    for (const old of [...store.maps]) {
        if (!next.maps.some((map: Any) => map.name === old.name)) tm.removeMap(target, old);
    }
    for (const spec of next.maps) {
        const fields = {cols: spec.cols, rows: spec.rows, tileWidth: spec.tileWidth, tileHeight: spec.tileHeight,
            origin: spec.origin ?? null, ...(spec.orientation ? {orientation: spec.orientation} : {}),
            ...(spec.props ? {props: spec.props} : {})};
        let map = store.maps.find((item: Any) => item.name === spec.name);
        if (map) tm.updateMap(target, map, fields);
        else map = tm.addMap(target, {name: spec.name, layers: [], ...fields});
        if (spec.layers) {
            const made: Any[] = [];
            for (const layerSpec of spec.layers) {
                const layer = map.layers.find((item: Any) => item.name === layerSpec.name) ??
                    tm.addLayer(target, map, {name: layerSpec.name});
                made.push(layer);
            }
            for (const old of [...map.layers]) if (!made.includes(old)) tm.removeLayer(target, map, old);
            // 文件里的先后就是从下到上
            made.forEach((layer, index) => {
                const from = map.layers.indexOf(layer);
                if (from !== index) tm.reorderLayer(target, map, from, index);
            });
            spec.layers.forEach((layerSpec: Any, index: number) => {
                const layer = made[index];
                tm.updateLayer(target, map, layer, Object.fromEntries(LAYER_KEYS.map(key =>
                    [key, key in layerSpec ? layerSpec[key] : LAYER_DEFAULTS[key]])));
                if (!layerSpec.rows || layer.auto) return;
                const cells: number[][] = [];
                layer.forEach((c: number, r: number) => cells.push([c, r, 0]));
                const entries = Object.entries<Any>(layerSpec.legend ?? {});
                const legend = Object.fromEntries(entries.filter(([, item]) => !(item && typeof item === 'object' && 'terrain' in item))
                    .map(([char, item]) => [char, cellOf(map, store, item)]));
                // 地形的格子：先空着，铺完普通瓦片再按地形拼（边角自动选）
                const terrainCells = new Map<string, Array<[number, number]>>();
                layerSpec.rows.forEach((row: string, r: number) => {
                    Array.from(row).forEach((char, c) => {
                        if (EMPTY.has(char)) return;
                        if (char in legend) cells.push([c, r, legend[char]]);
                        else (terrainCells.get(char) ?? terrainCells.set(char, []).get(char))?.push([c, r]);
                    });
                });
                tm.paint(target, layer, cells);
                for (const [char, points] of terrainCells) {
                    const item = (layerSpec.legend ?? {})[char];
                    const tileset = item.tileset ? store.tilesets.find((set: Any) => set.name === item.tileset) : store.tilesets[0];
                    const terrain = tileset?.terrains.find((one: Any) => one.name === item.terrain);
                    if (!tileset || !terrain) continue;
                    let at = points;
                    if (terrain.mode === 'corner') {
                        // 看角的地形按角刷：一格整块都是这种地形，它的四个角都得刷上
                        const seen = new Set<string>();
                        at = [];
                        for (const [c, r] of points) {
                            for (const [dc, dr] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
                                if (!seen.has(`${c + dc},${r + dr}`)) {
                                    seen.add(`${c + dc},${r + dr}`);
                                    at.push([c + dc, r + dr]);
                                }
                            }
                        }
                    }
                    tm.paint(target, layer, tm.terrainEdits(target, map, layer, tileset, terrain, at, true, terrain.mode === 'corner'));
                }
            });
        }
        if (spec.markers) {
            for (const old of [...map.markers]) tm.removeMarker(target, map, old);
            for (const marker of spec.markers) tm.addMarker(target, map, marker);
        }
    }
};

/** 改一块瓦片是合并的；文件里没写的项要明确清掉 */
const blank = (tile: Any): Any => Object.fromEntries(Object.keys(tile ?? {}).map(key => [key, undefined]));

const stampOf = (target: Any): string => JSON.stringify(managerOf(target)?.serializeTarget?.(target) ?? null);

/** 舞台不能有地图。没有地图的角色也列这个文件（kind rig，默认不进文件清单），写上去就有了 */
export const tilemapSource = (target: Any, prefix: string, guard: () => void): FileSource | null => {
    if (target.isStage || !managerOf(target)) return null;
    const path = `${prefix}/瓦片地图.json`; // @i18n-ignore virtual path
    return {
        id: `tilemap:${target.id}`, path, kind: 'rig',
        get: () => JSON.stringify({$fields: FIELDS, value: readValue(target)}, null, 2) + '\n',
        stamp: () => stampOf(target),
        put: (value, commitGuard) => {
            guard();
            let parsed: Any;
            try { parsed = JSON.parse(String(value)); } catch { fail('瓦片地图.json is JSON', path); } // @i18n-ignore virtual path
            const next = parsed && typeof parsed === 'object' && 'value' in parsed ? parsed.value : parsed;
            validate(target, next, path);
            commitGuard?.();
            writeValue(target, next);
            commitGuard?.committed(`tilemap:${target.id}`);
        }
    };
};
