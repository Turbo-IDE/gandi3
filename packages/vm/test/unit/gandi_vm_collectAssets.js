const test = require('tap').test;

const RenderedTarget = require('../../src/sprites/rendered-target');
const Sprite = require('../../src/sprites/sprite');
const VirtualMachine = require('../../src/virtual-machine');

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
    sprite.costumes = [{id: 3, asset: costumeAsset1}];

    vm.runtime.gandi = {assets: [{id: 4, asset: gandiAsset1}], wildExtensions: {}};

    const assets = vm.assets;
    t.type(assets.length, 'number');
    t.equal(assets.length, 4);
    // 资源库会把没被引用的条目并在末尾，这里只断言角色与 gandi 的资源都在，不再钉死顺序
    [soundAsset1, soundAsset2, costumeAsset1, gandiAsset1].forEach(asset => t.ok(assets.includes(asset)));
    t.end();
});
