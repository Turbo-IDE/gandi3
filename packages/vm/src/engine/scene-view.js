/**
 * 场景画面：角色把「另一个场景的实时画面」当造型穿（小地图、画中画、传送门、「游戏机里玩马里奥」）。
 * 挂在 `scenes.views`，积木「把我的造型设为场景 [X] 的画面」走这里。
 *
 * 渲染器那一半在 scratch-render 的 SceneSkin / 离屏组：被看着的后台场景有 drawable，但它们
 * 在一个**离屏组**里，不在主绘制表上，所以主画面、点选、碰撞都看不见它们，只画进 SceneSkin。
 *
 * 这里管四件事：
 *  1. **谁在看谁**：每个看的角色一份 `target._sceneView`（运行时字段，不存进作品）。
 *     同一个（场景, 镜头）的画面皮肤共用一张；「按造型裁切」的每个角色另有一张，乘上自己造型的 alpha。
 *  2. **被看场景的 drawable**：`reconcile()` 把每个在场 target 的 drawable 放到它该在的地方——
 *     前台场景在主绘制表；有人看着的后台场景在离屏组（没有就建）；没人看的后台场景没有 drawable。
 *     进出场、换前台、搬角色之后都调它（只在这几件事发生时，不每帧）。
 *  3. **输入**：「可以操作」时那个场景收键盘 hat（`setSceneReceivesInput`），鼠标坐标换算到它的
 *     舞台坐标（`ioDevices.mouse` 按执行期场景上下文给值），点到画面上的点击转给它自己的角色。
 *     「只看画面」时它收不到按键 hat、点击，鼠标停在 (0, 0) 没按下。
 *  4. **停止 / 绿旗还原**：角色穿回原来的造型，皮肤销毁，离屏组收掉。
 *
 * 没有人用的时候零开销：鼠标、渲染器各只多一次 null / size 比较，这里不挂任何每帧的东西。
 */

const StageLayering = require('./stage-layering');
class SceneViews {
    /**
     * @param {SceneManager} scenes 场景管理器
     */
    constructor (scenes) {
        this.scenes = scenes;
        /**
         * 在看场景的角色（含克隆体）。
         * @type {Set.<RenderedTarget>}
         */
        this.viewers = new Set();
        /**
         * 共用的画面皮肤：`场景id|x|y|zoom` → {skinId, users, sceneId}。
         * @type {Map.<string, {skinId: ?number, users: number, sceneId: string}>}
         */
        this._shared = new Map();
        /**
         * 有离屏组的场景（我们建的）。
         * @type {Set.<string>}
         */
        this._offstage = new Set();
        /**
         * 后台场景自己的画笔层：sceneId → {skinId, drawableId}。舞台那张归前台场景（画笔扩展的 _penSkinId），
         * 后台场景落笔画在自己这张上，drawable 放在它的离屏组里（画中画里看得见）。换前台时两边对调皮肤。
         * drawableId 为 null：场景暂时没有离屏组（皮肤还留着，组建回来时补上）。
         * @type {Map.<string, {skinId: number, drawableId: ?number}>}
         */
        this._pens = new Map();
        /**
         * 「可以操作」替用户打开过 receivesInput 的场景 → 打开之前的值（还原用）。
         * @type {Map.<string, boolean>}
         */
        this._inputBefore = new Map();
        /**
         * 被看着、又不是前台的场景各一份虚拟鼠标；ioDevices.mouse 在这些场景的脚本里读它。
         * @type {Map.<string, {x: number, y: number, down: boolean, buttons: Set.<number>, play: boolean}>}
         */
        this.mice = new Map();
        /** 正在给一个场景整批建离屏 drawable：scene-drawables 别替这些 drawable 认领、别藏。 */
        this.attaching = false;
        this._reconciling = false;

        const runtime = scenes.runtime;
        this._onStop = () => this.restoreAll();
        this._onRemoved = target => {
            if (target && target._sceneView) this.restore(target);
        };
        this._onScenesChanged = () => this.reconcile();
        runtime.on('PROJECT_STOP_ALL', this._onStop);
        runtime.on('PROJECT_START', this._onStop);
        runtime.on('targetWasRemoved', this._onRemoved);
        runtime.on('SCENE_STATE_UPDATE', this._onScenesChanged);
        runtime.on('SCENES_UPDATE', this._onScenesChanged);
        runtime.on('BEFORE_EXECUTE', () => {
            if (this.mice.size !== 0) this.updateMice();
        });
    }

    get runtime () {
        return this.scenes.runtime;
    }

    /**
     * @returns {?object} 支持场景画面的渲染器
     */
    get renderer () {
        const renderer = this.runtime.renderer;
        return renderer && typeof renderer.createSceneSkin === 'function' ? renderer : null;
    }

    /**
     * @param {string} sceneId 场景
     * @returns {number} 有几个角色在看它
     */
    count (sceneId) {
        let n = 0;
        for (const target of this.viewers) {
            if (target._sceneView.sceneId === sceneId) n++;
        }
        return n;
    }

    /**
     * 有人在看的场景 id。
     * @returns {Set.<string>} 场景 id
     */
    viewedSceneIds () {
        const ids = new Set();
        for (const target of this.viewers) ids.add(target._sceneView.sceneId);
        return ids;
    }

    // ------------------------------------------------------------------
    // 积木的动词
    // ------------------------------------------------------------------

    /**
     * 穿上某个场景的画面。已经在看别的场景就换过去；镜头保留（换场景不重置镜头）。
     * @param {RenderedTarget} target 角色或克隆体（不能是舞台）
     * @param {string} sceneId 场景 id
     * @param {{mask: boolean, input: string}} options mask：按造型裁切；input：'view' | 'play'
     */
    show (target, sceneId, options) {
        if (!target || target.isStage || !this.scenes.get(sceneId)) return;
        const opts = options || {};
        const old = target._sceneView || null;
        const camera = old ? old.camera : {x: 0, y: 0, zoom: 1};
        if (old) this._release(target);
        target._sceneView = {
            sceneId,
            mask: Boolean(opts.mask),
            input: opts.input === 'play' ? 'play' : 'view',
            camera: {x: camera.x, y: camera.y, zoom: camera.zoom},
            sharedKey: null,
            skinId: null,
            maskSkinId: null
        };
        this.viewers.add(target);
        this._acquireSkins(target);
        this._wear(target);
        this.reconcile();
        this._syncInput(sceneId);
        if (old && old.sceneId !== sceneId) this._syncInput(old.sceneId);
        this._syncMice();
    }

    /**
     * 运行中切换「只看画面 / 可以操作」。
     * @param {RenderedTarget} target 角色
     * @param {string} input 'view' | 'play'
     */
    setInput (target, input) {
        const view = target && target._sceneView;
        if (!view) return;
        view.input = input === 'play' ? 'play' : 'view';
        this._syncInput(view.sceneId);
        this._syncMice();
    }

    /**
     * 镜头：看那个场景的哪一块。中心 (x, y)，缩放 1 = 整个舞台正好铺满。
     * @param {RenderedTarget} target 角色
     * @param {number} x 中心 x
     * @param {number} y 中心 y
     * @param {number} zoom 缩放（倍数，> 0）
     */
    setCamera (target, x, y, zoom) {
        const view = target && target._sceneView;
        if (!view) return;
        const camera = {
            x: Number.isFinite(x) ? x : 0,
            y: Number.isFinite(y) ? y : 0,
            zoom: Number.isFinite(zoom) && zoom > 0 ? Math.min(Math.max(zoom, 0.01), 100) : 1
        };
        if (camera.x === view.camera.x && camera.y === view.camera.y && camera.zoom === view.camera.zoom) return;
        view.camera = camera;
        // 先拿到新镜头那张、穿上，再放掉旧的：drawable 不能有一刻穿着销毁了的皮肤
        const before = view.sharedKey;
        this._acquireShared(view);
        const shared = this._shared.get(view.sharedKey);
        const renderer = this.renderer;
        if (view.mask) {
            if (renderer && view.skinId !== null && shared.skinId !== null) {
                renderer.updateSceneSkin(view.skinId, {source: shared.skinId});
            }
        } else {
            view.skinId = shared.skinId;
            this._wear(target);
        }
        this._releaseSharedKey(before);
    }

    /**
     * 穿回自己的造型。
     * @param {RenderedTarget} target 角色
     */
    restore (target) {
        const view = target && target._sceneView;
        if (!view) return;
        this._release(target);
        target._sceneView = null;
        this.viewers.delete(target);
        this._wear(target);
        this.reconcile();
        this._syncInput(view.sceneId);
        this._syncMice();
    }

    /** 停止 / 绿旗：全部穿回去。 */
    restoreAll () {
        if (this.viewers.size === 0 && this._offstage.size === 0 && this._inputBefore.size === 0) return;
        const ids = this.viewedSceneIds();
        for (const target of Array.from(this.viewers)) {
            const view = target._sceneView;
            this._release(target);
            target._sceneView = null;
            this.viewers.delete(target);
            // 克隆体马上就要被 stopAll 删掉，本体穿回去
            this._wear(target);
            if (view) ids.add(view.sceneId);
        }
        this.reconcile();
        ids.forEach(id => this._syncInput(id));
        this._inputBefore.forEach((before, id) => this.scenes.setSceneReceivesInput(id, before));
        this._inputBefore.clear();
        this._syncMice();
    }

    /** 换作品：只忘掉记录（target 和 drawable 由各自的主人销毁）。 */
    clear () {
        const renderer = this.renderer;
        for (const target of this.viewers) target._sceneView = null;
        this.viewers.clear();
        if (renderer) {
            this._shared.forEach(entry => {
                if (entry.skinId !== null) renderer.destroySkin(entry.skinId);
            });
            this._pens.forEach(entry => {
                if (entry.drawableId !== null) renderer.destroyDrawable(entry.drawableId, StageLayering.PEN_LAYER);
                renderer.destroySkin(entry.skinId);
            });
            this._offstage.forEach(id => renderer.destroyOffstageGroup(id));
        }
        this._pens.clear();
        this._shared.clear();
        this._offstage.clear();
        this._inputBefore.clear();
        this._syncMice();
    }

    /**
     * 克隆体接着看本体在看的那个场景（克隆体从本体当时的样子开始，造型也一样）。之后各管各的。
     * @param {RenderedTarget} parent 本体（或被克隆的那个克隆体）
     * @param {RenderedTarget} clone 新克隆体，还没建 drawable
     */
    onClone (parent, clone) {
        const view = parent._sceneView;
        if (!view) return;
        clone._sceneView = {
            sceneId: view.sceneId,
            mask: view.mask,
            input: view.input,
            camera: {x: view.camera.x, y: view.camera.y, zoom: view.camera.zoom},
            sharedKey: null,
            skinId: null,
            maskSkinId: null
        };
        this.viewers.add(clone);
        this._acquireSkins(clone);
    }

    /**
     * `RenderedTarget._costumeSkinId` 问的：在看场景的角色该穿哪张皮肤。顺手把裁切用的造型对上。
     * @param {RenderedTarget} target 角色
     * @param {?number} costumeSkinId 它本来该穿的造型皮肤
     * @returns {?number} 皮肤 id
     */
    skinFor (target, costumeSkinId) {
        const view = target._sceneView;
        if (!view || view.skinId === null) return costumeSkinId;
        if (view.mask && view.maskSkinId !== costumeSkinId && typeof costumeSkinId === 'number') {
            view.maskSkinId = costumeSkinId;
            const renderer = this.renderer;
            if (renderer) renderer.updateSceneSkin(view.skinId, {maskSkinId: costumeSkinId});
        }
        return view.skinId;
    }

    // ------------------------------------------------------------------
    // 皮肤
    // ------------------------------------------------------------------

    /**
     * @param {object} view target._sceneView
     * @returns {string} 共用皮肤的钥匙
     */
    _sharedKeyOf (view) {
        return `${view.sceneId}|${view.camera.x}|${view.camera.y}|${view.camera.zoom}`;
    }

    _acquireShared (view) {
        const key = this._sharedKeyOf(view);
        let entry = this._shared.get(key);
        if (!entry) {
            const renderer = this.renderer;
            const skinId = renderer ? renderer.createSceneSkin(this._renderKey(view.sceneId), {
                camera: {x: view.camera.x, y: view.camera.y, zoom: view.camera.zoom}
            }) : null;
            entry = {skinId, users: 0, sceneId: view.sceneId};
            this._shared.set(key, entry);
        }
        entry.users++;
        view.sharedKey = key;
    }

    _releaseShared (view) {
        const key = view.sharedKey;
        view.sharedKey = null;
        this._releaseSharedKey(key);
    }

    /**
     * @param {?string} key 共用皮肤的钥匙
     */
    _releaseSharedKey (key) {
        const entry = key === null ? null : this._shared.get(key);
        if (!entry) return;
        entry.users--;
        if (entry.users > 0) return;
        this._shared.delete(key);
        const renderer = this.renderer;
        if (renderer && entry.skinId !== null) renderer.destroySkin(entry.skinId);
    }

    _acquireSkins (target) {
        const view = target._sceneView;
        this._acquireShared(view);
        const shared = this._shared.get(view.sharedKey);
        const renderer = this.renderer;
        if (!renderer || shared.skinId === null) {
            view.skinId = shared.skinId;
            return;
        }
        if (view.mask) {
            view.maskSkinId = this._ownCostumeSkinId(target);
            view.skinId = renderer.createSceneSkin(this._renderKey(view.sceneId), {
                source: shared.skinId,
                maskSkinId: view.maskSkinId
            });
        } else {
            view.skinId = shared.skinId;
        }
    }

    _release (target) {
        const view = target._sceneView;
        if (!view) return;
        const renderer = this.renderer;
        // 先换下来再销毁：drawable 不能留在一张销毁了的皮肤上
        if (view.mask && view.skinId !== null && renderer) {
            const own = view.skinId;
            view.skinId = null;
            this._wear(target);
            renderer.destroySkin(own);
        } else {
            view.skinId = null;
            this._wear(target);
        }
        this._releaseShared(view);
    }

    /**
     * 它本来该穿的造型皮肤（不经过场景画面）。
     * @param {RenderedTarget} target 角色
     * @returns {?number} 皮肤 id
     */
    _ownCostumeSkinId (target) {
        const view = target._sceneView;
        target._sceneView = null;
        try {
            return target._costumeSkinId();
        } finally {
            target._sceneView = view;
        }
    }

    /**
     * 把 drawable 的皮肤对上（穿场景画面，或者穿回造型）。不走 setCostume：那会让动画让位。
     * @param {RenderedTarget} target 角色
     */
    _wear (target) {
        if (!target.renderer || target.drawableID === null || target.tilemapState !== null) return;
        target.renderer.updateDrawableSkinId(target.drawableID, target._costumeSkinId());
        if (target.visible) target.runtime.requestRedraw();
        if (typeof target._collisionMoved === 'function') target._collisionMoved();
    }

    /**
     * 渲染器里画哪一组：前台场景画主绘制表（null），别的场景画它的离屏组。
     * @param {string} sceneId 场景
     * @returns {?string} 组名
     */
    _renderKey (sceneId) {
        return sceneId === this.scenes.currentId ? null : sceneId;
    }

    // ------------------------------------------------------------------
    // 被看场景的 drawable
    // ------------------------------------------------------------------

    /**
     * 每个在场 target 的 drawable 放到它该在的地方，离屏组按需建、收。见类注释第 2 条。
     * 没人在看、也没有离屏组时直接返回。
     */
    reconcile () {
        if (this._reconciling) return;
        const renderer = this.renderer;
        if (!renderer) return;
        const scenes = this.scenes;
        // 单场景作品（只有前台在场、没有离屏组）：什么都不用做
        if (scenes.liveCount <= 1 && this._offstage.size === 0) return;
        this._reconciling = true;
        try {
            const currentId = scenes.currentId;
            /*
             * 该有离屏组的：在场、不是前台 —— **不管有没有人看**。后台场景的角色一样要有 drawable：
             * 社区扩展（Kamera 改写克隆、裁剪与混合改写停止……）默认每个角色都有，没有就抛错、整条脚本断掉；
             * 「碰到角色 / 颜色」也要有 drawable 才算得出来。离屏组只在有画面皮肤看它时才画，没人看就一帧都不画。
             */
            const wanted = new Set();
            scenes.scenes.forEach(scene => {
                if (scene.state === 'live' && scene.id !== currentId) wanted.add(scene.id);
            });
            // 不再需要的离屏组：先把 drawable 收掉（扩展的画布藏起来），再收组
            Array.from(this._offstage).forEach(id => {
                if (!wanted.has(id)) this._detachOffstage(id);
            });
            wanted.forEach(id => {
                if (!this._offstage.has(id)) this._attachOffstage(id);
            });
            this._fixStrays(wanted);
            // 画面皮肤画哪一组
            this._shared.forEach(entry => {
                if (entry.skinId === null) return;
                renderer.updateSceneSkin(entry.skinId, {key: this._renderKey(entry.sceneId)});
            });
        } finally {
            this._reconciling = false;
        }
    }

    /**
     * 换前台之前：要成为前台的那个场景如果在离屏组里，先把那一批 drawable 收掉，
     * `_attachDrawables` 才会照常在主绘制表里建（图层顺序、扩展画布的位置都按老规矩来）。
     * @param {Scene} scene 要成为前台的场景
     */
    beforeShow (scene) {
        if (!scene || !this._offstage.has(scene.id)) return;
        if (!this._bringOnstage(scene.id)) this._detachOffstage(scene.id);
    }

    /**
     * 离屏组整组挪回主绘制表，**drawable 不销毁重建**：扩展记在 drawable 上的东西（拉伸、裁剪、混合、相机投影……）
     * 跟着留下，后台跑起来的作品换到前台还是原样。按组里的次序一个个放到各自图层组的最上面，次序不变。
     * @param {string} sceneId 场景
     * @returns {boolean} 挪了；渲染器不支持时 false（调用方退回销毁重建）
     */
    _bringOnstage (sceneId) {
        const renderer = this.renderer;
        if (!renderer || typeof renderer.offstageDrawablesOf !== 'function' ||
            typeof renderer.moveDrawableOnstage !== 'function') return false;
        const ids = renderer.offstageDrawablesOf(sceneId);
        if (!Array.isArray(ids)) return false;
        this._offstage.delete(sceneId);
        ids.forEach(id => renderer.moveDrawableOnstage(id));
        renderer.destroyOffstageGroup(sceneId);
        this.runtime.requestRedraw();
        return true;
    }

    /**
     * 前台转到后台（showScene）：它的 drawable 整批挪进自己的离屏组，同样不销毁重建。
     * 气泡收掉（它画在舞台坐标上，留着会飘在新前台上），地图层拆掉（地图下次挂回时重建）。
     * @param {Scene} scene 要转到后台、仍在场的场景
     * @returns {boolean} 挪了；渲染器不支持时 false（调用方照老路销毁）
     */
    sendOffstage (scene) {
        const renderer = this.renderer;
        if (!scene || scene.state !== 'live' || !renderer ||
            typeof renderer.moveDrawableOffstage !== 'function' || typeof renderer.createOffstageGroup !== 'function') {
            return false;
        }
        const runtime = this.runtime;
        const looks = runtime.ext_scratch3_looks;
        const targets = runtime.targets.filter(t => t.sceneId === scene.id && t.renderer && t.drawableID !== null &&
            renderer.offstageKeyOf(t.drawableID) === null);
        targets.forEach(t => {
            if (looks && looks._onTargetWillExit) looks._onTargetWillExit(t);
            if (t.tilemapState && runtime.tilemaps) runtime.tilemaps.release(t);
            t.dragging = false;
        });
        const ids = targets.map(t => t.drawableID).concat(this.scenes.drawables.visibleOwnedOf(scene.id));
        const order = id => {
            const n = renderer.getDrawableOrder(id);
            return typeof n === 'number' ? n : 0;
        };
        ids.sort((a, b) => order(a) - order(b));
        if (!this._offstage.has(scene.id)) {
            renderer.createOffstageGroup(scene.id);
            this._offstage.add(scene.id);
        }
        ids.forEach(id => renderer.moveDrawableOffstage(id, scene.id));
        runtime.requestRedraw();
        return true;
    }

    _attachOffstage (sceneId) {
        const scene = this.scenes.get(sceneId);
        const renderer = this.renderer;
        if (!scene || scene.state !== 'live' || !renderer) return;
        renderer.createOffstageGroup(sceneId);
        this._offstage.add(sceneId);
        renderer.setDrawableTargetGroup(sceneId);
        this.attaching = true;
        try {
            // 执行序就是图层顺序：按它建，组里的次序就和前台时一样
            this.scenes._executablesOf(scene).forEach(t => {
                if (t.renderer && t.drawableID !== null) return;
                t.attachToStage(false);
            });
        } finally {
            this.attaching = false;
            renderer.setDrawableTargetGroup(null);
        }
        // 这个场景的脚本建过、因为在后台而藏着的扩展画布：放进离屏组、显示出来
        this.scenes.drawables.offstageScene(scene, renderer);
        this._attachPenDrawable(sceneId);
        this.runtime.requestRedraw();
    }

    _detachOffstage (sceneId) {
        const renderer = this.renderer;
        this._offstage.delete(sceneId);
        if (!renderer) return;
        const scene = this.scenes.get(sceneId);
        const targets = this.runtime.targets.filter(t => t.sceneId === sceneId &&
            t.drawableID !== null && renderer.offstageKeyOf(t.drawableID) === sceneId);
        // 扩展画布先藏（位置按压在哪个角色上面记，角色的 drawable 一销毁就记不了了）
        if (scene) this.scenes.drawables.hideScene(scene, targets);
        targets.forEach(t => t.detachFromStage(false));
        this._detachPenDrawable(sceneId);
        renderer.destroyOffstageGroup(sceneId);
        this.runtime.requestRedraw();
    }

    // ------------------------------------------------------------------
    // 每个场景一张画笔层
    // ------------------------------------------------------------------

    /**
     * 后台场景落笔用的画笔皮肤；还没有就建一张（放进它的离屏组）。没有渲染器是 -1。
     * @param {string} sceneId 后台场景
     * @returns {number} 皮肤 id
     */
    penSkinFor (sceneId) {
        const renderer = this.renderer;
        if (!renderer || typeof renderer.createPenSkin !== 'function') return -1;
        let entry = this._pens.get(sceneId);
        if (!entry) {
            // createPenSkin 会把 renderer._penSkinId（「舞台那张」，裁剪类扩展认它）改成新建的这张：放回去
            const keep = renderer._penSkinId;
            const skinId = renderer.createPenSkin();
            renderer._penSkinId = keep;
            entry = {skinId, drawableId: null};
            this._pens.set(sceneId, entry);
        }
        if (entry.drawableId === null) this._attachPenDrawable(sceneId);
        return entry.skinId;
    }

    /**
     * @param {string} sceneId 场景
     * @returns {number} 这个后台场景已有的画笔皮肤；没有是 -1（「全部擦除」用：没画过就不用建）
     */
    penSkinIfAny (sceneId) {
        const entry = this._pens.get(sceneId);
        return entry ? entry.skinId : -1;
    }

    /**
     * 画笔皮肤在它的离屏组里的那个 drawable（画笔层那一档，在角色下面）。组还没有就先不建。
     * @param {string} sceneId 场景
     */
    _attachPenDrawable (sceneId) {
        const renderer = this.renderer;
        const entry = this._pens.get(sceneId);
        if (!renderer || !entry || entry.drawableId !== null || !this._offstage.has(sceneId)) return;
        renderer.setDrawableTargetGroup(sceneId);
        this.attaching = true;
        try {
            entry.drawableId = renderer.createDrawable(StageLayering.PEN_LAYER);
        } finally {
            this.attaching = false;
            renderer.setDrawableTargetGroup(null);
        }
        renderer.updateDrawableSkinId(entry.drawableId, entry.skinId);
    }

    /**
     * 只拆 drawable、留着皮肤（离屏组要收掉，但场景还在场、画的东西不能丢）。
     * @param {string} sceneId 场景
     */
    _detachPenDrawable (sceneId) {
        const renderer = this.renderer;
        const entry = this._pens.get(sceneId);
        if (!entry || entry.drawableId === null) return;
        if (renderer) renderer.destroyDrawable(entry.drawableId, StageLayering.PEN_LAYER);
        entry.drawableId = null;
    }

    /**
     * 场景停了 / 卸载了：它的画笔层整个扔掉。
     * @param {string} sceneId 场景
     */
    dropPen (sceneId) {
        const entry = this._pens.get(sceneId);
        if (!entry) return;
        this._detachPenDrawable(sceneId);
        if (this.renderer) this.renderer.destroySkin(entry.skinId);
        this._pens.delete(sceneId);
    }

    /**
     * 换前台时画笔层跟着换：舞台那个画笔 drawable 改穿新前台自己的皮肤，老前台（还在场）拿走舞台原来那张、
     * 挂进它的离屏组。各画各的，谁的内容都不丢。
     * @param {?Scene} previous 老前台
     * @param {Scene} scene 新前台
     * @returns {boolean} 老前台带走了舞台那张（调用方就不该再清舞台画笔层）
     */
    swapPenForForeground (previous, scene) {
        const renderer = this.renderer;
        const pen = this.runtime.ext_pen;
        if (!renderer || !pen || typeof renderer.createPenSkin !== 'function') return false;
        const incoming = this._pens.get(scene.id) || null;
        const mainSkin = pen._penSkinId;
        const prevLive = Boolean(previous && previous !== scene && previous.state === 'live');
        let handedOff = false;
        if (prevLive && mainSkin >= 0) {
            this.dropPen(previous.id);
            this._pens.set(previous.id, {skinId: mainSkin, drawableId: null});
            this._attachPenDrawable(previous.id);
            handedOff = true;
        }
        if (incoming) {
            this._detachPenDrawable(scene.id);
            this._pens.delete(scene.id);
            if (pen._penDrawableId < 0) pen._penDrawableId = renderer.createDrawable(StageLayering.PEN_LAYER);
            renderer.updateDrawableSkinId(pen._penDrawableId, incoming.skinId);
            pen._penSkinId = incoming.skinId;
            renderer._penSkinId = incoming.skinId;
        } else if (handedOff) {
            // 新前台在后台没画过：舞台换一张空的
            const fresh = renderer.createPenSkin();
            renderer.updateDrawableSkinId(pen._penDrawableId, fresh);
            pen._penSkinId = fresh;
        }
        if (handedOff || incoming) this.runtime.requestRedraw();
        return handedOff;
    }

    /**
     * 搬过家的角色（「把 [角色] 移到场景」、编辑器里搬）可能带着一个不在该在地方的 drawable。
     * @param {Set.<string>} wanted 有离屏组的场景
     */
    _fixStrays (wanted) {
        const renderer = this.renderer;
        const currentId = this.scenes.currentId;
        const SHARED = '*';
        for (const t of this.runtime.targets) {
            const sceneId = t.sceneId;
            const foreground = !sceneId || sceneId === currentId || sceneId === SHARED;
            const has = t.renderer && t.drawableID !== null;
            if (foreground) {
                if (has && renderer.offstageKeyOf(t.drawableID) !== null) renderer.moveDrawableOnstage(t.drawableID);
            } else if (wanted.has(sceneId)) {
                if (!has) {
                    renderer.setDrawableTargetGroup(sceneId);
                    this.attaching = true;
                    try {
                        t.attachToStage(false);
                    } finally {
                        this.attaching = false;
                        renderer.setDrawableTargetGroup(null);
                    }
                } else if (renderer.offstageKeyOf(t.drawableID) !== sceneId) {
                    renderer.moveDrawableOffstage(t.drawableID, sceneId);
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // 输入
    // ------------------------------------------------------------------

    /**
     * 「可以操作」的看客有没有：有就让那个场景收键盘 hat（记下原值），没有就还原。
     * @param {string} sceneId 场景
     */
    _syncInput (sceneId) {
        const scene = this.scenes.get(sceneId);
        if (!scene) return;
        let play = false;
        for (const target of this.viewers) {
            if (target._sceneView.sceneId === sceneId && target._sceneView.input === 'play') play = true;
        }
        if (play && !this._inputBefore.has(sceneId)) {
            this._inputBefore.set(sceneId, Boolean(scene.receivesInput));
            this.scenes.setSceneReceivesInput(sceneId, true);
        } else if (!play && this._inputBefore.has(sceneId)) {
            const before = this._inputBefore.get(sceneId);
            this._inputBefore.delete(sceneId);
            this.scenes.setSceneReceivesInput(sceneId, before);
        }
    }

    /** 虚拟鼠标表：被看着、不是前台的场景各一份；没有就把鼠标设备上的钩子摘掉（零开销）。 */
    _syncMice () {
        const ids = this.viewedSceneIds();
        const currentId = this.scenes.currentId;
        Array.from(this.mice.keys()).forEach(id => {
            if (!ids.has(id) || id === currentId) this.mice.delete(id);
        });
        ids.forEach(id => {
            if (id !== currentId && !this.mice.has(id)) {
                this.mice.set(id, {x: 0, y: 0, down: false, buttons: new Set(), play: false, over: false});
            }
        });
        const mouse = this.runtime.ioDevices && this.runtime.ioDevices.mouse;
        if (mouse) mouse._sceneViews = this.mice.size === 0 ? null : this;
        if (this.mice.size !== 0) this.updateMice();
    }

    /**
     * 「可以操作」的场景：最上面那个指针落在它上面的看客，把指针换算到被看场景的舞台坐标。
     * 指针不在任何一个上面：保持最后的位置、没按下。「只看画面」的场景：(0, 0)、没按下。
     * 鼠标事件和每一步开头（看客自己在动）各算一次。
     */
    updateMice () {
        const renderer = this.renderer;
        const mouse = this.runtime.ioDevices.mouse;
        const realX = mouse._scratchX;
        const realY = mouse._scratchY;
        this.mice.forEach((state, sceneId) => {
            let best = null;
            let bestOrder = -Infinity;
            let bestPoint = null;
            state.play = false;
            state.over = false;
            for (const target of this.viewers) {
                const view = target._sceneView;
                if (view.sceneId !== sceneId || view.input !== 'play') continue;
                state.play = true;
                if (!renderer || !target.renderer || target.drawableID === null) continue;
                // 看客自己在离屏组里（画中画里的画中画）：不转发
                if (renderer.offstageKeyOf(target.drawableID) !== null) continue;
                const point = renderer.sceneSkinPoint(target.drawableID, realX, realY);
                if (!point || !point.inside) continue;
                const order = renderer.getDrawableOrder(target.drawableID);
                if (order > bestOrder) {
                    best = target;
                    bestOrder = order;
                    bestPoint = point;
                }
            }
            if (!state.play) {
                state.x = 0;
                state.y = 0;
                state.down = false;
                state.buttons.clear();
                return;
            }
            if (best === null) {
                state.down = false;
                state.buttons.clear();
                return;
            }
            state.over = true;
            state.x = bestPoint.x;
            state.y = bestPoint.y;
            state.down = mouse._isDown;
            state.buttons.clear();
            mouse._buttons.forEach(button => state.buttons.add(button));
        });
    }

    /**
     * 鼠标设备要的：此刻在跑的脚本属于哪个被看场景，就给那个场景的虚拟鼠标。
     * @returns {?object} 虚拟鼠标；不是被看的后台场景是 null（用真鼠标）
     */
    mouseForContext () {
        const ctx = this.runtime._sceneCtx;
        if (ctx === null || typeof ctx === 'undefined') return null;
        return this.mice.get(ctx.id) || null;
    }

    /**
     * 舞台坐标 → 画布像素（「碰到鼠标指针」走画布像素，见 RenderedTarget.isTouchingPoint）。
     * 被看场景和前台用同一个舞台尺寸，所以借前台画布的换算就行。
     * @param {number} x 舞台 x
     * @param {number} y 舞台 y
     * @returns {Array.<number>} [clientX, clientY]
     */
    stageToClient (x, y) {
        const renderer = this.runtime.renderer;
        const canvas = renderer && renderer._gl && renderer._gl.canvas;
        if (canvas && canvas.clientWidth > 0 && canvas.clientHeight > 0 && renderer._nativeSize) {
            return [
                (x - renderer._xLeft) * canvas.clientWidth / renderer._nativeSize[0],
                (renderer._yTop - y) * canvas.clientHeight / renderer._nativeSize[1]
            ];
        }
        const width = this.runtime.stageWidth || 480;
        const height = this.runtime.stageHeight || 360;
        return [x + (width / 2), (height / 2) - y];
    }

    /**
     * 点击落在一个穿着「可以操作」场景画面的角色上：改成点到被看场景里的那个角色（没点到角色就是它的舞台）。
     * 主场景那个角色自己的「当角色被点击」不发。「只看画面」、被看的是前台场景、点在裁切掉的地方：null，照常。
     * @param {RenderedTarget} target 主画面上点到的角色
     * @returns {?Target} 改发给谁；null = 不改
     */
    routeClick (target) {
        const view = target && target._sceneView;
        if (!view || view.input !== 'play') return null;
        const renderer = this.renderer;
        const scene = this.scenes.get(view.sceneId);
        if (!renderer || !scene || scene.state !== 'live' || scene.id === this.scenes.currentId) return null;
        if (target.drawableID === null || renderer.offstageKeyOf(target.drawableID) !== null) return null;
        const mouse = this.runtime.ioDevices.mouse;
        const point = renderer.sceneSkinPoint(target.drawableID, mouse._scratchX, mouse._scratchY);
        if (!point || !point.inside) return null;
        // 被点的场景这一刻的鼠标就在这里（「当角色被点击」里接着读鼠标坐标的脚本要读到它）
        const state = this.mice.get(scene.id);
        if (state) {
            state.x = point.x;
            state.y = point.y;
            state.down = mouse._isDown;
        }
        const id = this._offstage.has(scene.id) ? renderer.pickOffstage(scene.id, point.x, point.y) : -1;
        if (id >= 0) {
            const hit = this.runtime.targets.find(t => t.drawableID === id && t.sceneId === scene.id);
            if (hit) return hit;
        }
        return this.scenes.stageOfScene(scene);
    }

    /**
     * 给开发者看的：一次性的自检，单测和探针用。
     * @returns {object} 现在的记账
     */
    debugState () {
        return {
            viewers: Array.from(this.viewers).map(t => ({id: t.id, view: Object.assign({}, t._sceneView)})),
            shared: Array.from(this._shared.entries()).map(([key, value]) => ({key, skinId: value.skinId, users: value.users})),
            offstage: Array.from(this._offstage),
            inputBefore: Array.from(this._inputBefore.entries()),
            mice: Array.from(this.mice.entries()).map(([id, s]) => ({id, x: s.x, y: s.y, down: s.down, play: s.play}))
        };
    }
}

/*
 * 自己从 DOM 读鼠标的社区扩展（白猫的高级鼠标）绕过了 ioDevices.mouse，被看着的后台场景照样读到真鼠标：
 * 「只看画面」时主场景里每按一下，被看的游戏就当成自己被点了（导入的整部作品常拿它做菜单）。
 * 这几块积木在被看场景的线程里改按那个场景的虚拟鼠标回答；不在被看场景里（mouseForContext 为 null）原样调。
 * 键是 opcode，值是「不该收到输入时」返回什么；按键那块单独按虚拟鼠标的按键回答。
 */
const DOM_MOUSE_BLOCKS = {
    WitCatMouse_when: false,
    WitCatMouse_mouses: false,
    WitCatMouse_mouse: false,
    WitCatMouse_mousetd: false,
    WitCatMouse_mousetds: false,
    WitCatMouse_mouset: 0,
    WitCatMouse_acceleration: 0,
    WitCatMouse_mousewheel: 0
};

const shimmed = new WeakMap();

/**
 * runtime.getOpcodeFunction 用：需要的话给积木函数包一层（同一个函数只包一次，编译产物缓存的引用不会变来变去）。
 * @param {Runtime} runtime 运行时
 * @param {string} opcode opcode
 * @param {Function} fn 原来的积木函数
 * @returns {Function} 要用的函数
 */
/*
 * 改整个舞台的积木（白猫的高级鼠标「设置分辨率高设为」直接 renderer.resize）：舞台只有一个，归正在演的那个场景。
 * 后台场景（导入的整部作品）里调用就不做：不然它把全屏的舞台锁在 360 高，前台、画中画全糊。
 */
const STAGE_ONLY_BLOCKS = new Set(['WitCatMouse_setfill']);

SceneViews.wrapPrimitive = (runtime, opcode, fn) => {
    if (typeof fn !== 'function') return fn;
    if (STAGE_ONLY_BLOCKS.has(opcode)) {
        let stageOnly = shimmed.get(fn);
        if (stageOnly) return stageOnly;
        stageOnly = function (args, util) {
            const scenes = runtime.scenes;
            const ctx = runtime._sceneCtx;
            if (scenes && ctx && ctx.id !== scenes.currentId) return;
            return fn.call(this, args, util);
        };
        shimmed.set(fn, stageOnly);
        return stageOnly;
    }
    if (!Object.prototype.hasOwnProperty.call(DOM_MOUSE_BLOCKS, opcode)) return fn;
    let wrapped = shimmed.get(fn);
    if (wrapped) return wrapped;
    const idle = DOM_MOUSE_BLOCKS[opcode];
    wrapped = function (args, util) {
        const mouse = runtime.ioDevices && runtime.ioDevices.mouse;
        const views = mouse && mouse._sceneViews;
        const v = views ? views.mouseForContext() : null;
        if (v === null) return fn.call(this, args, util);
        if (opcode === 'WitCatMouse_when') {
            if (!v.play || !v.over) return false;
            const button = Number(args && args.key);
            return v.buttons.size > 0 ? v.buttons.has(button) : (button === 0 && v.down);
        }
        if (!v.play || !v.over) return idle;
        return fn.call(this, args, util);
    };
    shimmed.set(fn, wrapped);
    return wrapped;
};

module.exports = SceneViews;
