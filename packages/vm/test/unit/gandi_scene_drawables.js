const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');

/*
 * 场景脚本自己建的 drawable（「高级画笔 v2」CCWCanvasV2 这类扩展的画布）跟着场景藏起、放回。
 * 反馈 #616：战斗场景用画布画的血条，切到失败场景以后还留在画面上，失败场景里没有代码能擦掉它。
 *
 * 渲染器是假的，但图层表是真的：按组排、setDrawableOrder 照 RenderWebGL 的「先摘出来再插」。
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
 * 记账的渲染器：drawable 有可见性，图层表按组排。
 * @returns {object} 假渲染器
 */
const makeRenderer = () => {
    let next = 1;
    const list = [];
    const groupOf = new Map();
    const groupEnd = group => {
        const rank = GROUPS.indexOf(group);
        let i = 0;
        while (i < list.length && GROUPS.indexOf(groupOf.get(list[i])) <= rank) i++;
        return i;
    };
    const groupStart = group => {
        const rank = GROUPS.indexOf(group);
        let i = 0;
        while (i < list.length && GROUPS.indexOf(groupOf.get(list[i])) < rank) i++;
        return i;
    };
    const impl = {
        list,
        _allDrawables: {},
        createDrawable (group) {
            const id = next++;
            this._allDrawables[id] = {
                _visible: true,
                _leader: null,
                getVisible () {
                    return this._visible;
                }
            };
            groupOf.set(id, group);
            list.splice(groupEnd(group), 0, id);
            return id;
        },
        destroyDrawable (id) {
            delete this._allDrawables[id];
            const i = list.indexOf(id);
            if (i !== -1) list.splice(i, 1);
            groupOf.delete(id);
        },
        updateDrawableVisible (id, visible) {
            if (this._allDrawables[id]) this._allDrawables[id]._visible = visible;
        },
        getDrawableOrder (id) {
            return list.indexOf(id);
        },
        setDrawableOrder (id, order, group, relative) {
            const old = list.indexOf(id);
            if (old === -1) return null;
            list.splice(old, 1);
            let index = relative ? old + order : order;
            index = Math.max(groupStart(group), Math.min(index, groupEnd(group)));
            list.splice(index, 0, id);
            return index;
        },
        visible (id) {
            return Boolean(this._allDrawables[id] && this._allDrawables[id]._visible);
        },
        getFencedPositionOfDrawable: (id, position) => position,
        getCurrentSkinSize: () => [0, 0],
        draw: () => undefined
    };
    return new Proxy(impl, {
        get: (target, key) => (key in target ? target[key] : () => undefined)
    });
};

/**
 * 「当绿旗被点击 → 画一笔」。画一笔 = 扩展的做法：头一次用时自己建一个精灵层的 drawable。
 * @param {object} target target
 * @param {string} prefix 积木 id 前缀
 * @returns {string} hat 的积木 id
 */
const addDrawScript = (target, prefix) => {
    target.blocks.createBlock({
        id: `${prefix}-draw`, opcode: 'sceneDrawablesTest_draw', inputs: {}, fields: {},
        next: null, parent: `${prefix}-hat`, shadow: false, topLevel: false
    });
    target.blocks.createBlock({
        id: `${prefix}-hat`, opcode: 'event_whenflagclicked', inputs: {}, fields: {},
        next: `${prefix}-draw`, parent: null, shadow: false, topLevel: true
    });
    target.blocks.resetCache();
    return `${prefix}-hat`;
};

const makeFixture = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    await settle();
    stubStorage(vm);
    const runtime = vm.runtime;
    const scenes = runtime.scenes;
    const sceneA = scenes.currentId;
    const sceneB = await vm.addScene('失败', emptyStageJSON(vm));
    await settle();
    const spriteA = originals(vm).find(t => !t.isStage && t.sceneId === sceneA);
    await vm.copySpriteToScene(spriteA.id, sceneB);
    await settle();
    const spriteB = scenes.get(sceneB).targets.find(t => !t.isStage);

    const renderer = makeRenderer();
    vm.attachRenderer(renderer);
    runtime.targets.forEach(target => target.attachToStage());

    // 扩展的「画布」：每个角色一张，存在角色的自定义状态里（CCWCanvasV2 就是这么存的）
    const canvasOf = target => target.getCustomState('test.canvas');
    runtime._primitives.sceneDrawablesTest_draw = (args, util) => {
        if (!canvasOf(util.target)) {
            util.target.setCustomState('test.canvas', runtime.renderer.createDrawable('sprite'));
        }
    };
    const run = (hat, target) => {
        runtime._pushThread(hat, target);
        runtime._step();
    };
    return {vm, runtime, scenes, renderer, sceneA, sceneB, spriteA, spriteB, canvasOf, run};
};

test('切走：扩展画布藏起来；切回来：重新出现，并压回原来那个角色上面', async t => {
    const {vm, scenes, renderer, sceneA, sceneB, spriteA, canvasOf, run} = await makeFixture();
    run(addDrawScript(spriteA, 'a'), spriteA);
    const canvas = canvasOf(spriteA);
    t.type(canvas, 'number', '前提：扩展建好了画布');
    t.ok(renderer.visible(canvas), '前提：画布看得见');
    t.ok(renderer.getDrawableOrder(canvas) > renderer.getDrawableOrder(spriteA.drawableID), '前提：画布压在角色上面');

    vm.switchScene(sceneB);
    t.equal(scenes.currentId, sceneB, '切到失败场景');
    t.notOk(renderer.visible(canvas), '战斗场景的画布不画在失败场景上');
    t.ok(renderer._allDrawables[canvas], '只是藏起来，扩展手里的 id 还有效');

    vm.switchScene(sceneA);
    t.equal(scenes.currentId, sceneA, '切回战斗场景');
    t.ok(renderer.visible(canvas), '画布回来了');
    t.ok(renderer.getDrawableOrder(canvas) > renderer.getDrawableOrder(spriteA.drawableID),
        '角色的 drawable 是重建的（排在组尾），画布仍压在它上面');
    t.end();
});

test('不归场景管的不碰：脚本外建的、画笔层、扩展自己藏起来的', async t => {
    const {vm, runtime, renderer, sceneA, sceneB, spriteA, run} = await makeFixture();

    const global = runtime.renderer.createDrawable('sprite');
    let pen = null;
    runtime._primitives.sceneDrawablesTest_pen = () => {
        pen = runtime.renderer.createDrawable('pen');
    };
    spriteA.blocks.createBlock({
        id: 'p-pen', opcode: 'sceneDrawablesTest_pen', inputs: {}, fields: {},
        next: null, parent: 'p-hat', shadow: false, topLevel: false
    });
    spriteA.blocks.createBlock({
        id: 'p-hat', opcode: 'event_whenflagclicked', inputs: {}, fields: {},
        next: 'p-pen', parent: null, shadow: false, topLevel: true
    });
    spriteA.blocks.resetCache();
    run('p-hat', spriteA);
    t.type(pen, 'number', '前提：画笔层在脚本里建好了');

    run(addDrawScript(spriteA, 'a'), spriteA);
    const hiddenByExt = spriteA.getCustomState('test.canvas');
    renderer.updateDrawableVisible(hiddenByExt, false);

    vm.switchScene(sceneB);
    t.ok(renderer.visible(global), '扩展装载时建的（不在任何脚本里）照旧全局');
    t.ok(renderer.visible(pen), '画笔层是全作品一张，不跟场景走（切换时由 SceneManager 清）');
    vm.switchScene(sceneA);
    t.notOk(renderer.visible(hiddenByExt), '扩展自己藏起来的，回来时也不会被放出来');
    t.end();
});

test('克隆体自己的 drawable 不算扩展的：切走时由角色自己收', async t => {
    const {vm, runtime, renderer, sceneB, spriteA} = await makeFixture();
    runtime._primitives.sceneDrawablesTest_clone = (args, util) => {
        const clone = util.target.makeClone();
        runtime.addTarget(clone);
    };
    spriteA.blocks.createBlock({
        id: 'c-clone', opcode: 'sceneDrawablesTest_clone', inputs: {}, fields: {},
        next: null, parent: 'c-hat', shadow: false, topLevel: false
    });
    spriteA.blocks.createBlock({
        id: 'c-hat', opcode: 'event_whenflagclicked', inputs: {}, fields: {},
        next: 'c-clone', parent: null, shadow: false, topLevel: true
    });
    spriteA.blocks.resetCache();
    runtime._pushThread('c-hat', spriteA);
    runtime._step();
    const clone = runtime.targets.find(target => !target.isOriginal);
    t.ok(clone && clone.drawableID !== null, '前提：克隆体在脚本里建了自己的 drawable');
    const cloneDrawable = clone.drawableID;
    vm.switchScene(sceneB);
    t.notOk(renderer._allDrawables[cloneDrawable], '克隆体随场景停止销毁');
    t.notOk(runtime.scenes.drawables._owned.has(cloneDrawable), '账上也没留下');
    t.end();
});

test('后台场景的脚本建的画布：建出来就藏着，成为前台才出现', async t => {
    const {vm, runtime, scenes, renderer, sceneB, spriteB} = await makeFixture();
    vm.startScene(sceneB, {fireHats: false});
    t.equal(scenes.get(sceneB).state, 'live', '前提：失败场景在后台跑');
    runtime._pushThread(addDrawScript(spriteB, 'b'), spriteB);
    runtime._step();
    const canvas = spriteB.getCustomState('test.canvas');
    t.type(canvas, 'number', '前提：后台场景的扩展建了画布');
    t.notOk(renderer.visible(canvas), '后台场景画不到前台画面上');
    vm.showScene(sceneB);
    t.ok(renderer.visible(canvas), '换成前台以后出现');
    t.end();
});
