const test = require('tap').test;
const path = require('path');
const JSZip = require('@turbowarp/jszip');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const {
    TREE_VERSION, displayNameOf, menuLabelsOf, pathNameOf, migrateLegacyFolders
} = require('../../src/util/folder-tree');

/**
 * TurboWarp / Scratch 往返兼容：name 是运行名，导入后一个字节不改，导出照原样写；folder 只给界面用，
 * 老作品载入时从前缀算一次；显示名现算（displayNameOf）。
 * 范本是 gandi_tree_migration.js：无渲染器的 VM，把 default.sb3 重新打包成各种样子再 loadProject。
 */

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');

const block = (opcode, extra) => Object.assign({
    opcode,
    next: null,
    parent: null,
    inputs: {},
    fields: {},
    shadow: false,
    topLevel: false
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

/**
 * TurboWarp 存出来的样子：没有 gandi 段。造型 A//1、B//1、idle、1，角色「敌人/史莱姆」，声音 SFX//pop。
 * 脚本：菜单切到 B//1 → 读造型名 → join("A//","1") 切造型 → 读造型名 → sensing_of 读角色名和造型名。
 */
const twProject = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const json = JSON.parse(vm.toJSON());
    delete json.gandi;
    const stage = json.targets.find(t => t.isStage);
    const base = json.targets.find(t => !t.isStage);
    delete stage.gandi;
    delete base.gandi;
    stage.variables = {
        vR1: ['R1', ''], vR2: ['R2', ''], vR3: ['R3', ''], vR4: ['R4', ''], vR5: ['R5', '']
    };
    const costume = base.costumes[0];
    const sound = base.sounds[0];
    const hero = clone(base, {
        name: 'Hero',
        id: 'hero',
        layerOrder: 1,
        currentCostume: 2,
        costumes: ['A//1', 'B//1', 'idle', '1'].map(name => clone(costume, {name})),
        sounds: [clone(sound, {name: 'SFX//pop'})],
        blocks: {
            hat: block('event_whenflagclicked', {topLevel: true, next: 'sw1', x: 0, y: 0}),
            sw1: block('looks_switchcostumeto', {parent: 'hat', next: 'n1', inputs: {COSTUME: [1, 'm1']}}),
            m1: block('looks_costume', {parent: 'sw1', shadow: true, fields: {COSTUME: ['B//1', null]}}),
            n1: setVar('n1', 'R1', 'vR1', [3, 'rd1', [10, '']], {parent: 'sw1', next: 'sw2'}),
            rd1: block('looks_costumenumbername', {parent: 'n1', fields: {NUMBER_NAME: ['name', null]}}),
            sw2: block('looks_switchcostumeto', {parent: 'n1', next: 'n2', inputs: {COSTUME: [3, 'j', [10, '']]}}),
            j: block('operator_join', {parent: 'sw2', inputs: {STRING1: [1, [10, 'A//']], STRING2: [1, [10, '1']]}}),
            n2: setVar('n2', 'R2', 'vR2', [3, 'rd2', [10, '']], {parent: 'sw2', next: 'n3'}),
            rd2: block('looks_costumenumbername', {parent: 'n2', fields: {NUMBER_NAME: ['name', null]}}),
            n3: setVar('n3', 'R3', 'vR3', [3, 'of1', [10, '']], {parent: 'n2', next: 'n4'}),
            of1: block('sensing_of', {
                parent: 'n3',
                inputs: {OBJECT: [1, 'ofm1']},
                fields: {PROPERTY: ['costume name', null]}
            }),
            ofm1: block('sensing_of_object_menu', {parent: 'of1', shadow: true, fields: {OBJECT: ['敌人/史莱姆', null]}}),
            n4: setVar('n4', 'R4', 'vR4', [3, 'of2', [10, '']], {parent: 'n3', next: 'n5'}),
            of2: block('sensing_of', {
                parent: 'n4',
                inputs: {OBJECT: [1, 'ofm2']},
                fields: {PROPERTY: ['costume name', null]}
            }),
            ofm2: block('sensing_of_object_menu', {parent: 'of2', shadow: true, fields: {OBJECT: ['_stage_', null]}}),
            n5: setVar('n5', 'R5', 'vR5', [3, 'nm', [10, '']], {parent: 'n4'}),
            nm: block('sensing_of', {
                parent: 'n5',
                inputs: {OBJECT: [1, 'ofm3']},
                fields: {PROPERTY: ['x position', null]}
            }),
            ofm3: block('sensing_of_object_menu', {parent: 'nm', shadow: true, fields: {OBJECT: ['敌人/史莱姆', null]}})
        }
    });
    delete hero.gandi;
    const slime = clone(base, {
        name: '敌人/史莱姆',
        id: 'slime',
        layerOrder: 2,
        x: 77,
        costumes: [clone(costume, {name: 'face'}), clone(costume, {name: 'angry'})],
        currentCostume: 1,
        blocks: {}
    });
    delete slime.gandi;
    json.targets = [stage, hero, slime];
    return json;
};

const spriteOf = (vm, name) => vm.runtime.scenes.allOriginalTargets().find(t => t.sprite.name === name);
const stageOf = vm => vm.runtime.getTargetForStage();
const varValue = (vm, id) => stageOf(vm).variables[id].value;

const runFlag = (vm, frames = 5) => {
    vm.greenFlag();
    for (let i = 0; i < frames; i++) vm.runtime._step();
};

/** 每个 target 里每块积木 (opcode, fields, 输入里的字面量) 的有序清单，忽略块 id 和连接关系。 */
const blockSignature = target => Object.keys(target.blocks || {}).map(id => {
    const b = target.blocks[id];
    if (Array.isArray(b)) return JSON.stringify(b);
    return JSON.stringify([b.opcode, b.fields, b.inputs]);
}).sort();

const namesOf = json => json.targets.map(target => ({
    name: target.name,
    costumes: (target.costumes || []).map(c => c.name),
    sounds: (target.sounds || []).map(s => s.name),
    blocks: blockSignature(target)
}));

test('displayNameOf：只取最后一个 // 之后；角色没有 // 时取最后一个 /；认不出前缀的原样', t => {
    t.equal(displayNameOf('A//1'), '1');
    t.equal(displayNameOf('A//B//C'), 'C');
    t.equal(displayNameOf('A/B'), 'A/B', '造型 / 声音里单个 / 是名字');
    t.equal(displayNameOf('敌人/史莱姆', true), '史莱姆');
    t.equal(displayNameOf('敌人//史莱姆//小', true), '小');
    t.equal(displayNameOf('#modules/m', true), '#modules/m');
    t.equal(displayNameOf('x//'), 'x//');
    t.equal(displayNameOf('//x'), '//x');
    t.equal(displayNameOf('idle'), 'idle');
    t.equal(displayNameOf(''), '');
    t.same(menuLabelsOf([{name: 'A//1', folder: 'A'}, {name: 'B//1', folder: 'B'}, {name: 'idle'}, {name: '1'}]),
        ['A/1', 'B/1', 'idle', '1'], 'A//1 / B//1 / 1 显示名都是 1：带文件夹的区分开，根里的 1 没有文件夹可加');
    t.end();
});

test('menuLabelsOf：同一下拉里显示名重复才用 A/1 区分，不重复就是显示名', t => {
    t.same(menuLabelsOf([{name: 'A//1', folder: 'A'}, {name: 'B//1', folder: 'B'}, {name: 'idle', folder: ''}]),
        ['A/1', 'B/1', 'idle']);
    t.same(menuLabelsOf([{name: 'A//1', folder: 'A'}, {name: '1', folder: ''}]), ['A/1', '1'], '根里的 1 没有文件夹可加');
    t.same(menuLabelsOf([{name: 'A//1', folder: 'A'}, {name: 'idle', folder: ''}]), ['1', 'idle']);
    t.end();
});

test('pathNameOf：引擎存档的键保持原来的写法，不会拼成 A//A//1', t => {
    t.equal(pathNameOf({name: 'A//1', folder: 'A'}), 'A//1');
    t.equal(pathNameOf({name: '1', folder: 'A'}), 'A//1', '纯名字加 folder 与老作品里的键相同');
    t.equal(pathNameOf({name: 'A//1', folder: 'B'}), 'B//1', '挪到别的文件夹：显示名加新文件夹');
    t.equal(pathNameOf({name: 'A//1', folder: ''}), 'A//1', '根里的就是 name');
    t.equal(pathNameOf({name: 'x', folder: 'a/b'}), 'a//b//x');
    t.end();
});

test('载入无 gandi 段的作品：name 和脚本字段原样，folder 现算，脚本照跑', async t => {
    const input = await twProject();
    const vm = makeTestVM();
    await vm.loadProject(await pack(input));
    const hero = spriteOf(vm, 'Hero');
    t.ok(hero);
    t.same(hero.sprite.costumes.map(c => c.name), ['A//1', 'B//1', 'idle', '1'], '造型名一个字节不改');
    t.same(hero.sprite.costumes.map(c => c.folder || ''), ['A', 'B', '', ''], 'folder 从前缀算出来');
    t.same(hero.sprite.sounds.map(s => s.name), ['SFX//pop']);
    t.equal(hero.sprite.sounds[0].folder, 'SFX');
    const slime = spriteOf(vm, '敌人/史莱姆');
    t.ok(slime, '角色名原样');
    t.equal(slime.sprite.folder, '敌人', '角色按单个 / 也认文件夹（只影响显示）');
    t.equal(hero.sprite.folder, '');
    t.equal(vm.runtime.takeAutoRenamedAssets(), 0, '正常作品不出现「因重名自动改名」的提示');

    const menu = hero.blocks._blocks.m1;
    t.equal(menu.fields.COSTUME.value, 'B//1', '菜单字段原样');
    t.equal(hero.getCostumeIndexByName('B//1'), 1);
    t.equal(hero.getCostumeIndexByName('A//1'), 0);
    t.equal(vm.runtime.getSpriteTargetByName('敌人/史莱姆'), slime, '按 sprite.name 直接找得到');

    runFlag(vm);
    t.equal(varValue(vm, 'vR1'), 'B//1', '读造型名积木返回原名（菜单切到 B//1 之后）');
    t.equal(varValue(vm, 'vR2'), 'A//1', 'join("A//","1") 切到 A//1，读回原名');
    t.equal(varValue(vm, 'vR3'), 'angry', 'sensing_of 按角色名「敌人/史莱姆」找到它，读它的造型名');
    t.equal(varValue(vm, 'vR5'), 77, 'sensing_of 读角色 x 坐标');
    t.equal(hero.currentCostume, 0, '最后停在 A//1');
    t.end();
});

test('导出：name 和积木逐项等于输入（folder 等额外字段除外）；重新载入（版本 3）幂等', async t => {
    const input = await twProject();
    const vm = makeTestVM();
    await vm.loadProject(await pack(input));
    const first = JSON.parse(vm.toJSON());
    t.same(namesOf(first), namesOf(input), '导出的 name 与脚本和输入逐项相等');
    t.equal(first.gandi.treeVersion, TREE_VERSION);
    t.equal(first.gandi.treeVersion, 3);
    t.notOk(first.gandi.aliases, '新流程不写别名表');
    const hero = first.targets.find(target => target.name === 'Hero');
    t.same(hero.costumes.map(c => c.folder || ''), ['A', 'B', '', ''], 'folder 另外存');

    const vm2 = makeTestVM();
    await vm2.loadProject(await pack(first));
    const second = JSON.parse(vm2.toJSON());
    t.same(namesOf(second), namesOf(first), '再载入再导出一致');
    t.same(second.targets.map(target => (target.costumes || []).map(c => c.folder || '')),
        first.targets.map(target => (target.costumes || []).map(c => c.folder || '')));
    t.equal(vm2.runtime.takeAutoRenamedAssets(), 0);
    runFlag(vm2);
    t.equal(varValue(vm2, 'vR1'), 'B//1');
    t.equal(varValue(vm2, 'vR2'), 'A//1');
    t.end();
});

test('扩展风格的积木字段和 shadow 菜单里存角色名 / 造型名：载入导出都不变，直接按名字查得到', async t => {
    const input = await twProject();
    const hero = input.targets.find(target => target.name === 'Hero');
    input.extensions = input.extensions || [];
    hero.blocks.xe = block('myext_doThing', {
        topLevel: true, x: 0, y: 300, inputs: {SPRITE: [1, 'xm1'], COSTUME: [1, 'xm2']}, fields: {MODE: ['敌人/史莱姆', null]}
    });
    hero.blocks.xm1 = block('myext_menu_sprites', {parent: 'xe', shadow: true, fields: {sprites: ['敌人/史莱姆', null]}});
    hero.blocks.xm2 = block('myext_menu_costumes', {parent: 'xe', shadow: true, fields: {costumes: ['A//1', null]}});
    const vm = makeTestVM();
    await vm.loadProject(await pack(input));
    const loaded = spriteOf(vm, 'Hero');
    const blocks = loaded.blocks._blocks;
    t.equal(blocks.xm1.fields.sprites.value, '敌人/史莱姆');
    t.equal(blocks.xm2.fields.costumes.value, 'A//1');
    t.equal(blocks.xe.fields.MODE.value, '敌人/史莱姆');
    // 扩展常绕过 getSpriteTargetByName，直接拿 sprite.name / getName() / costume.name 比
    const wantedSprite = blocks.xm1.fields.sprites.value;
    t.ok(vm.runtime.targets.find(target => target.isOriginal && !target.isStage && target.getName() === wantedSprite));
    t.ok(vm.runtime.targets.find(target => target.sprite && target.sprite.name === wantedSprite));
    const wantedCostume = blocks.xm2.fields.costumes.value;
    t.ok(loaded.getCostumes().find(costume => costume.name === wantedCostume));
    const out = JSON.parse(vm.toJSON());
    const outHero = out.targets.find(target => target.name === 'Hero');
    t.same(outHero.blocks.xm1.fields.sprites, ['敌人/史莱姆', null]);
    t.same(outHero.blocks.xm2.fields.costumes, ['A//1', null]);
    t.same(outHero.blocks.xe.fields.MODE, ['敌人/史莱姆', null]);
    t.end();
});

/**
 * 上一版（版本 2）的存档：前缀拆成了 folder，name 去重后改了，旧全名记在 gandi.aliases 里。
 * 手工造一份和上一版输出同形的：Hero 的造型 A//1 → `1 2`（folder A）、B//1 → `1 3`（folder B），
 * 因为 `1` 是没前缀的名字先占了；角色「敌人/史莱姆」→「史莱姆」（folder 敌人）；声音 SFX//pop → pop。
 */
const v2Project = async () => {
    const input = await twProject();
    const hero = input.targets.find(target => target.name === 'Hero');
    const slime = input.targets.find(target => target.name === '敌人/史莱姆');
    const names = ['1 2', '1 3', 'idle', '1'];
    hero.costumes.forEach((c, i) => {
        c.name = names[i];
        if (i === 0) c.folder = 'A';
        if (i === 1) c.folder = 'B';
    });
    hero.sounds[0].name = 'pop';
    hero.sounds[0].folder = 'SFX';
    slime.name = '史莱姆';
    slime.gandi = {folder: '敌人', folders: [], treeVersion: undefined};
    delete slime.gandi.treeVersion;
    hero.gandi = {folders: ['A', 'B', 'SFX']};
    hero.blocks.m1.fields.COSTUME = ['1 3', null];
    hero.blocks.ofm1.fields.OBJECT = ['史莱姆', null];
    hero.blocks.ofm3.fields.OBJECT = ['史莱姆', null];
    // 版本 2 下用户从扩展下拉选的值已经是纯名字
    hero.blocks.xe = block('myext_doThing', {
        topLevel: true, x: 0, y: 300, inputs: {SPRITE: [1, 'xm1'], TEXT: [1, [10, '史莱姆']]}, fields: {}
    });
    hero.blocks.xm1 = block('myext_menu_sprites', {parent: 'xe', shadow: true, fields: {sprites: ['史莱姆', null]}});
    // 同一个字符串既是角色名又是造型名：说不清是哪个，不改
    hero.blocks.xm2 = block('myext_menu_any', {parent: 'xe', shadow: true, fields: {any: ['1 3', null]}});
    hero.blocks.xm3 = block('myext_menu_any', {parent: 'xe', shadow: true, fields: {any: ['idle', null]}});
    // 变量名恰好和新名字相同：内置类别的积木不碰
    hero.blocks.sv = setVar('sv', '史莱姆', 'vS', [1, [10, 'x']], {topLevel: true, x: 0, y: 500});
    input.targets[0].variables.vS = ['史莱姆', 0];
    // 别名指向的新名字已经不存在（迁移后又改过名）：保持现状
    hero.costumes.push(clone(hero.costumes[2], {name: 'renamedLater'}));
    input.gandi = {
        treeVersion: 2,
        aliases: {
            sprite: {'敌人/史莱姆': '史莱姆', 'Gone//Sprite': 'Missing'},
            costume: {hero: {'A//1': '1 2', 'B//1': '1 3', 'Old//Name': 'NoSuchCostume'}},
            sound: {hero: {'SFX//pop': 'pop'}}
        },
        folders: []
    };
    // 先用上一版的真实行为造出来：treeVersion 2 的存档里别名表在 gandi 段
    hero.id = 'hero';
    return input;
};

test('版本 2 还原：按别名表把 name 和脚本引用（含菜单字段）还原回旧全名，别名表清掉', async t => {
    const input = await v2Project();
    const vm = makeTestVM();
    await vm.loadProject(await pack(input));
    const hero = spriteOf(vm, 'Hero');
    t.same(hero.sprite.costumes.map(c => c.name), ['A//1', 'B//1', 'idle', '1', 'renamedLater'], '造型还原');
    t.same(hero.sprite.costumes.map(c => c.folder || ''), ['A', 'B', '', '', ''], 'folder 不动');
    t.same(hero.sprite.sounds.map(s => s.name), ['SFX//pop']);
    t.ok(spriteOf(vm, '敌人/史莱姆'), '角色还原');
    t.notOk(spriteOf(vm, '史莱姆'));
    const blocks = hero.blocks._blocks;
    t.equal(blocks.m1.fields.COSTUME.value, 'B//1', '内置菜单字段还原');
    t.equal(blocks.ofm1.fields.OBJECT.value, '敌人/史莱姆');
    t.equal(blocks.ofm3.fields.OBJECT.value, '敌人/史莱姆');
    t.equal(blocks.xm1.fields.sprites.value, '敌人/史莱姆', '扩展 shadow 菜单里的纯名字还原');
    t.equal(blocks.xm2.fields.any.value, 'B//1', '扩展菜单里的值只对得上造型，唯一对应所以还原');
    t.equal(blocks.xm3.fields.any.value, 'idle', '没有别名的纯名字绝不加前缀');
    t.equal(blocks.sv.fields.VARIABLE.value, '史莱姆', '内置类别积木（变量名）不碰');
    t.equal(Object.keys(vm.runtime.treeAliases.sprite).length, 0, '运行时别名表清空');
    const out = JSON.parse(vm.toJSON());
    t.equal(out.gandi.treeVersion, 3);
    t.notOk(out.gandi.aliases);
    const outHero = out.targets.find(target => target.name === 'Hero');
    t.equal(outHero.blocks.xe.inputs.TEXT[1][1], '史莱姆', '普通文本输入不改');
    t.end();
});

test('版本 2 还原：别名指向的新名字已不存在就保持现状；纯名字不加前缀', async t => {
    const input = await v2Project();
    const vm = makeTestVM();
    await vm.loadProject(await pack(input));
    const hero = spriteOf(vm, 'Hero');
    t.equal(hero.sprite.costumes[4].name, 'renamedLater');
    t.equal(hero.sprite.costumes[2].name, 'idle');
    t.notOk(JSON.stringify(vm.toJSON()).includes('NoSuchCostume'));
    t.notOk(JSON.stringify(vm.toJSON()).includes('Gone//Sprite'), '指向不存在条目的别名不留');
    t.end();
});

test('migrateLegacyFolders：版本 3 直接返回；没有版本号只算 folder 不改 name', t => {
    const json = {
        targets: [
            {isStage: true, name: 'Stage', costumes: [], sounds: [], blocks: {}},
            {isStage: false, name: 'a/b', costumes: [{name: 'x//y'}, {name: 'plain'}], sounds: [{name: 's//t'}], blocks: {}}
        ]
    };
    const r = migrateLegacyFolders(json);
    t.ok(r.migrated);
    t.equal(json.targets[1].name, 'a/b');
    t.equal(json.targets[1].gandi.folder, 'a');
    t.equal(json.targets[1].costumes[0].name, 'x//y');
    t.equal(json.targets[1].costumes[0].folder, 'x');
    t.notOk('folder' in json.targets[1].costumes[1]);
    t.equal(json.targets[1].sounds[0].folder, 's');
    t.equal(json.gandi.treeVersion, 3);
    t.notOk(migrateLegacyFolders(json).migrated, '幂等');
    t.end();
});

test('移动只改 folder 不改 name；重命名后 name 是纯名字，脚本引用照现有逻辑更新', async t => {
    const input = await twProject();
    const vm = makeTestVM();
    await vm.loadProject(await pack(input));
    const hero = spriteOf(vm, 'Hero');
    vm.setEditingTarget(hero.id);
    const costume = hero.sprite.costumes[1];
    t.equal(costume.name, 'B//1');
    t.ok(hero.setCostumeFolder(1, 'C/D'));
    t.equal(costume.name, 'B//1', '移动不改 name');
    t.equal(costume.folder, 'C/D');
    t.equal(pathNameOf(costume), 'C//D//1', '引擎存档的键用 folder 拼显示名');
    t.equal(hero.blocks._blocks.m1.fields.COSTUME.value, 'B//1', '脚本引用不动');

    hero.renameCostume(1, '新名字');
    t.equal(costume.name, '新名字', '重命名：name 是输入的纯名字，旧前缀消失');
    t.equal(costume.folder, 'C/D');
    t.equal(hero.blocks._blocks.m1.fields.COSTUME.value, '新名字', '积木引用跟着改');

    hero.renameSound(0, 'pop');
    t.equal(hero.sprite.sounds[0].name, 'pop');
    t.end();
});

test('复制：A//1 的副本短名 1 被根里的 1 占了，副本在 A：先试 A//1（原件占着）再加序号，folder 保持', async t => {
    const input = await twProject();
    const vm = makeTestVM();
    await vm.loadProject(await pack(input));
    const hero = spriteOf(vm, 'Hero');
    vm.setEditingTarget(hero.id);
    await vm.duplicateCostume(0);
    const names = hero.sprite.costumes.map(c => c.name);
    t.same(names, ['A//1', 'A//2', 'B//1', 'idle', '1'], '短名 1 被别的文件夹占着：用 A//1，已被原件占，加序号；紧跟原件');
    t.equal(hero.sprite.costumes[1].folder, 'A');
    t.equal(displayNameOf(names[1]), '2', '界面显示 2');

    await vm.duplicateSprite(spriteOf(vm, '敌人/史莱姆').id);
    const copy = vm.runtime.scenes.allOriginalTargets().find(t2 => t2.sprite.name === '史莱姆');
    t.ok(copy, '角色副本用显示名');
    t.equal(copy.sprite.folder, '敌人');
    t.end();
});

test('纯 Gandi 3 作品里新建、复制、移动后导出：没有撞名时所有 name 都不含 //；从无前缀出发不会凭空产生前缀', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    vm.setEditingTarget(sprite.id);
    await vm.duplicateCostume(0);
    await vm.duplicateSound(0);
    await vm.duplicateSprite(sprite.id);
    sprite.setCostumeFolder(0, '角色/造型');
    sprite.setSoundFolder(0, '声音夹');
    sprite.renameCostume(1, '行走');
    sprite.setCostumeFolder(1, '角色/造型');
    vm.renameSprite(sprite.id, '主角');
    vm.setSpriteFolder(sprite.id, '敌人');
    const json = JSON.parse(vm.toJSON());
    const all = [];
    json.targets.forEach(target => {
        all.push(target.name);
        (target.costumes || []).forEach(c => all.push(c.name));
        (target.sounds || []).forEach(s => all.push(s.name));
    });
    t.ok(all.length > 5);
    t.same(all.filter(n => n.includes('//')), [], '没有任何 name 含 //');
    t.end();
});

test('用户手动输入含 // 的名字：照输入保存（不拆、不改 folder），显示名取最后一个 // 之后', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    vm.setEditingTarget(sprite.id);
    sprite.renameCostume(0, 'x//y');
    t.equal(sprite.sprite.costumes[0].name, 'x//y');
    t.equal(sprite.sprite.costumes[0].folder || '', '');
    t.equal(displayNameOf('x//y'), 'y');
    t.end();
});

test('引擎扩展包里的造型全名（fx-core/host.js）和 VM 的 pathNameOf 规则一致', async t => {
    const {pathToFileURL} = require('url');
    const host = await import(pathToFileURL(path.resolve(__dirname, '../../../fx/core/src/host.js')).href);
    const table = [
        {name: 'A//1', folder: 'A'}, {name: '1', folder: 'A'}, {name: 'B//1', folder: 'A'}, {name: 'A//1', folder: ''},
        {name: 'x', folder: 'a/b'}, {name: 'a//b//c', folder: 'a/b'}, {name: '#modules/x', folder: 'm'}, {name: 'x//', folder: 'y'},
        {name: 'idle'}
    ];
    for (const item of table) {
        t.equal(host.fullNameOfCostume(Object.assign({}, item)), pathNameOf(item), JSON.stringify(item));
        if (typeof item.name === 'string') t.equal(host.costumeDisplayName(item.name), displayNameOf(item.name), item.name);
    }
    t.end();
});
