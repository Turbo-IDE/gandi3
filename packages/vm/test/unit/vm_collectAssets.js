const test = require('tap').test;

const RenderedTarget = require('../../src/sprites/rendered-target');
const Sprite = require('../../src/sprites/sprite');
const VirtualMachine = require('../../src/virtual-machine');
const makeTestVM = require('../fixtures/make-test-vm');

test('collectAssets', t => {
    const vm = new VirtualMachine();
    const sprite = new Sprite(null, vm.runtime);
    const target = new RenderedTarget(sprite, vm.runtime);
    vm.runtime.targets = [target];
    const [
        soundAsset1,
        soundAsset2,
        costumeAsset1
    ] = [{assetId: 1}, {assetId: 2}, {assetId: 3}];
    sprite.sounds = [{id: 1, asset: soundAsset1}, {id: 2, asset: soundAsset2}];
    sprite.costumes = [{id: 1, asset: costumeAsset1}];
    const assets = vm.assets;
    t.type(assets.length, 'number');
    t.equal(assets.length, 3);
    // 资源库会把没被引用的条目并在末尾，这里只断言角色的资源都在，不再钉死顺序
    [soundAsset1, soundAsset2, costumeAsset1].forEach(asset => t.ok(assets.includes(asset)));
    t.end();
});

test('collectAssetsWithGandiAssets', t => {
    const vm = new VirtualMachine();
    const sprite = new Sprite(null, vm.runtime);
    const target = new RenderedTarget(sprite, vm.runtime);
    vm.runtime.targets = [target];
    const [
        soundAsset1,
        soundAsset2,
        costumeAsset1,
        gandiAsset1
    ] = [{assetId: 1}, {assetId: 2}, {assetId: 3}, {assetId: 4}];
    sprite.sounds = [{id: 1, asset: soundAsset1}, {id: 2, asset: soundAsset2}];
    sprite.costumes = [{id: 1, asset: costumeAsset1}];
    vm.runtime.gandi.assets.push({id: 1, asset: gandiAsset1});

    const assets = vm.assets;
    t.type(assets.length, 'number');
    t.equal(assets.length, 4);
    [soundAsset1, soundAsset2, costumeAsset1, gandiAsset1].forEach(asset => t.ok(assets.includes(asset)));
    t.end();
});

test('collectAssetsWithUnusedLibraryEntries', t => {
    // 导入了还没用的素材：JSON 里有条目，vm.assets / serializeAssets 就得带上它的字节
    const vm = makeTestVM();
    const storage = vm.runtime.storage;
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
    const orphan = storage.createAsset(storage.AssetType.ImageVector, 'svg', svg, null, true);
    vm.runtime.library.add({name: '备用', asset: orphan}).then(() => {
        t.ok(vm.assets.includes(orphan));
        t.ok(vm.serializeAssets().some(desc =>
            desc.fileName === `${orphan.assetId}.svg` && desc.fileContent === orphan.data));
        t.end();
    });
});
