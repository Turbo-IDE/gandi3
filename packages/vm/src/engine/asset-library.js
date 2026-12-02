const uid = require('../util/uid');
const log = require('../util/log');
const {loadCostumeFromAsset, reloadCostumeSkin, fetchBitmapCanvas_} = require('../import/load-costume');
const {loadSoundFromAsset} = require('../import/load-sound');
const {MEDIA_VIDEO_FORMATS, mediaKindOf} = require('../util/media-costume');

/**
 * 事件名用字面量：runtime 在模块顶层 require 本文件，这里再 require runtime 就成环了。
 * Runtime.LIBRARY_UPDATE 返回的就是这个字符串。
 * @const {string}
 */
const LIBRARY_UPDATE = 'LIBRARY_UPDATE';

/**
 * scratch-parser 认的格式枚举。条目写出去的 dataFormat 不在这里面，整个作品就打不开，
 * 所以 add / replace / loadTable / serialize 全部按它校验。
 * 视频造型的后缀（mp4 / webm）不在 scratch-parser 的枚举里，装载时由 validate-project.js 在校验那一刻
 * 遮盖放行；它们和图片一样是造型的内容，条目也照样收。
 */
const IMAGE_FORMATS = new Set(['png', 'svg', 'jpeg', 'jpg', 'bmp', 'gif'].concat(MEDIA_VIDEO_FORMATS));
const SOUND_FORMATS = new Set(['wav', 'wave', 'mp3']);

/**
 * 真 md5 才能做身份：非阻塞装载的占位 uid、打包播放器的计数器 id 都过不了这条。
 */
const MD5_RE = /^[0-9a-f]{32}$/;

/** 被删条目最多记这么多，撤销删除时按原 id 复活 */
const TOMBSTONE_LIMIT = 200;

/** PROJECT_LOADED 之后后台拉未引用条目字节的并发上限 */
const ORPHAN_CONCURRENCY = 4;

const formatsFor = type => (type === 'sound' ? SOUND_FORMATS : IMAGE_FORMATS);
const typeOfKind = kind => (kind === 'sound' ? 'sound' : 'image');
const isNumber = value => typeof value === 'number' && !isNaN(value);

/**
 * 文件夹路径规范化：分隔符是 '//'，trim、去首尾分隔符、折叠连续分隔符、每段 trim 且非空；'' 是根。
 * @param {*} folder 任意输入
 * @returns {string} 规范化后的路径
 */
const normalizeFolder = folder => {
    if (typeof folder !== 'string') return '';
    // 分隔符统一是两个斜杠（和角色名、造型名一致）；老数据里的单斜杠路径读进来就换成 //
    const parts = folder.includes('//') ? folder.split('//') : folder.split('/');
    return parts
        .map(segment => segment.trim())
        .filter(Boolean)
        .join('//');
};

/**
 * 一个用法（造型 / 声音）对应的条目名与文件夹。
 *
 * 用法自己的 folder 字段（角色内的文件夹，路径用 / 分隔）当库里的初始文件夹，换成库的 // 分隔；
 * 名字里带着的老式 `//` 前缀（导入的旧名字，name 不改）只在没有 folder 字段时才当文件夹用，名字总是剥掉前缀。两套文件夹此后互不联动。
 * @param {object|string} usage 造型 / 声音对象，或者只给名字
 * @returns {{name: string, folder: string}} 条目名与文件夹
 */
const splitUsageName = usage => {
    const raw = usage && typeof usage === 'object' ? usage.name : usage;
    const text = typeof raw === 'string' ? raw : '';
    const parts = text.split('//');
    const legacy = parts
        .slice(0, -1)
        .map(s => s.trim())
        .filter(Boolean);
    const own = usage && typeof usage === 'object' && typeof usage.folder === 'string' ?
        usage.folder.split('/').map(s => s.trim())
            .filter(Boolean) :
        [];
    const last = parts[parts.length - 1].trim();
    // name 里的老前缀（导入的 `A//1`）和 folder 字段说的是同一件事（载入时从前缀算出来的），有 folder 就以它为准，
    // 否则会拼成 `A//A`；没有 folder 才用前缀
    return {name: last || text.trim() || '未命名', folder: (own.length ? own : legacy).join('//')};
};

/**
 * 用法内联的 md5 永远是该用法的真相；坏掉的用法要看 broken 里记的原 md5。
 * @param {object} item 造型或声音
 * @returns {string} assetId
 */
const keyOf = item => {
    const source = item.broken || item;
    return typeof source.assetId === 'string' ? source.assetId.toLowerCase() : '';
};

/**
 * @param {object} item 造型或声音
 * @returns {string} 小写 dataFormat
 */
const fmtOf = item => {
    const source = item.broken || item;
    return typeof source.dataFormat === 'string' ? source.dataFormat.toLowerCase() : '';
};

/**
 * 一个 Asset 能不能当条目的字节用：必须是真 md5、与条目内容一致、且确实有数据。
 * 非阻塞装载的占位 Asset（uid、空数据）在这里被挡掉，否则会以 uid 文件名写进 zip。
 * @param {?object} asset scratch-storage Asset
 * @param {string} assetId 期望的 md5
 * @returns {boolean} 是否就绪
 */
const isReadyAsset = (asset, assetId) => Boolean(
    asset &&
    typeof asset.assetId === 'string' &&
    // 用法的 md5 在 keyOf 里统一成小写，而 storage.load 回来的 Asset 保留 JSON 里的大小写：
    // 手改过的作品 md5 大写照样能打开，这里也得按不分大小写比，否则每个用法都「没就绪」
    MD5_RE.test(asset.assetId.toLowerCase()) &&
    asset.assetId.toLowerCase() === assetId &&
    asset.data &&
    asset.data.length > 0
);

/**
 * 用法上就绪的 Asset：还没回填的占位不算，坏用法只认 broken 里保存的原资源。
 * @param {object} item 造型或声音
 * @param {string} key 该用法的 md5
 * @returns {?object} Asset 或 null
 */
const readyAssetOf = (item, key) => {
    if (item.assetUnInit) return null;
    const asset = item.broken ? item.broken.asset : item.asset;
    return isReadyAsset(asset, key) ? asset : null;
};

/**
 * @param {object} item 造型或声音
 * @param {string} kind 'costume' | 'sound'
 * @returns {?object} 条目 meta
 */
const metaOf = (item, kind) => {
    if (kind === 'sound') {
        if (isNumber(item.sampleCount) && isNumber(item.rate)) {
            return {sampleCount: item.sampleCount, rate: item.rate};
        }
        return null;
    }
    if (Array.isArray(item.size) && isNumber(item.size[0]) && isNumber(item.size[1])) {
        return {width: item.size[0], height: item.size[1]};
    }
    return null;
};

/**
 * 只保留形状合法的 meta，其它的读时重算。
 * @param {*} meta JSON 里的 meta
 * @param {string} type 条目类型
 * @returns {?object} meta
 */
const sanitizeMeta = (meta, type) => {
    if (!meta || typeof meta !== 'object') return null;
    if (type === 'sound') {
        return isNumber(meta.sampleCount) && isNumber(meta.rate) ?
            {sampleCount: meta.sampleCount, rate: meta.rate} : null;
    }
    return isNumber(meta.width) && isNumber(meta.height) ? {width: meta.width, height: meta.height} : null;
};

/**
 * 在 zip 里找资源文件：先根目录，再一层子目录，与 deserialize-assets.js 的规则一致。
 * @param {object} zip JSZip
 * @param {string} md5ext 文件名
 * @returns {?object} JSZip 文件对象
 */
const findInZip = (zip, md5ext) => {
    if (!zip || typeof zip.file !== 'function') return null;
    let file = zip.file(md5ext);
    if (!file) {
        const escaped = md5ext.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        file = zip.file(new RegExp(`^([^/]*/)?${escaped}$`))[0];
    }
    return file || null;
};

const queueTask = typeof queueMicrotask === 'function' ?
    queueMicrotask :
    (fn => Promise.resolve().then(fn));

/**
 * 作品级资源库：条目是素材的身份（id），内容是 md5；用法（造型 / 声音）通过 libraryId 指向条目。
 *
 * 条目和引用数不靠各条调用路径累积，而是从活对象重建：任何改动只 invalidate()，下一次 list() /
 * serialize() / LIBRARY_UPDATE 之前扫一遍 allOriginalTargets()。死作品、被取代装载的造型永远扫不到，
 * 所以钩子在哪里调都安全。
 */
class AssetLibrary {
    /**
     * @param {Runtime} runtime 所属运行时
     */
    constructor (runtime) {
        this.runtime = runtime;

        /** @type {Map<string, object>} id -> Entry，插入序 = 创建序 */
        this.entries = new Map();

        /** @type {Set<string>} 用户创建过的文件夹（有条目的文件夹从条目推导，写出时只写空的） */
        this.folders = new Set();

        /** @type {Map<string, string>} assetId -> 最早创建的条目 id */
        this.byMd5 = new Map();

        /** @type {Map<string, Array<object>>} id -> Usage[]，_rebuild 产出 */
        this.usagesByEntry = new Map();

        /** @type {Map<string, object>} 被删条目的快照，撤销删除时按原 id 复活 */
        this.tombstones = new Map();

        /** clear() 递增；跨 await 的操作每次醒来都比一下，不等就是换了作品 */
        this.generation = 0;

        /** 装载中：钩子只置 dirty，不发事件 */
        this.loading = false;

        this.dirty = true;
        this._flushQueued = false;

        /** @type {Map<string, Array<object>>} id -> 内部用法记录（带对象引用），与 usagesByEntry 平行 */
        this._records = new Map();

        // 场景增删、休眠场景的角色变化只发 SCENES_UPDATE，不发 TARGETS_UPDATE
        runtime.on('SCENES_UPDATE', () => this.invalidate());
        // 非阻塞装载回填完毕：窗口内攒下的 dirty 在这里一次性结算
        runtime.on('PROJECT_ASSETS_ASYNC_LOAD_DONE', () => {
            if (this.disabled) return;
            this.dirty = true;
            this._flush();
        });
        // 文件资源只是只读投影，变了也要让面板重读一次
        runtime.on('GANDI_ASSET_UPDATE', () => this._requestFlush(false));
    }

    /**
     * 打包 / 播放器模式没有库：id 是计数器、asset 被清空，按 md5 索引毫无意义。
     * @returns {boolean} 是否禁用
     */
    get disabled () {
        return Boolean(this.runtime.isPackaged || this.runtime.isPlayerOnly);
    }

    // ------------------------------------------------------------------
    // 事件合并
    // ------------------------------------------------------------------

    /**
     * 标脏。装载中与非阻塞装载窗口内只记账，不排 flush；窗口结束时统一发一次。
     */
    invalidate () {
        if (this.disabled) return;
        this.dirty = true;
        this._requestFlush(false);
    }

    /**
     * 立刻重建，不等那一次微任务。**卸载场景要靠它**：_records 里存的是 {target, scene, …}，
     * 对每个 target 和每个场景记录都是强引用，只有整块 _rebuild() 会换掉；不当场换掉的话，
     * 刚 dispose 的那一批 target 连同它们的积木、造型、声音全被库钉在内存里，GC 一个字节都收不回。
     */
    flushNow () {
        if (this.disabled) return;
        this.dirty = true;
        this._ensure();
    }

    /**
     * 一个 tick 只排一次 flush；用户显式操作（force）在装载窗口内也照发。
     * @param {boolean} force 是否无视装载窗口
     */
    _requestFlush (force) {
        if (this.disabled) return;
        if (!force && (this.loading || this.runtime.asyncLoadingProjectAssets)) return;
        if (this._flushQueued) return;
        this._flushQueued = true;
        queueTask(() => {
            this._flushQueued = false;
            this._flush();
        });
    }

    /**
     * 脏则重建，然后发一次 LIBRARY_UPDATE。装载中不发：GUI 要等 PROJECT_LOADED 才读库。
     */
    _flush () {
        if (this.disabled || this.loading) return;
        if (this.dirty) this._rebuild();
        this.runtime.emit(LIBRARY_UPDATE, {generation: this.generation});
    }

    /**
     * 用户显式操作收尾：标脏作品、排一次事件。
     */
    _touch () {
        this.dirty = true;
        this.runtime.emitProjectChanged();
        this._requestFlush(true);
    }

    /**
     * 读之前保证条目与用法是新的。
     * 装载窗口（loadProject / addSprite 的 beginLoad…finishLoad）内不重建：那时 target 只装了一半，
     * GUI 收到 targetsUpdate 后一帧就会 list()，按用法名新建的条目会抢在 adoptSprite 之前把随角色
     * 带来的名字、文件夹、id 顶掉。窗口内先给旧数据，finishLoad 会统一重建并发一次 LIBRARY_UPDATE。
     */
    _ensure () {
        if (this.dirty && !this.loading) this._rebuild();
    }

    // ------------------------------------------------------------------
    // 扫描与重建
    // ------------------------------------------------------------------

    /**
     * @param {string} targetId target id
     * @returns {?RenderedTarget} 活动或休眠场景里的 target
     */
    _targetById (targetId) {
        const runtime = this.runtime;
        const active = runtime.getTargetById(targetId);
        if (active) return active;
        return runtime.scenes ? runtime.scenes.getTargetInAnyScene(targetId) : null;
    }

    /**
     * 所有场景的原始 target，入口场景在前，其余按场景顺序；装载中（还没有场景记录）退回活动 target。
     * @returns {Array<{target: RenderedTarget, scene: ?object}>} 扫描顺序
     */
    _scanTargets () {
        const runtime = this.runtime;
        const active = runtime.targets.filter(t => t.isOriginal && t.sprite);
        const scenes = runtime.scenes;
        if (!scenes || !Array.isArray(scenes.scenes) || scenes.scenes.length === 0) {
            return active.map(target => ({target, scene: null}));
        }
        const ordered = scenes.scenes.slice();
        const entryIndex = ordered.findIndex(scene => scene.id === scenes.entryId);
        if (entryIndex > 0) ordered.unshift(ordered.splice(entryIndex, 1)[0]);
        const out = [];
        const claimed = new Set();
        for (const scene of ordered) {
            // 判「在不在场上」看 scene.state：多个场景可以同时在场，各家的 target 在
            // runtime.targets 里是混着的，只能让 SceneManager 按 sceneId 挑出来。
            for (const target of scenes.targetsOfScene(scene)) {
                if (target && target.sprite && target.isOriginal !== false) {
                    claimed.add(target);
                    out.push({target, scene});
                }
            }
        }
        // 谁都不认领的（跨场景角色、装载中还没标过场景的）不能漏，否则它们的资源会被当成孤儿
        const rest = active.filter(target => !claimed.has(target));
        if (rest.length > 0) {
            return rest.map(target => ({target, scene: null})).concat(out);
        }
        return out;
    }

    /**
     * 不经重建、直接从活对象数某条目的用法：给不能 _ensure() 的调用点（onContentChanged）用。
     * @param {string} entryId 条目 id
     * @param {string} kind 'costume' | 'sound'
     * @returns {Array<{target: RenderedTarget, item: object}>} 用法
     */
    _liveUsages (entryId, kind) {
        const out = [];
        for (const {target} of this._scanTargets()) {
            const items = kind === 'sound' ? target.sprite.sounds : target.sprite.costumes;
            if (!Array.isArray(items)) continue;
            for (const item of items) {
                if (item && !item.isRuntimeAsyncLoad && item.libraryId === entryId) out.push({target, item});
            }
        }
        return out;
    }

    /**
     * 同步、O(用法数)。规则见 ASSETS-DESIGN §2.1 的六步；这里不 emitProjectChanged（装载不标脏）。
     */
    _rebuild () {
        this.dirty = false;
        if (this.disabled) return;
        const runtime = this.runtime;
        const loadingWindow = this.loading || Boolean(runtime.asyncLoadingProjectAssets);

        // 同 md5 的条目列表（插入序），step 3/4 里的 byMd5 查找都走它，条目 md5 中途变了也不会查错
        const md5Index = new Map();
        const indexEntry = entry => {
            if (!md5Index.has(entry.assetId)) md5Index.set(entry.assetId, []);
            md5Index.get(entry.assetId).push(entry);
        };
        const unindexEntry = entry => {
            const list = md5Index.get(entry.assetId);
            if (!list) return;
            const at = list.indexOf(entry);
            if (at >= 0) list.splice(at, 1);
            if (!list.length) md5Index.delete(entry.assetId);
        };
        for (const entry of this.entries.values()) indexEntry(entry);

        const findByMd5 = (key, type, preferredName) => {
            const list = (md5Index.get(key) || []).filter(entry => entry.type === type);
            if (!list.length) return null;
            if (preferredName) {
                const named = list.find(entry => entry.name === preferredName);
                if (named) return named;
            }
            return list[0];
        };

        // step 1：收集所有用法
        const records = [];
        for (const {target, scene} of this._scanTargets()) {
            const collect = (items, kind) => {
                if (!Array.isArray(items)) return;
                for (let index = 0; index < items.length; index++) {
                    const item = items[index];
                    if (!item || item.isRuntimeAsyncLoad) continue;
                    records.push({target, scene, item, kind, index, key: keyOf(item), fmt: fmtOf(item)});
                }
            };
            collect(target.sprite.costumes, 'costume');
            collect(target.sprite.sounds, 'sound');
        }

        const usages = new Map();
        const addUsage = (entryId, rec) => {
            if (!usages.has(entryId)) usages.set(entryId, []);
            usages.get(entryId).push(rec);
        };

        // step 2：按 libraryId 分组；没 libraryId / 悬空的留到 step 4
        const grouped = new Map();
        const loose = [];
        for (const rec of records) {
            const lid = rec.item.libraryId;
            const entry = typeof lid === 'string' ? this.entries.get(lid) : null;
            const type = typeOfKind(rec.kind);
            const validKey = MD5_RE.test(rec.key);
            if (entry && entry.type === type) {
                if (!validKey || (loadingWindow && rec.item.assetUnInit)) {
                    // 占位 uid / 计数器 id：不建条目、不改 libraryId，照常计入用法
                    addUsage(entry.id, rec);
                    continue;
                }
                if (!grouped.has(entry.id)) grouped.set(entry.id, new Map());
                const groups = grouped.get(entry.id);
                if (!groups.has(rec.key)) groups.set(rec.key, []);
                groups.get(rec.key).push(rec);
                continue;
            }
            if (validKey) loose.push(rec);
        }

        // step 3：同一条目下按最终 md5 分组，与条目相等的留下；没有相等的由最大组接管；其余各组一组一个条目
        for (const [entryId, groups] of grouped) {
            const entry = this.entries.get(entryId);
            let keep = groups.get(entry.assetId) || null;
            if (!keep) {
                let best = null;
                for (const [key, recs] of groups) {
                    if (!best || recs.length > best.recs.length) best = {key, recs};
                }
                unindexEntry(entry);
                entry.assetId = best.key;
                entry.dataFormat = best.recs[0].fmt;
                // 内容换了，尺寸和缓存的字节都不再可信
                entry.meta = null;
                entry.asset = null;
                entry.pending = false;
                indexEntry(entry);
                keep = best.recs;
            }
            for (const rec of keep) addUsage(entry.id, rec);
            for (const [key, recs] of groups) {
                if (key === entry.assetId) continue;
                let home = findByMd5(key, entry.type, null);
                if (!home) {
                    home = {
                        id: uid(),
                        name: entry.name,
                        folder: entry.folder,
                        type: entry.type,
                        assetId: key,
                        dataFormat: recs[0].fmt,
                        meta: null,
                        asset: null,
                        pending: false,
                        broken: false,
                        replaceSeq: 0
                    };
                    this.entries.set(home.id, home);
                    indexEntry(home);
                }
                for (const rec of recs) {
                    rec.item.libraryId = home.id;
                    addUsage(home.id, rec);
                }
            }
        }

        // step 4：无 libraryId 或悬空：墓碑复活 → 同 md5 条目（优先同名）→ 新建
        for (const rec of loose) {
            const type = typeOfKind(rec.kind);
            const stripped = splitUsageName(rec.item);
            const lid = rec.item.libraryId;
            let entry = null;
            if (typeof lid === 'string' && this.tombstones.has(lid) && !this.entries.has(lid)) {
                const tomb = this.tombstones.get(lid);
                if (tomb.type === type) {
                    this.tombstones.delete(lid);
                    entry = this._reviveTombstone(tomb, rec.key, rec.fmt);
                    indexEntry(entry);
                }
            }
            if (!entry) entry = findByMd5(rec.key, type, stripped.name);
            if (!entry) {
                entry = {
                    id: uid(),
                    name: stripped.name,
                    folder: stripped.folder,
                    type,
                    assetId: rec.key,
                    dataFormat: rec.fmt,
                    meta: null,
                    asset: null,
                    pending: false,
                    broken: false,
                    replaceSeq: 0
                };
                this.entries.set(entry.id, entry);
                indexEntry(entry);
            }
            rec.item.libraryId = entry.id;
            addUsage(entry.id, rec);
        }

        // step 5：重建索引、缓存就绪的 asset、算 broken / meta
        this.byMd5 = new Map();
        this._records = new Map();
        this.usagesByEntry = new Map();
        for (const entry of this.entries.values()) {
            if (!this.byMd5.has(entry.assetId)) this.byMd5.set(entry.assetId, entry.id);
            const recs = usages.get(entry.id) || [];
            const views = recs.map(rec => ({
                targetId: rec.target.id,
                targetName: rec.target.getName(),
                isStage: Boolean(rec.target.isStage),
                sceneId: rec.scene ? rec.scene.id : null,
                sceneName: rec.scene ? rec.scene.name : null,
                kind: rec.kind,
                index: rec.index,
                itemId: rec.item.id,
                name: rec.item.name
            }));
            for (let i = 0; i < recs.length; i++) recs[i].usage = views[i];
            this._records.set(entry.id, recs);
            this.usagesByEntry.set(entry.id, views);

            if (recs.length) {
                let asset = null;
                let allBroken = true;
                for (const rec of recs) {
                    if (!asset) asset = readyAssetOf(rec.item, entry.assetId);
                    if (!rec.item.broken) allBroken = false;
                }
                if (asset) {
                    entry.asset = asset;
                } else if (!isReadyAsset(entry.asset, entry.assetId)) {
                    entry.asset = null;
                }
                entry.pending = false;
                entry.broken = allBroken;
                if (!entry.meta) {
                    for (const rec of recs) {
                        if (rec.key !== entry.assetId) continue;
                        entry.meta = metaOf(rec.item, rec.kind);
                        if (entry.meta) break;
                    }
                }
            } else {
                if (!isReadyAsset(entry.asset, entry.assetId)) entry.asset = null;
                entry.broken = !entry.asset && !entry.pending;
            }
        }
    }

    /**
     * 按墓碑快照复活条目。用法的 md5 是真相：与墓碑不一致时条目跟随用法。
     * @param {object} tomb 墓碑
     * @param {?string} key 复活它的用法的 md5，没有则沿用墓碑的
     * @param {?string} fmt 该用法的 dataFormat
     * @returns {object} 复活后的条目
     */
    _reviveTombstone (tomb, key, fmt) {
        const follows = typeof key === 'string' && MD5_RE.test(key) && key !== tomb.assetId;
        // 删的时候字节还在后台拉（pending）：复活后照样是 pending，并且再排一次下载 ——
        // 原来那次下载醒来时按 id 找到的是这个新对象，但它可能早就结束了
        const pending = !follows && Boolean(tomb.pending) && !isReadyAsset(tomb.asset, tomb.assetId);
        const entry = {
            id: tomb.id,
            name: tomb.name,
            folder: tomb.folder,
            type: tomb.type,
            assetId: follows ? key : tomb.assetId,
            dataFormat: follows ? fmt : tomb.dataFormat,
            meta: follows ? null : tomb.meta,
            asset: follows ? null : tomb.asset,
            pending,
            broken: false,
            replaceSeq: 0
        };
        this.entries.set(entry.id, entry);
        if (pending && this.runtime.storage) {
            // 复活可能发生在 _rebuild 中途：下载排到下一个 tick，别在扫描期间碰 entries
            const gen = this.generation;
            queueTask(() => {
                if (gen !== this.generation) return;
                this._fetchPendingOrphans(gen)
                    .catch(error => log.warn('资源库：重新下载复活条目失败', error));
            });
        }
        return entry;
    }

    /**
     * @param {string} key md5
     * @param {string} type 条目类型
     * @param {?string} preferredName 同 md5 多条时优先的名字
     * @returns {?object} 条目
     */
    _findByMd5 (key, type, preferredName) {
        let first = null;
        for (const entry of this.entries.values()) {
            if (entry.assetId !== key || entry.type !== type) continue;
            if (preferredName && entry.name === preferredName) return entry;
            if (!first) first = entry;
        }
        return first;
    }

    /**
     * 条目的字节：第一个就绪用法的 asset，否则条目自己持有的（未引用条目由 loadOrphanAssets 装入）。
     * @param {object} entry 条目
     * @returns {?object} Asset
     */
    _readyAssetFor (entry) {
        for (const rec of this._records.get(entry.id) || []) {
            const asset = readyAssetOf(rec.item, entry.assetId);
            if (asset) return asset;
        }
        return isReadyAsset(entry.asset, entry.assetId) ? entry.asset : null;
    }

    /**
     * @param {object} entry 条目
     * @returns {object} EntryView
     */
    _view (entry) {
        const recs = this._records.get(entry.id) || [];
        const asset = this._readyAssetFor(entry);
        return {
            id: entry.id,
            name: entry.name,
            folder: entry.folder,
            type: entry.type,
            assetId: entry.assetId,
            dataFormat: entry.dataFormat,
            md5ext: `${entry.assetId}.${entry.dataFormat}`,
            meta: entry.meta ? Object.assign({}, entry.meta) : null,
            pending: Boolean(entry.pending),
            broken: Boolean(entry.broken),
            uses: recs.length,
            size: asset ? asset.data.length : null
        };
    }

    /**
     * Gandi 文件资源的只读投影：不进库、无引用数、不算未使用。
     * @returns {Array<object>} file 视图
     */
    _fileViews () {
        const gandi = this.runtime.gandi;
        if (!gandi || !Array.isArray(gandi.assets)) return [];
        return gandi.assets.map(file => {
            const asset = file.asset;
            return {
                id: file.id,
                name: file.name,
                folder: '',
                type: 'file',
                assetId: file.assetId,
                dataFormat: file.dataFormat,
                md5ext: file.md5 || `${file.assetId}.${file.dataFormat}`,
                meta: {size: asset && asset.data ? asset.data.length : 0},
                uses: null,
                broken: Boolean(file.broken) || !asset
            };
        });
    }

    /**
     * 条目写成 JSON 的形状；格式不合法返回 null（调用方决定跳过还是报警）。
     * @param {object} entry 条目
     * @returns {?object} JSON 条目
     */
    _entryJSON (entry) {
        if (!MD5_RE.test(entry.assetId) || !formatsFor(entry.type).has(entry.dataFormat)) return null;
        const obj = {
            id: entry.id,
            name: entry.name,
            folder: entry.folder,
            type: entry.type,
            assetId: entry.assetId,
            dataFormat: entry.dataFormat,
            md5ext: `${entry.assetId}.${entry.dataFormat}`
        };
        if (entry.meta) obj.meta = Object.assign({}, entry.meta);
        return obj;
    }

    /**
     * @param {string} path 文件夹
     * @returns {boolean} 有没有条目在这个文件夹或它的子文件夹里
     */
    _folderHasEntries (path) {
        for (const entry of this.entries.values()) {
            if (entry.folder === path || entry.folder.startsWith(`${path}/`)) return true;
        }
        return false;
    }

    /**
     * 条目离开一个文件夹之前把它（连同祖先）记下来：文件夹不该因为最后一件东西被搬走而消失。
     * @param {string} path 文件夹
     */
    _keepFolder (path) {
        const segments = path.split('//').filter(Boolean);
        for (let i = 1; i <= segments.length; i++) {
            this.folders.add(segments.slice(0, i).join('//'));
        }
    }

    // ------------------------------------------------------------------
    // 只读
    // ------------------------------------------------------------------

    /**
     * @param {string=} type 'image' | 'sound' | 'file'；缺省全部
     * @returns {Array<object>} EntryView[]
     */
    list (type) {
        if (this.disabled) return [];
        this._ensure();
        const out = [];
        if (!type || type === 'image' || type === 'sound') {
            for (const entry of this.entries.values()) {
                if (!type || entry.type === type) out.push(this._view(entry));
            }
        }
        if (!type || type === 'file') out.push(...this._fileViews());
        return out;
    }

    /**
     * @param {string} id 条目 id（file 投影的 id 也认）
     * @returns {?object} EntryView
     */
    get (id) {
        if (this.disabled) return null;
        this._ensure();
        const entry = this.entries.get(id);
        if (entry) return this._view(entry);
        return this._fileViews().find(view => view.id === id) || null;
    }

    /**
     * @param {string} id 条目 id
     * @returns {Array<object>} Usage[]
     */
    usages (id) {
        if (this.disabled) return [];
        this._ensure();
        return (this.usagesByEntry.get(id) || []).map(usage => Object.assign({}, usage));
    }

    /**
     * @param {string} id 条目 id
     * @returns {number} 引用数
     */
    usesOf (id) {
        if (this.disabled) return 0;
        this._ensure();
        return (this.usagesByEntry.get(id) || []).length;
    }

    /**
     * @returns {Array<object>} 没有任何用法的 image / sound 条目
     */
    unused () {
        if (this.disabled) return [];
        this._ensure();
        const out = [];
        for (const entry of this.entries.values()) {
            if ((this._records.get(entry.id) || []).length === 0) out.push(this._view(entry));
        }
        return out;
    }

    /**
     * @param {string} id 条目 id
     * @returns {?object} 就绪的 Asset，否则 null
     */
    assetOf (id) {
        if (this.disabled) return null;
        this._ensure();
        const entry = this.entries.get(id);
        return entry ? this._readyAssetFor(entry) : null;
    }

    // ------------------------------------------------------------------
    // 元数据编辑
    // ------------------------------------------------------------------

    /**
     * @param {string} id 条目 id
     * @returns {object} 条目，不存在则 throw
     */
    _entryOrThrow (id) {
        const entry = this.entries.get(id);
        if (!entry) throw new Error('条目不存在');
        return entry;
    }

    /**
     * 只改条目名，不动任何角色的造型名。
     * @param {string} id 条目 id
     * @param {string} name 新名字
     */
    rename (id, name) {
        if (this.disabled) throw new Error('资源库不可用');
        const entry = this._entryOrThrow(id);
        const next = typeof name === 'string' ? name.trim() : '';
        if (!next) throw new Error('名字不能为空');
        if (entry.name === next) return;
        entry.name = next;
        this._touch();
    }

    /**
     * @param {string} id 条目 id
     * @param {string} folder 目标文件夹（'' 为根）
     */
    move (id, folder) {
        if (this.disabled) throw new Error('资源库不可用');
        const entry = this._entryOrThrow(id);
        const next = normalizeFolder(folder);
        if (entry.folder === next) return;
        if (entry.folder) this._keepFolder(entry.folder);
        if (next) this._keepFolder(next);
        entry.folder = next;
        this._touch();
    }

    /**
     * @param {string} path 文件夹路径
     * @returns {string} 规范化后的路径
     */
    createFolder (path) {
        if (this.disabled) throw new Error('资源库不可用');
        const next = normalizeFolder(path);
        if (!next) throw new Error('名字不能为空');
        if (!this.folders.has(next)) {
            this._keepFolder(next);
            this._touch();
        }
        return next;
    }

    /**
     * 连同子路径与条目的 folder 一起改。
     * @param {string} path 现在的路径
     * @param {string} nextPath 新路径
     */
    renameFolder (path, nextPath) {
        if (this.disabled) throw new Error('资源库不可用');
        const from = normalizeFolder(path);
        const to = normalizeFolder(nextPath);
        if (!from) throw new Error('文件夹不存在');
        if (!to) throw new Error('名字不能为空');
        if (from === to) return;
        const rewrite = value => {
            if (value === from) return to;
            if (value.startsWith(`${from}/`)) return to + value.slice(from.length);
            return value;
        };
        const folders = new Set();
        for (const folder of this.folders) folders.add(rewrite(folder));
        this.folders = folders;
        this._keepFolder(to);
        for (const entry of this.entries.values()) entry.folder = rewrite(entry.folder);
        this._touch();
    }

    /**
     * 只删空文件夹：有条目或有子文件夹都拒绝。
     * @param {string} path 文件夹路径
     */
    removeFolder (path) {
        if (this.disabled) throw new Error('资源库不可用');
        const target = normalizeFolder(path);
        if (!target) throw new Error('文件夹不存在');
        if (this._folderHasEntries(target)) throw new Error('文件夹不是空的');
        for (const folder of this.folders) {
            if (folder.startsWith(`${target}/`)) throw new Error('文件夹不是空的');
        }
        if (!this.folders.has(target)) return;
        this.folders.delete(target);
        this._touch();
    }

    // ------------------------------------------------------------------
    // 内容归一化（add / replace 共用）
    // ------------------------------------------------------------------

    /**
     * 让新字节走一遍装载路径：位图会重编码成 2x、算出 size，声音解码出 buffer / rate / sampleCount。
     * 造型临时建的 skin 用完即毁。
     * @param {string} type 'image' | 'sound'
     * @param {object} asset Asset
     * @param {string} name 临时造型名（只用于日志）
     * @param {number=} bitmapResolution 字节本来的位深：素材库的 png 已经是 2x，按 1 走会再放大一倍、md5 也变
     * @returns {Promise<object>} 归一化结果
     */
    async _normalize (type, asset, name, bitmapResolution) {
        const runtime = this.runtime;
        if (type === 'image') {
            const tmp = {
                asset,
                name,
                dataFormat: String(asset.dataFormat || '').toLowerCase(),
                bitmapResolution: bitmapResolution === 2 ? 2 : 1,
                skinId: null,
                // 不属于任何角色的临时造型：装载尾部的钩子不必为它标脏，否则一次 add / replace 会发两次事件
                _transient: true
            };
            await loadCostumeFromAsset(tmp, runtime);
            const renderer = runtime.renderer;
            if (typeof tmp.skinId === 'number' && renderer && renderer._allSkins && renderer._allSkins[tmp.skinId]) {
                renderer.destroySkin(tmp.skinId);
            }
            if (tmp.broken) throw new Error('素材文件损坏');
            return {
                asset: tmp.asset,
                assetId: tmp.assetId,
                dataFormat: String(tmp.dataFormat || '').toLowerCase(),
                bitmapResolution: tmp.bitmapResolution,
                size: Array.isArray(tmp.size) ? tmp.size.slice() : null,
                meta: metaOf(tmp, 'costume')
            };
        }
        const result = {
            asset,
            assetId: asset.assetId,
            dataFormat: String(asset.dataFormat || '').toLowerCase(),
            buffer: null,
            rate: null,
            sampleCount: null,
            meta: null
        };
        if (runtime.audioEngine) {
            let player;
            try {
                player = await runtime.audioEngine.decodeSoundPlayer({data: asset.data});
            } catch (error) {
                throw new Error('素材文件损坏');
            }
            const buffer = player && player.buffer;
            if (!buffer) throw new Error('素材文件损坏');
            result.buffer = buffer;
            result.rate = buffer.sampleRate;
            result.sampleCount = buffer.length;
            result.meta = {sampleCount: buffer.length, rate: buffer.sampleRate};
        }
        return result;
    }

    /**
     * 把位图解码成一份 ImageData，替换时所有用法共用它，不必逐个再解一次。
     * 解不了（无 canvas、无 bitmap adapter）返回 null，各用法退回自己解码。
     * @param {object} norm 归一化结果
     * @returns {Promise<?ImageData>} ImageData
     */
    async _decodeBitmapOnce (norm) {
        const runtime = this.runtime;
        if (typeof document === 'undefined' || !runtime.renderer || !runtime.v2BitmapAdapter) return null;
        try {
            const {image} = await fetchBitmapCanvas_({asset: norm.asset, bitmapResolution: norm.bitmapResolution}, runtime);
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext('2d');
            context.drawImage(image, 0, 0);
            return context.getImageData(0, 0, canvas.width, canvas.height);
        } catch (error) {
            log.warn('资源库：位图解码失败，各用法将各自解码', error);
            return null;
        }
    }

    // ------------------------------------------------------------------
    // add / replace
    // ------------------------------------------------------------------

    /**
     * 导入一份素材但先不给任何角色用。同 md5 已有条目就返回它的 id。
     * @param {object} spec {name, folder, asset} 或 {name, folder, md5ext, dataFormat}
     * @returns {Promise<string>} 条目 id
     */
    async add (spec) {
        if (this.disabled) throw new Error('资源库不可用');
        if (!spec || typeof spec !== 'object') throw new Error('不支持的格式');
        const runtime = this.runtime;
        const gen = this.generation;
        const folder = normalizeFolder(spec.folder);
        let asset = spec.asset || null;
        let dataFormat = String(spec.dataFormat || (asset && asset.dataFormat) || '').toLowerCase();
        let md5 = null;
        if (!asset) {
            const md5ext = typeof spec.md5ext === 'string' ? spec.md5ext.toLowerCase() : '';
            const dot = md5ext.indexOf('.');
            md5 = dot > 0 ? md5ext.slice(0, dot) : md5ext;
            if (!dataFormat && dot > 0) dataFormat = md5ext.slice(dot + 1);
        }
        const type = IMAGE_FORMATS.has(dataFormat) ? 'image' : (SOUND_FORMATS.has(dataFormat) ? 'sound' : null);
        if (!type) throw new Error('不支持的格式');
        if (!asset) {
            if (!MD5_RE.test(md5)) throw new Error('不支持的格式');
            if (!runtime.storage) throw new Error('素材文件缺失');
            const AssetType = runtime.storage.AssetType;
            const assetType = type === 'sound' ? AssetType.Sound :
                (dataFormat === 'svg' ? AssetType.ImageVector : AssetType.ImageBitmap);
            asset = await runtime.wrapAssetRequest(() => runtime.storage.load(assetType, md5, dataFormat));
            if (gen !== this.generation) throw new Error('作品已切换');
            if (!asset || !asset.data || !asset.data.length) throw new Error('素材文件缺失');
        }
        const name = (typeof spec.name === 'string' && spec.name.trim()) || '未命名';
        const norm = await this._normalize(type, asset, name, spec.bitmapResolution);
        if (gen !== this.generation) throw new Error('作品已切换');
        if (!MD5_RE.test(norm.assetId) || !formatsFor(type).has(norm.dataFormat)) throw new Error('不支持的格式');
        this._ensure();
        const existing = this._findByMd5(norm.assetId, type, null);
        if (existing) return existing.id;
        const entry = {
            id: uid(),
            name,
            folder,
            type,
            assetId: norm.assetId,
            dataFormat: norm.dataFormat,
            meta: norm.meta,
            asset: norm.asset,
            pending: false,
            broken: false,
            replaceSeq: 0
        };
        this.entries.set(entry.id, entry);
        if (!this.byMd5.has(entry.assetId)) this.byMd5.set(entry.assetId, entry.id);
        this._records.set(entry.id, []);
        this.usagesByEntry.set(entry.id, []);
        if (folder) this._keepFolder(folder);
        this._touch();
        return entry.id;
    }

    /**
     * 换文件：所有用法一起换，旋转中心按新旧尺寸比例换算。
     * @param {string} id 条目 id
     * @param {object} asset 新 Asset
     * @returns {Promise<void>} 完成
     */
    async replace (id, asset) {
        if (this.disabled) throw new Error('资源库不可用');
        const entry = this._entryOrThrow(id);
        const runtime = this.runtime;
        const dataFormat = String((asset && asset.dataFormat) || '').toLowerCase();
        if (!asset || !formatsFor(entry.type).has(dataFormat) || !MD5_RE.test(String(asset.assetId))) {
            throw new Error('不支持的格式');
        }
        this._ensure();
        const recs = this._records.get(id) || [];
        if (runtime.asyncLoadingProjectAssets && recs.some(rec => rec.item.assetUnInit)) {
            throw new Error('还在加载');
        }
        const seq = ++entry.replaceSeq;
        const gen = this.generation;
        const alive = () => entry.replaceSeq === seq && this.generation === gen;

        const norm = await this._normalize(entry.type, asset, entry.name);
        if (!alive()) return;
        if (!MD5_RE.test(norm.assetId) || !formatsFor(entry.type).has(norm.dataFormat)) {
            throw new Error('不支持的格式');
        }

        // 解码一次，所有用法共用
        let content = null;
        if (entry.type === 'image') {
            if (norm.dataFormat === 'svg') {
                content = {svg: norm.asset.decodeText()};
            } else if (!mediaKindOf(norm.dataFormat, norm.asset.data)) {
                // 媒体造型（会动的 GIF / 视频）不在这里解：解出来只有首帧，各用法拿字节自己交给渲染器
                const imageData = await this._decodeBitmapOnce(norm);
                if (!alive()) return;
                if (imageData) content = {imageData};
            }
        }

        const md5ext = `${norm.assetId}.${norm.dataFormat}`;
        const involved = new Set();
        // 解码那几百毫秒里可能又多了用法（拖到别的角色、复制角色）：按现在的用法表换，别落下谁
        this._ensure();
        const liveRecs = this._records.get(id) || [];
        for (const rec of liveRecs) {
            const {target, item, kind} = rec;
            const list = kind === 'sound' ? target.sprite.sounds : target.sprite.costumes;
            if (!list.includes(item)) continue;
            if (kind === 'costume') {
                const old = item.size;
                item.loadSeq = (item.loadSeq || 0) + 1;
                item.assetUnInit = false;
                delete item.broken;
                Object.assign(item, {
                    asset: norm.asset,
                    assetId: norm.assetId,
                    md5: md5ext,
                    dataFormat: norm.dataFormat,
                    bitmapResolution: norm.bitmapResolution
                });
                if (norm.size) item.size = norm.size.slice();
                const size = norm.size;
                if (size) {
                    const oldValid = Array.isArray(old) && isNumber(old[0]) && isNumber(old[1]) && old[0] > 0 && old[1] > 0;
                    if (oldValid && isNumber(item.rotationCenterX) && isNumber(item.rotationCenterY)) {
                        item.rotationCenterX = item.rotationCenterX * size[0] / old[0];
                        item.rotationCenterY = item.rotationCenterY * size[1] / old[1];
                    } else {
                        item.rotationCenterX = size[0] / 2;
                        item.rotationCenterY = size[1] / 2;
                    }
                }
                const skinContent = content ? Object.assign({}, content, {
                    rotationCenter: [item.rotationCenterX, item.rotationCenterY],
                    bitmapResolution: item.bitmapResolution
                }) : null;
                try {
                    await reloadCostumeSkin(item, target.sprite, runtime, skinContent);
                } catch (error) {
                    log.warn('资源库：重建造型皮肤失败', error);
                }
                if (!alive()) return;
                this._emitCostumeUpdate(target, item, 'library');
            } else {
                Object.assign(item, {
                    asset: norm.asset,
                    assetId: norm.assetId,
                    md5: md5ext,
                    dataFormat: norm.dataFormat,
                    format: ''
                });
                if (isNumber(norm.rate)) item.rate = norm.rate;
                if (isNumber(norm.sampleCount)) item.sampleCount = norm.sampleCount;
                // soundId 不变：SoundBank.stopAllSounds 按 playerTargets 找 player，换 id 会对被删的 player 抛
                const bank = target.sprite.soundBank;
                const player = bank && typeof item.soundId === 'string' ? bank.soundPlayers[item.soundId] : null;
                if (player && norm.buffer) player.buffer = norm.buffer;
                this._emitSoundUpdate(target, item, 'library');
            }
            involved.add(target);
        }
        if (!alive()) return;

        // alive() 刚确认过 replaceSeq 没变，这里写的就是本次替换的结果
        Object.assign(entry, {
            assetId: norm.assetId,
            dataFormat: norm.dataFormat,
            meta: norm.meta,
            asset: norm.asset,
            broken: false,
            pending: false
        });
        for (const target of involved) runtime.requestTargetsUpdate(target);
        this._touch();
    }

    /**
     * @param {RenderedTarget} target 用法所在 target
     * @param {object} costume 造型
     * @param {string} origin 事件来源
     */
    _emitCostumeUpdate (target, costume, origin) {
        this.runtime.emitTargetCostumeChanged(target.originalTargetId, ['update', costume.id, {
            assetId: costume.assetId,
            bitmapResolution: costume.bitmapResolution,
            dataFormat: costume.dataFormat,
            md5ext: costume.md5,
            name: costume.name,
            rotationCenterX: costume.rotationCenterX,
            rotationCenterY: costume.rotationCenterY,
            libraryId: costume.libraryId,
            origin
        }]);
    }

    /**
     * @param {RenderedTarget} target 用法所在 target
     * @param {object} sound 声音
     * @param {string} origin 事件来源
     */
    _emitSoundUpdate (target, sound, origin) {
        this.runtime.emitTargetSoundsChanged(target.originalTargetId, ['update', sound.id,
            Object.assign({}, sound, {libraryId: sound.libraryId, origin})
        ]);
    }

    // ------------------------------------------------------------------
    // 内容变化（画板 / 声音编辑器保存后由 vm 调）
    // ------------------------------------------------------------------

    /**
     * 源用法已经写好新的 asset / md5（造型还有旋转中心、位深）。
     * 缺省 propagate = false：条目还有别的用法就把这个用法分叉成独立副本，老调用方的语义不变。
     * @param {RenderedTarget} target 用法所在 target
     * @param {object} item 造型或声音
     * @param {string} kind 'costume' | 'sound'
     * @param {object} opts {propagate, origin, content}
     */
    onContentChanged (target, item, kind, opts) {
        if (this.disabled || !item) { opts?.committed?.(); return; }
        const options = opts || {};
        const propagate = Boolean(options.propagate);
        const content = options.content || null;
        const entry = typeof item.libraryId === 'string' ? this.entries.get(item.libraryId) : null;
        if (!entry) {
            // 重建会按 md5 把它绑到条目上
            options.committed?.();
            this.invalidate();
            return;
        }
        // 别在这里 _ensure()：调用方已经把这个用法的 md5 改成新内容，库若正好是脏的，重建会把它
        // 按「md5 与条目不一致」先分叉成新条目，随后的传播就落在一条已经被拆散的条目上。
        // 直接从活对象数别的用法，代价和一次重建一样是 O(用法数)
        const list = kind === 'sound' ? target.sprite.sounds : target.sprite.costumes;
        if (!list.includes(item)) {
            // 位图 toBlob 回调期间造型已被删：既不能传播也不该为它分叉
            this.invalidate();
            return;
        }
        const others = this._liveUsages(entry.id, kind).filter(rec => rec.item !== item);
        if (!propagate && others.length) {
            this._fork(entry, item, kind, true, options.committed);
            return;
        }
        const key = keyOf(item);
        entry.assetId = key;
        entry.dataFormat = fmtOf(item);
        entry.meta = metaOf(item, kind);
        entry.asset = readyAssetOf(item, key);
        entry.broken = false;
        entry.pending = false;
        options.committed?.();

        const runtime = this.runtime;
        const involved = new Set();
        if (propagate) {
            for (const rec of others) {
                const other = rec.item;
                const otherTarget = rec.target;
                other.loadSeq = (other.loadSeq || 0) + 1;
                other.assetUnInit = false;
                delete other.broken;
                if (kind === 'costume') {
                    Object.assign(other, {
                        asset: item.asset,
                        assetId: item.assetId,
                        md5: item.md5,
                        dataFormat: item.dataFormat,
                        bitmapResolution: item.bitmapResolution,
                        size: Array.isArray(item.size) ? item.size.slice() : item.size,
                        rotationCenterX: item.rotationCenterX,
                        rotationCenterY: item.rotationCenterY
                    });
                    reloadCostumeSkin(other, otherTarget.sprite, runtime, content)
                        .catch(error => log.warn('资源库：传播造型皮肤失败', error));
                    this._emitCostumeUpdate(otherTarget, other, 'library');
                } else {
                    Object.assign(other, {
                        asset: item.asset,
                        assetId: item.assetId,
                        md5: item.md5,
                        dataFormat: item.dataFormat,
                        format: item.format,
                        rate: item.rate,
                        sampleCount: item.sampleCount
                    });
                    const bank = otherTarget.sprite.soundBank;
                    const player = bank && typeof other.soundId === 'string' ? bank.soundPlayers[other.soundId] : null;
                    if (player && content && content.buffer) player.buffer = content.buffer;
                    this._emitSoundUpdate(otherTarget, other, 'library');
                }
                involved.add(otherTarget);
            }
        }
        for (const t of involved) runtime.requestTargetsUpdate(t);
        if (involved.size) runtime.emitProjectChanged();
        this.invalidate();
    }

    /**
     * 「改为独立副本」。
     * @param {string} targetId target id
     * @param {string} kind 'costume' | 'sound'
     * @param {string} itemId 造型 / 声音 id
     * @returns {?string} 用法此后指向的条目 id
     */
    forkUse (targetId, kind, itemId) {
        if (this.disabled) return null;
        const target = this._targetById(targetId);
        if (!target) throw new Error('角色不存在');
        const list = kind === 'sound' ? target.sprite.sounds : target.sprite.costumes;
        const item = list.find(candidate => candidate && candidate.id === itemId);
        if (!item) throw new Error(kind === 'sound' ? '声音已被删除' : '造型已被删除');
        this._ensure();
        let entry = typeof item.libraryId === 'string' ? this.entries.get(item.libraryId) : null;
        if (!entry) {
            this.dirty = true;
            this._rebuild();
            entry = typeof item.libraryId === 'string' ? this.entries.get(item.libraryId) : null;
        }
        if (!entry) return null;
        const forked = this._fork(entry, item, kind);
        // 造型条 / 声音列表上的角标从 targetsUpdate 重算 libraryId：只发 LIBRARY_UPDATE 它们还显示旧条目
        if (forked !== entry.id) this.runtime.requestTargetsUpdate(target);
        return forked;
    }

    /**
     * 已经独立（只有一处在用）就什么都不做；否则新建同内容条目并把这个用法指过去。byMd5 仍指最早那条。
     * @param {object} entry 原条目
     * @param {object} item 用法
     * @param {string} kind 'costume' | 'sound'
     * @param {boolean=} hasOthers 调用方已经确认还有别的用法（onContentChanged 不能走 _records，见那里）
     * @returns {string} 用法此后指向的条目 id
     */
    _fork (entry, item, kind, hasOthers, committed) {
        if (!hasOthers) {
            const recs = this._records.get(entry.id) || [];
            if (recs.length <= 1) return entry.id;
        }
        const key = keyOf(item);
        const fmt = fmtOf(item);
        const sameContent = key === entry.assetId;
        const stripped = splitUsageName(item);
        const fresh = {
            id: uid(),
            name: stripped.name,
            folder: entry.folder,
            type: entry.type,
            assetId: MD5_RE.test(key) ? key : entry.assetId,
            dataFormat: formatsFor(entry.type).has(fmt) ? fmt : entry.dataFormat,
            meta: metaOf(item, kind) || (sameContent ? entry.meta : null),
            asset: readyAssetOf(item, key),
            pending: false,
            broken: Boolean(item.broken),
            replaceSeq: 0
        };
        this.entries.set(fresh.id, fresh);
        if (!this.byMd5.has(fresh.assetId)) this.byMd5.set(fresh.assetId, fresh.id);
        item.libraryId = fresh.id;
        committed?.();
        this._touch();
        return fresh.id;
    }

    /**
     * vm.deleteCostume / deleteSound 的 restore 闭包里调：libraryId 悬空由重建接回（墓碑复活或 md5 重接），
     * 造型 skin 已经不在了就重建。
     * @param {RenderedTarget} target 用法所在 target
     * @param {object} item 造型或声音
     * @param {string} kind 'costume' | 'sound'
     */
    reviveItem (target, item, kind) {
        if (this.disabled || !item) return;
        const runtime = this.runtime;
        if (kind === 'costume' && runtime.renderer && target && target.sprite) {
            const renderer = runtime.renderer;
            const hasSkin = typeof item.skinId === 'number' && renderer._allSkins && renderer._allSkins[item.skinId];
            if (!hasSkin && item.asset) {
                reloadCostumeSkin(item, target.sprite, runtime)
                    .then(() => {
                        if (target.renderer && target.sprite.costumes[target.currentCostume] === item) {
                            target.setCostume(target.currentCostume);
                        }
                    })
                    .catch(error => log.warn('资源库：恢复造型皮肤失败', error));
            }
        }
        this.invalidate();
    }

    // ------------------------------------------------------------------
    // remove / useIn
    // ------------------------------------------------------------------

    /**
     * @param {object} entry 条目
     */
    _bury (entry) {
        this.tombstones.set(entry.id, {
            id: entry.id,
            name: entry.name,
            folder: entry.folder,
            type: entry.type,
            assetId: entry.assetId,
            dataFormat: entry.dataFormat,
            meta: entry.meta,
            asset: entry.asset,
            pending: Boolean(entry.pending)
        });
        while (this.tombstones.size > TOMBSTONE_LIMIT) {
            this.tombstones.delete(this.tombstones.keys().next().value);
        }
    }

    /**
     * 删条目。有用法时必须 detachUses，否则拒绝；哪个角色上没删掉（kept）就报告出来，条目随之保留。
     * @param {string} id 条目 id
     * @param {object=} options {detachUses}
     * @returns {{removed: boolean, detached: Array<object>, kept: Array<object>, restore: Function}} 结果
     */
    remove (id, options) {
        if (this.disabled) throw new Error('资源库不可用');
        const entry = this._entryOrThrow(id);
        const detachUses = Boolean(options && options.detachUses);
        const runtime = this.runtime;
        this._ensure();
        const recs = this._records.get(id) || [];
        if (recs.length && !detachUses) throw new Error(`还有 ${recs.length} 处在用`);

        const detached = [];
        const kept = [];
        const restoreOps = [];
        const involved = new Set();
        const byTarget = new Map();
        for (const rec of recs) {
            if (!byTarget.has(rec.target)) byTarget.set(rec.target, []);
            byTarget.get(rec.target).push(rec);
        }
        for (const [target, list] of byTarget) {
            // 从后往前删，前面的下标才不会漂
            list.sort((a, b) => b.index - a.index);
            for (const rec of list) {
                const {item, kind, usage} = rec;
                if (kind === 'costume') {
                    // 最后一张也照删：一张造型都没有的角色是合法状态
                    const index = target.getCostumeIndexById(item.id);
                    if (index < 0) continue;
                    const deleted = target.deleteCostume(index, false, 'library');
                    if (!deleted) {
                        kept.push({
                            targetId: target.id,
                            targetName: target.getName(),
                            sceneName: usage.sceneName,
                            reason: 'lastCostume'
                        });
                        continue;
                    }
                    // 克隆体的 drawable 还指着旧下标对应的皮肤
                    for (const clone of target.sprite.clones) {
                        if (clone.renderer) clone.setCostume(clone.currentCostume);
                    }
                    detached.push(usage);
                    restoreOps.push({target, item, kind, index});
                } else {
                    const index = target.getSoundIndexById(item.id);
                    if (index < 0) continue;
                    const deleted = target.deleteSound(index);
                    if (!deleted) continue;
                    runtime.emitTargetSoundsChanged(target.originalTargetId,
                        ['delete', item.id, {libraryId: id, origin: 'library'}]);
                    detached.push(usage);
                    restoreOps.push({target, item, kind, index});
                }
                involved.add(target);
            }
        }

        let removed = false;
        if (!kept.length) {
            if (entry.folder) this._keepFolder(entry.folder);
            this._bury(entry);
            this.entries.delete(id);
            removed = true;
        }
        for (const target of involved) runtime.requestTargetsUpdate(target);
        this._touch();

        const restore = () => {
            const back = new Set();
            restoreOps.sort((a, b) => a.index - b.index);
            for (const op of restoreOps) {
                const {target, item, kind, index} = op;
                if (!this._targetById(target.id)) continue;
                if (kind === 'costume') {
                    if (target.sprite.costumes.includes(item)) continue;
                    target.addCostume(item, index, false, 'library');
                } else {
                    if (target.sprite.sounds.includes(item)) continue;
                    target.addSound(item, index);
                    runtime.emitTargetSoundsChanged(target.originalTargetId,
                        ['add', item.id, Object.assign({}, item, {libraryId: item.libraryId, origin: 'library'})]);
                }
                back.add(target);
                this.reviveItem(target, item, kind);
            }
            if (removed && this.tombstones.has(id) && !this.entries.has(id)) {
                const tomb = this.tombstones.get(id);
                this.tombstones.delete(id);
                this._reviveTombstone(tomb, null, null);
            }
            for (const target of back) runtime.requestTargetsUpdate(target);
            this._touch();
        };
        return {removed, detached, kept, restore};
    }

    /**
     * 「用到角色…」：库自己构造用法对象，休眠角色也能加。只有编辑目标才换当前造型。
     * @param {string} id 条目 id
     * @param {string} targetId target id
     * @param {object=} options {index}
     * @returns {Promise<{itemId: string, index: number}>} 新用法
     */
    async useIn (id, targetId, options) {
        if (this.disabled) throw new Error('资源库不可用');
        const entry = this._entryOrThrow(id);
        const runtime = this.runtime;
        this._ensure();
        const asset = this._readyAssetFor(entry);
        if (!asset) throw new Error(entry.pending ? '素材还没下载好' : '素材文件缺失');
        const target = this._targetById(targetId);
        if (!target) throw new Error('角色不存在');
        const gen = this.generation;
        const stillThere = () => this.generation === gen && this._targetById(targetId) === target;
        const first = (this._records.get(id) || []).find(rec => rec.key === entry.assetId) || null;
        const md5ext = `${entry.assetId}.${entry.dataFormat}`;
        const wantIndex = options && isNumber(options.index) ? options.index : null;

        if (entry.type === 'image') {
            const costume = {
                id: uid(),
                libraryId: id,
                name: entry.name,
                asset,
                assetId: entry.assetId,
                md5: md5ext,
                dataFormat: entry.dataFormat,
                skinId: null
            };
            if (first) {
                // 同内容的用法已经有位深和旋转中心，新用法沿用，免得装载时重新按几何中心猜
                costume.bitmapResolution = first.item.bitmapResolution;
                costume.rotationCenterX = first.item.rotationCenterX;
                costume.rotationCenterY = first.item.rotationCenterY;
            }
            await loadCostumeFromAsset(costume, runtime);
            if (!stillThere()) throw new Error('角色不存在');
            const index = wantIndex === null ? target.sprite.costumes.length : wantIndex;
            target.addCostume(costume, index, false, 'library');
            const at = target.getCostumeIndexById(costume.id);
            if (target === runtime._editingTarget) target.setCostume(at);
            runtime.requestTargetsUpdate(target);
            this._touch();
            return {itemId: costume.id, index: at};
        }

        const sound = {
            id: uid(),
            libraryId: id,
            name: entry.name,
            asset,
            assetId: entry.assetId,
            md5: md5ext,
            dataFormat: entry.dataFormat,
            format: ''
        };
        if (first) {
            sound.rate = first.item.rate;
            sound.sampleCount = first.item.sampleCount;
        }
        await loadSoundFromAsset(sound, asset, runtime, target.sprite.soundBank);
        if (!stillThere()) throw new Error('角色不存在');
        const index = wantIndex === null ? target.sprite.sounds.length : wantIndex;
        target.addSound(sound, index);
        const at = target.getSoundIndexById(sound.id);
        runtime.emitTargetSoundsChanged(target.originalTargetId,
            ['add', sound.id, Object.assign({}, sound, {libraryId: id, origin: 'library'})]);
        runtime.requestTargetsUpdate(target);
        this._touch();
        return {itemId: sound.id, index: at};
    }

    // ------------------------------------------------------------------
    // 装载 / 保存生命周期（sb3.js 与 deserializeProject 里的接线由 A2 完成）
    // ------------------------------------------------------------------

    /**
     * 装载开始：期间不发 LIBRARY_UPDATE。
     */
    beginLoad () {
        this.loading = true;
        this.dirty = true;
    }

    /**
     * 同步读入 gandi.library：只建元数据与 byMd5，坏条目丢弃并警告；同 id 先到先得。
     * @param {?object} json gandi.library
     */
    loadTable (json) {
        if (this.disabled) return;
        if (!json || typeof json !== 'object') return;
        if (Array.isArray(json.folders)) {
            for (const folder of json.folders) {
                const path = normalizeFolder(folder);
                if (path) this._keepFolder(path);
            }
        }
        if (Array.isArray(json.entries)) {
            for (const source of json.entries) {
                if (!source || typeof source !== 'object') continue;
                const id = source.id;
                const type = source.type;
                const assetId = typeof source.assetId === 'string' ? source.assetId.toLowerCase() : '';
                const dataFormat = typeof source.dataFormat === 'string' ? source.dataFormat.toLowerCase() : '';
                if (typeof id !== 'string' || !id ||
                    (type !== 'image' && type !== 'sound') ||
                    !MD5_RE.test(assetId) ||
                    !formatsFor(type).has(dataFormat)) {
                    log.warn('资源库：丢弃不合法的条目', source);
                    continue;
                }
                if (this.entries.has(id)) continue;
                const folder = normalizeFolder(source.folder);
                const entry = {
                    id,
                    name: (typeof source.name === 'string' && source.name.trim()) || '未命名',
                    folder,
                    type,
                    assetId,
                    dataFormat,
                    meta: sanitizeMeta(source.meta, type),
                    asset: null,
                    pending: false,
                    broken: false,
                    replaceSeq: 0
                };
                this.entries.set(id, entry);
                if (!this.byMd5.has(assetId)) this.byMd5.set(assetId, id);
                if (folder) this._keepFolder(folder);
            }
        }
        this.dirty = true;
    }

    /**
     * 所有场景装好之后：按装载规则重建一次，此后每个用法都有 libraryId。
     */
    indexProject () {
        if (this.disabled) return;
        this.dirty = true;
        this._rebuild();
    }

    /**
     * 给没有用法的条目把字节读进来：zip 里有就同步取；没有的标 pending，PROJECT_LOADED 之后后台拉。
     * @param {?object} zip JSZip，从服务器打开时为 null
     * @returns {Promise<void>} zip 分支全部完成
     */
    async loadOrphanAssets (zip) {
        if (this.disabled) return;
        const runtime = this.runtime;
        const gen = this.generation;
        this._ensure();
        const orphans = [];
        for (const entry of this.entries.values()) {
            if ((this._records.get(entry.id) || []).length) continue;
            if (isReadyAsset(entry.asset, entry.assetId)) continue;
            orphans.push(entry);
        }
        if (!orphans.length) return;
        let pendingCount = 0;
        await Promise.all(orphans.map(async entry => {
            const md5ext = `${entry.assetId}.${entry.dataFormat}`;
            const file = zip ? findInZip(zip, md5ext) : null;
            let asset = null;
            if (file && runtime.storage) {
                const assetType = this._assetTypeFor(entry);
                try {
                    asset = await runtime.wrapAssetRequest(() => file.async('uint8array').then(data =>
                        runtime.storage.createAsset(assetType, entry.dataFormat, data, entry.assetId, false)));
                } catch (error) {
                    log.warn(`资源库：从 zip 读取 ${md5ext} 失败`, error);
                    asset = null;
                }
            }
            if (gen !== this.generation || this.entries.get(entry.id) !== entry) return;
            if (isReadyAsset(asset, entry.assetId)) {
                entry.asset = asset;
                entry.pending = false;
                entry.broken = false;
            } else {
                entry.pending = true;
                pendingCount++;
            }
            runtime.emit('LOAD_ASSETS_PROGRESS', entry);
        }));
        if (gen !== this.generation) return;
        this.dirty = true;
        if (pendingCount) {
            runtime.addWaitingLoadCallback(() => Promise.resolve(() => this._fetchPendingOrphans(gen)));
        }
    }

    /**
     * @param {object} entry 条目
     * @returns {object} scratch-storage AssetType
     */
    _assetTypeFor (entry) {
        const AssetType = this.runtime.storage.AssetType;
        if (entry.type === 'sound') return AssetType.Sound;
        return entry.dataFormat === 'svg' ? AssetType.ImageVector : AssetType.ImageBitmap;
    }

    /**
     * PROJECT_LOADED 之后后台拉 pending 条目的字节，并发 4；拿不到标 broken，条目保留。
     * @param {number} gen 发起时的 generation
     * @returns {Promise<void>} 全部结束
     */
    async _fetchPendingOrphans (gen) {
        const runtime = this.runtime;
        if (gen !== this.generation || !runtime.storage) return;
        const queue = [];
        for (const entry of this.entries.values()) {
            if (entry.pending && !isReadyAsset(entry.asset, entry.assetId)) queue.push(entry);
        }
        let cursor = 0;
        const worker = async () => {
            while (cursor < queue.length) {
                const queued = queue[cursor++];
                if (gen !== this.generation) return;
                let asset = null;
                try {
                    asset = await runtime.wrapAssetRequest(() =>
                        runtime.storage.load(this._assetTypeFor(queued), queued.assetId, queued.dataFormat));
                } catch (error) {
                    log.warn(`资源库：下载 ${queued.assetId}.${queued.dataFormat} 失败`, error);
                    asset = null;
                }
                if (gen !== this.generation) return;
                // 按 id 而不是对象身份找：等下载期间被删又撤销的条目是个新对象，结果照样归它
                const entry = this.entries.get(queued.id);
                if (!entry || entry.assetId !== queued.assetId || !entry.pending) continue;
                if (isReadyAsset(asset, entry.assetId)) {
                    entry.asset = asset;
                    entry.pending = false;
                    entry.broken = false;
                } else {
                    entry.pending = false;
                    entry.broken = true;
                }
                this.dirty = true;
            }
        };
        const workers = [];
        for (let i = 0; i < Math.min(ORPHAN_CONCURRENCY, queue.length); i++) workers.push(worker());
        await Promise.all(workers);
        if (gen === this.generation) this.invalidate();
    }

    /**
     * 装载结束：恢复发事件，并结算装载期间攒下的 dirty。
     */
    finishLoad () {
        this.loading = false;
        if (this.disabled) return;
        this.dirty = true;
        this._flush();
    }

    /**
     * 导入 .sprite3 之后给新角色的用法接上条目：跨作品的 libraryId 只是提示，md5 才是身份。
     * @param {Array<RenderedTarget>} targets 新加的 target
     * @param {?object} carried sprite JSON 里带来的 {entries}
     */
    adoptSprite (targets, carried) {
        if (this.disabled) return;
        const carriedById = new Map();
        if (carried && Array.isArray(carried.entries)) {
            for (const source of carried.entries) {
                if (!source || typeof source !== 'object' || typeof source.id !== 'string') continue;
                if (source.type !== 'image' && source.type !== 'sound') continue;
                carriedById.set(source.id, source);
            }
        }
        for (const target of targets || []) {
            if (!target || !target.sprite) continue;
            const adopt = (items, kind) => {
                if (!Array.isArray(items)) return;
                const type = typeOfKind(kind);
                for (const item of items) {
                    if (!item || item.isRuntimeAsyncLoad) continue;
                    const key = keyOf(item);
                    if (!MD5_RE.test(key)) continue;
                    const lid = item.libraryId;
                    const existing = typeof lid === 'string' ? this.entries.get(lid) : null;
                    if (existing && existing.type === type && existing.assetId === key) continue;
                    const stripped = splitUsageName(item);
                    const same = this._findByMd5(key, type, stripped.name);
                    if (same) {
                        item.libraryId = same.id;
                        continue;
                    }
                    const source = typeof lid === 'string' ? carriedById.get(lid) : null;
                    let entry;
                    if (source && source.type === type) {
                        const folder = normalizeFolder(source.folder);
                        entry = {
                            id: this.entries.has(lid) ? uid() : lid,
                            name: (typeof source.name === 'string' && source.name.trim()) || stripped.name,
                            folder,
                            type,
                            assetId: key,
                            dataFormat: fmtOf(item),
                            meta: sanitizeMeta(source.meta, type),
                            asset: readyAssetOf(item, key),
                            pending: false,
                            broken: Boolean(item.broken),
                            replaceSeq: 0
                        };
                        if (folder) this._keepFolder(folder);
                    } else {
                        entry = {
                            id: uid(),
                            name: stripped.name,
                            folder: stripped.folder,
                            type,
                            assetId: key,
                            dataFormat: fmtOf(item),
                            meta: null,
                            asset: readyAssetOf(item, key),
                            pending: false,
                            broken: Boolean(item.broken),
                            replaceSeq: 0
                        };
                    }
                    this.entries.set(entry.id, entry);
                    if (!this.byMd5.has(entry.assetId)) this.byMd5.set(entry.assetId, entry.id);
                    item.libraryId = entry.id;
                }
            };
            adopt(target.sprite.costumes, 'costume');
            adopt(target.sprite.sounds, 'sound');
        }
        this.invalidate();
    }

    /**
     * 换作品：清表、换代。跨 await 的操作醒来后发现 generation 变了就退出。
     */
    clear () {
        this.entries = new Map();
        this.folders = new Set();
        this.byMd5 = new Map();
        this.usagesByEntry = new Map();
        this.tombstones = new Map();
        this._records = new Map();
        this.generation++;
        this.loading = false;
        this.dirty = true;
    }

    /**
     * @returns {?object} gandi.library；条目与文件夹都空时 null（老作品一个字节不多）
     */
    serialize () {
        if (this.disabled) return null;
        this._ensure();
        const entries = [];
        for (const entry of this.entries.values()) {
            const obj = this._entryJSON(entry);
            if (!obj) {
                log.warn(`资源库：条目「${entry.name}」的格式不合法，未写出`, entry.assetId, entry.dataFormat);
                continue;
            }
            entries.push(obj);
        }
        // 只写叶子上的空文件夹：有条目或有子文件夹的都能从别处推导出来，读时 _keepFolder 会把祖先补回
        const folders = [];
        for (const folder of this.folders) {
            if (this._folderHasEntries(folder)) continue;
            let hasChild = false;
            for (const other of this.folders) {
                if (other.startsWith(`${folder}/`)) {
                    hasChild = true;
                    break;
                }
            }
            if (!hasChild) folders.push(folder);
        }
        if (!entries.length && !folders.length) return null;
        return {version: 1, folders, entries};
    }

    /**
     * .sprite3 只带该角色引用到的条目（无 folders / version）。
     * @param {RenderedTarget} target 角色
     * @returns {?object} {entries} 或 null
     */
    serializeFor (target) {
        if (this.disabled || !target || !target.sprite) return null;
        this._ensure();
        const seen = new Set();
        const entries = [];
        const visit = items => {
            for (const item of items || []) {
                if (!item || item.isRuntimeAsyncLoad || typeof item.libraryId !== 'string') continue;
                if (seen.has(item.libraryId)) continue;
                const entry = this.entries.get(item.libraryId);
                if (!entry) continue;
                seen.add(item.libraryId);
                const obj = this._entryJSON(entry);
                if (obj) entries.push(obj);
            }
        };
        visit(target.sprite.costumes);
        visit(target.sprite.sounds);
        return entries.length ? {entries} : null;
    }

    /**
     * 没有用法但字节就绪的条目的 Asset，保存时并入 zip；按文件名去重。
     * @returns {Array<object>} Asset[]
     */
    orphanAssets () {
        if (this.disabled) return [];
        this._ensure();
        const seen = new Set();
        const out = [];
        for (const entry of this.entries.values()) {
            if ((this._records.get(entry.id) || []).length) continue;
            const asset = isReadyAsset(entry.asset, entry.assetId) ? entry.asset : null;
            if (!asset) continue;
            const fileName = `${asset.assetId}.${asset.dataFormat}`;
            if (seen.has(fileName)) continue;
            seen.add(fileName);
            out.push(asset);
        }
        return out;
    }
}

AssetLibrary.LIBRARY_UPDATE = LIBRARY_UPDATE;
AssetLibrary.IMAGE_FORMATS = IMAGE_FORMATS;
AssetLibrary.SOUND_FORMATS = SOUND_FORMATS;

module.exports = AssetLibrary;
