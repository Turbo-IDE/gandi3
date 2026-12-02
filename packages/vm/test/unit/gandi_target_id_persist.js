const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');

// 协作要求角色 id 存盘后不变；.sprite3 不带 id（同一个角色文件导入两次不能撞 id）。
test('target ids survive save and load; sprite3 has none', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    const ids = vm.runtime.targets.filter(x => x.isOriginal).map(x => x.id);
    const json = vm.toJSON();
    const vm2 = makeTestVM();
    await vm2.loadProject(json);
    t.same(vm2.runtime.targets.filter(x => x.isOriginal).map(x => x.id), ids);
    const sprite = vm.runtime.targets.find(x => !x.isStage);
    const one = JSON.parse(vm.toJSON(sprite.id));
    t.notOk('id' in one);
    await vm2.addSprite(JSON.stringify(one));
    await vm2.addSprite(JSON.stringify(one));
    const all = vm2.runtime.targets.filter(x => x.isOriginal).map(x => x.id);
    t.equal(new Set(all).size, all.length);
    t.end();
});

// 照现有舞台的 JSON 建新场景：JSON 带着那个舞台的 id，新场景的舞台必须另造一个。
test('addScene from an existing stage JSON gets a fresh stage id', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    const stageJson = JSON.parse(vm.toJSON()).targets.find(x => x.isStage);
    const id = await vm.addScene('L2', Object.assign({}, stageJson, {variables: {}, broadcasts: {}}));
    const all = vm.runtime.scenes.allOriginalTargets().map(x => x.id);
    t.equal(new Set(all).size, all.length);
    const stages = vm.runtime.scenes.allOriginalTargets().filter(x => x.isStage);
    t.equal(stages.length, 2);
    t.ok(vm.runtime.scenes.get(id));
    t.end();
});