const assert = require('assert').strict;
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');

(async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer('test/fixtures/default.sb3'));
    const sprite = vm.runtime.targets.find(t => !t.isStage);
    sprite.extensionStorage['gandi3.engine'] = {v: 1, objects: {
        'costume:only': {data: {material: {receive: 50}}, items: {emitter: [{asset: 'rain'}], hull: [{source: 'box'}]}}
    }};
    const json = JSON.parse(vm.toJSON());
    for (const id of ['gandiParticles', 'gandiPhysics', 'gandiLighting']) {
        assert.ok(json.extensions.includes(id), `rig-only dependency ${id}`);
    }
    sprite.extensionStorage['gandi3.engine'] = {v: 1, objects: {'': {items: {emitter: [], hull: [], light: []}}}};
    const empty = JSON.parse(vm.toJSON());
    assert.ok(!empty.extensions.includes('gandiParticles'), 'empty layers do not add a dependency');
    console.log('装配专用扩展与空层序列化依赖测试通过');
    process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
