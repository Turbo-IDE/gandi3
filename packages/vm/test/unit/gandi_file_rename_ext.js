const test = require('tap').test;
const JSZip = require('jszip');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const path = require('path');

/**
 * 改名同时改后缀：`renameGandiAssetById(id, name, {dataFormat})`。
 * id 和字节不变，名字、后缀、类型一起更新；范本是 gandi_file_restore.js。
 */
const installTypes = vm => {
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
    vm.runtime.gandi.supportedAssetTypes = Object.values(AT).filter(x => x && x.name);
    vm.runtime.storage.defaultAssetId = vm.runtime.storage.defaultAssetId || {};
    return AT;
};

const setup = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    const sprite = vm.runtime.targets.find(t => !t.isStage);
    return {vm, sprite, AT: installTypes(vm)};
};

test('改后缀：id、字节不变，名字、后缀、类型和 md5ext 一起更新，发 update', async t => {
    const {vm, AT} = await setup();
    const made = vm.createGandiAssetFile('123', AT.JavaScript, 'let a = 1;');
    const events = [];
    vm.runtime.on('GANDI_ASSET_UPDATE', e => events.push(e));
    const bytes = Array.from(made.asset.data);
    const assetId = made.assetId;
    const file = vm.renameGandiAssetById(made.id, '123', {dataFormat: 'TXT'});
    t.equal(file.id, made.id, 'id 不变');
    t.equal(file.dataFormat, 'txt', '后缀转小写');
    t.equal(file.name, '123');
    t.equal(file.assetType.name, 'File', '类型按新后缀重新推导');
    t.equal(file.asset.assetType.name, 'File');
    t.equal(file.asset.dataFormat, 'txt');
    t.same(Array.from(file.asset.data), bytes, '字节不变');
    t.equal(file.assetId, assetId, '内容指纹不变');
    t.equal(file.md5, `${assetId}.txt`);
    t.ok(events.some(e => e && e.type === 'update' && e.data.id === made.id), '发了 update');
    t.equal(vm.getGandiAssetsFileList().filter(f => f.id === made.id).length, 1, '还是一个文件');
    // 换回来，类型也回来
    vm.renameGandiAssetById(made.id, 'x', {dataFormat: 'js'});
    t.equal(vm.getGandiAssetById(made.id).assetType.name, 'JavaScript');
    t.equal(vm.getGandiAssetById(made.id).name, 'x');
    t.end();
});

test('各种后缀推导出各自的类型；二进制字节原样保留', async t => {
    const {vm, AT} = await setup();
    const raw = new Uint8Array([0, 255, 1, 128, 7]);
    const f = vm.createGandiAssetFile('f', AT.File, raw, {}, 'bin');
    const kind = ext => {
        vm.renameGandiAssetById(f.id, 'f', {dataFormat: ext});
        return vm.getGandiAssetById(f.id).assetType.name;
    };
    t.equal(kind('py'), 'Python');
    t.equal(kind('json'), 'Json');
    t.equal(kind('glsl'), 'GLSL');
    t.equal(kind('js'), 'JavaScript');
    t.equal(kind('cpp'), 'File');
    t.same(Array.from(vm.getGandiAssetById(f.id).asset.data), Array.from(raw), '字节还是原来的');
    t.end();
});

test('只改名字：和以前一样（js 随名字在扩展和脚本之间切）', async t => {
    const {vm, AT} = await setup();
    const js = vm.createGandiAssetFile('b', AT.JavaScript, 'x');
    vm.renameGandiAssetById(js.id, 'extension');
    t.equal(js.asset.assetType.name, 'Extension');
    vm.renameGandiAssetById(js.id, 'plain');
    t.equal(js.asset.assetType.name, 'JavaScript');
    t.equal(js.dataFormat, 'js', '后缀没动');
    t.end();
});

test('重名、非法后缀：抛错，原样不动', async t => {
    const {vm, sprite, AT} = await setup();
    vm.createGandiAssetFile('a', AT.Json, '{}');
    const b = vm.createGandiAssetFile('a', AT.Python, '#');
    t.throws(() => vm.renameGandiAssetById(b.id, 'a', {dataFormat: 'json'}), '同位置已有 a.json');
    t.equal(b.dataFormat, 'py');
    t.equal(b.asset.assetType.name, 'Python');
    // 别的位置有同名不算
    const c = vm.createGandiAssetFile('a', AT.Json, '{}', {owner: sprite.id, folder: ''});
    t.doesNotThrow(() => vm.renameGandiAssetById(c.id, 'a', {dataFormat: 'txt'}));
    t.throws(() => vm.renameGandiAssetById(b.id, 'z', {dataFormat: 'toolongext1'}), '后缀太长');
    t.throws(() => vm.renameGandiAssetById(b.id, 'z', {dataFormat: 'a.b'}), '后缀里不能有点');
    t.equal(b.name, 'a', '失败不改名字');
    t.end();
});

test('extension.js 规则', async t => {
    const {vm, sprite, AT} = await setup();
    // 普通文件改成 extension.js：只能在根目录
    const inSprite = vm.createGandiAssetFile('foo', AT.File, 'x', {owner: sprite.id, folder: ''}, 'txt');
    t.throws(() => vm.renameGandiAssetById(inSprite.id, 'extension', {dataFormat: 'js'}), '角色下不行');
    t.equal(inSprite.dataFormat, 'txt');
    // 根目录可以，变成扩展
    const root = vm.createGandiAssetFile('bar', AT.File, 'x', {}, 'txt');
    vm.renameGandiAssetById(root.id, 'extension', {dataFormat: 'js'});
    t.equal(root.asset.assetType.name, 'Extension');
    // 作品里已有扩展，再来一个不行
    const other = vm.createGandiAssetFile('baz', AT.File, 'x', {}, 'txt');
    t.throws(() => vm.renameGandiAssetById(other.id, 'extension', {dataFormat: 'js'}), '已有扩展');
    const plain = vm.createGandiAssetFile('qux', AT.JavaScript, 'x');
    t.throws(() => vm.renameGandiAssetById(plain.id, 'extension'), '只改名也受同一条限制');
    // 扩展文件改成别的后缀：允许，变回普通文件
    vm.renameGandiAssetById(root.id, 'extension', {dataFormat: 'txt'});
    t.equal(root.asset.assetType.name, 'File');
    t.equal(root.dataFormat, 'txt');
    // 现在没有扩展了，别的文件可以接着成为扩展
    t.doesNotThrow(() => vm.renameGandiAssetById(other.id, 'extension', {dataFormat: 'js'}));
    t.equal(other.asset.assetType.name, 'Extension');
    t.end();
});

test('存档往返：后缀和类型保持，字节在 zip 里按新 md5ext 存', async t => {
    const {vm, AT} = await setup();
    const made = vm.createGandiAssetFile('123', AT.JavaScript, 'let a = 1;');
    vm.renameGandiAssetById(made.id, '123', {dataFormat: 'glsl'});
    const files = vm.saveProjectSb3DontZip();
    const json = JSON.parse(new TextDecoder().decode(files['project.json']));
    const item = json.gandi.assets.find(a => a.id === made.id);
    t.equal(item.dataFormat, 'glsl');
    t.equal(item.md5ext, `${made.assetId}.glsl`);
    t.ok(files[`${made.assetId}.glsl`], 'zip 里按新后缀存字节');
    t.notOk(files[`${made.assetId}.js`], '不再有旧后缀那份');

    const zip = new JSZip();
    Object.keys(files).forEach(name => zip.file(name, files[name]));
    const buffer = await zip.generateAsync({type: 'nodebuffer'});
    const vm2 = makeTestVM();
    installTypes(vm2);
    await vm2.loadProject(buffer);
    const back = vm2.getGandiAssetById(made.id);
    t.ok(back, '重开后 id 还在');
    t.equal(back.name, '123');
    t.equal(back.dataFormat, 'glsl');
    t.equal(back.assetType.name, 'GLSL');
    t.equal(back.asset.decodeText(), 'let a = 1;', '字节读回来');
    t.end();
});
