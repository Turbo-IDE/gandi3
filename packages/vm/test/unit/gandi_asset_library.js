const test = require('tap').test;
const path = require('path');
const JSZip = require('@turbowarp/jszip');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const StringUtil = require('../../src/util/string-util');

// 作品级资源库的无头往返测试：make-test-vm 没有渲染器和音频引擎，皮肤 / 解码那些路径在浏览器里另测，
// 这里只看数据：libraryId 的绑定、gandi.library 的写读、未引用条目的字节、分叉 / 传播 / 删除恢复、事件时机。

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');
const MD5_RE = /^[0-9a-f]{32}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

// 1x1 透明 PNG：没有渲染器不会真的解码，只要是合法字节就行
const PNG_1X1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64'
);

const svgOf = fill =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><rect width="12" height="8" fill="${fill}"/></svg>`;
const microtask = () => Promise.resolve();
const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const until = async (fn, ms = 5000) => {
    const started = Date.now();
    while (!fn()) {
        if (Date.now() - started > ms) throw new Error('等待超时');
        await settle(2);
    }
};

const loadDefault = vm => vm.loadProject(readFileToBuffer(DEFAULT_SB3));
const originals = vm => vm.runtime.scenes.allOriginalTargets();
const allItems = vm => originals(vm).flatMap(target => target.sprite.costumes.concat(target.sprite.sounds));
const spriteNamed = (vm, name) => originals(vm).find(target => target.sprite.name === name);
const everyBound = vm => allItems(vm).every(item =>
    typeof item.libraryId === 'string' && vm.runtime.library.entries.has(item.libraryId));

const svgAsset = (vm, fill) => {
    const storage = vm.runtime.storage;
    return storage.createAsset(storage.AssetType.ImageVector, 'svg', encoder.encode(svgOf(fill)), null, true);
};

/**
 * 把当前作品打成 sb3 Buffer。
 * @param {VirtualMachine} vm 作品所在的 vm
 * @param {function=} mutate 先改一手 project.json
 * @param {Array<string>=} dropFiles 不放进 zip 的文件名
 * @returns {Promise<Buffer>} sb3
 */
const packProject = (vm, mutate, dropFiles = []) => {
    const files = vm.saveProjectSb3DontZip();
    const json = JSON.parse(decoder.decode(files['project.json']));
    if (mutate) mutate(json);
    const zip = new JSZip();
    zip.file('project.json', JSON.stringify(json));
    Object.keys(files).forEach(name => {
        if (name === 'project.json' || dropFiles.includes(name)) return;
        zip.file(name, files[name]);
    });
    return zip.generateAsync({type: 'nodebuffer'});
};

// 抹掉资源库的痕迹，得到老编辑器保存出来的样子
const stripLibrary = json => {
    const scrub = target => {
        (target.costumes || []).forEach(costume => delete costume.libraryId);
        (target.sounds || []).forEach(sound => delete sound.libraryId);
    };
    (json.targets || []).forEach(scrub);
    (json.scenes || []).forEach(scene => (scene.targets || []).forEach(scrub));
    if (json.gandi) {
        delete json.gandi.library;
        // 文件夹格式版本号是新编辑器写的，老编辑器存出来的作品没有
        delete json.gandi.treeVersion;
        if (Object.keys(json.gandi).length === 0) delete json.gandi;
    }
    return json;
};

// 复制一个角色的 JSON：同样的造型 / 声音（同 md5），没有积木和变量
const cloneSpriteJSON = (sprite, name) => {
    const copy = JSON.parse(JSON.stringify(sprite));
    delete copy.id;
    return Object.assign(copy, {
        name,
        blocks: {},
        comments: {},
        variables: {},
        lists: {},
        broadcasts: {},
        layerOrder: (sprite.layerOrder || 0) + 1,
        costumes: copy.costumes.map(costume => Object.assign({}, costume, {id: `${costume.id}-2`})),
        sounds: copy.sounds.map(sound => Object.assign({}, sound, {id: `${sound.id}-2`}))
    });
};

// 没有 zip 的装载路径（新建场景）会走 storage.load；测试不能碰网络，用已经在内存里的资源应答
const stubStorage = vm => {
    const known = new Map();
    allItems(vm).forEach(item => {
        if (item.asset) known.set(item.asset.assetId, item.asset);
    });
    vm.runtime.storage.load = (assetType, md5) => Promise.resolve(known.get(md5) || null);
};

const stageJsonOf = vm => Object.assign({}, JSON.parse(vm.toJSON()).targets.find(target => target.isStage),
    {variables: {}, broadcasts: {}});

// 在打包模式（库禁用）下跑一段同步代码
const withPackaged = (vm, fn) => {
    vm.runtime.isPackaged = true;
    try {
        return fn();
    } finally {
        vm.runtime.isPackaged = false;
    }
};

test('老作品自动建库：libraryId、// 前缀、同 md5 共用、往返', async t => {
    const source = makeTestVM();
    await loadDefault(source);
    const legacy = await packProject(source, json => {
        stripLibrary(json);
        json.targets[1].costumes[0].name = '敌人//史莱姆';
        json.targets.push(cloneSpriteJSON(json.targets[1], 'Sprite2'));
    });
    const legacyJson = JSON.parse(await (await JSZip.loadAsync(legacy)).file('project.json').async('string'));
    t.notOk(legacyJson.gandi, '老作品没有 gandi.library');
    t.ok(legacyJson.targets.every(target => target.costumes.every(costume => !('libraryId' in costume))),
        '老作品的造型没有 libraryId');

    const vm = makeTestVM();
    const lib = vm.runtime.library;
    const updates = [];
    vm.on('LIBRARY_UPDATE', data => updates.push(Object.assign({loading: lib.loading}, data)));
    await vm.loadProject(legacy);

    t.equal(updates.length, 1, '装载完只发一次 LIBRARY_UPDATE');
    t.type(updates[0].generation, 'number');
    t.equal(updates[0].loading, false, '发事件时装载窗口已经关了');
    t.equal(lib.loading, false);
    t.ok(everyBound(vm), '每个造型 / 声音都有指向存在条目的 libraryId');
    t.equal(lib.list().length, 5, '3 张图 + 2 段声音，同 md5 只建一条');

    const slime = lib.list('image').find(entry => entry.name === '史莱姆');
    t.ok(slime, '条目名剥掉了 // 前缀');
    t.equal(slime.folder, '敌人', '前缀成了库文件夹');
    t.equal(slime.uses, 2, '两个角色同 md5 共用一个条目');
    // 老作品里名字带的 // 前缀载入时只算出 folder 字段，name 原样不改（见 gandi_tree_migration.js）
    t.equal(spriteNamed(vm, 'Sprite1').sprite.costumes[0].name, '敌人//史莱姆', '角色内的造型名原样');
    t.equal(spriteNamed(vm, 'Sprite1').sprite.costumes[0].folder, '敌人', '前缀成了造型自己的 folder');
    t.ok(lib.list().every(entry => entry.uses >= 1 && !entry.broken && !entry.pending), '都有用法、都不 broken');
    t.equal(lib.usages(slime.id).filter(usage => usage.kind === 'costume').length, 2);

    const json = JSON.parse(vm.toJSON());
    t.equal(json.gandi.library.version, 1);
    const listedIds = lib.list().map(entry => entry.id);
    t.same(json.gandi.library.entries.map(entry => entry.id).sort(), listedIds.sort(),
        'gandi.library.entries 与 list() 一致');
    json.targets.forEach(target => {
        const live = originals(vm).find(candidate => candidate.sprite.name === target.name ||
            (target.isStage && candidate.isStage));
        target.costumes.concat(target.sounds).forEach(item => {
            const entry = json.gandi.library.entries.find(candidate => candidate.id === item.libraryId);
            t.ok(entry, `JSON 里的 libraryId 指向存在条目：${item.name}`);
            t.equal(entry.assetId, item.assetId, '条目 md5 与用法一致');
            const liveItem = live.sprite.costumes.concat(live.sprite.sounds).find(candidate => candidate.id === item.id);
            t.equal(liveItem.libraryId, item.libraryId, '写出的 libraryId 就是内存里的');
        });
    });
    t.ok(json.gandi.library.entries.every(entry => MD5_RE.test(entry.assetId) &&
        entry.md5ext === `${entry.assetId}.${entry.dataFormat}`), '条目形状');
});

test('老作品保存：除 libraryId 与 gandi.library 外字节不变', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    const withLibrary = vm.toJSON();
    const parsed = JSON.parse(withLibrary);
    t.ok(parsed.gandi && parsed.gandi.library, '写出了 gandi.library');
    t.ok(parsed.targets.every(target => target.costumes.every(costume => typeof costume.libraryId === 'string') &&
        target.sounds.every(sound => typeof sound.libraryId === 'string')), '每个造型 / 声音都写了 libraryId');

    // 参照：库禁用（serialize 给 null）且用法上没有 libraryId，就是没有资源库那套代码时的输出
    const items = allItems(vm).map(item => [item, item.libraryId]);
    const reference = withPackaged(vm, () => {
        items.forEach(([item]) => delete item.libraryId);
        try {
            return vm.toJSON();
        } finally {
            items.forEach(([item, id]) => {
                item.libraryId = id;
            });
        }
    });
    t.same(JSON.parse(reference).gandi, {treeVersion: 3}, '参照里的 gandi 段只有文件夹格式版本号');
    t.equal(StringUtil.stringify(stripLibrary(JSON.parse(withLibrary))),
        StringUtil.stringify(stripLibrary(JSON.parse(reference))),
        '抹掉 libraryId 与 gandi.library 之后字节相同');
    t.not(withLibrary, reference);
});

test('未引用条目与空文件夹随作品往返，zip 带它的文件，进度总数算上它', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    const lib = vm.runtime.library;
    const orphan = svgAsset(vm, 'orphan');
    const orphanId = await lib.add({name: '备用图', folder: '素材//图', asset: orphan});
    lib.createFolder('空文件夹//子');
    const sprite1 = spriteNamed(vm, 'Sprite1');

    const files = vm.saveProjectSb3DontZip();
    t.ok(files[`${orphan.assetId}.svg`], 'zip 含未引用条目的文件');
    const saved = JSON.parse(decoder.decode(files['project.json']));
    const savedEntry = saved.gandi.library.entries.find(entry => entry.id === orphanId);
    t.ok(savedEntry, 'JSON 含未引用条目');
    t.equal(savedEntry.folder, '素材//图');
    t.ok(saved.gandi.library.folders.includes('空文件夹//子'), '空文件夹写出');
    t.ok(vm.assets.includes(orphan), 'vm.assets 含孤儿 asset');
    t.ok(vm.serializeAssets().some(desc => desc.fileName === `${orphan.assetId}.svg` && desc.fileContent === orphan.data),
        'serializeAssets() 含孤儿文件');
    t.notOk(vm.serializeAssets(sprite1.id).some(desc => desc.fileName === `${orphan.assetId}.svg`),
        'exportSprite 分支不带孤儿文件');
    const legacyInterface = vm.serializeProject({isSerializeSounds: true, isSerializeCostumes: true});
    t.ok(legacyInterface.costumeDescs.some(desc => desc.fileName === `${orphan.assetId}.svg`),
        'serializeProject 老接口也带孤儿文件（按类型并进 costumeDescs）');
    t.notOk(legacyInterface.soundDescs.some(desc => desc.fileName === `${orphan.assetId}.svg`));

    const buffer = await packProject(vm);
    const vm2 = makeTestVM();
    const progress = [];
    const rawProgress = [];
    vm2.on('LOAD_ASSETS_PROGRESS', data => progress.push(data));
    // runtime 层是原始事件（{total} 或资源对象本身），vm 层转成 {loaded, total} 计数
    vm2.runtime.on('LOAD_ASSETS_PROGRESS', data => rawProgress.push(data));
    await vm2.loadProject(buffer);
    const lib2 = vm2.runtime.library;
    const view = lib2.get(orphanId);
    t.ok(view, '未引用条目重开还在，id 不变');
    t.equal(view.uses, 0);
    t.equal(view.pending, false, '字节从 zip 读到了');
    t.equal(view.broken, false);
    t.equal(view.name, '备用图');
    t.equal(view.folder, '素材//图');
    t.equal(lib2.assetOf(orphanId).assetId, orphan.assetId);
    t.same(Array.from(lib2.assetOf(orphanId).data), Array.from(orphan.data));
    t.ok(lib2.folders.has('空文件夹//子'), '空文件夹读回');
    t.ok(everyBound(vm2));
    const total = progress.find(data => data && typeof data.total === 'number');
    t.equal(total.total, 6, '进度总数 = 5 个用法 + 1 个未引用条目');
    t.ok(rawProgress.some(data => data && data.id === orphanId), '未引用条目也报了一次进度');
    t.ok(vm2.saveProjectSb3DontZip()[`${orphan.assetId}.svg`], '再保存 zip 仍有它');

    // 都空时不写键：播放器模式库禁用，serialize 给 null
    vm2.runtime.setIsPlayerOnly(true);
    t.equal(lib2.serialize(), null);
    t.notOk((JSON.parse(vm2.toJSON()).gandi || {}).library, '禁用时不写 gandi.library');
    vm2.runtime.setIsPlayerOnly(false);
    vm2.runtime.dispose();
    t.equal(lib2.serialize(), null, '清空后 serialize 为 null');
    t.same(lib2.list(), []);
});

test('zip 里没有的未引用条目：pending → PROJECT_LOADED 后后台拉 → 拿不到标 broken 但条目保留', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    const orphan = svgAsset(vm, 'missing');
    const orphanId = await vm.runtime.library.add({name: '丢了', asset: orphan});
    const buffer = await packProject(vm, null, [`${orphan.assetId}.svg`]);

    const vm2 = makeTestVM();
    // 没有网络：任何后台拉取都拿不到
    vm2.runtime.storage.load = () => Promise.resolve(null);
    const lib2 = vm2.runtime.library;
    let updates = 0;
    vm2.on('LIBRARY_UPDATE', () => updates++);
    await vm2.loadProject(buffer);
    t.equal(updates, 1);
    t.equal(lib2.get(orphanId).pending, true, '装载完先是 pending');
    t.equal(lib2.get(orphanId).broken, false);
    await t.rejects(lib2.useIn(orphanId, spriteNamed(vm2, 'Sprite1').id), /素材还没下载好/);
    t.notOk(vm2.serializeAssets().some(desc => desc.fileName === `${orphan.assetId}.svg`), 'pending 时 zip 不写文件');
    t.ok(JSON.parse(vm2.toJSON()).gandi.library.entries.some(entry => entry.id === orphanId), 'JSON 仍写条目');

    await until(() => lib2.get(orphanId).pending === false);
    t.equal(lib2.get(orphanId).broken, true, '拿不到字节标 broken');
    t.ok(lib2.entries.has(orphanId), '条目保留');
    await settle();
    t.ok(updates >= 2, '后台拉完发了 LIBRARY_UPDATE');
    await t.rejects(lib2.useIn(orphanId, spriteNamed(vm2, 'Sprite1').id), /素材文件缺失/);
});

test('pending 条目删掉再撤销：仍是 pending，下载回来后字节归它', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    const orphan = svgAsset(vm, 'slow');
    const orphanId = await vm.runtime.library.add({name: '慢', asset: orphan});
    const buffer = await packProject(vm, null, [`${orphan.assetId}.svg`]);

    const vm2 = makeTestVM();
    // 下载一直挂着，直到测试放行
    const waiters = [];
    vm2.runtime.storage.load = () => new Promise(resolve => waiters.push(resolve));
    const lib2 = vm2.runtime.library;
    await vm2.loadProject(buffer);
    t.equal(lib2.get(orphanId).pending, true);
    await settle();
    t.ok(waiters.length >= 1, '后台下载已经发出');

    const result = lib2.remove(orphanId);
    t.equal(result.removed, true);
    t.notOk(lib2.entries.has(orphanId));
    result.restore();
    await settle();
    t.ok(lib2.entries.has(orphanId), '按原 id 复活');
    t.equal(lib2.get(orphanId).pending, true, '复活后仍是 pending');
    t.equal(lib2.get(orphanId).broken, false, '不是 broken');

    for (const resolve of waiters.splice(0)) resolve(orphan);
    await until(() => lib2.get(orphanId).pending === false);
    t.equal(lib2.get(orphanId).broken, false, '字节到了');
    t.equal(lib2.assetOf(orphanId).assetId, orphan.assetId, '归到复活后的条目上');
    for (const resolve of waiters.splice(0)) resolve(orphan);
});

test('脏库时画板保存：propagate 不把源用法先分叉出去；缺省分叉照旧；_normalize 位深透传', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    const lib = vm.runtime.library;
    const sprite1 = spriteNamed(vm, 'Sprite1');
    await vm.duplicateSprite(sprite1.id);
    const sprite2 = spriteNamed(vm, 'Sprite2');
    const c1 = sprite1.sprite.costumes[0];
    const c2 = sprite2.sprite.costumes[0];
    const entryId = c1.libraryId;
    t.equal(lib.usesOf(entryId), 2);
    const size = lib.entries.size;

    // 非阻塞装载窗口里攒下的 invalidate 还没结算：库是脏的
    lib.dirty = true;
    vm.updateSvg(0, svgOf('dirty-all'), 1, 2, sprite1.id, {propagate: true});
    await microtask();
    t.equal(lib.entries.size, size, '不新建条目');
    t.equal(c1.libraryId, entryId, '源用法留在原条目');
    t.equal(c2.libraryId, entryId, '另一用法也在');
    t.equal(c2.assetId, c1.assetId, '内容一起变');
    t.equal(lib.get(entryId).assetId, c1.assetId, '条目跟随');
    t.equal(lib.usesOf(entryId), 2);

    lib.dirty = true;
    vm.updateSvg(0, svgOf('dirty-fork'), 1, 2, sprite1.id);
    await microtask();
    t.equal(lib.entries.size, size + 1, '缺省分叉出一条');
    t.not(c1.libraryId, entryId);
    t.equal(c2.libraryId, entryId);
    t.equal(lib.usesOf(entryId), 1);
    t.equal(lib.usesOf(c1.libraryId), 1);

    // 造型已经不在角色身上（位图回调迟到）：不传播、不分叉
    const ghost = Object.assign({}, c2, {id: 'ghost', assetId: c1.assetId});
    const sizeNow = lib.entries.size;
    lib.onContentChanged(sprite2, ghost, 'costume', {propagate: true});
    await microtask();
    t.equal(lib.entries.size, sizeNow);
    t.equal(lib.get(entryId).assetId, c2.assetId, '条目没被幽灵用法改写');

    // add / replace 的归一化：素材库的 2x 位图按 2 走，缺省 1
    const storage = vm.runtime.storage;
    const png = storage.createAsset(storage.AssetType.ImageBitmap, 'png', new Uint8Array(PNG_1X1), null, true);
    const at2 = await lib._normalize('image', png, 'x', 2);
    t.equal(at2.bitmapResolution, 2);
    const at1 = await lib._normalize('image', png, 'x');
    t.equal(at1.bitmapResolution, 1);
});

test('画板保存：缺省分叉，propagate 一起变；声音传播后各自 soundId 不变', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    const lib = vm.runtime.library;
    const stage = vm.runtime.getTargetForStage();
    const sprite1 = spriteNamed(vm, 'Sprite1');
    await vm.duplicateSprite(sprite1.id);
    const sprite2 = spriteNamed(vm, 'Sprite2');
    const c1 = sprite1.sprite.costumes[0];
    const entryId = c1.libraryId;
    t.equal(lib.usesOf(entryId), 2, '复制角色后共用');

    const before = lib.entries.size;
    const otherAssetId = sprite2.sprite.costumes[0].assetId;
    let updates = 0;
    vm.on('LIBRARY_UPDATE', () => updates++);
    vm.updateSvg(0, svgOf('red'), 3, 4, sprite1.id);
    await microtask();
    t.equal(updates, 1, '一次保存一次事件');
    t.equal(lib.entries.size, before + 1, '有别的用法时默认 fork 出新条目');
    t.not(c1.libraryId, entryId);
    t.equal(lib.get(c1.libraryId).assetId, c1.assetId, '新条目内容 = 新 md5');
    t.equal(sprite2.sprite.costumes[0].assetId, otherAssetId, '另一用法 assetId 不变');
    t.equal(lib.usesOf(entryId), 1);
    t.equal(c1.rotationCenterX, 3);
    t.equal(c1.rotationCenterY, 4);

    // 舞台再共用 Sprite2 的那份，然后 propagate
    await vm.shareCostumeToTarget(0, stage.id, sprite2.id);
    await settle();
    const s2c0 = sprite2.sprite.costumes[0];
    const shared = stage.sprite.costumes[stage.sprite.costumes.length - 1];
    t.equal(shared.libraryId, entryId);
    t.equal(lib.usesOf(entryId), 2);
    const sizeBefore = lib.entries.size;
    const events = [];
    vm.on('TARGET_COSTUME_CHANGED', (id, data) => events.push([id, data]));
    vm.updateSvg(0, svgOf('blue'), 5, 6, sprite2.id, {propagate: true});
    await microtask();
    t.equal(lib.entries.size, sizeBefore, 'propagate 不新建条目');
    t.equal(shared.assetId, s2c0.assetId, 'assetId 一起变');
    t.equal(shared.md5, s2c0.md5);
    t.equal(shared.dataFormat, 'svg');
    t.equal(shared.bitmapResolution, 1);
    t.equal(shared.rotationCenterX, 5, '旋转中心一起传播');
    t.equal(shared.rotationCenterY, 6);
    t.equal(lib.get(entryId).assetId, s2c0.assetId, '条目跟随');
    const libraryEvent = events.find(([id, data]) => id === stage.id && data[0] === 'update');
    t.ok(libraryEvent && libraryEvent[1][2].origin === 'library' && libraryEvent[1][2].libraryId === entryId,
        '其它用法的事件 origin=library');

    // 声音
    const meow1 = sprite1.sprite.sounds[0];
    const meow2 = sprite2.sprite.sounds[0];
    t.equal(meow1.libraryId, meow2.libraryId);
    const soundId1 = meow1.soundId;
    const soundId2 = meow2.soundId;
    vm.updateSoundBuffer(0, {length: 999, sampleRate: 44100}, encoder.encode('RIFF-fake-wav'), sprite1.id,
        {propagate: true});
    await microtask();
    t.equal(meow2.assetId, meow1.assetId, '声音 assetId 一起变');
    t.equal(meow2.sampleCount, 999);
    t.equal(meow2.rate, 44100);
    t.equal(meow2.dataFormat, 'wav');
    t.equal(meow1.soundId, soundId1, '源用法 soundId 不变');
    t.equal(meow2.soundId, soundId2, '其它用法 soundId 不变');
    t.equal(meow1.libraryId, meow2.libraryId, '仍共用');
});

test('复制 / 共享 / 场景：引用数与 sceneName，删场景后引用减少条目仍在', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    stubStorage(vm);
    const lib = vm.runtime.library;
    const stage = vm.runtime.getTargetForStage();
    const sprite1 = spriteNamed(vm, 'Sprite1');
    vm.setEditingTarget(sprite1.id);
    const costume2 = sprite1.sprite.costumes[1];
    const entryId = costume2.libraryId;
    const backdropId = stage.sprite.costumes[0].libraryId;
    t.equal(lib.usesOf(entryId), 1);

    const before = lib.entries.size;
    await vm.duplicateCostume(1);
    await settle();
    const copy = sprite1.sprite.costumes[2];
    t.equal(lib.entries.size, before + 1, 'duplicateCostume 得到新条目');
    t.not(copy.libraryId, entryId);
    t.equal(lib.get(copy.libraryId).assetId, costume2.assetId);
    t.equal(lib.usesOf(entryId), 1);

    await vm.shareCostumeToTarget(1, stage.id, sprite1.id);
    await settle();
    t.equal(lib.usesOf(entryId), 2, 'shareCostumeToTarget +1');

    await vm.duplicateSprite(sprite1.id);
    await settle();
    t.equal(lib.usesOf(entryId), 3, 'duplicateSprite +1');

    const sceneId = await vm.addScene('关卡二', stageJsonOf(vm));
    await settle();
    t.equal(lib.usesOf(backdropId), 2, '新场景的舞台共用背景条目');
    t.ok(lib.usages(backdropId).some(usage => usage.sceneName === '关卡二' && usage.sceneId === sceneId),
        'usages 带休眠场景的 sceneName');
    // 新场景的舞台是照着当前舞台造的，也带着刚共用过去的 costume2
    t.equal(lib.usesOf(entryId), 4, '新场景的舞台共用 costume2');

    await vm.copySpriteToScene(sprite1.id, sceneId);
    await settle();
    t.equal(lib.usesOf(entryId), 5, 'copySpriteToScene +1');
    t.ok(lib.usages(entryId).some(usage => usage.sceneName === '关卡二' && usage.targetName === 'Sprite1'));

    // 复制场景 = 舞台 + 角色各一份引用
    const dupSceneId = await vm.duplicateScene(sceneId);
    await settle();
    t.equal(lib.usesOf(entryId), 7, 'duplicateScene：舞台与角色的引用各 +1');
    t.equal(lib.usesOf(backdropId), 3);

    vm.deleteScene(dupSceneId);
    await settle();
    t.equal(lib.usesOf(entryId), 5, 'deleteScene 后引用减少');
    t.equal(lib.usesOf(backdropId), 2);
    t.ok(lib.entries.has(entryId), '条目仍在');
    t.equal(lib.list().length, before + 1);
    t.ok(everyBound(vm));
});

test('删除与恢复：deleteCostume → remove → restore 按原 id 复活；detachUses 连最后一张造型也移除', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    const lib = vm.runtime.library;
    const stage = vm.runtime.getTargetForStage();
    const sprite1 = spriteNamed(vm, 'Sprite1');
    vm.setEditingTarget(sprite1.id);
    const costume2 = sprite1.sprite.costumes[1];
    const entryId = costume2.libraryId;

    const restore = vm.deleteCostume(1);
    await microtask();
    t.equal(lib.usesOf(entryId), 0, '删掉后条目未引用');
    t.ok(lib.unused().some(entry => entry.id === entryId));
    const removed = lib.remove(entryId);
    await microtask();
    t.equal(removed.removed, true);
    t.notOk(lib.entries.has(entryId), '清理未使用');
    t.notOk(JSON.parse(vm.toJSON()).gandi.library.entries.some(entry => entry.id === entryId));
    restore();
    await microtask();
    t.ok(lib.entries.has(entryId), '撤销删除后条目按原 id 复活');
    t.equal(costume2.libraryId, entryId);
    t.equal(lib.usesOf(entryId), 1);
    t.equal(sprite1.sprite.costumes[1], costume2, '造型回到原位');

    // 舞台只有一张背景：detachUses 时照样移除（零背景的舞台是合法状态），restore 能全部放回
    const backdropId = stage.sprite.costumes[0].libraryId;
    const backdrop = stage.sprite.costumes[0];
    await vm.shareCostumeToTarget(0, sprite1.id, stage.id);
    await settle();
    t.equal(lib.usesOf(backdropId), 2);
    const sprite1Count = sprite1.sprite.costumes.length;
    t.throws(() => lib.remove(backdropId), /还有 2 处在用/);
    const result = lib.remove(backdropId, {detachUses: true});
    await microtask();
    t.equal(result.removed, true, '没有角色被跳过，条目删掉');
    t.equal(result.kept.length, 0);
    t.equal(result.detached.length, 2);
    t.notOk(lib.entries.has(backdropId));
    t.equal(sprite1.sprite.costumes.length, sprite1Count - 1, 'Sprite1 那份被移除');
    t.equal(stage.sprite.costumes.length, 0, '舞台最后一张背景也移除了');
    t.equal(stage.currentCostume, 0);
    result.restore();
    await microtask();
    t.ok(lib.entries.has(backdropId), 'restore 后条目按原 id 复活');
    t.equal(lib.usesOf(backdropId), 2, 'restore 全部回来');
    t.equal(sprite1.sprite.costumes.length, sprite1Count);
    t.equal(stage.sprite.costumes[0], backdrop, '舞台的背景回到原位');
    t.ok(everyBound(vm));
});

test('.sprite3 往返：只带引用到的条目，名字文件夹跟着走，孤儿文件不带', async t => {
    const vmA = makeTestVM();
    await loadDefault(vmA);
    const libA = vmA.runtime.library;
    const sprite1 = spriteNamed(vmA, 'Sprite1');
    const orphan = svgAsset(vmA, 'orphan');
    await libA.add({name: '备用', asset: orphan});
    // costume1 只有一处在用：画板保存不分叉，条目跟着换成独一无二的内容
    vmA.updateSvg(0, svgOf('unique'), 1, 2, sprite1.id);
    await microtask();
    const c1 = sprite1.sprite.costumes[0];
    const e1 = c1.libraryId;
    t.equal(libA.get(e1).assetId, c1.assetId);
    libA.rename(e1, '平台');
    libA.move(e1, '关卡');
    await microtask();
    const referenced = new Set(sprite1.sprite.costumes.concat(sprite1.sprite.sounds).map(item => item.libraryId));

    const buffer = await vmA.exportSprite(sprite1.id, 'nodebuffer');
    const zip = await JSZip.loadAsync(buffer);
    const spriteJson = JSON.parse(await zip.file('sprite.json').async('string'));
    t.same(spriteJson.gandi.library.entries.map(entry => entry.id).sort(), Array.from(referenced).sort(),
        'sprite JSON 只带该角色引用到的条目');
    t.notOk('folders' in spriteJson.gandi.library);
    t.notOk('version' in spriteJson.gandi.library);
    t.ok(spriteJson.costumes.every(costume => typeof costume.libraryId === 'string'));
    t.notOk(zip.file(`${orphan.assetId}.svg`), 'sprite zip 不带孤儿文件');
    t.ok(zip.file(`${c1.assetId}.svg`));

    // 同作品往返：id 沿用，引用 +1，不新建条目
    const sizeA = libA.entries.size;
    let updatesA = 0;
    vmA.on('LIBRARY_UPDATE', () => updatesA++);
    await vmA.addSprite(buffer);
    await settle();
    const back = spriteNamed(vmA, 'Sprite2');
    t.ok(back, '导入成 Sprite2');
    t.equal(back.sprite.costumes[0].libraryId, e1, '同作品往返 libraryId 沿用');
    t.equal(libA.usesOf(e1), 2);
    t.equal(libA.entries.size, sizeA, '没有新建条目');
    t.equal(updatesA, 1, '导入只发一次 LIBRARY_UPDATE');
    t.ok(everyBound(vmA));

    // 跨作品：独一无二的内容沿用带来的 id / 名字 / 文件夹，同 md5 的对接到本作品已有条目
    const vmB = makeTestVM();
    await loadDefault(vmB);
    const libB = vmB.runtime.library;
    const sizeB = libB.entries.size;
    const bCostume2Entry = spriteNamed(vmB, 'Sprite1').sprite.costumes[1].libraryId;
    await vmB.addSprite(buffer);
    await settle();
    const imported = spriteNamed(vmB, 'Sprite2');
    t.equal(imported.sprite.costumes[0].libraryId, e1, '跨作品：新内容沿用带来的 id');
    t.equal(libB.get(e1).name, '平台', '条目名跟着角色走');
    t.equal(libB.get(e1).folder, '关卡', '文件夹跟着角色走');
    t.equal(imported.sprite.costumes[1].libraryId, bCostume2Entry, '同 md5 对接到本作品已有条目');
    t.equal(libB.usesOf(bCostume2Entry), 2);
    t.equal(libB.entries.size, sizeB + 1, '只新建了那一条');
    t.ok(everyBound(vmB));
    t.same(JSON.parse(vmB.toJSON()).gandi.library.entries.find(entry => entry.id === e1).folder, '关卡');
});

test('replace 换文件：条目 md5 === 每个用法 md5；webp 拒绝；isPackaged / 播放器 / dispose', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    const lib = vm.runtime.library;
    const storage = vm.runtime.storage;
    const sprite1 = spriteNamed(vm, 'Sprite1');
    await vm.duplicateSprite(sprite1.id);
    await settle();
    const entryId = sprite1.sprite.costumes[0].libraryId;
    t.equal(lib.usesOf(entryId), 2);
    const withLibrary = await packProject(vm);

    const png = storage.createAsset(storage.AssetType.ImageBitmap, 'png', new Uint8Array(PNG_1X1), null, true);
    const updates = [];
    vm.on('LIBRARY_UPDATE', data => updates.push(data));
    await lib.replace(entryId, png);
    await microtask();
    t.equal(updates.length, 1, 'replace 一次事件');
    t.equal(lib.usesOf(entryId), 2, '引用数不变');
    t.equal(lib.get(entryId).assetId, png.assetId);
    t.equal(lib.get(entryId).dataFormat, 'png');
    lib.usages(entryId).forEach(usage => {
        const target = vm.runtime.scenes.getTargetInAnyScene(usage.targetId);
        const costume = target.sprite.costumes.find(candidate => candidate.id === usage.itemId);
        t.equal(costume.assetId, png.assetId, `用法 md5 = 条目 md5：${usage.targetName}`);
        t.equal(costume.md5, `${png.assetId}.png`);
        t.equal(costume.dataFormat, 'png');
        t.equal(costume.asset, png);
        // 没有渲染器不重编码位图：位深和尺寸留给浏览器里测，这里只保证旋转中心还是有限数
        t.type(costume.bitmapResolution, 'number');
        t.ok(Number.isFinite(costume.rotationCenterX) && Number.isFinite(costume.rotationCenterY));
    });
    const saved = JSON.parse(vm.toJSON());
    t.equal(saved.gandi.library.entries.find(entry => entry.id === entryId).md5ext, `${png.assetId}.png`);
    const webp = storage.createAsset(storage.AssetType.ImageBitmap, 'webp', new Uint8Array([1, 2, 3]), null, true);
    await t.rejects(lib.replace(entryId, webp), /不支持的格式/);
    t.equal(lib.get(entryId).assetId, png.assetId, '被拒的替换不改条目');

    // isPackaged：库为空，libraryId 原样透传
    const packaged = withPackaged(vm, () => ({
        list: lib.list(),
        serialized: lib.serialize(),
        json: JSON.parse(vm.toJSON())
    }));
    t.same(packaged.list, []);
    t.equal(packaged.serialized, null);
    t.equal(packaged.json.targets[1].costumes[0].libraryId, entryId, '禁用时 libraryId 照样写出');
    t.notOk((packaged.json.gandi || {}).library);
    // 禁用时 invalidate 直接返回，什么都不排队；恢复后等一个 tick 也不该有事件
    const disabledUpdates = [];
    vm.on('LIBRARY_UPDATE', data => disabledUpdates.push(data));
    withPackaged(vm, () => lib.invalidate());
    await microtask();
    t.equal(disabledUpdates.length, 0, '禁用时不发事件');

    // 播放器模式装载：loadTable 只透传，不建索引
    const player = makeTestVM();
    player.runtime.setIsPlayerOnly(true);
    let playerUpdates = 0;
    player.on('LIBRARY_UPDATE', () => playerUpdates++);
    await player.loadProject(withLibrary);
    const original = JSON.parse(await (await JSZip.loadAsync(withLibrary)).file('project.json').async('string'));
    t.same(player.runtime.library.list(), []);
    t.equal(player.runtime.library.entries.size, 0);
    t.equal(playerUpdates, 0);
    t.same(originals(player).map(target => target.sprite.costumes.map(costume => costume.libraryId)),
        original.targets.map(target => target.costumes.map(costume => costume.libraryId)), 'libraryId 原样透传');
    const playerJson = JSON.parse(player.toJSON());
    t.same(playerJson.targets.map(target => target.costumes.map(costume => costume.libraryId)),
        original.targets.map(target => target.costumes.map(costume => costume.libraryId)));
    t.notOk((playerJson.gandi || {}).library);

    vm.runtime.dispose();
    t.same(lib.list(), []);
    t.equal(lib.entries.size, 0);
});

test('LIBRARY_UPDATE 时机：装载期间不发、一次操作一次、连续装载只留第二个作品', async t => {
    const source = makeTestVM();
    await loadDefault(source);
    const orphan = svgAsset(source, 'first-project-only');
    const orphanId = await source.runtime.library.add({name: '只在第一个作品里', asset: orphan});
    const bufferA = await packProject(source);
    const bufferB = readFileToBuffer(DEFAULT_SB3);

    const vm = makeTestVM();
    const lib = vm.runtime.library;
    const updates = [];
    vm.on('LIBRARY_UPDATE', data => updates.push(Object.assign({loading: lib.loading}, data)));

    // 第一次不 await：等它 clear + beginLoad 之后（资源还在装）就开始第二次
    const first = vm.loadProject(bufferA).catch(() => null);
    await until(() => lib.loading);
    await vm.loadProject(bufferB);
    await first;
    await settle();
    t.equal(lib.loading, false);
    t.notOk(lib.entries.has(orphanId), '第一个作品的条目没有留下');
    t.equal(lib.list().length, 5, '只有第二个作品的条目');
    t.ok(everyBound(vm));
    t.equal(updates.filter(update => update.loading).length, 0, '装载期间收不到');
    t.ok(updates.length >= 1);

    // 一次操作只收到一次，且在 await Promise.resolve() 之后
    updates.length = 0;
    const entryId = lib.list()[0].id;
    lib.rename(entryId, '改个名');
    t.equal(updates.length, 0, '同步阶段还没发');
    await microtask();
    t.equal(updates.length, 1, '一个 tick 后收到一次');
    lib.move(entryId, '文件夹');
    lib.createFolder('另一个');
    await microtask();
    t.equal(updates.length, 2, '同一 tick 里的两个操作合并成一次');

    // 装载期间收不到，装完恰好一次
    updates.length = 0;
    await vm.loadProject(bufferB);
    t.equal(updates.length, 1);
    t.equal(updates[0].loading, false);
});

test('vm.assets / serializeAssets 含孤儿 asset；.sprite3 分支不含', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    const lib = vm.runtime.library;
    const sprite1 = spriteNamed(vm, 'Sprite1');
    const image = svgAsset(vm, 'orphan-image');
    const storage = vm.runtime.storage;
    const sound = storage.createAsset(storage.AssetType.Sound, 'wav', encoder.encode('RIFF-orphan'), null, true);
    await lib.add({name: '图', asset: image});
    await lib.add({name: '声', asset: sound});
    t.ok(vm.assets.includes(image));
    t.ok(vm.assets.includes(sound));
    t.equal(vm.assets.length, 7, '5 个用法 + 2 个孤儿');
    const descs = vm.serializeAssets();
    t.ok(descs.some(desc => desc.fileName === `${image.assetId}.svg`));
    t.ok(descs.some(desc => desc.fileName === `${sound.assetId}.wav`));
    const spriteDescs = vm.serializeAssets(sprite1.id);
    t.notOk(spriteDescs.some(desc => desc.fileName === `${image.assetId}.svg` || desc.fileName === `${sound.assetId}.wav`));
    const legacyInterface = vm.serializeProject({isSerializeSounds: true, isSerializeCostumes: true, isSerializeJson: true});
    t.ok(legacyInterface.soundDescs.some(desc => desc.fileName === `${sound.assetId}.wav`), '孤儿声音进 soundDescs');
    t.ok(legacyInterface.costumeDescs.some(desc => desc.fileName === `${image.assetId}.svg`), '孤儿图进 costumeDescs');
    t.notOk(legacyInterface.soundDescs.some(desc => desc.fileName === `${image.assetId}.svg`));
    t.type(legacyInterface.projectJson, 'string');
});
