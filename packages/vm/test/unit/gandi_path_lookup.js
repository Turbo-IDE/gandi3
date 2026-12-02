const test = require('tap').test;
const path = require('path');
const JSZip = require('@turbowarp/jszip');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const Looks = require('../../src/blocks/scratch3_looks');
const Sound = require('../../src/blocks/scratch3_sound');
const {findIndexByPath, uniqueNameFor, displayNameOf} = require('../../src/util/folder-tree');

/**
 * 路径查找与撞名取名：
 * - 查找：完整 name → `文件夹//短名` 路径 → 唯一的短名 → 现有后续逻辑（别名、数字下标、特殊词）；
 * - 取名：撞名且在不同文件夹时用 `文件夹//短名`，同文件夹 / 根目录加序号。
 * 范本 gandi_compat_roundtrip.js：无渲染器的 VM，把 default.sb3 重新打包再 loadProject。
 */

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');

const block = (opcode, extra) => Object.assign({
    opcode, next: null, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: false
}, extra || {});

const pack = async json => {
    const base = makeTestVM();
    await base.loadProject(readFileToBuffer(DEFAULT_SB3));
    const files = base.saveProjectSb3DontZip();
    const zip = new JSZip();
    zip.file('project.json', JSON.stringify(json));
    Object.keys(files).forEach(name => {
        if (name !== 'project.json') zip.file(name, files[name]);
    });
    return zip.generateAsync({type: 'nodebuffer'});
};

const clone = (obj, extra) => Object.assign(JSON.parse(JSON.stringify(obj)), extra);

const setVar = (id, varName, varId, valueInput, extra) => block('data_setvariableto', Object.assign({
    fields: {VARIABLE: [varName, varId]},
    inputs: {VALUE: valueInput}
}, extra));

const asset = (src, name, folder) => {
    const out = clone(src, {name});
    if (folder) out.folder = folder;
    else delete out.folder;
    return out;
};

const spriteOf = (vm, name) => vm.runtime.scenes.allOriginalTargets().find(t => t.sprite.name === name);

/**
 * 作品：舞台 + Hero + 几个靠名字找的角色。
 * Hero 造型：0 yu(YF)  1 `YF//yu`(X)  2 `imp//solo`(imp)  3 `p//dup`(p)  4 `q//dup`(q)  5 `A//B//x`(A/B)  6 x2(A/B)
 * Hero 声音：pop(YF)、`S//boom`(S)。
 * 脚本：绿旗 → R1 = 造型切到 join("A//B//","x2") 后的造型号；R2 = 播放声音 join("YF//","pop")；R3 = join("YF//","boss") 的 x 坐标。
 */
const makeProject = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const json = JSON.parse(vm.toJSON());
    const stage = json.targets.find(t => t.isStage);
    const base = json.targets.find(t => !t.isStage);
    stage.variables = {vR1: ['R1', ''], vR2: ['R2', ''], vR3: ['R3', '']};
    const costume = base.costumes[0];
    const sound = base.sounds[0];
    const costumes = [
        ['yu', 'YF'], ['YF//yu', 'X'], ['imp//solo', 'imp'], ['p//dup', 'p'], ['q//dup', 'q'], ['A//B//x', 'A/B'], ['x2', 'A/B']
    ].map(([name, folder]) => asset(costume, name, folder));
    const hero = clone(base, {
        name: 'Hero',
        id: 'hero',
        layerOrder: 1,
        currentCostume: 3,
        costumes,
        sounds: [asset(sound, 'pop', 'YF'), asset(sound, 'S//boom', 'S')],
        blocks: {
            hat: block('event_whenflagclicked', {topLevel: true, next: 'sw1', x: 0, y: 0}),
            sw1: block('looks_switchcostumeto', {parent: 'hat', next: 'sd1', inputs: {COSTUME: [3, 'j1', [10, '']]}}),
            j1: block('operator_join', {parent: 'sw1', inputs: {STRING1: [1, [10, 'A//B//']], STRING2: [1, [10, 'x2']]}}),
            sd1: block('sound_play', {parent: 'sw1', next: 'n1', inputs: {SOUND_MENU: [3, 'j2', [10, '']]}}),
            j2: block('operator_join', {parent: 'sd1', inputs: {STRING1: [1, [10, 'YF//']], STRING2: [1, [10, 'pop']]}}),
            n1: setVar('n1', 'R1', 'vR1', [3, 'rd1', [10, '']], {parent: 'sd1', next: 'n3'}),
            rd1: block('looks_costumenumbername', {parent: 'n1', fields: {NUMBER_NAME: ['number', null]}}),
            n3: setVar('n3', 'R3', 'vR3', [3, 'of1', [10, '']], {parent: 'n1'}),
            of1: block('sensing_of', {parent: 'n3', inputs: {OBJECT: [3, 'j3', 'ofm1']}, fields: {PROPERTY: ['x position', null]}}),
            ofm1: block('sensing_of_object_menu', {parent: 'of1', shadow: true, fields: {OBJECT: ['_stage_', null]}}),
            j3: block('operator_join', {parent: 'of1', inputs: {STRING1: [1, [10, 'YF//']], STRING2: [1, [10, 'boss']]}}),
            ref: block('looks_switchcostumeto', {topLevel: true, x: 400, y: 0, inputs: {COSTUME: [1, 'refm']}}),
            refm: block('looks_costume', {parent: 'ref', shadow: true, fields: {COSTUME: ['x2', null]}}),
            gt: block('motion_goto', {topLevel: true, x: 400, y: 200, inputs: {TO: [1, 'gtm']}}),
            gtm: block('motion_goto_menu', {parent: 'gt', shadow: true, fields: {TO: ['km/h', null]}})
        }
    });
    delete hero.gandi;
    const plain = (name, id, folder, extra) => {
        const t = clone(base, Object.assign({name, id, layerOrder: 2, blocks: {}, x: 0}, extra || {}));
        delete t.gandi;
        if (folder) t.gandi = {folder};
        return t;
    };
    json.targets = [
        stage, hero,
        plain('YF//boss', 'boss', 'YF', {x: 77}),
        plain('km/h', 'kmh', ''),
        plain('e1//m', 'm1', 'e1'),
        plain('e2//m', 'm2', 'e2'),
        plain('plain', 'plain', 'F')
    ];
    json.gandi = {treeVersion: 3};
    return json;
};

const loadVM = async () => {
    const vm = makeTestVM();
    await vm.loadProject(await pack(await makeProject()));
    return vm;
};

test('findIndexByPath：纯函数规则', t => {
    const items = [
        {name: 'yu', folder: 'YF'}, {name: 'YF//yu', folder: 'X'}, {name: 'imp//solo', folder: 'imp'},
        {name: 'p//dup', folder: 'p'}, {name: 'q//dup', folder: 'q'}, {name: 'A//B//x', folder: 'A/B'}, {name: 'x2', folder: 'A/B'}
    ];
    t.equal(findIndexByPath(items, 'YF//yu'), 0, '路径：folder YF + 显示名 yu（完整名优先由调用方先做）');
    t.equal(findIndexByPath(items, 'solo'), 2, '短名唯一命中带前缀的导入名');
    t.equal(findIndexByPath(items, 'dup'), -1, '短名对着两个：不算找到');
    t.equal(findIndexByPath(items, 'A//B//x2'), 6, '多级文件夹');
    t.equal(findIndexByPath(items, 'B//x2'), -1, '路径必须是完整文件夹路径');
    t.equal(findIndexByPath(items, 'x'), 5, '多级前缀的短名');
    t.equal(findIndexByPath(items, 'x2'), -1, '不带前缀的名字只能靠完整名（第 1 步）命中');
    t.equal(findIndexByPath(items, 'a//'), -1);
    t.equal(findIndexByPath(items, null), -1);
    t.equal(findIndexByPath([], 'x'), -1);
    t.end();
});

test('造型 / 背景按名字找：完整名、路径、短名、含糊、内部精确匹配', async t => {
    const vm = await loadVM();
    const hero = spriteOf(vm, 'Hero');
    t.equal(hero.getCostumeIndexByName('yu'), 0, '完整名');
    t.equal(hero.getCostumeIndexByName('YF//yu'), 1, '`YF//yu` 优先命中 name 正好是它的（不是 folder YF 里的 yu）');
    t.equal(hero.getCostumeIndexByName('solo'), 2, '短名唯一命中导入的 imp//solo');
    t.equal(hero.getCostumeIndexByName('imp//solo'), 2);
    t.equal(hero.getCostumeIndexByName('dup'), -1, '两个都带前缀：不命中');
    t.equal(hero.getCostumeIndexByName('A//B//x2'), 6, '多级路径命中纯名');
    t.equal(hero.getCostumeIndexByName('A//B//x'), 5);
    t.equal(hero.getCostumeIndexByName('B//x2'), -1);
    t.equal(hero.getCostumeIndexByName('nope'), -1);
    t.equal(hero.getCostumeIndexByExactName('solo'), -1, '内部精确匹配不受后备查找影响');
    t.equal(hero.getCostumeIndexByExactName('imp//solo'), 2);
    // 排序后找回当前造型走精确匹配：当前是 x2，挪动别的造型不会跳到别处
    hero.setCostume(6);
    hero.reorderCostume(0, 6);
    t.equal(hero.getCostumes()[hero.currentCostume].name, 'x2');
    t.end();
});

test('只有完整名有效的老逻辑不变：数字下标、next / previous / random costume', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    const costume = sprite.getCostumes()[0];
    // default.sb3 的角色自带两张造型：改成 a、b，再加一张 c
    sprite.getCostumes()[0].name = 'a';
    sprite.getCostumes()[1].name = 'b';
    sprite.addCostume(Object.assign({}, costume, {name: 'c', id: 'idc'}));
    const looks = new Looks(vm.runtime);
    sprite.setCostume(0);
    looks._setCostume(sprite, 'next costume');
    t.equal(sprite.currentCostume, 1);
    looks._setCostume(sprite, 'previous costume');
    t.equal(sprite.currentCostume, 0);
    looks._setCostume(sprite, '3');
    t.equal(sprite.currentCostume, 2, '数字字符串按 1 起的下标');
    looks._setCostume(sprite, 2);
    t.equal(sprite.currentCostume, 1);
    looks._setCostume(sprite, 'random costume');
    t.ok(sprite.currentCostume >= 0 && sprite.currentCostume < 3);
    looks._setCostume(sprite, 'b');
    t.equal(sprite.currentCostume, 1, '完整名');
    t.equal(looks._resolveCostumeIndex(sprite, 'zzz'), -1);
    t.end();
});

test('声音按名字找：完整名、路径、短名；用 sound_play 积木的入口', async t => {
    const vm = await loadVM();
    const hero = spriteOf(vm, 'Hero');
    const sound = new Sound(vm.runtime);
    const util = {target: hero};
    t.equal(sound.getSoundIndexByName('pop', util), 0);
    t.equal(sound.getSoundIndexByName('S//boom', util), 1);
    t.equal(sound.getSoundIndexByName('boom', util), 1, '短名唯一命中');
    t.equal(sound.getSoundIndexByName('YF//pop', util), 0, '路径命中纯名');
    t.equal(sound.getSoundIndexByName('X//pop', util), -1);
    t.equal(sound._getSoundIndex('2', util), 1, '数字下标仍然可用');
    t.end();
});

test('角色按名字找：完整名、路径、短名；单斜杠不按路径；克隆体不让短名变含糊', async t => {
    const vm = await loadVM();
    const rt = vm.runtime;
    const boss = spriteOf(vm, 'YF//boss');
    t.equal(rt.getSpriteTargetByName('YF//boss'), boss, '完整名');
    t.equal(rt.getSpriteTargetByName('boss'), boss, '短名唯一');
    t.equal(rt.getSpriteTargetByName('plain'), spriteOf(vm, 'plain'));
    t.equal(rt.getSpriteTargetByName('F//plain'), spriteOf(vm, 'plain'), '路径命中纯名');
    t.equal(rt.getSpriteTargetByName('km/h'), spriteOf(vm, 'km/h'));
    t.notOk(rt.getSpriteTargetByName('h'), '单斜杠不按路径');
    t.notOk(rt.getSpriteTargetByName('km//h'), '单斜杠名字也不按 // 路径');
    t.notOk(rt.getSpriteTargetByName('m'), '两个都带前缀：不命中');
    t.equal(rt.getSpriteTargetByName('e1//m'), spriteOf(vm, 'e1//m'));
    t.notOk(rt.getSpriteTargetByExactName('boss'), '精确匹配不受后备影响');
    const copy = boss.makeClone();
    rt.addTarget(copy);
    t.equal(rt.getSpriteTargetByName('boss'), boss, '克隆体不参与');
    t.end();
});

for (const compiled of [true, false]) {
    test(`真跑脚本（${compiled ? '编译' : '解释'}）：join("A//B//","x2") 切造型、播放声音、sensing_of 读角色`, async t => {
        const vm = await loadVM();
        vm.setCompilerOptions({enabled: compiled});
        const hero = spriteOf(vm, 'Hero');
        const played = [];
        hero.sprite.soundBank = {
            playSound: (target, soundId) => played.push(soundId),
            getSoundPlayer: () => ({on: () => {}, setPlaybackRate: () => {}}),
            stopAllSounds: () => {},
            setEffects: () => {},
            soundPlayers: {}
        };
        vm.greenFlag();
        for (let i = 0; i < 5; i++) vm.runtime._step();
        t.equal(hero.currentCostume, 6, '切到了 folder A/B 里的 x2');
        t.same(played, [hero.sprite.sounds[0].soundId], '播放了 pop');
        const stage = vm.runtime.getTargetForStage();
        const vars = Object.values(stage.variables);
        const value = n => vars.find(v => v.name === n).value;
        t.equal(Number(value('R1')), 7, '造型号 7');
        t.equal(Number(value('R3')), 77, 'sensing_of 读到 YF//boss 的 x');
        t.end();
    });
}

test('取名：同文件夹加序号；不同文件夹 文件夹//短名；根目录加序号', async t => {
    const vm = await loadVM();
    const hero = spriteOf(vm, 'Hero');
    const base = hero.getCostumes()[0];
    const add = (name, folder, hint) => {
        const obj = Object.assign({}, base, {name, id: `n${Math.random()}`});
        if (folder === undefined) delete obj.folder;
        else obj.folder = folder;
        hero.addCostume(obj, null, false, 'editor', undefined, hint);
        return obj.name;
    };
    t.equal(add('yu', 'YF'), 'yu2', '同文件夹');
    t.equal(add('yu', '备用'), '备用//yu', '不同文件夹');
    t.equal(displayNameOf('备用//yu'), 'yu');
    t.equal(add('yu', '备用'), '备用//yu2', '这个全名也被占：加序号');
    t.equal(add('yu', ''), 'yu3', '根目录加序号');
    t.equal(add('yu', undefined, '深/层'), '深//层//yu', '默认文件夹提示：多级文件夹各级用 //');
    t.equal(add('fresh', '备用'), 'fresh', '不撞名：纯名字');
    // 声音
    const sBase = hero.sprite.sounds[0];
    const addSound = (name, folder) => {
        const obj = Object.assign({}, sBase, {name, id: `s${Math.random()}`});
        if (folder) obj.folder = folder;
        else delete obj.folder;
        hero.addSound(obj);
        return obj.name;
    };
    t.equal(addSound('pop', 'YF'), 'pop2');
    t.equal(addSound('pop', '备用'), '备用//pop');
    t.equal(addSound('pop', ''), 'pop3');
    t.end();
});

test('取名：uniqueNameFor 纯函数', t => {
    const used = ['yu', 'a'];
    const place = folder => ({folder, folders: ['YF', '']});
    t.equal(uniqueNameFor('yu', used), 'yu2', '没给 place：只加序号');
    t.equal(uniqueNameFor('b', used, false, false, place('备用')), 'b', '没撞名原样');
    t.equal(uniqueNameFor('yu', used, false, false, place('备用')), '备用//yu');
    t.equal(uniqueNameFor('yu', used, false, false, place('YF')), 'yu2');
    t.equal(uniqueNameFor('a', used, false, false, place('x/y')), 'x//y//a', '占着短名的在根（folders[1] 是空）');
    t.end();
});

test('复制造型 / 声音 / 角色：同文件夹加序号；带前缀的副本', async t => {
    const vm = await loadVM();
    const hero = spriteOf(vm, 'Hero');
    vm.setEditingTarget(hero.id);
    await vm.duplicateCostume(0);
    t.equal(hero.getCostumes()[1].name, 'yu2', 'yu(YF) 的副本同文件夹');
    t.equal(hero.getCostumes()[1].folder, 'YF');
    const imp = hero.getCostumes().findIndex(c => c.name === 'imp//solo');
    await vm.duplicateCostume(imp);
    const solo2 = hero.getCostumes()[imp + 1];
    t.equal(solo2.name, 'solo', '导入的 imp//solo 的副本取显示名，不撞名就是纯名字');
    await vm.duplicateCostume(imp + 1);
    t.equal(hero.getCostumes()[imp + 2].name, 'solo2');
    await vm.duplicateSound(0);
    t.equal(hero.sprite.sounds[1].name, 'pop2');
    await vm.duplicateSprite(spriteOf(vm, 'plain').id);
    const copy = vm.runtime.scenes.allOriginalTargets().find(x => x.sprite.name === 'plain2');
    t.ok(copy, '角色副本加序号');
    t.end();
});

test('重命名撞名：不同文件夹用路径名，脚本引用同步', async t => {
    const vm = await loadVM();
    const hero = spriteOf(vm, 'Hero');
    // x2（folder A/B，被积木 ref 引用）改名成 yu：根里已有 folder YF 的 yu
    const index = hero.getCostumeIndexByExactName('x2');
    hero.renameCostume(index, 'yu');
    t.equal(hero.getCostumes()[index].name, 'A//B//yu');
    t.equal(hero.blocks._blocks.refm.fields.COSTUME.value, 'A//B//yu', '积木字段跟着改');
    // 角色：km/h 的 folder 设成 K，改名成 Hero
    const kmh = spriteOf(vm, 'km/h');
    vm.setSpriteFolder(kmh.id, 'K');
    vm.renameSprite(kmh.id, 'Hero');
    t.equal(kmh.sprite.name, 'K//Hero');
    t.equal(hero.blocks._blocks.gtm.fields.TO.value, 'K//Hero', '角色引用跟着改');
    t.equal(vm.runtime.getSpriteTargetByName('K//Hero'), kmh);
    t.equal(vm.runtime.getSpriteTargetByName('Hero'), hero, '完整名优先');
    t.end();
});

test('导出再载入幂等；导出的 name 唯一；没撞名时不含 //', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    const base = sprite.getCostumes()[0];
    const add = (name, folder) => sprite.addCostume(Object.assign({}, base, {name, folder, id: `c${Math.random()}`}));
    add(base.name, '备用');
    add(base.name, '备用');
    const names = o => {
        const out = [];
        JSON.parse(o).targets.forEach(target => {
            out.push(target.name);
            (target.costumes || []).forEach(c => out.push(`c:${c.name}`));
        });
        return out;
    };
    const first = vm.toJSON();
    const list = names(first);
    t.equal(new Set(list.filter(n => n.startsWith('c:'))).size, list.filter(n => n.startsWith('c:')).length, 'name 唯一');
    const reload = makeTestVM();
    await reload.loadProject(await pack(JSON.parse(first)));
    t.same(names(reload.toJSON()), list, '载入再导出名字不变');
    const clean = makeTestVM();
    await clean.loadProject(readFileToBuffer(DEFAULT_SB3));
    t.same(names(clean.toJSON()).filter(n => n.includes('//')), [], '没撞名：不含 //');
    t.end();
});
