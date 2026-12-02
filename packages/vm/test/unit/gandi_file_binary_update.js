const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const path = require('path');

const setup = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    [
        {contentType: 'text/x-python', name: 'Python', runtimeFormat: 'py', immutable: false},
        {contentType: 'application/json', name: 'Json', runtimeFormat: 'json', immutable: false},
        {contentType: 'text/javascript', name: 'JavaScript', runtimeFormat: 'js', immutable: false},
        {contentType: 'text/javascript', name: 'Extension', runtimeFormat: 'js', immutable: false},
        {contentType: 'text/plain', name: 'GLSL', runtimeFormat: 'glsl', immutable: false},
        {contentType: 'application/octet-stream', name: 'File', runtimeFormat: 'txt', immutable: false}
    ].forEach(type => {
        if (!vm.runtime.storage.AssetType[type.name]) vm.runtime.storage.AssetType[type.name] = type;
    });
    return vm;
};

test('binary media update keeps file id and does not touch a shared old asset', async t => {
    const vm = await setup();
    const old = new Uint8Array([0, 255, 1, 128]);
    const a = vm.createGandiAssetFile('image', vm.runtime.storage.AssetType.File, old, {}, 'png');
    const b = vm.createGandiAssetFile('copy', vm.runtime.storage.AssetType.File, old, {}, 'png');
    const original = a.asset;
    const events = [];
    vm.runtime.on('GANDI_ASSET_UPDATE', e => events.push(e));
    const updated = vm.updateGandiAssetBytesById(a.id, new Uint8Array([71, 73, 70, 56, 57, 97]));
    t.equal(updated.id, a.id);
    t.equal(updated.dataFormat, 'png');
    t.equal(updated.md5, `${updated.assetId}.png`);
    t.deepEqual(Array.from(updated.asset.data), [71, 73, 70, 56, 57, 97]);
    t.deepEqual(Array.from(b.asset.data), Array.from(old));
    t.equal(b.asset.assetId, original.assetId, 'other file still points to original content');
    t.not(b.asset.assetId, updated.assetId, 'updated file uses different asset');
    t.ok(events.some(e => e && e.type === 'update' && e.data.id === a.id));
    t.throws(() => vm.updateGandiAssetBytesById(a.id, 'not bytes'), TypeError);
    t.throws(() => vm.updateGandiAssetBytesById('missing-id', old), /Could not find asset/);
    t.end();
});
