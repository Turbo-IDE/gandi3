const test = require('tap').test;
const path = require('path');
const JSZip = require('@turbowarp/jszip');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const Scratch3SoundBlocks = require('../../src/blocks/scratch3_sound');
const {
    TREE_VERSION, DEFAULT_FOLDERS, STAGE_DEFAULT_FOLDERS, defaultFoldersOf, normalizeAutoFolders, rekeyEngineCostumes,
    migrateLegacyFolders, splitLegacyName, pathNameOf, normalizeFolders, normalizeOrder
} = require('../../src/util/folder-tree');

/**
 * 角色 / 造型 / 声音的文件夹：独立字段，名字是纯名字；老作品载入时自动转换。
 * 范本是 gandi_asset_library.js：无渲染器的 VM，把 default.sb3 重新打包成各种样子再 loadProject。
 */

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');
const decoder = new TextDecoder();

const block = (opcode, extra) => Object.assign({
    opcode,
    next: null,
    parent: null,
    inputs: {},
    fields: {},
    shadow: false,
    topLevel: false
}, extra || {});

/** 一段脚本：切换造型、播放声音、切换背景、移到角色、克隆、问别的角色的属性。 */
const scriptBlocks = refs => ({
    hat: block('event_whenflagclicked', {topLevel: true, next: 'sw', x: 0, y: 0}),
    sw: block('looks_switchcostumeto', {parent: 'hat', next: 'snd', inputs: {COSTUME: [1, 'swm']}}),
    swm: block('looks_costume', {parent: 'sw', shadow: true, fields: {COSTUME: [refs.costume, null]}}),
    snd: block('sound_play', {parent: 'sw', next: 'bg', inputs: {SOUND_MENU: [1, 'sndm']}}),
    sndm: block('sound_sounds_menu', {parent: 'snd', shadow: true, fields: {SOUND_MENU: [refs.sound, null]}}),
    bg: block('looks_switchbackdropto', {parent: 'snd', next: 'goto', inputs: {BACKDROP: [1, 'bgm']}}),
    bgm: block('looks_backdrops', {parent: 'bg', shadow: true, fields: {BACKDROP: [refs.backdrop, null]}}),
    goto: block('motion_goto', {parent: 'bg', next: 'clone', inputs: {TO: [1, 'gotom']}}),
    gotom: block('motion_goto_menu', {parent: 'goto', shadow: true, fields: {TO: [refs.goto, null]}}),
    clone: block('control_create_clone_of', {parent: 'goto', next: 'gxy', inputs: {CLONE_OPTION: [1, 'clonem']}}),
    clonem: block('control_create_clone_of_menu',
        {parent: 'clone', shadow: true, fields: {CLONE_OPTION: [refs.clone, null]}}),
    gxy: block('motion_gotoxy', {parent: 'clone', inputs: {X: [3, 'of', [4, '0']], Y: [1, [4, '0']]}}),
    of: block('sensing_of', {
        parent: 'gxy',
        inputs: {OBJECT: [1, 'ofm']},
        fields: {PROPERTY: ['x position', null]}
    }),
    ofm: block('sensing_of_object_menu', {parent: 'of', shadow: true, fields: {OBJECT: [refs.of, null]}})
});

const pack = async (json, vm) => {
    const base = vm || makeTestVM();
    await base.loadProject(readFileToBuffer(DEFAULT_SB3));
    const files = base.saveProjectSb3DontZip();
    const zip = new JSZip();
    zip.file('project.json', JSON.stringify(json));
    Object.keys(files).forEach(name => {
        if (name !== 'project.json') zip.file(name, files[name]);
    });
    return zip.generateAsync({type: 'nodebuffer'});
};

/** 老编辑器存出来的作品：文件夹都在名字里。 */
const legacyProject = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const json = JSON.parse(vm.toJSON());
    const stage = json.targets.find(t => t.isStage);
    const sprite1 = json.targets.find(t => !t.isStage);
    const costumeA = sprite1.costumes[0];
    const costumeB = sprite1.costumes[1];
    const sound = sprite1.sounds[0];
    const clone = (obj, extra) => Object.assign(JSON.parse(JSON.stringify(obj)), extra);
    delete json.gandi;
    delete stage.gandi;

    stage.costumes = [
        clone(stage.costumes[0], {name: 'bg'}),
        clone(stage.costumes[0], {name: '场景//天空'})
    ];
    const withScript = (name, id, costumeNames, soundNames, order, refs) => {
        const target = clone(sprite1, {
            name,
            id,
            layerOrder: order,
            costumes: costumeNames.map((n, i) => clone(i % 2 ? costumeB : costumeA, {name: n})),
            sounds: soundNames.map(n => clone(sound, {name: n})),
            blocks: refs ? scriptBlocks(refs) : {},
            currentCostume: 0
        });
        delete target.gandi;
        return target;
    };
    const slime = withScript('A//史莱姆', 's1', ['走//1', '走//2', 'idle', '走//idle'], ['声//喵', 'bark'], 1, {
        costume: '走//1',
        sound: '声//喵',
        backdrop: '场景//天空',
        goto: 'B//怪物',
        clone: 'C//怪物',
        of: 'A/小'
    });
    slime.gandi = {
        codeFiles: {
            files: [
                {id: 'f1', path: 'main', order: 0, x: 0},
                {id: 'f2', path: '战斗/近战', order: 1, x: 0}
            ],
            folders: ['空页夹'],
            assetFolders: {costume: ['走//空'], sound: ['声//空']},
            assign: {hat: 'f1'}
        }
    };
    json.targets = [
        stage,
        slime,
        withScript('B//怪物', 's2', ['a'], ['b'], 2),
        withScript('C//怪物', 's3', ['a'], ['b'], 3),
        withScript('A/小', 's4', ['a'], ['b'], 4),
        withScript('#modules/m', 's5', ['a'], ['b'], 5),
        withScript('plain', 's6', ['a'], ['b'], 6)
    ];
    return json;
};

const nameOf = (vm, name) => vm.runtime.scenes.allOriginalTargets().find(t => t.sprite.name === name);

test('splitLegacyName：// 取最后一个切，没有 // 时单个 / 才认（只有角色名认），模块不是文件夹', t => {
    t.same(splitLegacyName('A//B', true), {folder: 'A', name: 'B'});
    t.same(splitLegacyName('A//B//C', false), {folder: 'A/B', name: 'C'});
    t.same(splitLegacyName('A/B', true), {folder: 'A', name: 'B'});
    t.equal(splitLegacyName('A/B', false), null, '造型名里单个 / 是名字');
    t.equal(splitLegacyName('#modules/x', true), null, '模块名');
    t.equal(splitLegacyName('plain', true), null);
    t.equal(splitLegacyName('//x', true), null, '空段不拆');
    t.equal(splitLegacyName('x//', true), null);
    t.equal(splitLegacyName('A/', true), null);
    t.same(splitLegacyName('UI//鼠标指针', true), {folder: 'UI', name: '鼠标指针'}, 'Gandi 2.0 的写法');
    t.end();
});

test('迁移：角色名 A//B、A/B 只算 folder，name 一个字节不改，#modules/ 不动', async t => {
    const json = await legacyProject();
    const result = migrateLegacyFolders(json);
    t.ok(result.migrated);
    t.notOk(result.error);
    const byId = Object.fromEntries(json.targets.map(target => [target.id || target.name, target]));
    t.equal(byId.s1.name, 'A//史莱姆');
    t.equal(byId.s1.gandi.folder, 'A');
    t.equal(byId.s2.name, 'B//怪物');
    t.equal(byId.s2.gandi.folder, 'B');
    t.equal(byId.s3.name, 'C//怪物', '去前缀后显示名一样也不改，name 不重名就行');
    t.equal(byId.s3.gandi.folder, 'C');
    t.equal(byId.s4.name, 'A/小');
    t.equal(byId.s4.gandi.folder, 'A');
    t.equal(byId.s5.name, '#modules/m', '模块名原样');
    t.notOk(byId.s5.gandi && byId.s5.gandi.folder);
    t.equal(byId.s6.name, 'plain');
    t.equal(json.gandi.treeVersion, TREE_VERSION);
    t.notOk(json.gandi.aliases, '不再写别名表');
    t.end();
});

test('迁移：造型 / 声音 X//y 只算 folder，name 原样', async t => {
    const json = await legacyProject();
    migrateLegacyFolders(json);
    const slime = json.targets.find(target => target.id === 's1');
    t.same(slime.costumes.map(c => [c.name, c.folder || '']),
        [['走//1', '走'], ['走//2', '走'], ['idle', ''], ['走//idle', '走']]);
    t.same(slime.sounds.map(s => [s.name, s.folder || '']), [['声//喵', '声'], ['bark', '']]);
    const stage = json.targets.find(target => target.isStage);
    t.same(stage.costumes.map(c => [c.name, c.folder || '']), [['bg', ''], ['场景//天空', '场景']]);
    t.end();
});

test('迁移：脚本里的菜单字段不动（name 没变，引用就还对得上）', async t => {
    const json = await legacyProject();
    migrateLegacyFolders(json);
    const blocks = json.targets.find(target => target.id === 's1').blocks;
    t.equal(blocks.swm.fields.COSTUME[0], '走//1');
    t.equal(blocks.sndm.fields.SOUND_MENU[0], '声//喵');
    t.equal(blocks.bgm.fields.BACKDROP[0], '场景//天空');
    t.equal(blocks.gotom.fields.TO[0], 'B//怪物');
    t.equal(blocks.clonem.fields.CLONE_OPTION[0], 'C//怪物');
    t.equal(blocks.ofm.fields.OBJECT[0], 'A/小');
    t.end();
});

test('迁移：空文件夹合并进 folders，根页存名清空，旧的两处清单删掉', async t => {
    const json = await legacyProject();
    migrateLegacyFolders(json);
    const slime = json.targets.find(target => target.id === 's1');
    t.same(slime.gandi.folders, ['声', '声/空', '战斗', '空页夹', '走', '走/空'].sort(),
        '造型 / 声音 / 积木页的文件夹并成一份，含祖先和非空的');
    t.notOk('folders' in slime.gandi.codeFiles);
    t.notOk('assetFolders' in slime.gandi.codeFiles);
    t.equal(slime.gandi.codeFiles.files[0].path, '', '根页默认没有名字');
    t.equal(slime.gandi.codeFiles.files[1].path, '战斗/近战');
    const stage = json.targets.find(target => target.isStage);
    t.same(stage.gandi.folders, ['A', 'B', 'C', '场景'], '舞台的清单同时是舞台级命名空间：放角色的文件夹也在里面');
    t.end();
});

test('迁移：幂等 —— 有版本号就不再动，结果逐字节相同', async t => {
    const json = await legacyProject();
    migrateLegacyFolders(json);
    const once = JSON.stringify(json);
    const again = migrateLegacyFolders(json);
    t.notOk(again.migrated, '第二次是空操作');
    t.equal(JSON.stringify(json), once);
    t.end();
});

test('迁移：出错就一个字不动，也不写版本号', async t => {
    const json = await legacyProject();
    const before = JSON.stringify(json);
    const costumes = json.targets[1].costumes;
    // 让规划阶段抛：这个角色的造型表一读就炸（前面的角色已经规划过了，也都不该被动）
    Object.defineProperty(json.targets[1], 'costumes', {
        get () {
            throw new Error('boom');
        },
        enumerable: true,
        configurable: true
    });
    const result = migrateLegacyFolders(json);
    t.ok(result.error, '错误记在结果里');
    t.notOk(result.migrated);
    Object.defineProperty(json.targets[1], 'costumes', {
        value: costumes, writable: true, enumerable: true, configurable: true
    });
    t.equal(JSON.stringify(json), before, '整份 JSON 一个字都没变');
    t.notOk(json.gandi && json.gandi.treeVersion, '没写版本号，下次打开再试');
    t.end();
});

test('载入老作品：name 原样、按旧全名直接找得到，folder 现算', async t => {
    const vm = makeTestVM();
    await vm.loadProject(await pack(await legacyProject()));
    const slime = nameOf(vm, 'A//史莱姆');
    t.ok(slime, '角色名原样');
    t.equal(slime.folder, 'A');
    t.same(slime.sprite.costumes.map(c => [c.name, c.folder || '']),
        [['走//1', '走'], ['走//2', '走'], ['idle', ''], ['走//idle', '走']]);
    t.equal(slime.getCostumeIndexByName('走//1'), 0);
    t.equal(slime.getCostumeIndexByName('走//idle'), 3);
    t.equal(slime.getCostumeIndexByName('不存在'), -1);
    const stage = vm.runtime.getTargetForStage();
    t.equal(stage.getCostumeIndexByName('场景//天空'), 1, '背景也一样');
    t.equal(vm.runtime.getSpriteTargetByName('B//怪物').sprite.name, 'B//怪物');
    t.equal(vm.runtime.getSpriteTargetByName('C//怪物'), nameOf(vm, 'C//怪物'));
    t.equal(vm.runtime.getSpriteTargetByName('A/小'), nameOf(vm, 'A/小'), '单斜杠的老写法');
    t.equal(vm.runtime.getSpriteTargetByName('怪物'), undefined, '显示名不是运行名，找不到（和 TurboWarp 一致）');
    const sounds = new Scratch3SoundBlocks(vm.runtime);
    t.equal(sounds.getSoundIndexByName('声//喵', {target: slime}), 0);
    t.equal(sounds.getSoundIndexByName('声//喵', {target: nameOf(vm, 'B//怪物')}), -1);
    t.equal(slime.blocks._blocks.swm.fields.COSTUME.value, '走//1');
    t.equal(slime.blocks._blocks.sndm.fields.SOUND_MENU.value, '声//喵');
    t.equal(slime.blocks._blocks.gotom.fields.TO.value, 'B//怪物');
    t.equal(vm.runtime.takeAutoRenamedAssets(), 0);
    t.end();
});

test('载入老作品：角色 / 造型 / 声音数量不变，克隆体照常', async t => {
    const json = await legacyProject();
    const counts = json.targets.map(target => [target.costumes.length, target.sounds.length]);
    const vm = makeTestVM();
    await vm.loadProject(await pack(json));
    const targets = vm.runtime.scenes.allOriginalTargets();
    t.equal(targets.length, json.targets.length);
    t.same(targets.map(target => [target.sprite.costumes.length, target.sprite.sounds.length]), counts);
    const copy = nameOf(vm, 'A//史莱姆').makeClone();
    t.ok(copy);
    t.equal(copy.getCostumeIndexByName('走//1'), 0);
    t.end();
});

test('保存 → 再载入：folder / folders / 版本号都在，名字始终不变', async t => {
    const vm = makeTestVM();
    await vm.loadProject(await pack(await legacyProject()));
    const saved = JSON.parse(vm.toJSON());
    t.equal(saved.gandi.treeVersion, TREE_VERSION);
    t.notOk(saved.gandi.aliases);
    const slime = saved.targets.find(target => target.name === 'A//史莱姆');
    t.equal(slime.gandi.folder, 'A');
    t.same(slime.gandi.folders, ['声', '声/空', '战斗', '空页夹', '走', '走/空'].sort());
    t.same(slime.costumes.map(c => [c.name, c.folder]),
        [['走//1', '走'], ['走//2', '走'], ['idle', undefined], ['走//idle', '走']]);
    t.equal(slime.gandi.codeFiles.files[0].path, '');
    t.same(Object.keys(slime.costumes[2]).includes('folder'), false, '没放进文件夹的不写这个键');

    const vm2 = makeTestVM();
    await vm2.loadProject(await pack(saved));
    t.same(JSON.parse(vm2.toJSON()).targets.map(target => target.name),
        saved.targets.map(target => target.name), '第二次载入名字不变');
    const again = nameOf(vm2, 'A//史莱姆');
    t.equal(again.folder, 'A');
    t.same(again.folders, slime.gandi.folders);
    t.equal(again.sprite.costumes[3].folder, '走');
    t.end();
});

test('旧版 Scratch 3 没有这些字段的作品照常载入，什么都不改', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    t.equal(sprite.getName(), 'Sprite1');
    t.equal(sprite.folder, '');
    t.same(sprite.folders, []);
    t.same(sprite.sprite.costumes.map(c => c.folder), [undefined, undefined]);
    const saved = JSON.parse(vm.toJSON());
    t.equal(saved.gandi.treeVersion, TREE_VERSION);
    t.notOk(saved.targets[1].gandi, '角色身上没有多余的 gandi 段');
    t.end();
});

test('不认识这些字段的编辑器：去掉 gandi 与 folder 之后名字原样（TurboWarp 看到的就是这些名字）', async t => {
    const vm = makeTestVM();
    await vm.loadProject(await pack(await legacyProject()));
    const saved = JSON.parse(vm.toJSON());
    const names = saved.targets.map(target => target.name);
    delete saved.gandi;
    saved.targets.forEach(target => {
        delete target.gandi;
        target.costumes.forEach(costume => delete costume.folder);
    });
    const vm2 = makeTestVM();
    await vm2.loadProject(await pack(saved));
    t.ok(nameOf(vm2, 'A//史莱姆'), '照样能载入');
    t.equal(nameOf(vm2, 'A//史莱姆').sprite.costumes.length, 4);
    t.same(JSON.parse(vm2.toJSON()).targets.map(target => target.name), names);
    t.end();
});

test('文件夹的写入口：角色 / 造型 / 声音 / 清单，名字不动，事件发出', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    const events = [];
    vm.runtime.on('TARGET_COSTUME_CHANGED', (id, data) => events.push(['costume', id, data]));
    vm.runtime.on('SOUNDS_CHANGED', (id, data) => events.push(['sound', id, data]));
    vm.runtime.on('TARGET_SIMPLE_PROPERTY_CHANGED', data => events.push(['props', data]));

    t.ok(vm.setSpriteFolder(sprite.id, '敌人/小怪'));
    t.equal(sprite.folder, '敌人/小怪');
    t.equal(sprite.getName(), 'Sprite1', '名字不动');
    t.notOk(vm.setSpriteFolder(sprite.id, '敌人/小怪'), '没变就不发');

    const costume = sprite.sprite.costumes[1];
    t.ok(vm.setCostumeFolder(sprite.id, costume.id, '走路/左'));
    t.equal(costume.folder, '走路/左');
    t.equal(costume.name, sprite.sprite.costumes[1].name);
    const costumeEvent = events.find(event => event[0] === 'costume');
    t.equal(costumeEvent[2][0], 'update');
    t.equal(costumeEvent[2][2].folder, '走路/左');

    const sound = sprite.sprite.sounds[0];
    t.ok(vm.setSoundFolder(sprite.id, sound.id, '喵'));
    t.equal(sound.folder, '喵');
    t.ok(vm.setCostumeFolder(sprite.id, costume.id, ''));
    t.notOk('folder' in costume, '放回根就删掉这个键');

    t.ok(vm.setTargetFolders(sprite.id, ['走路/左', '喵']));
    t.same(sprite.folders, ['走路', '走路/左', '喵'], '补齐祖先，保持先后');
    t.notOk(vm.setTargetFolders(sprite.id, ['走路/左', '喵']), '补齐之后一样就不算改');
    t.ok(events.some(event => event[0] === 'props'));

    const saved = JSON.parse(vm.toJSON());
    const out = saved.targets.find(target => target.name === 'Sprite1');
    t.equal(out.gandi.folder, '敌人/小怪');
    t.same(out.gandi.folders, ['走路', '走路/左', '喵']);
    t.equal(out.sounds[0].folder, '喵');

    // 复制角色：文件夹跟着走
    await vm.duplicateSprite(sprite.id);
    const copy = vm.runtime.targets.find(target => !target.isStage && target.id !== sprite.id);
    t.equal(copy.folder, '敌人/小怪');
    t.same(copy.folders, ['走路', '走路/左', '喵']);
    t.equal(copy.sprite.sounds[0].folder, '喵');
    t.notEqual(copy.folders, sprite.folders, '清单是各自的一份');
    t.end();
});

test('新建角色有造型、有声音：两个默认文件夹都建，初始造型 / 声音放进去、名字不变；导入的不带；之后新增的默认也进去', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const catBuffer = readFileToBuffer(path.resolve(__dirname, '../fixtures/cat.sprite3'));
    await vm.addSprite(catBuffer, false, {defaultFolders: true});
    const made = vm.runtime.targets.filter(target => !target.isStage).pop();
    t.same(made.folders, ['造型', '声音']);
    t.same(made.autoFolders, [], '两类都有，没有哪个还等着建');
    t.same(DEFAULT_FOLDERS, ['造型', '声音']);
    t.ok(made.sprite.costumes.length > 0 && made.sprite.costumes.every(c => c.folder === '造型'), '造型进了「造型」');
    t.ok(made.sprite.sounds.length > 0 && made.sprite.sounds.every(s => s.folder === '声音'), '声音进了「声音」');
    t.ok(made.sprite.costumes.every(c => !c.name.includes('造型')), '名字没动');

    // 之后新增：没说放哪就进默认文件夹，写明空串的放根下
    const base = made.sprite.costumes[0];
    const add = (name, folder) => {
        const obj = {name, dataFormat: base.dataFormat, asset: base.asset, assetId: base.assetId, md5: base.md5,
            rotationCenterX: 0, rotationCenterY: 0, bitmapResolution: base.bitmapResolution};
        if (folder !== undefined) obj.folder = folder;
        return vm.addCostume(obj.md5, obj, made.id).then(() => obj);
    };
    t.equal((await add('新的')).folder, '造型', '新增造型默认进「造型」');
    t.equal((await add('根下的', '')).folder, '', '写明空串的放根下');
    const snd = made.sprite.sounds[0];
    const newSound = {name: '新声', dataFormat: snd.dataFormat, asset: snd.asset, assetId: snd.assetId, md5: snd.md5,
        rate: snd.rate, sampleCount: snd.sampleCount};
    await vm.addSound(newSound, made.id);
    t.equal(newSound.folder, '声音', '新增声音默认进「声音」');

    // 删了就删了：清单只是个清单；之后新增的放根下
    vm.setTargetFolders(made.id, []);
    t.same(made.folders, []);
    t.equal((await add('删后')).folder, undefined, '默认文件夹没了就放根下');

    await vm.addSprite(catBuffer);
    const imported = vm.runtime.targets.filter(target => !target.isStage).pop();
    t.same(imported.folders, [], '导入的角色文件不加默认文件夹');
    t.same(imported.autoFolders, [], '导入的也不会以后自动建');
    t.end();
});

/**
 * cat.sprite3 去掉声音：一个只有造型的新角色。
 * @returns {Promise.<Buffer>} .sprite3
 */
const silentCat = async () => {
    const zipped = await JSZip.loadAsync(readFileToBuffer(path.resolve(__dirname, '../fixtures/cat.sprite3')));
    const json = JSON.parse(await zipped.file('sprite.json').async('string'));
    json.sounds = [];
    zipped.file('sprite.json', JSON.stringify(json));
    return zipped.generateAsync({type: 'nodebuffer'});
};

test('默认文件夹按需出现：没有声音的新角色不建「声音」，第一次加声音时才建；删过就不再建', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const old = vm.runtime.targets.find(target => !target.isStage);
    const snd = old.sprite.sounds[0];
    const addSound = (name, targetId) => {
        const obj = {name, dataFormat: snd.dataFormat, asset: snd.asset, assetId: snd.assetId, md5: snd.md5,
            rate: snd.rate, sampleCount: snd.sampleCount};
        return vm.addSound(obj, targetId).then(() => obj);
    };

    await vm.addSprite(await silentCat(), false, {defaultFolders: true});
    const made = vm.runtime.targets.filter(target => !target.isStage).pop();
    t.same(made.folders, ['造型'], '只有造型：只建「造型」');
    t.same(made.autoFolders, ['sound'], '「声音」记成等第一次用到再建');
    t.ok(made.sprite.costumes.every(c => c.folder === '造型'));

    // 记号随作品保存、随角色复制
    const saved = JSON.parse(vm.toJSON()).targets.find(target => target.name === made.getName());
    t.same(saved.gandi.folders, ['造型']);
    t.same(saved.gandi.autoFolders, ['sound']);
    await vm.duplicateSprite(made.id);
    const twin = vm.runtime.targets.filter(target => !target.isStage).pop();
    t.same(twin.autoFolders, ['sound'], '复制出来的角色带着记号');
    t.notEqual(twin.autoFolders, made.autoFolders, '各自的一份');

    const events = [];
    vm.runtime.on('TARGET_SIMPLE_PROPERTY_CHANGED', list => events.push(...list));
    t.equal((await addSound('第一个', made.id)).folder, '声音', '第一次加声音：自动建「声音」并放进去');
    t.same(made.folders, ['造型', '声音']);
    t.same(made.autoFolders, [], '建过了，记号拿掉');
    t.ok(events.some(([id, props]) => id === made.id && props.folders && props.autoFolders),
        '清单和记号一起通知出去（协作跟着同步）');
    t.equal((await addSound('第二个', made.id)).folder, '声音', '文件夹在，照旧放进去');

    // 用户删掉之后：放根下，不重建
    vm.setTargetFolders(made.id, ['造型']);
    t.notOk((await addSound('删了以后', made.id)).folder, '删过就放根下');
    t.same(made.folders, ['造型'], '不重建');

    // 还没建过时自己建了同名的再删掉：也算「用户动过」，不再自动建
    vm.setTargetFolders(twin.id, ['造型', '声音']);
    t.same(twin.autoFolders, [], '同名文件夹已经在了，就不再是「还没建过」');
    vm.setTargetFolders(twin.id, ['造型']);
    t.notOk((await addSound('副本的', twin.id)).folder);
    t.same(twin.folders, ['造型']);

    // 旧作品里的角色没有记号：不自动建
    t.same(old.autoFolders, []);
    t.notOk((await addSound('旧角色的', old.id)).folder, '旧作品不自动建');
    t.same(old.folders, []);

    // 存出去再读回来：记号还在，读回来之后第一次加声音照样建
    await vm.addSprite(await silentCat(), false, {defaultFolders: true});
    const again = vm.runtime.targets.filter(target => !target.isStage).pop();
    const vm2 = makeTestVM();
    await vm2.loadProject(await vm.saveProjectSb3('arraybuffer'));
    const loaded = vm2.runtime.targets.find(target => target.getName() === again.getName());
    t.same(loaded.autoFolders, ['sound'], '作品往返后记号还在');
    const snd2 = vm2.runtime.targets.find(target => !target.isStage && target.sprite.sounds.length).sprite.sounds[0];
    const obj = {name: '读回来加的', dataFormat: snd2.dataFormat, asset: snd2.asset, assetId: snd2.assetId, md5: snd2.md5,
        rate: snd2.rate, sampleCount: snd2.sampleCount};
    await vm2.addSound(obj, loaded.id);
    t.equal(obj.folder, '声音');
    t.same(normalizeAutoFolders(['sound', 'x', 'sound', 'costume']), ['costume', 'sound'], '只留认识的种类');
    t.end();
});

test('舞台的默认文件夹也按需出现；放了角色的「背景」文件夹不收背景', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const stage = vm.runtime.getTargetForStage();
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    const base = stage.sprite.costumes[0];
    const add = name => {
        const obj = {name, dataFormat: base.dataFormat, asset: base.asset, assetId: base.assetId, md5: base.md5,
            rotationCenterX: 0, rotationCenterY: 0, bitmapResolution: base.bitmapResolution};
        return vm.addCostume(obj.md5, obj, stage.id).then(() => obj);
    };
    // 新建作品的舞台就是这个样子：背景在「背景」里，「声音」等着
    vm.setTargetFolders(stage.id, ['背景']);
    t.ok(vm.setTargetAutoFolders(stage.id, ['sound']));
    t.notOk(vm.setTargetAutoFolders(stage.id, ['sound']), '一样就不算改');
    const snd = sprite.sprite.sounds[0];
    const sound = {name: '舞台的声音', dataFormat: snd.dataFormat, asset: snd.asset, assetId: snd.assetId, md5: snd.md5,
        rate: snd.rate, sampleCount: snd.sampleCount};
    await vm.addSound(sound, stage.id);
    t.equal(sound.folder, '声音');
    t.same(stage.folders, ['背景', '声音']);
    t.same(stage.autoFolders, []);

    t.equal((await add('进背景')).folder, '背景');
    // 舞台的文件夹同时装角色：「背景」里放了角色，就不再往里放背景
    vm.setSpriteFolder(sprite.id, '背景/怪');
    t.notOk((await add('有角色了')).folder, '放了角色的文件夹不收舞台的背景');
    vm.setSpriteFolder(sprite.id, '');
    t.equal((await add('角色走了')).folder, '背景');
    t.end();
});

test('造型换了全名，引擎存档里按全名当键的数据跟着改', t => {
    const store = {
        marks: [],
        objects: {'': {anchors: [{id: 'a', frames: {'走': {x: 1, y: 2}, '别的': {x: 0, y: 0}}}]}},
        costumes: {'走': {items: {hull: [1]}}, '跑': {items: {}}, '造型//跑': {items: {keep: true}}}
    };
    t.ok(rekeyEngineCostumes(store, [['走', '造型//走'], ['跑', '造型//跑']]));
    t.same(Object.keys(store.costumes).sort(), ['跑', '造型//走', '造型//跑'].sort(), '新键上已经有数据的不覆盖');
    t.same(store.costumes['造型//走'], {items: {hull: [1]}});
    t.same(store.costumes['造型//跑'], {items: {keep: true}});
    t.same(store.objects[''].anchors[0].frames, {'别的': {x: 0, y: 0}, '造型//走': {x: 1, y: 2}}, '挂点按帧记的位置也改');
    t.notOk(rekeyEngineCostumes(null, [['a', 'b']]));
    t.notOk(rekeyEngineCostumes(store, []));
    // 一批里互换名字不丢数据
    const swap = {costumes: {a: 1, b: 2}};
    rekeyEngineCostumes(swap, [['a', 'b'], ['b', 'a']]);
    t.same(swap.costumes, {a: 2, b: 1});
    t.end();
});

test('舞台的默认文件夹是「背景」「声音」：清单里有就默认放进去，旧作品的舞台不受影响', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const stage = vm.runtime.getTargetForStage();
    t.same(STAGE_DEFAULT_FOLDERS, ['背景', '声音']);
    t.same(defaultFoldersOf(stage), STAGE_DEFAULT_FOLDERS);
    t.same(defaultFoldersOf(vm.runtime.targets.find(target => !target.isStage)), DEFAULT_FOLDERS);
    t.same(stage.folders, [], '载入的旧作品不给舞台加默认文件夹');

    const base = stage.sprite.costumes[0];
    const add = (name, folder, remote) => {
        const obj = {name, dataFormat: base.dataFormat, asset: base.asset, assetId: base.assetId, md5: base.md5,
            rotationCenterX: 0, rotationCenterY: 0, bitmapResolution: base.bitmapResolution};
        if (folder !== undefined) obj.folder = folder;
        return vm.addCostume(obj.md5, obj, stage.id, undefined, remote).then(() => obj);
    };
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    const snd = sprite.sprite.sounds[0];
    const addSound = (name, options) => {
        const obj = {name, dataFormat: snd.dataFormat, asset: snd.asset, assetId: snd.assetId, md5: snd.md5,
            rate: snd.rate, sampleCount: snd.sampleCount};
        return vm.addSound(obj, stage.id, options).then(() => obj);
    };

    t.notOk((await add('旧作品里加的')).folder, '舞台清单里没有「背景」：新背景放根下');
    t.notOk((await addSound('旧作品里的声音')).folder, '舞台清单里没有「声音」：新声音放根下');

    vm.setTargetFolders(stage.id, STAGE_DEFAULT_FOLDERS.slice());
    t.equal((await add('新背景')).folder, '背景', '有「背景」文件夹：新背景默认进去');
    t.equal((await add('根下的', '')).folder, '', '写明空串的放根下');
    t.equal((await add('指定的', '别处')).folder, '别处', '写了文件夹的照写的放');
    t.notOk((await add('远程来的', undefined, true)).folder, '协作远程来的不动');
    t.equal((await addSound('新声音')).folder, '声音', '有「声音」文件夹：新声音默认进去');
    t.notOk((await addSound('远程的声音', {origin: 'remote'})).folder, '远程来的声音不动');
    t.ok(stage.sprite.costumes.every(c => c.folder !== '造型'), '舞台不用角色的「造型」');

    // 只留「声音」：背景放根下，声音照旧进去
    vm.setTargetFolders(stage.id, ['声音']);
    t.notOk((await add('删了背景文件夹之后')).folder, '「背景」删了就放根下');
    t.equal((await addSound('还在的声音文件夹')).folder, '声音');
    vm.setTargetFolders(stage.id, []);
    t.notOk((await addSound('都删了')).folder, '「声音」删了就放根下');

    // 存出去再读回来：舞台的清单和背景的 folder 都在
    vm.setTargetFolders(stage.id, STAGE_DEFAULT_FOLDERS.slice());
    await add('存盘前');
    const saved = JSON.parse(vm.toJSON()).targets.find(target => target.isStage);
    t.same(saved.gandi.folders, ['背景', '声音']);
    t.equal(saved.costumes.find(c => c.name === '存盘前').folder, '背景');
    t.end();
});

test('新建场景的舞台带着 JSON 里写的默认文件夹；复制场景跟原件一致', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const stageJson = JSON.parse(vm.toJSON()).targets.find(target => target.isStage);
    // 编辑器的 blankStage() 就是这个形状：gandi.folders（只有「背景」）+ autoFolders + 背景的 folder
    const blank = Object.assign({}, stageJson, {
        variables: {},
        lists: {},
        broadcasts: {},
        gandi: {folders: [STAGE_DEFAULT_FOLDERS[0]], autoFolders: ['sound']},
        costumes: stageJson.costumes.map(c => Object.assign({}, c, {folder: STAGE_DEFAULT_FOLDERS[0]}))
    });
    const scenes = vm.runtime.scenes;
    const id = await vm.addScene('关卡', blank);
    const made = scenes.targetsOfScene(scenes.get(id)).find(target => target.isStage);
    t.same(made.folders, ['背景'], '还没有声音，不建「声音」');
    t.same(made.autoFolders, ['sound']);
    t.ok(made.sprite.costumes.length > 0 && made.sprite.costumes.every(c => c.folder === '背景'), '初始背景在「背景」里');
    t.same(vm.runtime.getTargetForStage().folders, [], '原来那个场景的舞台没被动');

    const copyId = await vm.duplicateScene(id);
    const copy = scenes.targetsOfScene(scenes.get(copyId)).find(target => target.isStage);
    t.same(copy.folders, ['背景'], '副本的清单和原件一样');
    t.same(copy.autoFolders, ['sound'], '副本带着记号');
    t.ok(copy.sprite.costumes.every(c => c.folder === '背景'));
    t.notEqual(copy.folders, made.folders, '清单是各自的一份');

    // 切过去之后（舞台在场上）新背景默认进「背景」
    vm.switchScene(id);
    const base = made.sprite.costumes[0];
    const obj = {name: '又一张', dataFormat: base.dataFormat, asset: base.asset, assetId: base.assetId, md5: base.md5,
        rotationCenterX: 0, rotationCenterY: 0, bitmapResolution: base.bitmapResolution};
    await vm.addCostume(obj.md5, obj, made.id);
    t.equal(obj.folder, '背景');
    t.end();
});

test('.sprite3 往返：folder / folders / 造型 folder 随角色走，带版本号', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    vm.setSpriteFolder(sprite.id, '敌人');
    vm.setCostumeFolder(sprite.id, sprite.sprite.costumes[0].id, '走路');
    vm.setTargetFolders(sprite.id, ['走路', '空的']);
    const buffer = await vm.exportSprite(sprite.id, 'nodebuffer');
    const zipped = await JSZip.loadAsync(buffer);
    const json = JSON.parse(await zipped.file('sprite.json').async('string'));
    t.equal(json.gandi.treeVersion, TREE_VERSION);
    t.equal(json.gandi.folder, '敌人');
    t.same(json.gandi.folders, ['走路', '空的']);
    t.equal(json.costumes[0].folder, '走路');

    const vm2 = makeTestVM();
    await vm2.loadProject(readFileToBuffer(DEFAULT_SB3));
    await vm2.addSprite(buffer);
    const imported = vm2.runtime.targets.filter(target => !target.isStage).pop();
    t.equal(imported.folder, '敌人');
    t.same(imported.folders, ['走路', '空的']);
    t.equal(imported.sprite.costumes[0].folder, '走路');
    t.end();
});

test('旧 .sprite3（名字里带前缀）导入时 name 原样，folder 现算；它自己的脚本引用不动', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    const buffer = await vm.exportSprite(sprite.id, 'nodebuffer');
    const zipped = await JSZip.loadAsync(buffer);
    const json = JSON.parse(await zipped.file('sprite.json').async('string'));
    delete json.gandi;
    json.name = 'UI//鼠标指针';
    json.costumes[0].name = '走//左';
    json.blocks = scriptBlocks({
        costume: '走//左', sound: 'Meow', backdrop: 'x', goto: '_mouse_', clone: '_myself_', of: '_stage_'
    });
    zipped.file('sprite.json', JSON.stringify(json));
    const legacy = await zipped.generateAsync({type: 'nodebuffer'});
    await vm.addSprite(legacy);
    const added = vm.runtime.targets.filter(target => !target.isStage).pop();
    t.equal(added.getName(), 'UI//鼠标指针');
    t.equal(added.folder, 'UI');
    t.equal(added.sprite.costumes[0].name, '走//左');
    t.equal(added.sprite.costumes[0].folder, '走');
    t.equal(added.blocks._blocks.swm.fields.COSTUME.value, '走//左');
    t.end();
});

test('引擎层认的造型全名：folder 各级用 // 连上名字，和作品里存的键一样', t => {
    t.equal(pathNameOf({name: '1', folder: '走/左'}), '走//左//1');
    t.equal(pathNameOf({name: '1'}), '1');
    t.equal(pathNameOf({name: '1', folder: ''}), '1');
    t.same(normalizeFolders(['a/b/c', 'a/x', '', ' b ']), ['a', 'a/b', 'a/b/c', 'a/x', 'b']);
    t.end();
});

test('版本 2 作品还原：引擎存档里逐造型数据的键跟着回到旧全名', t => {
    const stage = {isStage: true, name: 'Stage', costumes: [{name: 'bg'}], sounds: [], blocks: {}};
    const sprite = {
        id: 'e1',
        isStage: false,
        name: 'hero',
        blocks: {},
        costumes: [{name: 'x'}, {name: 'x 2', folder: 'a'}],
        sounds: [],
        extensionStorage: {'gandi3.engine': {marks: ['a'], costumes: {'a//x 2': {items: {hull: []}}}, objects: {}}}
    };
    const json = {
        targets: [stage, sprite],
        monitors: [],
        gandi: {treeVersion: 2, aliases: {costume: {e1: {'a//x': 'x 2'}}}}
    };
    migrateLegacyFolders(json);
    t.same(sprite.costumes.map(c => [c.name, c.folder || '']), [['x', ''], ['a//x', 'a']]);
    const rows = sprite.extensionStorage['gandi3.engine'].costumes;
    t.ok(rows['a//x'], '键回到旧全名（folder//显示名）');
    t.notOk(rows['a//x 2']);
    t.equal(json.gandi.treeVersion, TREE_VERSION);
    t.notOk(json.gandi.aliases);
    t.end();
});

test('版本 2 作品还原：监视器和瓦片地图引用的名字也改回去', t => {
    const json = {
        targets: [
            {isStage: true, name: 'Stage', costumes: [], sounds: [], blocks: {}},
            {
                id: 't1',
                isStage: false,
                name: '层',
                blocks: {},
                costumes: [{name: '块', folder: '图'}],
                sounds: [],
                gandi: {tilemap: {tilesets: [{costumeName: '块'}], maps: [{layers: [{above: '层'}]}]}}
            }
        ],
        monitors: [{id: 'm', spriteName: '层', params: {OBJECT: '层'}}],
        gandi: {treeVersion: 2, aliases: {sprite: {'地图//层': '层'}, costume: {t1: {'图//块': '块'}}}}
    };
    migrateLegacyFolders(json);
    t.equal(json.targets[1].name, '地图//层');
    t.equal(json.monitors[0].spriteName, '地图//层');
    t.equal(json.monitors[0].params.OBJECT, '地图//层');
    t.equal(json.targets[1].gandi.tilemap.tilesets[0].costumeName, '图//块');
    t.equal(json.targets[1].gandi.tilemap.maps[0].layers[0].above, '地图//层');
    t.end();
});

test('多场景作品：每个场景各迁各的，name 都不改', async t => {
    const json = await legacyProject();
    const second = JSON.parse(JSON.stringify({
        id: 'scene2',
        name: '第二关',
        targets: [json.targets[0], json.targets[2]].map(target => Object.assign({}, target, {layerOrder: target.isStage ? 0 : 1})),
        monitors: []
    }));
    json.scenes = [{id: 'scene1', name: '第一关'}, second];
    migrateLegacyFolders(json);
    t.equal(second.targets[1].name, 'B//怪物');
    t.equal(second.targets[1].gandi.folder, 'B');
    t.notOk(json.gandi.aliases);
    t.end();
});

test('每层的手动顺序：规范化、通知、随作品往返、随角色复制和 .sprite3 走', async t => {
    t.same(normalizeOrder(null), {});
    t.same(normalizeOrder({'': ['c:a', 'c:a', 'bad', 7, 'f:图'], ' a / b ': ['p:1'], '空': [], '坏': 'x'}),
        {'': ['c:a', 'f:图'], 'a/b': ['p:1']}, '去重、丢掉认不出的、路径规范、空层不留');

    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    const stage = vm.runtime.getTargetForStage();
    t.same(sprite.order, {}, '旧作品没有记录：每层都按默认规则');
    t.notOk(JSON.parse(vm.toJSON()).targets.some(target => target.gandi && target.gandi.order), '没排过就不写');

    const events = [];
    vm.runtime.on('TARGET_SIMPLE_PROPERTY_CHANGED', list => events.push(...list));
    const ids = sprite.sprite.costumes.map(c => `c:${c.id}`);
    const order = {'': ['f:图', ...ids.slice().reverse()], '图': ['x:文件']};
    t.equal(vm.setTargetOrder(sprite.id, order), true);
    t.equal(vm.setTargetOrder(sprite.id, order), false, '没变就不算改');
    t.ok(events.some(([id, props]) => id === sprite.id && props.order), '通知出去（协作和 folders 走同一条路）');
    vm.setTargetOrder(stage.id, {'': [`s:${sprite.id}`]});
    t.same(sprite.sprite.costumes.map(c => `c:${c.id}`), ids, '只是显示顺序，不动造型数组');

    const saved = JSON.parse(vm.toJSON());
    t.same(saved.targets.find(target => target.name === sprite.getName()).gandi.order, order);
    t.same(saved.targets.find(target => target.isStage).gandi.order, {'': [`s:${sprite.id}`]});

    await vm.duplicateSprite(sprite.id);
    const twin = vm.runtime.targets.filter(target => !target.isStage).pop();
    t.same(twin.order, order, '副本带着顺序');
    t.notEqual(twin.order, sprite.order, '各自的一份');

    const vm2 = makeTestVM();
    await vm2.loadProject(await vm.saveProjectSb3('arraybuffer'));
    const loaded = vm2.runtime.targets.find(target => target.getName() === sprite.getName());
    t.same(loaded.order, order, '作品往返后顺序还在');
    t.same(loaded.sprite.costumes.map(c => `c:${c.id}`), ids, '造型 id 往返不变，顺序里的 key 还对得上');
    t.same(vm2.runtime.getTargetForStage().order, {'': [`s:${loaded.id}`]}, '角色 id 往返不变');

    const vm3 = makeTestVM();
    await vm3.loadProject(readFileToBuffer(DEFAULT_SB3));
    await vm3.addSprite(await vm.exportSprite(sprite.id, 'nodebuffer'));
    const imported = vm3.runtime.targets.filter(target => !target.isStage).pop();
    t.same(imported.order, order, '.sprite3 带着顺序');

    vm.setTargetOrder(sprite.id, {});
    t.notOk((JSON.parse(vm.toJSON()).targets.find(target => target.name === sprite.getName()).gandi || {}).order, '清空就不再写');
    t.end();
});

test('读到的作品文件就是 decoder 能读的 JSON（防止测试自己写坏）', async t => {
    const buffer = await pack(await legacyProject());
    const zipped = await JSZip.loadAsync(buffer);
    t.ok(JSON.parse(decoder.decode(await zipped.file('project.json').async('uint8array'))).targets.length);
    t.end();
});
