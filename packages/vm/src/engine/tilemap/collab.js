/*
 * 多人协作用：一只角色名下的地图 ↔ 一张「键 → 字符串」的表。
 *
 * 存档是一整段 JSON，协作时不能整段同步 —— 两个人各画一笔，后到的会把先到的整段盖掉。所以拆开：
 *
 *   meta                          标签的先后、图案、染色板、规则集，瓦片集和地图各自的先后
 *   g <标签 id>                   一枚自己加的标签（名字）。一枚一个键：两个人同时各加一枚，两枚都留得住
 *   t <瓦片集 id>                 一套瓦片集
 *   m <地图 id>                   一张地图：大小、层的名单和各层的显示属性、标记。不含格子
 *   c <地图 id> <层 id> <块列> <块行>   一块 32×32 的格子
 *
 * 每个键后写的盖先写的。两个人画在不同的块里互不相干；画在同一块里，后落笔的那一块算数。
 * 分隔用空格：id 是 uid 生成的，那套字符里没有空格。
 *
 * 落别人的改动时尽量就地改（换一块格子、改一张地图的属性），只有图块集、地图的增删才整个重建
 * —— 就地改不用重新解图块集的图，别人拖着画的时候这边看到的是连续的。
 */
const {rulesetJson} = require('./rules');
const Base64Util = require('../../util/base64-util');
const {TileLayer, CHUNK_CELLS, CHUNK_SIZE, chunkKey} = require('./tile-layer');
const {Tileset, Tilemap, TilemapStore, makeMarker, tagsFromJson, hexOf, VERSION, MAX_TAGS} = require('./tilemap');

/**
 * 表里的标签 → 名单 [{id, name}]。
 *
 * 现在的写法：meta.tags 是一串 id（只管先后），名字在各自的「g <id>」键里。有键的才算数 ——
 * meta 是后写的盖先写的，两个人同时各加一枚时 meta 里可能只剩一个人的那一枚，另一枚靠它自己的键留住，
 * 接在后面；被删掉的标签键没了，meta 里就算还列着也不算。
 * 旧文档（meta.tags 是名字，或者 meta.flags）没有这些键：整份照旧存档的办法转。
 * @param {object} meta 解出来的 meta。
 * @param {Map<string, string>} record 整张表。
 * @returns {Array<{id: string, name: string}>} 名单。
 */
const tagsOf = (meta, record) => {
    const names = new Map();
    for (const [key, text] of record) {
        if (key.charCodeAt(0) !== 103 || key.charCodeAt(1) !== 32) continue;
        let name = null;
        try {
            name = JSON.parse(text).name;
        } catch (e) {
            name = null;
        }
        if (typeof name === 'string' && name) names.set(key.slice(2), name);
    }
    // 旧文档（meta 上没有 v: 2）：没有单独的标签键，名字直接写在 meta 里
    if (!(Number(meta.v) >= 2)) return tagsFromJson(meta);
    const listed = Array.isArray(meta.tags) ? meta.tags : [];
    const out = [];
    for (const id of listed) {
        if (typeof id === 'string' && names.has(id) && out.length < MAX_TAGS) {
            out.push({id, name: names.get(id)});
            names.delete(id);
        }
    }
    // meta 里没列到的（同时加的那一枚）：按 id 排，两边排出来一样
    for (const id of Array.from(names.keys()).sort()) {
        if (out.length < MAX_TAGS) out.push({id, name: names.get(id)});
    }
    return out;
};

const LAYER_KEYS = ['name', 'visible', 'opacity', 'tint', 'collide', 'parallax', 'above', 'locked', 'sort', 'receive', 'cast',
    'auto'];
const TILESET_KEYS = ['name', 'costumeId', 'costumeName', 'tileWidth', 'tileHeight', 'margin', 'spacing', 'smooth'];

/**
 * 一块格子 → 字符串：按行存，连着的同一个值算一段，每段 [长度 u16, 值 u32]，再转 base64。
 * 编好的留在块上，块没再改过就直接用。
 * @param {object} chunk 块。
 * @returns {string} 编好的。
 */
const encodeChunk = chunk => {
    const cached = chunk._collab;
    if (cached && cached.version === chunk.version) return cached.text;
    const ids = chunk.ids;
    let runs = 1;
    for (let i = 1; i < CHUNK_CELLS; i++) {
        if (ids[i] !== ids[i - 1]) runs++;
    }
    const out = new Uint8Array(runs * 6);
    const view = new DataView(out.buffer);
    let at = 0;
    let start = 0;
    for (let i = 1; i <= CHUNK_CELLS; i++) {
        if (i === CHUNK_CELLS || ids[i] !== ids[start]) {
            view.setUint16(at, i - start, true);
            view.setUint32(at + 2, ids[start], true);
            at += 6;
            start = i;
        }
    }
    const text = Base64Util.uint8ArrayToBase64(out);
    chunk._collab = {version: chunk.version, text};
    return text;
};

/**
 * @param {string} text encodeChunk 编的。
 * @returns {?{ids: Uint32Array, n: number}} 格子和非空的个数；坏数据是 null。
 */
const decodeChunk = text => {
    let data;
    try {
        data = Base64Util.base64ToUint8Array(text);
    } catch (e) {
        return null;
    }
    if (data.length % 6 !== 0) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const ids = new Uint32Array(CHUNK_CELLS);
    let i = 0;
    let n = 0;
    for (let at = 0; at < data.length && i < CHUNK_CELLS; at += 6) {
        const length = Math.min(view.getUint16(at, true), CHUNK_CELLS - i);
        const value = view.getUint32(at + 2, true);
        if (value !== 0) {
            ids.fill(value, i, i + length);
            n += length;
        }
        i += length;
    }
    return {ids, n};
};

const mapJson = map => {
    const json = map.toJSON();
    for (const layer of json.layers) delete layer.data;
    return json;
};

/**
 * 这只角色的地图拆成一张表。
 * @param {?TilemapStore} store 角色的地图；没有就是空表。
 * @returns {Map<string, string>} 键 → 值。
 */
const toRecord = store => {
    const out = new Map();
    if (!store || (store.maps.length === 0 && store.tilesets.length === 0)) return out;
    out.set('meta', JSON.stringify({
        v: VERSION, tags: store.tags.map(tag => tag.id), patterns: store.patterns, tints: store.tints.map(hexOf),
        rulesets: store.rulesets.map(rulesetJson),
        tilesets: store.tilesets.map(x => x.id), maps: store.maps.map(x => x.id)
    }));
    for (const tag of store.tags) out.set(`g ${tag.id}`, JSON.stringify({name: tag.name}));
    for (const tileset of store.tilesets) out.set(`t ${tileset.id}`, JSON.stringify(tileset.toJSON()));
    for (const map of store.maps) {
        out.set(`m ${map.id}`, JSON.stringify(mapJson(map)));
        for (const layer of map.layers) {
            for (const chunk of layer.chunks.values()) {
                if (chunk.n === 0) continue;
                out.set(`c ${map.id} ${layer.id} ${chunk.cx} ${chunk.cy}`, encodeChunk(chunk));
            }
        }
    }
    return out;
};

const parse = text => {
    try {
        return JSON.parse(text);
    } catch (e) {
        return null;
    }
};

const putChunk = (layer, cx, cy, text) => {
    const key = chunkKey(cx, cy);
    const old = layer.chunks.get(key);
    const decoded = typeof text === 'string' ? decodeChunk(text) : null;
    if (old) layer.count -= old.n;
    if (decoded && decoded.n > 0) {
        if (old && old.owner === layer) {
            // 就地换内容：块还是那个对象，渲染那边按版本号知道要重传
            old.ids.set(decoded.ids);
            old.n = decoded.n;
            old.version++;
            old._collab = {version: old.version, text};
        } else {
            layer.chunks.set(key, {
                cx, cy, ids: decoded.ids, n: decoded.n, version: (old ? old.version : 0) + 1, owner: layer,
                _collab: {version: (old ? old.version : 0) + 1, text}
            });
        }
        layer.count += decoded.n;
        const c0 = cx * CHUNK_SIZE;
        const r0 = cy * CHUNK_SIZE;
        const b = layer._bounds;
        layer._bounds = b ? {
            c0: Math.min(b.c0, c0), r0: Math.min(b.r0, r0),
            c1: Math.max(b.c1, c0 + CHUNK_SIZE), r1: Math.max(b.r1, r0 + CHUNK_SIZE)
        } : {c0, r0, c1: c0 + CHUNK_SIZE, r1: r0 + CHUNK_SIZE};
    } else if (old && old.owner === layer) {
        // 和本地擦空一样：块留着、清零，不从表里拿掉
        old.ids.fill(0);
        old.n = 0;
        old.version++;
        old._collab = null;
    } else if (old) {
        layer.chunks.delete(key);
    }
    // 范围先按整块记，第一次有人问时再逐格收紧
    layer._boundsDirty = true;
    layer.boundsVersion++;
    layer.version++;
    layer.runtime = null;
};

const chunkAddress = key => {
    const parts = key.split(' ');
    if (parts.length !== 5) return null;
    const cx = Number(parts[3]);
    const cy = Number(parts[4]);
    if (!Number.isInteger(cx) || !Number.isInteger(cy)) return null;
    return {mapId: parts[1], layerId: parts[2], cx, cy};
};

/**
 * 照着表整个建一份新的。
 * @param {Map<string, string>} record 表。
 * @returns {?TilemapStore} 新的；表里没有地图时是 null。
 */
const buildStore = record => {
    const meta = parse(record.get('meta') || '');
    if (!meta) return null;
    // 旧文档（meta 上没有 v）里的地图、瓦片是旧写法：把版本带下去，读的时候照旧的转
    const json = {
        v: Number(meta.v) >= 2 ? Number(meta.v) : 1, tags: tagsOf(meta, record), patterns: meta.patterns, tints: meta.tints,
        rulesets: meta.rulesets, tilesets: [], maps: []
    };
    for (const id of meta.tilesets || []) {
        const item = parse(record.get(`t ${id}`) || '');
        if (item) json.tilesets.push(item);
    }
    for (const id of meta.maps || []) {
        const item = parse(record.get(`m ${id}`) || '');
        if (item) json.maps.push(item);
    }
    const store = TilemapStore.fromJSON(json);
    for (const [key, text] of record) {
        if (key.charCodeAt(0) !== 99 || key.charCodeAt(1) !== 32) continue;
        const address = chunkAddress(key);
        const map = address && store.maps.find(x => x.id === address.mapId);
        const layer = map && map.layers.find(x => x.id === address.layerId);
        if (layer) putChunk(layer, address.cx, address.cy, text);
    }
    return store;
};

const patchTileset = (tileset, json) => {
    // 旧文档里瓦片上是位掩码：照这边名单的次序换成标签 id
    const tagIds = tileset.store ? tileset.store.tags.map(tag => tag.id) : null;
    const fresh = new Tileset(Object.assign({}, json, {tagIds}));
    const reload = fresh.costumeId !== tileset.costumeId || fresh.costumeName !== tileset.costumeName;
    for (const key of TILESET_KEYS) tileset[key] = fresh[key];
    tileset.tiles = fresh.tiles;
    tileset._bits.clear();
    tileset.terrains = fresh.terrains;
    tileset.terrainRevision = (tileset.terrainRevision || 0) + 1;
    tileset.shapeRevision = (tileset.shapeRevision || 0) + 1;
    tileset._names = null;
    if (reload) tileset.loadedAssetId = null;
};

const patchMap = (map, json) => {
    const fresh = Tilemap.fromJSON(json);
    map.name = fresh.name;
    map.tileWidth = fresh.tileWidth;
    map.tileHeight = fresh.tileHeight;
    map.cols = fresh.cols;
    map.rows = fresh.rows;
    map.origin = fresh.origin;
    map.orientation = fresh.orientation;
    map.tilesets = fresh.tilesets;
    map.markers = fresh.markers.map(makeMarker);
    map.diagonal = fresh.diagonal;
    map.props = fresh.props;
    const old = new Map(map.layers.map(layer => [layer.id, layer]));
    map.layers = fresh.layers.map(layer => {
        const kept = old.get(layer.id);
        if (!kept) return new TileLayer(layer.id, layer.name);
        return kept;
    });
    fresh.layers.forEach((layer, i) => {
        for (const key of LAYER_KEYS) map.layers[i][key] = layer[key];
    });
    map.revision++;
};

/**
 * 把表落到角色上。
 * @param {TilemapManager} manager 地图管理器。
 * @param {RenderedTarget} target 角色。
 * @param {Map<string, string>} want 表（文档里的样子）。
 * @returns {boolean} 改了东西没有。
 */
const applyRecord = (manager, target, want) => {
    const sprite = target.sprite;
    const runtime = manager.runtime;
    const old = sprite.tilemap || null;
    const now = toRecord(old);
    const changed = [];
    for (const [key, text] of want) {
        if (now.get(key) !== text) changed.push(key);
    }
    for (const key of now.keys()) {
        if (!want.has(key)) changed.push(key);
    }
    if (changed.length === 0) return false;

    const meta = parse(want.get('meta') || '');
    const sameList = (list, ids) => Array.isArray(ids) && list.length === ids.length && list.every((x, i) => x.id === ids[i]);
    if (!meta || !old || !sameList(old.tilesets, meta.tilesets) || !sameList(old.maps, meta.maps)) {
        // 图块集、地图有增删（或者这边还没有地图）：整个重建
        const store = buildStore(want);
        if (old) manager.disposeStore(old);
        sprite.tilemap = store;
        if (store) {
            for (const clone of sprite.clones) {
                clone.currentTilemap = Math.max(0, Math.min(store.maps.length - 1, clone.currentTilemap || 0));
            }
            manager._syncAtlases(sprite);
        }
        manager.refreshSprite(sprite);
        runtime.emit('TILEMAP_CHANGED', {sprite, what: 'store', remote: true});
        runtime.requestRedraw();
        return true;
    }

    let structure = false;
    let rulesChanged = false;
    // 标签：meta 或者任何一枚的键变了，就照表重排一遍名单。瓦片上存的是 id，名单变了只要把编好的掩码作废
    if (changed.some(key => key === 'meta' || (key.charCodeAt(0) === 103 && key.charCodeAt(1) === 32))) {
        const tags = tagsOf(meta, want);
        if (JSON.stringify(tags) !== JSON.stringify(old.tags)) {
            old.tags = tags;
            old.touchTags();
            for (const tileset of old.tilesets) manager.tilesetChanged(sprite, tileset);
        }
    }
    const touched = new Set();
    // 先图块集和地图（新加的层要先有），再格子
    changed.sort((a, b) => (a.charCodeAt(0) === 99 ? 1 : 0) - (b.charCodeAt(0) === 99 ? 1 : 0));
    for (const key of changed) {
        const text = want.get(key);
        if (key === 'meta') {
            // 标签名单在后面统一对（它还牵涉各枚标签自己的键）
            const fresh = TilemapStore.fromJSON({
                v: Number(meta.v) >= 2 ? Number(meta.v) : 1, patterns: meta.patterns, tints: meta.tints, rulesets: meta.rulesets
            });
            old.patterns = fresh.patterns;
            // 规则改了：生成层要重算（下面统一刷）
            if (JSON.stringify(old.rulesets.map(rulesetJson)) !== JSON.stringify(fresh.rulesets.map(rulesetJson))) {
                old.rulesets = fresh.rulesets;
                rulesChanged = true;
            }
            old.tints = fresh.tints;
            old.tintRevision++;
        } else if (key.charCodeAt(0) === 116) {
            const tileset = old.tilesets.find(x => x.id === key.slice(2));
            const json = parse(text || '');
            if (tileset && json) {
                patchTileset(tileset, json);
                manager.tilesetChanged(sprite, tileset);
            }
        } else if (key.charCodeAt(0) === 109) {
            const map = old.maps.find(x => x.id === key.slice(2));
            const json = parse(text || '');
            if (map && json) {
                patchMap(map, json);
                structure = true;
            }
        } else if (key.charCodeAt(0) === 99) {
            const address = chunkAddress(key);
            const map = address && old.maps.find(x => x.id === address.mapId);
            const layer = map && map.layers.find(x => x.id === address.layerId);
            if (layer) {
                putChunk(layer, address.cx, address.cy, text);
                touched.add(layer);
            }
        }
    }
    if (structure) {
        manager._syncAtlases(sprite);
        manager.refreshSprite(sprite);
    }
    // 生成层（规则式地形）是照着源层算出来的，不是谁画的：它自己或者它的源层有块刚落下来，就照规则
    // 整层重对一遍。文档里那一份可能是对面还没算完时写的，以这边算出来的为准，同步层会把差的写回去
    let derived = rulesChanged;
    for (const map of old.maps) {
        for (const layer of map.layers) {
            if (!layer.auto) continue;
            const source = map.layers.find(x => x.id === layer.auto.source);
            if (touched.has(layer) || (source && touched.has(source)) || structure) {
                layer._autoState = null;
                derived = true;
            }
        }
    }
    if (derived && typeof manager.rulesChanged === 'function') manager.rulesChanged(sprite);
    for (const layer of touched) manager.layerChanged(sprite, layer);
    runtime.emit('TILEMAP_CHANGED', {sprite, what: 'remote', remote: true});
    runtime.requestRedraw();
    return true;
};

module.exports = {toRecord, applyRecord, buildStore, encodeChunk, decodeChunk, chunkAddress};
