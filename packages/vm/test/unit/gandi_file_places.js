const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const path = require('path');

/**
 * 代码文件的位置：根目录 / 角色 / 角色下的文件夹。
 * 范本是 gandi_asset_library.js：无渲染器的 VM，loadProject 一个 sb3。
 */
const setup = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    const sprite = vm.runtime.targets.find(t => !t.isStage);
    const AT = vm.runtime.storage.AssetType;
    // 测试用的 scratch-storage 没有这几个文本类型，编辑器里是 installGandiAssetTypes 补的。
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

test('根目录的文件：不带 / 的名字只认根目录', async t => {
    const {vm, sprite, AT} = await setup();
    vm.createGandiAssetFile('config', AT.Json, '{}');
    vm.createGandiAssetFile('ai', AT.Python, '# ai', {owner: sprite.id, folder: ''});
    t.ok(vm.getGandiAssetFile('config.json'), '根目录的能按文件名读到');
    t.notOk(vm.getGandiAssetFile('ai.py'), '角色下的文件按裸文件名读不到');
    t.ok(vm.getGandiAssetFile(`${sprite.getName()}/ai.py`), '按路径读得到');
    t.end();
});

test('路径：角色/文件夹/文件名；舞台写「舞台」', async t => {
    const {vm, sprite, AT} = await setup();
    const stage = vm.runtime.targets.find(x => x.isStage);
    vm.createGandiAssetFile('data', AT.Json, '{}', {owner: sprite.id, folder: '武器/近战'});
    vm.createGandiAssetFile('sky', AT.GLSL, 'void main(){}', {owner: stage.id, folder: ''});
    t.ok(vm.getGandiAssetFile(`${sprite.getName()}/武器/近战/data.json`));
    t.ok(vm.getGandiAssetFile('舞台/sky.glsl'));
    t.notOk(vm.getGandiAssetFile(`${sprite.getName()}/data.json`), '少一层文件夹就不是它');
    const list = vm.getGandiAssetsFileList();
    const data = list.find(f => f.name === 'data');
    t.equal(data.path, `${sprite.getName()}/武器/近战/data.json`);
    t.equal(data.owner, sprite.id);
    t.equal(data.folder, '武器/近战');
    t.end();
});

test('重名只在同一个位置里算', async t => {
    const {vm, sprite, AT} = await setup();
    vm.createGandiAssetFile('data', AT.Json, '{}');
    t.doesNotThrow(() => vm.createGandiAssetFile('data', AT.Json, '{}', {owner: sprite.id, folder: ''}), '另一个位置可以同名');
    t.doesNotThrow(() => vm.createGandiAssetFile('data', AT.Json, '{}', {owner: sprite.id, folder: 'a'}));
    t.throws(() => vm.createGandiAssetFile('data', AT.Json, '{}'), '同一个位置不行');
    t.throws(() => vm.createGandiAssetFile('data', AT.Json, '{}', {owner: sprite.id, folder: 'a'}));
    const root = vm.getGandiAssetFile('data.json');
    const other = vm.getGandiAssetsFileList().find(f => f.folder === 'a');
    t.throws(() => vm.moveGandiAssetById(other.id, {}), '挪回根目录会撞上同名文件');
    t.equal(root.name, 'data', '失败后原文件没动');
    t.end();
});

test('改名按位置判重；挪动不换 id 和内容', async t => {
    const {vm, sprite, AT} = await setup();
    vm.createGandiAssetFile('a', AT.Json, '{"x":1}', {owner: sprite.id, folder: 'f'});
    vm.createGandiAssetFile('b', AT.Json, '{}', {owner: sprite.id, folder: 'f'});
    vm.createGandiAssetFile('b', AT.Json, '{}');
    const a = vm.getGandiAssetsFileList().find(f => f.name === 'a');
    t.throws(() => vm.renameGandiAssetById(a.id, 'b'), '同位置有 b');
    const md5 = vm.getGandiAssetById(a.id).md5;
    vm.moveGandiAssetById(a.id, {});
    const moved = vm.getGandiAssetById(a.id);
    t.equal(moved.id, a.id);
    t.equal(moved.md5, md5, '内容不变');
    t.ok(vm.getGandiAssetFile('a.json'), '挪到了根目录');
    t.doesNotThrow(() => vm.renameGandiAssetById(a.id, 'c'));
    t.end();
});

test('扩展文件只能在根目录', async t => {
    const {vm, sprite, AT} = await setup();
    vm.createGandiAssetFile('extension', AT.Extension, 'class A {}');
    const file = vm.getGandiAssetFile('extension.js');
    t.throws(() => vm.moveGandiAssetById(file.id, {owner: sprite.id, folder: ''}));
    t.end();
});

test('挪动不依赖资源对象上有没有类型（远端来的文件只有记录）', async t => {
    const {vm, sprite, AT} = await setup();
    vm.createGandiAssetFile('plain', AT.Json, '{}');
    const file = vm.getGandiAssetFile('plain.json');
    delete file.asset.assetType;
    t.doesNotThrow(() => vm.moveGandiAssetById(file.id, {owner: sprite.id, folder: 'x'}));
    t.equal(vm.runtime.gandi.placeOf(file).folder, 'x');
    t.end();
});

test('删角色：它名下的文件挪到根目录，重名加数字', async t => {
    const {vm, sprite, AT} = await setup();
    vm.createGandiAssetFile('data', AT.Json, '{}');
    vm.createGandiAssetFile('data', AT.Json, '{}', {owner: sprite.id, folder: 'f'});
    vm.createGandiAssetFile('only', AT.Json, '{}', {owner: sprite.id, folder: 'f'});
    vm.deleteSprite(sprite.id);
    t.ok(vm.getGandiAssetFile('only.json'), '文件还在，在根目录');
    t.ok(vm.getGandiAssetFile('data.json'));
    t.ok(vm.getGandiAssetFile('data_2.json'), '重名的加了数字');
    t.end();
});

test('存档：根目录的文件不写 owner / folder；读回来位置不变', async t => {
    const {vm, sprite, AT} = await setup();
    vm.createGandiAssetFile('root', AT.Json, '{}');
    vm.createGandiAssetFile('deep', AT.Json, '{}', {owner: sprite.id, folder: 'x/y'});
    const items = vm.runtime.gandi.serializeGandiAssets(new Set());
    const root = items.find(i => i.name === 'root');
    const deep = items.find(i => i.name === 'deep');
    t.notOk('owner' in root, '根目录的没有 owner');
    t.notOk('folder' in root);
    t.equal(deep.owner, sprite.id);
    t.equal(deep.folder, 'x/y');
    t.end();
});

test('owner 指向的角色不存在：当根目录文件', async t => {
    const {vm, AT} = await setup();
    vm.createGandiAssetFile('ghost', AT.Json, '{}');
    const file = vm.getGandiAssetFile('ghost.json');
    file.owner = 'no-such-target';
    file.folder = 'f';
    t.deepEqual(vm.runtime.gandi.placeOf(file), {owner: '', folder: ''});
    t.ok(vm.getGandiAssetFile('ghost.json'));
    t.end();
});

/*
 * 任意后缀的文件：.cpp .html .png .mp4 ……
 * 前五种按后缀分，其余统一是 File 类型；真正的后缀记在每个文件的 dataFormat 上。
 */
test('任意后缀：File 类型的 .cpp 按它自己的后缀存、读、判重', async t => {
    const {vm, AT} = await setup();
    const made = vm.createGandiAssetFile('main', AT.File, '#include <x>', {}, 'cpp');
    t.equal(made.dataFormat, 'cpp', '后缀是传进去的，不是类型自带的 txt');
    t.equal(made.md5, `${made.assetId}.cpp`, 'md5ext 带的是 cpp');
    t.ok(vm.getGandiAssetFile('main.cpp'), '按文件名读得到');
    t.notOk(vm.getGandiAssetFile('main.txt'), '不会被当成 txt');
    t.throws(() => vm.createGandiAssetFile('main', AT.File, '', {}, 'cpp'), '同名同后缀不行');
    t.doesNotThrow(() => vm.createGandiAssetFile('main', AT.File, '', {}, 'h'), '同名不同后缀可以');
    t.doesNotThrow(() => vm.createGandiAssetFile('main', AT.Json, '{}'), '和 json 同名也可以');
    t.end();
});

test('任意后缀：后缀转小写', async t => {
    const {vm, AT} = await setup();
    const made = vm.createGandiAssetFile('Readme', AT.File, '', {}, 'MD');
    t.equal(made.dataFormat, 'md');
    t.ok(vm.getGandiAssetFile('Readme.md'));
    t.end();
});

test('二进制：字节原样存，不经文本编码', async t => {
    const {vm, AT} = await setup();
    // 0xff 0xfe 不是合法 UTF-8；走文本编码会被替换成 U+FFFD，字节就变了
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x80]);
    const made = vm.createGandiAssetFile('pic', AT.File, bytes, {}, 'png');
    t.same(Array.from(made.asset.data), Array.from(bytes), '读回来一个字节不差');
    t.equal(made.asset.data.length, bytes.length);
    t.end();
});

test('存档：任意后缀的文件写进 gandi.assets，位置也在', async t => {
    const {vm, sprite, AT} = await setup();
    vm.createGandiAssetFile('main', AT.File, 'x', {owner: sprite.id, folder: 'src'}, 'cpp');
    const json = JSON.parse(vm.toJSON());
    const item = json.gandi.assets.find(a => a.name === 'main');
    t.equal(item.dataFormat, 'cpp');
    t.equal(item.md5ext.split('.').pop(), 'cpp');
    t.equal(item.owner, sprite.id);
    t.equal(item.folder, 'src');
    t.end();
});

test('改名：只有 .js 在扩展和普通脚本之间切类型，别的后缀不碰', async t => {
    const {vm, AT} = await setup();
    const cpp = vm.createGandiAssetFile('a', AT.File, 'x', {}, 'cpp');
    vm.renameGandiAssetById(cpp.id, 'extension');
    t.equal(cpp.asset.assetType.name, 'File', '叫 extension 的 .cpp 还是普通文件，不是扩展');
    const js = vm.createGandiAssetFile('b', AT.JavaScript, 'x');
    vm.renameGandiAssetById(js.id, 'extension');
    t.equal(js.asset.assetType.name, 'Extension', '.js 改名叫 extension 就是扩展');
    vm.renameGandiAssetById(js.id, 'plain');
    t.equal(js.asset.assetType.name, 'JavaScript', '改回去又是普通脚本');
    t.end();
});

test('移动：叫 extension 的 .cpp 不受「扩展只能在根目录」限制', async t => {
    const {vm, sprite, AT} = await setup();
    const f = vm.createGandiAssetFile('extension', AT.File, 'x', {}, 'cpp');
    t.doesNotThrow(() => vm.moveGandiAssetById(f.id, {owner: sprite.id, folder: ''}));
    const e = vm.createGandiAssetFile('extension', AT.Extension, 'x');
    t.throws(() => vm.moveGandiAssetById(e.id, {owner: sprite.id, folder: ''}), '真正的扩展还是只能在根目录');
    t.end();
});

test('加载：不认识的后缀走 File 类型；没有 File 类型时退回 Json（旧行为）', async t => {
    const {vm, AT} = await setup();
    const {loadGandiAsset} = require('../../src/import/gandi-load-asset');
    vm.runtime.gandi.supportedAssetTypes = Object.values(AT).filter(x => x && x.name);
    vm.runtime.storage.defaultAssetId = vm.runtime.storage.defaultAssetId || {};
    const bytes = new TextEncoder().encode('hi');
    const asset = vm.runtime.storage.createAsset(AT.File, 'cpp', bytes, null, true);
    vm.runtime.storage.load = () => Promise.resolve(asset);
    const loaded = await loadGandiAsset(`${asset.assetId}.cpp`, {name: 'main', id: 'x'}, vm.runtime);
    t.equal(loaded.assetType.name, 'File');
    t.equal(loaded.dataFormat, 'cpp');
    // 没有 File 类型（比如旧的 scratch-storage）：退回 Json，和以前一样
    const File = AT.File; delete AT.File;
    vm.runtime.gandi.supportedAssetTypes = Object.values(AT).filter(x => x && x.name);
    const old = await loadGandiAsset(`${asset.assetId}.cpp`, {name: 'main2', id: 'y'}, vm.runtime);
    t.equal(old.assetType.name, 'Json');
    AT.File = File;
    t.end();
});

test('加载：通用文件取不到字节时换成空白，后缀不丢', async t => {
    const {vm, AT} = await setup();
    const {loadGandiAsset} = require('../../src/import/gandi-load-asset');
    vm.runtime.gandi.supportedAssetTypes = Object.values(AT).filter(x => x && x.name);
    const empty = vm.runtime.storage.createAsset(AT.File, 'txt', new Uint8Array(0), 'gandi-empty-file', false);
    vm.runtime.storage.builtinHelper._store(AT.File, 'txt', new Uint8Array(0), 'gandi-empty-file');
    vm.runtime.storage.defaultAssetId = {File: 'gandi-empty-file', Json: 'gandi-empty-json'};
    vm.runtime.storage.load = () => Promise.resolve(null);
    const md5 = 'a'.repeat(32);
    const loaded = await loadGandiAsset(`${md5}.cpp`, {name: 'gone', id: 'z'}, vm.runtime);
    t.ok(loaded.broken, '标成损坏');
    t.equal(loaded.md5.split('.').pop(), 'cpp', '空白内容也叫 .cpp，不是 .txt 或 .json');
    t.end();
});