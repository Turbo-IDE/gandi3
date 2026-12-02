const StageLayering = require('./stage-layering');

/**
 * 场景脚本自己建的 drawable：扩展画布（「高级画笔 v2」CCWCanvasV2 这一类）、文字层之类。
 *
 * 角色自己的 drawable 在场景离开前台时由 detachFromStage 销毁、回来时重建；扩展建的那些
 * 渲染器只认 id，不知道它属于谁，于是切走以后照样画在新场景上面（反馈 #616：战斗场景用
 * 画布画的血条带进了失败场景，失败场景里没有任何代码能擦掉它）。扩展拿不到「离场」的信号
 * —— 场景休眠刻意不发 targetWasRemoved（见 rendered-target.js 的 detachFromStage）。
 *
 * 这里按「谁的脚本建的」认领：建 drawable 那一刻 sequencer 正在跑哪条线程，就记到那条线程的
 * target 所在的场景。场景离开前台时把它认领的藏起来，回到前台时放回原来的图层位置。
 * 跨场景角色（sceneId 为 '*'）建的、不在脚本里建的（扩展装载时、编辑器里）都不认领，照旧全局。
 *
 * 只管精灵层：画笔层、视频层、背景层各只有一张，是全作品共享的（画笔由 SceneManager 切换时清）。
 * 角色自己的 drawable（克隆体也是在脚本里建的）在藏的那一刻按 drawableID 排除；地图图层这类
 * 跟随者（_leader）由各自的主人管。只改可见性，不销毁：扩展手里的 id 一直有效，回来接着用。
 */
class SceneDrawables {
    /**
     * @param {SceneManager} scenes 场景管理器
     */
    constructor (scenes) {
        this.scenes = scenes;
        /** @type {?object} 已经接上的渲染器 */
        this._renderer = null;
        /**
         * drawableID → 认领记录。
         * @type {Map.<number, {sceneId: string, hidden: boolean, below: ?Array.<Target>, order: number}>}
         */
        this._owned = new Map();
    }

    /**
     * 接上渲染器：在它的 createDrawable / destroyDrawable 外面包一层记账。换渲染器（上下文丢失
     * 重建）时旧的 id 全部作废，账一并清掉。
     * @param {?object} renderer 渲染器
     */
    attach (renderer) {
        this._owned.clear();
        this._renderer = renderer || null;
        if (!renderer || renderer.__sceneDrawables === this) return;
        const create = renderer.createDrawable;
        const destroy = renderer.destroyDrawable;
        if (typeof create !== 'function' || typeof destroy !== 'function') return;
        const self = this;
        renderer.createDrawable = function (group, ...rest) {
            const id = create.call(this, group, ...rest);
            if (this === self._renderer) self._noteCreated(id, group);
            return id;
        };
        renderer.destroyDrawable = function (id, ...rest) {
            if (this === self._renderer) self._owned.delete(id);
            return destroy.call(this, id, ...rest);
        };
        renderer.__sceneDrawables = this;
    }

    /** 换作品：账清掉（drawable 由各自的主人销毁）。 */
    clear () {
        this._owned.clear();
    }

    /**
     * @param {*} id createDrawable 的返回值
     * @param {string} group 图层组
     */
    _noteCreated (id, group) {
        if (typeof id !== 'number' || group !== StageLayering.SPRITE_LAYER) return;
        // 场景画面正在给被看的场景整批建角色 drawable：那是角色自己的，不归这里
        const views = this.scenes.views;
        if (views && views.attaching) return;
        const runtime = this.scenes.runtime;
        const thread = runtime.sequencer && runtime.sequencer.activeThread;
        const target = thread && thread.target;
        if (!target) return;
        let sceneId = this.scenes.sceneIdOf(target);
        if (sceneId === '*') return;
        // 还没标过场景的 target（单场景作品装载路径上）就在前台场景里
        if (sceneId === null) sceneId = this.scenes.currentId;
        if (sceneId === null) return;
        const entry = {sceneId, hidden: false, below: [], order: 0};
        this._owned.set(id, entry);
        if (sceneId === this.scenes.currentId) return;
        // 被当造型看着的后台场景（场景画面）：它画得出来，只是画在离屏组里
        const renderer = this._renderer;
        if (typeof renderer.hasOffstageGroup === 'function' && renderer.hasOffstageGroup(sceneId)) {
            if (renderer.offstageKeyOf(id) !== sceneId) renderer.moveDrawableOffstage(id, sceneId);
            return;
        }
        // 后台场景的脚本也在跑，但它画不出来：建出来就先藏着，等它成为前台
        this._hide(id, entry);
    }

    /**
     * 场景开始被当造型看着（它的离屏组刚建好、角色 drawable 刚建进去）：它认领的、因为在后台而藏着的
     * 那些挪进离屏组、显示出来，放在最上面。离开时由 `hideScene` 照常藏起来（藏的时候组还在）。
     * @param {Scene} scene 场景
     * @param {object} renderer 渲染器
     */
    offstageScene (scene, renderer) {
        if (this._owned.size === 0 || renderer !== this._renderer) return;
        this._owned.forEach((entry, id) => {
            if (entry.sceneId !== scene.id || !entry.hidden || !this._drawable(id)) return;
            renderer.moveDrawableOffstage(id, scene.id);
            entry.hidden = false;
            renderer.updateDrawableVisible(id, true);
        });
    }

    /**
     * 这个场景的脚本建的、现在显示在主绘制表里的 drawable（前台转后台时跟着角色一起挪进离屏组）。
     * @param {string} sceneId 场景
     * @returns {Array.<number>} drawable id
     */
    visibleOwnedOf (sceneId) {
        const ids = [];
        const renderer = this._renderer;
        if (this._owned.size === 0 || !renderer) return ids;
        this._owned.forEach((entry, id) => {
            if (entry.sceneId !== sceneId || entry.hidden || !this._drawable(id)) return;
            if (typeof renderer.offstageKeyOf === 'function' && renderer.offstageKeyOf(id) !== null) return;
            ids.push(id);
        });
        return ids;
    }

    /**
     * @param {number} id drawable id
     * @returns {?object} 渲染器里的 drawable；没有就是 null
     */
    _drawable (id) {
        const all = this._renderer && this._renderer._allDrawables;
        return (all && all[id]) || null;
    }

    _hide (id, entry) {
        this._renderer.updateDrawableVisible(id, false);
        entry.hidden = true;
        this.scenes.runtime.requestRedraw();
    }

    /**
     * 场景离开前台。**要在它的角色销毁 drawable 之前调**：图层位置是按「压在哪个角色上面」记的。
     * @param {Scene} scene 场景
     * @param {Array.<Target>} targets 这个场景此刻有 drawable 的 target（图层顺序无所谓）
     */
    hideScene (scene, targets) {
        const renderer = this._renderer;
        if (!renderer || this._owned.size === 0) return;
        const mine = [];
        this._owned.forEach((entry, id) => {
            if (entry.sceneId === scene.id && !entry.hidden) mine.push(id);
        });
        if (mine.length === 0) return;
        const ownDrawables = new Set();
        this.scenes.runtime.targets.forEach(t => {
            if (t.drawableID !== null && typeof t.drawableID !== 'undefined') ownDrawables.add(t.drawableID);
        });
        const canOrder = typeof renderer.getDrawableOrder === 'function';
        const anchors = canOrder ? targets
            .filter(t => !t.isStage && t.drawableID !== null && typeof t.drawableID !== 'undefined')
            .map(t => ({target: t, order: renderer.getDrawableOrder(t.drawableID)}))
            .filter(a => typeof a.order === 'number' && a.order >= 0) : [];
        mine.forEach(id => {
            const entry = this._owned.get(id);
            const drawable = this._drawable(id);
            // 角色自己的（克隆体）不归这里管；扩展自己藏起来的不碰，回来时也就不会被误放出来
            if (ownDrawables.has(id) || (drawable && (drawable._leader || !drawable.getVisible()))) {
                if (ownDrawables.has(id)) this._owned.delete(id);
                return;
            }
            entry.order = canOrder ? renderer.getDrawableOrder(id) : 0;
            // 压在它下面的角色，近的在前。回来时取第一个还有 drawable 的：克隆体这时可能已经没了
            entry.below = anchors
                .filter(a => a.order < entry.order)
                .sort((a, b) => b.order - a.order)
                .map(a => a.target);
            this._hide(id, entry);
        });
    }

    /**
     * 场景成为前台。**要在它的角色建好 drawable 之后调**：放回「压在原来那个角色上面」。
     * @param {Scene} scene 场景
     */
    showScene (scene) {
        const renderer = this._renderer;
        if (!renderer || this._owned.size === 0) return;
        const back = [];
        this._owned.forEach((entry, id) => {
            if (entry.sceneId === scene.id && entry.hidden) back.push([id, entry]);
        });
        if (back.length === 0) return;
        // 从上往下放：每个都插在锚点正上方，后放的会把先放的往上顶，于是原来的相对次序保住
        back.sort((a, b) => b[1].order - a[1].order);
        const sorting = renderer.layerManager && renderer.layerManager.layerSortingEnabled;
        const canOrder = !sorting && typeof renderer.getDrawableOrder === 'function' &&
            typeof renderer.setDrawableOrder === 'function';
        back.forEach(([id, entry]) => {
            entry.hidden = false;
            renderer.updateDrawableVisible(id, true);
            if (!canOrder) return;
            const below = entry.below || [];
            const anchor = below.find(t => t.drawableID !== null && typeof t.drawableID !== 'undefined');
            const mineOrder = renderer.getDrawableOrder(id);
            if (typeof mineOrder !== 'number' || mineOrder < 0) return;
            if (anchor) {
                const anchorOrder = renderer.getDrawableOrder(anchor.drawableID);
                if (typeof anchorOrder !== 'number' || anchorOrder < 0) return;
                // setDrawableOrder 先摘出来再插：在锚点下面的，摘掉以后锚点会往下挪一格
                const delta = mineOrder > anchorOrder ? anchorOrder + 1 - mineOrder : anchorOrder - mineOrder;
                if (delta !== 0) renderer.setDrawableOrder(id, delta, StageLayering.SPRITE_LAYER, true);
            } else if (below.length === 0) {
                // 原来压在这个场景所有角色下面
                renderer.setDrawableOrder(id, -Infinity, StageLayering.SPRITE_LAYER);
            }
        });
        this.scenes.runtime.requestRedraw();
    }
}

module.exports = SceneDrawables;
