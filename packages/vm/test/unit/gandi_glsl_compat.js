const test = require('tap').test;
const JSZip = require('jszip');
const path = require('path');
const md5 = require('js-md5');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const {loadGandiAsset} = require('../../src/import/gandi-load-asset');

// 官方当前导入器只调用 storage.load，不传 ZIP；元数据没有内联正文可供兼容。
// https://github.com/Gandi-IDE/scratch-vm/blob/develop/src/import/gandi-load-asset.js
// https://github.com/Gandi-IDE/scratch-vm/blob/develop/src/serialization/sb3.js
// 也已对照 www.ccw.site/gandi 当前 vendor~main.bc79b825.js 的同一加载分支。
// 以下 storage-only 用例调用本地加载器的同一 GLSL 分支，不声称运行了官方 IDE。
const installTypes = vm => {
    const storage = vm.runtime.storage;
    const types = [
        {contentType: 'text/x-python', name: 'Python', runtimeFormat: 'py', immutable: false},
        {contentType: 'application/json', name: 'Json', runtimeFormat: 'json', immutable: false},
        {contentType: 'text/javascript', name: 'JavaScript', runtimeFormat: 'js', immutable: false},
        {contentType: 'text/javascript', name: 'Extension', runtimeFormat: 'js', immutable: false},
        {contentType: 'text/plain', name: 'GLSL', runtimeFormat: 'glsl', immutable: false}
    ];
    for (const type of types) {
        if (!storage.AssetType[type.name]) storage.AssetType[type.name] = type;
    }
    vm.runtime.gandi.supportedAssetTypes = types.map(type => storage.AssetType[type.name]);
    storage.builtinHelper._store(storage.AssetType.GLSL, 'glsl', new Uint8Array(0), 'glsl-test-default');
    storage.setDefaultAssetId(storage.AssetType.GLSL, 'glsl-test-default');
    return storage.AssetType.GLSL;
};

const setup = async t => {
    const vm = makeTestVM();
    installTypes(vm);
    t.teardown(() => vm.quit());
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    return vm;
};

const exportProject = async vm => {
    const buffer = await vm.saveProjectSb3('nodebuffer');
    const zip = await JSZip.loadAsync(buffer);
    const json = JSON.parse(await zip.file('project.json').async('string'));
    return {buffer, zip, json};
};

const sourceAsset = item => ({
    asset: null,
    id: item.id,
    assetId: item.assetId,
    name: item.name,
    md5: item.md5ext,
    dataFormat: item.dataFormat
});

const shader = '// 中文着色器 🌈\r\nprecision mediump float;\r\nvoid main() { gl_FragColor = vec4(1.0); }\r\n';

test('GLSL 导出：官方五字段元数据、内容指纹、文件名与 UTF-8 字节一致', async t => {
    const vm = await setup(t);
    const file = vm.createGandiAssetFile('shader', vm.runtime.storage.AssetType.GLSL, shader);
    const {zip, json} = await exportProject(vm);
    const item = json.gandi.assets.find(asset => asset.id === file.id);
    t.same(Object.keys(item).sort(), ['assetId', 'dataFormat', 'id', 'md5ext', 'name'], '根目录元数据与官方 serializer 相同');
    t.equal(item.name, 'shader', '不把扩展名拼进名字');
    t.equal(item.dataFormat, 'glsl', '官方 GLSL 后缀就是 glsl');
    t.equal(item.assetId, md5(new TextEncoder().encode(shader)), '指纹来自完整 UTF-8 字节');
    t.equal(item.md5ext, `${item.assetId}.glsl`);
    const bytes = await zip.file(item.md5ext).async('uint8array');
    t.same(Array.from(bytes), Array.from(new TextEncoder().encode(shader)), '中文、emoji 和 CRLF 没有改变');
    t.notOk(json.extensions.includes('GandiPython'), '纯 GLSL 不引入 Python 扩展');
});

test('GLSL 本地 sb3 往返：ZIP 读取不依赖远端资源', async t => {
    const vm = await setup(t);
    const files = [
        vm.createGandiAssetFile('shader', vm.runtime.storage.AssetType.GLSL, shader),
        vm.createGandiAssetFile('empty', vm.runtime.storage.AssetType.GLSL, '')
    ];
    const {buffer} = await exportProject(vm);
    const imported = makeTestVM();
    installTypes(imported);
    t.teardown(() => imported.quit());
    const storageLoads = [];
    const originalLoad = imported.runtime.storage.load.bind(imported.runtime.storage);
    imported.runtime.storage.load = (type, id, format) => {
        if (type.name === 'GLSL') storageLoads.push({id, format});
        return originalLoad(type, id, format);
    };
    await imported.loadProject(buffer);
    for (const file of files) {
        const back = imported.getGandiAssetById(file.id);
        t.ok(back, '文件 id 保留');
        t.equal(back.assetType.name, 'GLSL');
        t.equal(back.md5, file.md5);
        t.same(Array.from(back.asset.data), Array.from(file.asset.data), '原始字节保留，包括空文件');
        t.notOk(back.broken, '没有替换成默认文件');
    }
    t.same(storageLoads, [], 'GLSL 字节全来自 ZIP，无远端请求');
});

test('官方 storage-only 契约复现：ZIP 有 GLSL，未上传的指纹仍取不到字节', async t => {
    const vm = await setup(t);
    const file = vm.createGandiAssetFile('shader', vm.runtime.storage.AssetType.GLSL, shader);
    const {zip, json} = await exportProject(vm);
    const item = json.gandi.assets.find(asset => asset.id === file.id);
    t.ok(zip.file(item.md5ext), '导出的 shader 真实存在于 ZIP');
    const imported = makeTestVM();
    installTypes(imported);
    t.teardown(() => imported.quit());
    const requests = [];
    imported.runtime.storage.load = (type, id, format) => {
        requests.push({type: type.name, id, format});
        return Promise.resolve(null); // 不上传、不访问资源服务器，精确模拟未知的本地指纹。
    };
    // 官方 parseGandiAssets 不传 zip；故意走这个契约而不是本地 ZIP 修复路径。
    const back = await loadGandiAsset(item.md5ext, sourceAsset(item), imported.runtime);
    t.same(requests, [{type: 'GLSL', id: item.assetId, format: 'glsl'}], '只按指纹向 storage 索取');
    t.equal(back.broken.assetId, item.assetId, '原资源记录为加载失败');
    t.equal(back.assetId, 'glsl-test-default', '替换成默认 GLSL');
    t.equal(back.asset.decodeText(), '', 'ZIP 正文没有被消费');
});

test('官方 storage-only 契约对照：相同元数据在 storage 已有字节时可读取', async t => {
    const vm = await setup(t);
    const file = vm.createGandiAssetFile('shader', vm.runtime.storage.AssetType.GLSL, shader);
    const {json} = await exportProject(vm);
    const item = json.gandi.assets.find(asset => asset.id === file.id);
    const imported = makeTestVM();
    const type = installTypes(imported);
    t.teardown(() => imported.quit());
    // 缓存对照不做网络上传；证明不需要改 name/dataFormat/md5ext 才能恢复正文。
    imported.runtime.storage.builtinHelper._store(type, 'glsl', file.asset.data, item.assetId);
    const back = await loadGandiAsset(item.md5ext, sourceAsset(item), imported.runtime);
    t.equal(back.asset.decodeText(), shader, '已存在的指纹可以原样读取');
    t.notOk(back.broken, '元数据不是失败根因');
});
