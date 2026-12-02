const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const path = require('path');

/**
 * 删除文件的撤销：`restoreGandiAsset` 把文件按原来的 id、名字、位置、内容放回来。
 * 范本是 gandi_file_places.js。
 */
const setup = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    const sprite = vm.runtime.targets.find(t => !t.isStage);
    const AT = vm.runtime.storage.AssetType;
    [
        {contentType: 'text/x-python', name: 'Python', runtimeFormat: 'py', immutable: false},
        {contentType: 'application/json', name: 'Json', runtimeFormat: 'json', immutable: false},
        {contentType: 'text/javascript', name: 'JavaScript', runtimeFormat: 'js', immutable: false},
        {contentType: 'text/javascript', name: 'Extension', runtimeFormat: 'js', immutable: false},
        {contentType: 'text/plain', name: 'GLSL', runtimeFormat: 'glsl', immutable: false},
        {contentType: 'application/octet-stream', name: 'File', runtimeFormat: 'txt', immutable: false}
    ].forEach(type => {
        if (!AT[type.name]) AT[type.name] = type;
    });
    return {vm, sprite, AT};
};

/** 删之前记下的样子：和编辑器里记的一样。 */
const snapshotOf = (vm, id) => {
    const file = vm.getGandiAssetById(id);
    return {
        id: file.id,
        name: file.name,
        dataFormat: file.dataFormat,
        owner: file.owner || '',
        folder: file.folder || '',
        bytes: new Uint8Array(file.asset.data)
    };
};

test('删掉再放回来：id、名字、位置、内容都不变', async t => {
    const {vm, sprite, AT} = await setup();
    vm.createGandiAssetFile('data', AT.Json, '{"x":1}', {owner: sprite.id, folder: '武器/近战'});
    const before = vm.getGandiAssetsFileList().find(f => f.name === 'data');
    const snap = snapshotOf(vm, before.id);
    const md5 = vm.getGandiAssetById(before.id).md5;
    vm.deleteGandiAssetById(before.id);
    t.notOk(vm.getGandiAssetById(before.id), '删掉了');
    const events = [];
    vm.runtime.on('GANDI_ASSET_UPDATE', e => events.push(e));
    vm.restoreGandiAsset(snap);
    const back = vm.getGandiAssetById(before.id);
    t.ok(back, '同一个 id 回来了');
    t.equal(back.name, 'data');
    t.equal(back.dataFormat, 'json');
    t.equal(back.owner, sprite.id);
    t.equal(back.folder, '武器/近战');
    t.equal(back.md5, md5, '内容没变');
    t.equal(back.asset.assetType.name, 'Json');
    t.equal(vm.getGandiAssetsFileList().filter(f => f.id === before.id).length, 1, '只有一份');
    t.ok(events.some(e => e && e.type === 'add'), '发了 add 事件');
    t.end();
});

test('根目录的文件、二进制内容也能放回来', async t => {
    const {vm, AT} = await setup();
    const bytes = new Uint8Array([0, 255, 1, 2, 3, 128]);
    vm.createGandiAssetFile('blob', AT.File, bytes, {}, 'bin');
    const file = vm.getGandiAssetFile('blob.bin');
    const snap = snapshotOf(vm, file.id);
    vm.deleteGandiAssetById(file.id);
    vm.restoreGandiAsset(snap);
    const back = vm.getGandiAssetById(file.id);
    t.equal(back.owner, undefined, '根目录不写 owner');
    t.deepEqual(Array.from(back.asset.data), Array.from(bytes), '字节原样');
    t.equal(back.asset.assetType.name, 'File');
    t.end();
});

test('extension.js 放回来仍是扩展类型', async t => {
    const {vm, AT} = await setup();
    vm.createGandiAssetFile('extension', AT.Extension, 'class A {}');
    const file = vm.getGandiAssetFile('extension.js');
    const snap = snapshotOf(vm, file.id);
    vm.deleteGandiAssetById(file.id);
    vm.restoreGandiAsset(snap);
    t.equal(vm.getGandiAssetById(file.id).asset.assetType.name, 'Extension');
    t.end();
});

test('id 还在、或者位置上有了同名文件：抛错，不留半成品', async t => {
    const {vm, sprite, AT} = await setup();
    vm.createGandiAssetFile('a', AT.Json, '{}', {owner: sprite.id, folder: ''});
    const a = vm.getGandiAssetsFileList().find(f => f.name === 'a');
    const snap = snapshotOf(vm, a.id);
    t.throws(() => vm.restoreGandiAsset(snap), 'id 已经在了');
    vm.deleteGandiAssetById(a.id);
    vm.createGandiAssetFile('a', AT.Json, '{"other":true}', {owner: sprite.id, folder: ''});
    const count = vm.runtime.gandi.assets.length;
    t.throws(() => vm.restoreGandiAsset(snap), '位置上被别人占了同名');
    t.equal(vm.runtime.gandi.assets.length, count, '没有多出东西');
    t.throws(() => vm.restoreGandiAsset({id: 'x', name: 'n'}), '缺后缀');
    t.end();
});

test('角色没了：放回来落在根目录', async t => {
    const {vm, sprite, AT} = await setup();
    vm.createGandiAssetFile('keep', AT.Json, '{}', {owner: sprite.id, folder: 'f'});
    const file = vm.getGandiAssetFile(`${sprite.getName()}/f/keep.json`);
    const snap = snapshotOf(vm, file.id);
    vm.deleteGandiAssetById(file.id);
    vm.deleteSprite(sprite.id);
    vm.restoreGandiAsset(snap);
    t.deepEqual(vm.runtime.gandi.placeOf(vm.getGandiAssetById(file.id)), {owner: '', folder: ''});
    t.end();
});
