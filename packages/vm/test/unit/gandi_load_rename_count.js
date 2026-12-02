const test = require('tap').test;
const path = require('path');
const JSZip = require('@turbowarp/jszip');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');

// 不同文件夹里的同名造型（Gandi 2 允许）装进来时会被 Sprite.costumes 的 setter 改名；
// runtime 要把被改名的个数记下来，编辑器据此提示用户。
const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');
const decoder = new TextDecoder();

const packWithDuplicates = async vm => {
    const files = vm.saveProjectSb3DontZip();
    const json = JSON.parse(decoder.decode(files['project.json']));
    const sprite = json.targets.find(x => !x.isStage);
    const first = sprite.costumes[0];
    // 两张同名、分属两个文件夹；再加一张不重名的
    sprite.costumes = [
        Object.assign({}, first, {name: '1', folder: 'A'}),
        Object.assign({}, first, {name: '1', folder: 'B'}),
        Object.assign({}, first, {name: '3', folder: 'B'})
    ];
    sprite.currentCostume = 0;
    const zip = new JSZip();
    zip.file('project.json', JSON.stringify(json));
    Object.keys(files).forEach(name => {
        if (name !== 'project.json') zip.file(name, files[name]);
    });
    return zip.generateAsync({type: 'nodebuffer'});
};

test('装载时重名造型被改名，runtime 记下个数，取走后清零', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    t.equal(vm.runtime.takeAutoRenamedAssets(), 0, '没有重名的作品是 0');

    const bytes = await packWithDuplicates(vm);
    await vm.loadProject(bytes);
    const sprite = vm.runtime.targets.find(x => !x.isStage);
    const names = sprite.sprite.costumes.map(c => c.name);
    t.equal(new Set(names).size, names.length, '名字仍然唯一');
    t.equal(vm.runtime.takeAutoRenamedAssets(), 1, '一张被改名');
    t.equal(vm.runtime.takeAutoRenamedAssets(), 0, '取走后清零');

    // 再装一个无重名的作品：不带上一次的数
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    t.equal(vm.runtime.takeAutoRenamedAssets(), 0);
    t.end();
});
