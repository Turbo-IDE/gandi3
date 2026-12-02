const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');

/*
 * 场景画面（engine/scene-view.js）：角色把另一个场景的实时画面当造型穿。
 *
 * 渲染器是假的，但记账是真的：主绘制表、离屏组、场景画面皮肤、谁穿着哪张皮肤；
 * sceneSkinPoint 照真渲染器的几何换算（位置、大小、方向、镜头），pickOffstage 按方框点选。
 * 像素（画面画出来对不对、裁切）在浏览器探针里验。
 */
if (typeof global.document === 'undefined') global.document = {hidden: true};

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');
const GROUPS = ['background', 'video', 'pen', 'sprite'];
const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const originals = vm => vm.runtime.scenes.allOriginalTargets();

const stubStorage = vm => {
    const known = new Map();
    originals(vm).forEach(target => {
        target.sprite.costumes.concat(target.sprite.sounds).forEach(item => {
            if (item.asset) known.set(item.asset.assetId, item.asset);
        });
    });
    vm.runtime.storage.load = (assetType, md5) => Promise.resolve(known.get(md5) || null);
};

const emptyStageJSON = vm => Object.assign(
    {},
    JSON.parse(vm.toJSON()).targets.find(target => target.isStage),
    {variables: {}, lists: {}, broadcasts: {}}
);

/**
 * 记账的渲染器。每个角色当作 100×100 的方块（大小 100% 时），舞台 480×360。
 * @returns {object} 假渲染器
 */
const makeRenderer = () => {
    let nextDrawable = 1;
    let nextSkin = 1000;
    const list = [];
    const offstage = new Map();
    const groupOf = new Map();
    const skins = new Map();
    let target = null;
    const rank = id => GROUPS.indexOf(groupOf.get(id));
    const insert = (arr, id) => {
        let i = 0;
        while (i < arr.length && rank(arr[i]) <= rank(id)) i++;
        arr.splice(i, 0, id);
    };
    const where = id => {
        const d = impl._allDrawables[id];
        return d ? (d._offstageKey === null ? list : offstage.get(d._offstageKey)) : null;
    };
    const impl = {
        list,
        offstage,
        skins,
        _allDrawables: {},
        _nativeSize: [480, 360],
        _xLeft: -240,
        _yTop: 180,
        _gl: {canvas: {clientWidth: 480, clientHeight: 360}},
        createDrawable (group) {
            const id = nextDrawable++;
            this._allDrawables[id] = {
                _visible: true, _leader: null, _offstageKey: null, skinId: null,
                position: [0, 0], direction: 90, scale: [100, 100],
                getVisible () {
                    return this._visible;
                }
            };
            groupOf.set(id, group);
            if (target !== null && offstage.has(target)) {
                this._allDrawables[id]._offstageKey = target;
                insert(offstage.get(target), id);
            } else {
                insert(list, id);
            }
            return id;
        },
        destroyDrawable (id) {
            const arr = where(id);
            if (arr) {
                const i = arr.indexOf(id);
                if (i !== -1) arr.splice(i, 1);
            }
            delete this._allDrawables[id];
            groupOf.delete(id);
        },
        createOffstageGroup (key) {
            if (!offstage.has(key)) offstage.set(key, []);
        },
        destroyOffstageGroup (key) {
            const arr = offstage.get(key);
            if (!arr) return;
            arr.slice().forEach(id => this.moveDrawableOnstage(id));
            offstage.delete(key);
        },
        hasOffstageGroup: key => offstage.has(key),
        setDrawableTargetGroup (key) {
            target = key;
        },
        offstageKeyOf (id) {
            const d = this._allDrawables[id];
            return d ? d._offstageKey : null;
        },
        moveDrawableOffstage (id, key) {
            const d = this._allDrawables[id];
            if (!d || !offstage.has(key)) return;
            const arr = where(id);
            arr.splice(arr.indexOf(id), 1);
            d._offstageKey = key;
            insert(offstage.get(key), id);
        },
        offstageDrawablesOf: key => (offstage.get(key) || []).slice(),
        moveDrawableOnstage (id) {
            const d = this._allDrawables[id];
            if (!d || d._offstageKey === null) return;
            const arr = where(id);
            arr.splice(arr.indexOf(id), 1);
            d._offstageKey = null;
            insert(list, id);
        },
        createSceneSkin (key, options) {
            const id = nextSkin++;
            const opts = options || {};
            skins.set(id, {key, camera: Object.assign({x: 0, y: 0, zoom: 1}, opts.camera || {}),
                source: typeof opts.source === 'number' ? opts.source : null,
                maskSkinId: typeof opts.maskSkinId === 'number' ? opts.maskSkinId : null});
            return id;
        },
        updateSceneSkin (id, changes) {
            const skin = skins.get(id);
            if (!skin) return;
            if (Object.prototype.hasOwnProperty.call(changes, 'key')) skin.key = changes.key;
            if (changes.camera) Object.assign(skin.camera, changes.camera);
            if (typeof changes.source === 'number') skin.source = changes.source;
            if (Object.prototype.hasOwnProperty.call(changes, 'maskSkinId')) skin.maskSkinId = changes.maskSkinId;
        },
        destroySkin (id) {
            skins.delete(id);
        },
        updateDrawableSkinId (id, skinId) {
            if (this._allDrawables[id]) this._allDrawables[id].skinId = skinId;
        },
        updateDrawablePosition (id, position) {
            if (this._allDrawables[id]) this._allDrawables[id].position = position.slice();
        },
        updateDrawableDirectionScale (id, direction, scale) {
            const d = this._allDrawables[id];
            if (!d) return;
            d.direction = direction;
            d.scale = scale.slice();
        },
        updateDrawableVisible (id, visible) {
            if (this._allDrawables[id]) this._allDrawables[id]._visible = visible;
        },
        getDrawableOrder (id) {
            const arr = where(id);
            return arr ? arr.indexOf(id) : -1;
        },
        setDrawableOrder (id, order, group, relative) {
            const arr = where(id);
            if (!arr) return null;
            const old = arr.indexOf(id);
            arr.splice(old, 1);
            let index = relative ? old + order : order;
            index = Math.max(0, Math.min(index, arr.length));
            arr.splice(index, 0, id);
            return index;
        },
        /** 照 RenderWebGL.sceneSkinPoint：舞台点 → 角色局部 (0..1) → 被看场景的舞台坐标。 */
        sceneSkinPoint (id, x, y) {
            const d = this._allDrawables[id];
            const skin = d && skins.get(d.skinId);
            if (!skin) return null;
            const base = skin.source === null ? skin : skins.get(skin.source);
            const w = 480 * d.scale[0] / 100;
            const h = 360 * d.scale[1] / 100;
            const a = (90 - d.direction) * Math.PI / 180;
            const dx = x - d.position[0];
            const dy = y - d.position[1];
            // 逆着角色的方向转回去
            const lx = (dx * Math.cos(a)) + (dy * Math.sin(a));
            const ly = (-dx * Math.sin(a)) + (dy * Math.cos(a));
            const u = (lx / w) + 0.5;
            const v = 0.5 - (ly / h);
            const zoom = base.camera.zoom;
            return {
                x: base.camera.x + ((u - 0.5) * 480 / zoom),
                y: base.camera.y - ((v - 0.5) * 360 / zoom),
                inside: d._visible && u >= 0 && u <= 1 && v >= 0 && v <= 1
            };
        },
        /** 角色是 100×100 的方块（按大小缩放），舞台铺满。最上面那个。 */
        pickOffstage (key, x, y) {
            const arr = offstage.get(key) || [];
            for (let i = arr.length - 1; i >= 0; i--) {
                const d = this._allDrawables[arr[i]];
                if (!d._visible) continue;
                if (groupOf.get(arr[i]) === 'background') return arr[i];
                const half = 50 * d.scale[0] / 100;
                if (Math.abs(x - d.position[0]) <= half && Math.abs(y - d.position[1]) <= half) return arr[i];
            }
            return -1;
        },
        pick () {
            return list.length ? list[list.length - 1] : -1;
        },
        getFencedPositionOfDrawable: (id, position) => position,
        getCurrentSkinSize: () => [100, 100],
        draw: () => undefined
    };
    return new Proxy(impl, {
        get: (obj, key) => (key in obj ? obj[key] : () => undefined)
    });
};

/**
 * 两个场景：主场景（A，前台）有一只角色当「屏幕」，关卡二（B）有一只角色。
 * @returns {Promise.<object>} 夹具
 */
const makeFixture = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    await settle();
    stubStorage(vm);
    const runtime = vm.runtime;
    await vm.extensionManager.loadExtensionURL('gandiScene');
    await settle();
    const scenes = runtime.scenes;
    const sceneA = scenes.currentId;
    const screen = runtime.targets.find(t => !t.isStage);
    const sceneB = await vm.addScene('关卡二', emptyStageJSON(vm));
    await settle();
    await vm.copySpriteToScene(screen.id, sceneB);
    await settle();
    const hero = scenes.get(sceneB).targets.find(t => !t.isStage);
    // 无头装载没有渲染器，造型没有皮肤：给一个假的皮肤号，裁切才有东西可认
    originals(vm).forEach(target => target.sprite.costumes.forEach((costume, i) => {
        if (typeof costume.skinId !== 'number') costume.skinId = 500 + i;
    }));
    const renderer = makeRenderer();
    vm.attachRenderer(renderer);
    runtime.targets.forEach(t => t.attachToStage());
    return {vm, runtime, scenes, views: scenes.views, renderer, sceneA, sceneB, screen, hero,
        ext: runtime.ext_gandiScene};
};

const skinOf = (renderer, target) => renderer._allDrawables[target.drawableID].skinId;
const stageB = (scenes, sceneB) => scenes.stageOfScene(scenes.get(sceneB));

test('穿上：后台场景在离屏组里，角色穿画面皮肤；还原：穿回造型，组留着（场景还在跑）', async t => {
    const {vm, scenes, views, renderer, sceneB, screen, hero} = await makeFixture();
    const costumeSkin = skinOf(renderer, screen);
    vm.startScene(sceneB, {fireHats: false});
    t.ok(renderer.offstage.has(sceneB), '后台场景一进场就有离屏组（没人看也有）');
    t.type(hero.drawableID, 'number', '后台场景的角色有 drawable：扩展、碰撞都靠它');

    views.show(screen, sceneB, {mask: false, input: 'view'});
    t.equal(renderer.offstageKeyOf(hero.drawableID), sceneB, '……在离屏组里');
    t.notOk(renderer.list.includes(hero.drawableID), '不在主绘制表里');
    t.equal(renderer.offstageKeyOf(stageB(scenes, sceneB).drawableID), sceneB, '它的舞台也在');
    const skin = skinOf(renderer, screen);
    t.ok(renderer.skins.has(skin), '屏幕穿着一张场景画面皮肤');
    t.equal(renderer.skins.get(skin).key, sceneB, '画的是离屏组 B');

    screen.setCostume(screen.currentCostume);
    t.equal(skinOf(renderer, screen), skin, '换造型不会把画面冲掉');

    views.restore(screen);
    t.equal(skinOf(renderer, screen), costumeSkin, '穿回原造型');
    t.notOk(renderer.skins.has(skin), '皮肤销毁了');
    t.ok(renderer.offstage.has(sceneB), '没人看了，场景还在跑：离屏组留着（只是不画）');
    t.equal(renderer.offstageKeyOf(hero.drawableID), sceneB, '角色仍在离屏组里');
    vm.stopScene(sceneB);
    t.notOk(renderer.offstage.has(sceneB), '场景停了（回休眠）：组收掉');
    t.equal(hero.drawableID, null, '休眠场景没有 drawable');
    t.equal(hero.renderer, null, 'renderer 与 drawableID 一起是 null');
    t.end();
});

test('引用计数：两个角色看同一个场景同一个镜头共用一张皮肤；都不看了才销毁皮肤', async t => {
    const {vm, runtime, views, renderer, sceneB, screen} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    const clone = screen.makeClone();
    runtime.addTarget(clone);
    views.show(screen, sceneB, {});
    views.show(clone, sceneB, {});
    t.equal(skinOf(renderer, screen), skinOf(renderer, clone), '共用一张');
    t.equal(views.count(sceneB), 2);

    views.setCamera(clone, 50, 0, 2);
    t.not(skinOf(renderer, screen), skinOf(renderer, clone), '镜头不同就各一张');
    t.same(renderer.skins.get(skinOf(renderer, clone)).camera, {x: 50, y: 0, zoom: 2}, '镜头交给了渲染器');

    views.restore(screen);
    t.ok(renderer.skins.has(skinOf(renderer, clone)), '还有一个在看：它那张皮肤还在');
    views.restore(clone);
    t.equal(renderer.skins.size, 0, '没人看了：皮肤全部销毁');
    t.ok(renderer.offstage.has(sceneB), '场景还在跑：离屏组留着');
    t.end();
});

test('按造型裁切：每个角色一张，来源是共用的那张，裁切用当前造型；换造型跟着换', async t => {
    const {vm, views, renderer, sceneB, screen} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    const costumeSkin = skinOf(renderer, screen);
    views.show(screen, sceneB, {mask: true});
    const own = renderer.skins.get(skinOf(renderer, screen));
    t.type(own.source, 'number', '裁切那张有来源');
    t.equal(own.maskSkinId, costumeSkin, '裁切用当前造型');
    const next = (screen.currentCostume + 1) % screen.sprite.costumes.length;
    screen.setCostume(next);
    t.equal(own.maskSkinId, screen.sprite.costumes[next].skinId, '换造型：裁切跟着换');
    views.setCamera(screen, 10, 10, 1);
    t.equal(renderer.skins.get(own.source).camera.x, 10, '改镜头：来源换成新镜头那张');
    views.restore(screen);
    t.equal(renderer.skins.size, 0, '两张都销毁');
    t.end();
});

test('停止 / 绿旗：全部还原，不存进作品', async t => {
    const {vm, runtime, views, renderer, sceneB, screen} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    const costumeSkin = skinOf(renderer, screen);
    views.show(screen, sceneB, {input: 'play'});
    const json = JSON.parse(vm.toJSON());
    t.notOk(JSON.stringify(json).includes('_sceneView'), '存档里没有它');
    runtime.stopAll();
    t.equal(screen._sceneView, null);
    t.equal(skinOf(renderer, screen), costumeSkin, '停止后穿回造型');
    t.equal(views.viewers.size, 0);
    t.equal(renderer.skins.size, 0);
    t.end();
});

test('克隆体：被看场景里新建的克隆体也进离屏组；看客的克隆体接着看', async t => {
    const {vm, runtime, views, renderer, sceneB, screen, hero} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    views.show(screen, sceneB, {});
    const heroClone = hero.makeClone();
    runtime.addTarget(heroClone);
    t.type(heroClone.drawableID, 'number', '被看场景的克隆体有 drawable');
    t.equal(renderer.offstageKeyOf(heroClone.drawableID), sceneB, '……在离屏组里');
    t.notOk(renderer.list.includes(heroClone.drawableID), '不在主画面上');

    const screenClone = screen.makeClone();
    runtime.addTarget(screenClone);
    t.equal(skinOf(renderer, screenClone), skinOf(renderer, screen), '看客的克隆体也穿着画面');
    t.equal(views.count(sceneB), 2);
    runtime.disposeTarget(screenClone);
    t.equal(views.count(sceneB), 1, '克隆体删掉：不再算它');
    t.end();
});

test('被看场景切成前台：drawable 回到主绘制表；老前台进离屏组', async t => {
    const {vm, scenes, views, renderer, sceneA, sceneB, screen, hero} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    views.show(screen, sceneB, {});
    // 关卡二里的英雄也看主场景（互相看）
    views.show(hero, sceneA, {});
    vm.showScene(sceneB);
    t.equal(scenes.currentId, sceneB);
    t.type(hero.drawableID, 'number');
    t.equal(renderer.offstageKeyOf(hero.drawableID), null, '新前台在主绘制表里');
    t.ok(renderer.list.includes(hero.drawableID));
    t.notOk(renderer.offstage.has(sceneB), '它的离屏组收掉了');
    t.type(screen.drawableID, 'number', '老前台转到后台：还有 drawable');
    t.equal(renderer.offstageKeyOf(screen.drawableID), sceneA, '……在离屏组里');
    t.equal(renderer.skins.get(skinOf(renderer, hero)).key, sceneA, '英雄看的是离屏组 A');
    t.equal(renderer.skins.get(skinOf(renderer, screen)).key, null, '屏幕看的是前台（主绘制表）');

    views.restore(hero);
    t.equal(renderer.offstageKeyOf(screen.drawableID), sceneA, '没人看老前台了：drawable 仍在离屏组（它还在后台跑）');
    t.end();
});

test('休眠的场景：空白；进场之后自动有画面', async t => {
    const {vm, views, renderer, sceneB, screen, hero} = await makeFixture();
    views.show(screen, sceneB, {});
    t.notOk(renderer.offstage.has(sceneB), '休眠场景没有离屏组（画面是空的）');
    t.equal(renderer.skins.get(skinOf(renderer, screen)).key, sceneB, '皮肤认的是 B 那一组（还不存在，画出来是空的）');
    vm.startScene(sceneB, {fireHats: false});
    t.ok(renderer.offstage.has(sceneB), '进场：建了离屏组');
    t.equal(renderer.offstageKeyOf(hero.drawableID), sceneB);
    vm.stopScene(sceneB);
    t.notOk(renderer.offstage.has(sceneB), '停掉（回休眠）：组收掉');
    t.equal(hero.drawableID, null);
    t.end();
});

test('积木穿画面：被看的场景没在运行就像点了它的绿旗一样启动，「当绿旗被点击」只在那个场景里跑', async t => {
    const {vm, runtime, scenes, ext, renderer, sceneB, screen, hero} = await makeFixture();
    const flag = target => {
        target.blocks.createBlock({id: `flag-${target.id}`, opcode: 'event_whenflagclicked', inputs: {}, fields: {},
            next: null, parent: null, shadow: false, topLevel: true});
        target.blocks.resetCache();
    };
    flag(hero);
    flag(screen);
    t.equal(scenes.get(sceneB).state, 'dormant', '开始时 B 在休眠');
    runtime.threads.length = 0;
    runtime.threadMap.clear();
    ext.showSceneAsCostume({SCENE: sceneB, MASK: 'none', INPUT: 'view'}, {target: screen});
    t.equal(scenes.get(sceneB).state, 'live', 'B 被拉起来了');
    t.ok(renderer.offstage.has(sceneB), '有画面（离屏组）');
    const started = runtime.threads.map(th => th.target.id);
    t.ok(started.includes(hero.id), 'B 里的「当绿旗被点击」跑了');
    t.notOk(started.includes(screen.id), '前台场景的「当绿旗被点击」不跑');

    runtime.threads.length = 0;
    runtime.threadMap.clear();
    ext.runScene({SCENE: sceneB, MODE: 'restart'});
    t.equal(scenes.get(sceneB).state, 'live', '「在后台运行场景 … 从头开始」：正在跑的先停掉再从头起');
    t.ok(runtime.threads.some(th => th.target.id === hero.id), '又发了一次绿旗');
    t.doesNotThrow(() => ext.runScene({SCENE: scenes.currentId, MODE: 'restart'}), '对前台场景什么都不做，不抛');
    runtime.threads.length = 0;
    runtime.threadMap.clear();
    ext.runScene({SCENE: sceneB});
    t.notOk(runtime.threads.some(th => th.target.id === hero.id), '老作品没有 MODE：保持进度，不重发绿旗');
    t.end();
});

test('积木：四块都在新组里，舞台不能用，参数照菜单走，不抛', async t => {
    const {vm, ext, views, renderer, sceneB, screen} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    const info = ext.getInfo();
    const opcodes = ['showSceneAsCostume', 'setSceneViewInput', 'setSceneViewCamera', 'restoreCostume'];
    const groupAt = info.blocks.findIndex(e => e === `---${ext.t('group.view')}|fold-closed`);
    t.ok(groupAt > 0, '有「场景画面」组');
    opcodes.forEach((op, i) => {
        const block = info.blocks[groupAt + 1 + i];
        t.equal(block.opcode, op, `${op} 在组里`);
        t.same(block.filter, ['sprite'], `${op} 只给角色`);
    });
    const show = info.blocks.find(e => e.opcode === 'showSceneAsCostume');
    t.equal(show.arguments.INPUT.defaultValue, 'view', '默认只看画面');
    t.same(ext.getViewInputMenuItems().map(i => i.value), ['view', 'play']);
    t.same(ext.getViewMaskMenuItems().map(i => i.value), ['none', 'mask']);

    const util = {target: screen};
    ext.showSceneAsCostume({SCENE: sceneB, MASK: 'mask', INPUT: 'view'}, util);
    t.equal(screen._sceneView.mask, true);
    t.equal(screen._sceneView.input, 'view');
    ext.setSceneViewInput({INPUT: 'play'}, util);
    t.equal(screen._sceneView.input, 'play');
    ext.setSceneViewInput({INPUT: '只看画面'}, util);
    t.equal(screen._sceneView.input, 'view', '中文值也认');
    ext.setSceneViewCamera({X: 10, Y: -20, ZOOM: 200}, util);
    t.same(screen._sceneView.camera, {x: 10, y: -20, zoom: 2}, '缩放按百分数');
    ext.setSceneViewCamera({X: 0, Y: 0, ZOOM: 0}, util);
    t.equal(screen._sceneView.camera.zoom, 1, '缩放 0 当 100%');
    ext.restoreCostume({}, util);
    t.equal(screen._sceneView, null);
    t.doesNotThrow(() => ext.showSceneAsCostume({SCENE: '不存在', MASK: 'none', INPUT: 'view'}, util), '找不到场景不抛');
    t.doesNotThrow(() => ext.restoreCostume({}, util), '没在看也不抛');
    t.doesNotThrow(() => ext.setSceneViewCamera({X: 1, Y: 1, ZOOM: 1}, util), '没在看时改镜头不抛');
    const stage = vm.runtime.getTargetForStage();
    ext.showSceneAsCostume({SCENE: sceneB, MASK: 'none', INPUT: 'view'}, {target: stage});
    t.equal(stage._sceneView || null, null, '舞台不能穿');
    t.equal(views.viewers.size, 0);
    t.equal(renderer.skins.size, 0);
    t.end();
});

// ----------------------------------------------------------------------
// 输入
// ----------------------------------------------------------------------

const keyHats = (runtime, hero, screen) => {
    const fields = {KEY_OPTION: {name: 'KEY_OPTION', id: null, value: 'space'}};
    [hero, screen].forEach(target => {
        target.blocks.createBlock({id: `key-${target.id}`, opcode: 'event_whenkeypressed', inputs: {},
            fields, next: null, parent: null, shadow: false, topLevel: true});
        target.blocks.resetCache();
    });
    return () => {
        runtime.threads.length = 0;
        runtime.threadMap.clear();
        runtime.startInputHats('event_whenkeypressed', {KEY_OPTION: 'space'});
        return runtime.threads.map(thread => thread.target.id);
    };
};

test('键盘：可以操作时被看场景收按键 hat，只看画面时不收；用户自己打开的 receivesInput 还原时放回去', async t => {
    const {vm, runtime, scenes, views, sceneB, screen, hero} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    const press = keyHats(runtime, hero, screen);
    views.show(screen, sceneB, {input: 'view'});
    t.notOk(press().includes(hero.id), '只看画面：B 收不到');
    views.setInput(screen, 'play');
    t.ok(press().includes(hero.id), '可以操作：B 收得到');
    t.ok(press().includes(screen.id), '前台照收');
    views.setInput(screen, 'view');
    t.notOk(press().includes(hero.id), '切回只看画面：又收不到');
    t.notOk(scenes.get(sceneB).receivesInput, 'receivesInput 还原成关');

    vm.setSceneReceivesInput(sceneB, true);
    views.setInput(screen, 'play');
    views.restore(screen);
    t.ok(scenes.get(sceneB).receivesInput, '用户自己打开的，还原后仍是开');
    runtime.threads.length = 0;
    runtime.threadMap.clear();
    t.end();
});

/**
 * 在一个场景的上下文里读鼠标（就像那个场景的脚本在读）。
 * @param {object} runtime runtime
 * @param {object} scene 场景记录
 * @param {function} fn 读数
 * @returns {*} 读到的
 */
const inScene = (runtime, scene, fn) => {
    const previous = runtime._sceneCtx;
    runtime._sceneCtx = scene;
    try {
        return fn(runtime.ioDevices.mouse);
    } finally {
        runtime._sceneCtx = previous;
    }
};

const postMouse = (runtime, x, y, isDown) => {
    // 舞台坐标 → 画布像素（480×360 的画布）
    const data = {x: x + 240, y: 180 - y, canvasWidth: 480, canvasHeight: 360};
    if (typeof isDown === 'boolean') data.isDown = isDown;
    runtime.ioDevices.mouse.postData(data);
};

test('鼠标坐标：按角色的位置、大小、方向和镜头换算到被看场景的舞台坐标', async t => {
    const {vm, runtime, scenes, views, renderer, sceneB, screen} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    const B = scenes.get(sceneB);
    screen.setXY(100, 50);
    screen.setSize(50);
    screen.setDirection(90);
    views.show(screen, sceneB, {input: 'play'});
    t.equal(runtime.ioDevices.mouse._sceneViews, views, '有被看场景时鼠标挂上钩子');

    // 屏幕 240×180，中心在 (100, 50)。点它的中心 → B 的 (0, 0)；右上角 → B 的右上角
    postMouse(runtime, 100, 50);
    t.same(inScene(runtime, B, m => [m.getScratchX(), m.getScratchY()]), [0, 0], '中心对中心');
    postMouse(runtime, 100 + 60, 50 + 45);
    t.same(inScene(runtime, B, m => [m.getScratchX(), m.getScratchY()]), [120, 90], '缩成一半：偏 60 等于 B 里偏 120');
    t.same([runtime.ioDevices.mouse.getScratchX(), runtime.ioDevices.mouse.getScratchY()], [160, 95],
        '前台读到的还是真鼠标');

    views.setCamera(screen, 100, 0, 2);
    postMouse(runtime, 100 + 60, 50);
    t.same(inScene(runtime, B, m => [m.getScratchX(), m.getScratchY()]), [160, 0], '镜头放大两倍、中心挪到 100');

    views.setCamera(screen, 0, 0, 1);
    screen.setDirection(180);
    // 转了 90°（朝下）：屏幕的「右」现在在舞台的下面
    postMouse(runtime, 100, 50 - 60);
    const rotated = inScene(runtime, B, m => [m.getScratchX(), m.getScratchY()]);
    t.ok(Math.abs(rotated[0] - 120) < 1e-6 && Math.abs(rotated[1]) < 1e-6, `旋转：${rotated}`);

    // 指针离开画面：保持最后的位置，没按下
    postMouse(runtime, 100, 50 - 60, true);
    t.equal(inScene(runtime, B, m => m.getIsDown()), true, '在画面上按下：B 看到按下');
    postMouse(runtime, -200, -150, true);
    t.same(inScene(runtime, B, m => [m.getScratchX(), m.getScratchY(), m.getIsDown()]), [rotated[0], rotated[1], false],
        '离开画面：位置停在最后、没按下');
    postMouse(runtime, -200, -150, false);

    views.setInput(screen, 'view');
    postMouse(runtime, 100, 50);
    t.same(inScene(runtime, B, m => [m.getScratchX(), m.getScratchY(), m.getIsDown()]), [0, 0, false],
        '只看画面：B 的鼠标在 (0, 0)、没按下');

    const client = inScene(runtime, B, m => [m.getClientX(), m.getClientY()]);
    t.same(client, [240, 180], '画布坐标跟着换算（碰到鼠标指针用它）');
    views.restore(screen);
    t.equal(runtime.ioDevices.mouse._sceneViews, null, '没人看了：钩子摘掉');
    t.ok(renderer, 'renderer');
    t.end();
});

test('点击：可以操作时转给被看场景里点到的角色（没点到角色算它的舞台），只看画面时照常点到屏幕', async t => {
    const {vm, runtime, scenes, views, renderer, sceneB, screen, hero} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    hero.setXY(0, 0);
    screen.setXY(0, 0);
    screen.setSize(100);
    screen.setDirection(90);
    const clicked = [];
    runtime.on('SCRATCH3_SPRITE_CLICKED', target => clicked.push(target));
    // 主画面上点到的永远是最上面那个（屏幕）
    renderer.pick = () => screen.drawableID;

    views.show(screen, sceneB, {input: 'view'});
    postMouse(runtime, 0, 0, true);
    postMouse(runtime, 0, 0, false);
    t.same(clicked.map(c => c.id), [screen.id], '只看画面：点的是屏幕自己');

    clicked.length = 0;
    views.setInput(screen, 'play');
    postMouse(runtime, 0, 0, true);
    postMouse(runtime, 0, 0, false);
    t.same(clicked.map(c => c.id), [hero.id], '可以操作：点到 B 里的英雄，屏幕自己的不发');

    clicked.length = 0;
    postMouse(runtime, 200, 150, true);
    postMouse(runtime, 200, 150, false);
    t.same(clicked.map(c => c.id), [stageB(scenes, sceneB).id], '没点到角色：算点到 B 的舞台');
    views.restore(screen);
    t.end();
});

test('自己读 DOM 鼠标的社区积木（白猫的高级鼠标）：在被看场景里按虚拟鼠标回答，别处原样', async t => {
    const {vm, runtime, scenes, views, sceneB, screen} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    const B = scenes.get(sceneB);
    let domDown = true;
    runtime._primitives.WitCatMouse_when = () => domDown;
    runtime._primitives.WitCatMouse_mousewheel = () => 7;
    const when = runtime.getOpcodeFunction('WitCatMouse_when');
    const wheel = runtime.getOpcodeFunction('WitCatMouse_mousewheel');
    t.equal(runtime.getOpcodeFunction('WitCatMouse_when'), when, '同一个函数只包一次（编译产物缓存引用）');
    t.equal(runtime.getOpcodeFunction('looks_say'), runtime._primitives.looks_say, '别的积木不包');

    t.equal(inScene(runtime, B, () => when({key: '0'})), true, '没人看：照原样读真鼠标');
    screen.setXY(100, 50);
    screen.setSize(50);
    views.show(screen, sceneB, {input: 'view'});
    postMouse(runtime, 100, 50, true);
    t.equal(inScene(runtime, B, () => when({key: '0'})), false, '只看画面：被看场景读不到按下');
    t.equal(inScene(runtime, B, () => wheel({})), 0, '只看画面：滚轮是 0');
    t.equal(when({key: '0'}), true, '前台照样读真鼠标');

    views.setInput(screen, 'play');
    postMouse(runtime, 100, 50, true);
    t.equal(inScene(runtime, B, () => when({key: '0'})), true, '可以操作、指针在画面上按下：读到按下');
    t.equal(inScene(runtime, B, () => wheel({})), 7, '可以操作、指针在画面上：其余照原样');
    postMouse(runtime, -200, -150, true);
    t.equal(inScene(runtime, B, () => when({key: '0'})), false, '在画面外按下：被看场景读不到');
    postMouse(runtime, -200, -150, false);
    domDown = false;
    views.restore(screen);
    t.end();
});

test('编辑器切到正在后台运行的场景：换到前台接着跑，不停掉重来；原来的前台转后台', async t => {
    const {vm, scenes, sceneB} = await makeFixture();
    const sceneA = scenes.currentId;
    vm.startScene(sceneB, {fireHats: false});
    const stopped = [];
    const stop = scenes.stopScene.bind(scenes);
    scenes.stopScene = id => {
        stopped.push(id);
        return stop(id);
    };
    vm.switchScene(sceneB);
    t.equal(scenes.currentId, sceneB, 'B 到了前台');
    t.equal(scenes.editingId, sceneB, '编辑器也跟过去');
    t.equal(scenes.get(sceneA).state, 'live', 'A 转到后台接着跑');
    t.same(stopped, [], '谁都没被停掉');
    vm.switchScene(sceneA);
    t.equal(scenes.currentId, sceneA, '切回来同样只是换前台');
    t.equal(scenes.get(sceneB).state, 'live');
    t.end();
});

test('扩展改写的 onStopAll 在后台场景角色上抛错：停止照样做完，删场景不失败', async t => {
    const {vm, runtime, scenes, sceneB, hero} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    // 后台场景的角色现在有 drawable 了；扩展照样可能在别的没有 drawable 的角色上抛（休眠、装载中），这里直接摘掉模拟
    hero.renderer = null;
    hero.drawableID = null;
    const proto = Object.getPrototypeOf(hero);
    const original = proto.onStopAll;
    // 照「裁剪与混合」扩展的写法：直接摸 this.renderer
    proto.onStopAll = function () {
        this.renderer.updateDrawableClipBox(this.drawableID, null);
        original.call(this);
    };
    let cleared = 0;
    const clear = hero.clearEffects.bind(hero);
    hero.clearEffects = () => {
        cleared++;
        clear();
    };
    try {
        t.doesNotThrow(() => runtime.stopAll(), 'stopAll 不抛');
        t.equal(cleared, 1, '没改过的那份照样做了（清特效）');
        t.doesNotThrow(() => vm.deleteScene(scenes.currentId), '删掉前台场景不抛');
    } finally {
        proto.onStopAll = original;
    }
    t.end();
});

test('前后台互换：drawable 在离屏组和主绘制表之间挪，不销毁重建（扩展记在 drawable 上的东西留着）', async t => {
    const {vm, scenes, renderer, sceneA, sceneB, screen, hero} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    const heroId = hero.drawableID;
    const screenId = screen.drawableID;
    t.equal(renderer.offstageKeyOf(heroId), sceneB, '前提：后台场景在离屏组');
    vm.showScene(sceneB);
    t.equal(scenes.currentId, sceneB);
    t.equal(hero.drawableID, heroId, '换到前台：还是那个 drawable');
    t.equal(renderer.offstageKeyOf(heroId), null, '……挪进了主绘制表');
    t.equal(screen.drawableID, screenId, '老前台：还是那个 drawable');
    t.equal(renderer.offstageKeyOf(screenId), sceneA, '……挪进了自己的离屏组');
    vm.showScene(sceneA);
    t.equal(screen.drawableID, screenId, '换回来：还是那个');
    t.equal(renderer.offstageKeyOf(screenId), null);
    t.equal(hero.drawableID, heroId);
    t.equal(renderer.offstageKeyOf(heroId), sceneB);
    t.end();
});

test('每个场景一张画笔层：后台场景画在自己那张上（离屏组里），不画到舞台那张；换前台跟着换', async t => {
    const {vm, runtime, scenes, renderer, sceneA, sceneB, screen, hero} = await makeFixture();
    const Scratch3PenBlocks = require('../../src/extensions/scratch3_pen/index.js');
    const pen = new Scratch3PenBlocks(runtime);
    runtime.ext_pen = pen;
    const drawn = [];
    let nextPen = 900;
    renderer.createPenSkin = () => {
        const id = nextPen++;
        renderer._penSkinId = id;
        return id;
    };
    renderer.penPoint = id => drawn.push(['point', id]);
    renderer.penLine = id => drawn.push(['line', id]);
    renderer.penStamp = id => drawn.push(['stamp', id]);
    renderer.penClear = id => drawn.push(['clear', id]);

    vm.startScene(sceneB, {fireHats: false});
    pen._penDown(screen);
    const mainSkin = pen._penSkinId;
    t.same(drawn.pop(), ['point', mainSkin], '前台落笔画在舞台那张');

    pen._penDown(hero);
    const own = scenes.views.penSkinIfAny(sceneB);
    t.ok(own >= 0 && own !== mainSkin, '后台场景有了自己的一张');
    t.same(drawn.pop(), ['point', own], '后台落笔画在它自己那张，不碰舞台');
    t.equal(renderer._penSkinId, mainSkin, '渲染器记的「舞台那张」没被换走');
    const penDrawable = Object.keys(renderer._allDrawables).map(Number)
        .find(id => renderer._allDrawables[id].skinId === own);
    t.equal(renderer.offstageKeyOf(penDrawable), sceneB, '它的画笔 drawable 在 B 的离屏组里');

    pen._stamp(hero);
    t.same(drawn.pop(), ['stamp', own], '图章也是');
    runtime.withSceneContext(scenes.get(sceneB), () => pen.clear());
    t.same(drawn.pop(), ['clear', own], '后台的「全部擦除」只擦自己那张');

    vm.showScene(sceneB);
    t.equal(pen._penSkinId, own, '换到前台：舞台换上它在后台画的那张');
    t.equal(scenes.views.penSkinIfAny(sceneA), mainSkin, '老前台带走了原来舞台那张');
    t.notOk(drawn.some(d => d[0] === 'clear'), '换前台不清画笔（两边画的都留着）');
    pen._penDown(screen);
    t.same(drawn.pop(), ['point', mainSkin], 'A 转到后台后接着画在自己原来那张上');

    vm.showScene(sceneA);
    t.equal(pen._penSkinId, mainSkin, '换回来：舞台还是 A 的那张');
    t.equal(scenes.views.penSkinIfAny(sceneB), own, 'B 的那张跟着它回到后台');

    vm.stopScene(sceneB);
    t.equal(scenes.views.penSkinIfAny(sceneB), -1, '场景停了：它的画笔层扔掉');
    t.end();
});
