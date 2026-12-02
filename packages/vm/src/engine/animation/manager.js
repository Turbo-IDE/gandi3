/**
 * 动画：片段、动画机、参数。挂在 `runtime.animation`。
 *
 * 和瓦片地图一样是 VM 的内置功能：数据在角色的引擎存档里（`extensionStorage['gandi3.engine']`
 * 的 `objects[物体].data.animation`），积木（`extensions/gandi_animation`）只是皮。
 *
 * 每只角色 / 克隆体的播放状态记在 `target._anim`（只在内存里，不进作品）。没有播放状态的角色这里一行都不跑：
 * 绿旗时给有动画机的角色建，积木「播放动画」时给那一只建，停止时全部扔掉。
 *
 * 一步里的先后：积木 → 各扩展的 AFTER_EXECUTE（物理在这里）→ 这里（读参数、走转移、推帧、叠属性轨道）→ 渲染。
 * 由 runtime._step 在 AFTER_EXECUTE 之后直接调 `step()`，所以读到的是这一步物理算完的状态。
 *
 * 动画机分层：第一层（动画机本身）决定造型；`machine.layers` 里的每一层是另一张同样的图，共用参数，
 * 只叠属性轨道、不换造型（受伤闪烁、无敌发光），按权重叠上去。状态可以是片段、混合空间（按一两个参数挑最近的
 * 片段），或者子动画机（一张套在里面的图，走到「出口」就交回外面那一层的转移）。
 */

const log = require('../../util/log');
const Cast = require('../../util/cast');
const {pathNameOf} = require('../../util/folder-tree');
const {objectIdOfTarget, storeVersionOf, STORE_KEY} = require('../collision-shapes');
const {detectClips, framesFor} = require('./detect');
const machineLib = require('./machine');
const {
    beatsOf, frameAtBeat, pickTransition, pathTo, TRACK_PROPS,
    emptyVisual, addTracks, mixVisual, isEmptyVisual, sameVisual, blendPick
} = machineLib;
const {sceneClockOf} = require('./scene-clock');

const EXT_ID = 'gandiAnimation';
const NS = 'animation';
const DATA_VERSION = 1;
const SEP = '//';
/** 触发参数没被用掉，亮多久熄灭（秒），同物理角色的起跳缓冲。 */
const TRIGGER_KEEP = 0.1;
/** 子动画机里的「出口」：转移的目标写它，就是走出这张图、交回外面那一层。 */
const EXIT = '_exit_';

const HAT_FINISHED = `${EXT_ID}_whenFinished`;
const HAT_EVENT = `${EXT_ID}_whenEvent`;
const HAT_ENTER = `${EXT_ID}_whenEnter`;
const HAT_EXIT = `${EXT_ID}_whenExit`;

const ONCE = {once: true, hold: true};

const originalOf = target => (target && target.isOriginal === false ?
    ((target.sprite && target.sprite.clones && target.sprite.clones[0]) || target) : target);

const storeOf = target => {
    const o = originalOf(target);
    const es = o && o.extensionStorage;
    return (es && es[STORE_KEY]) || null;
};

const costumeFolder = name => {
    const at = name.lastIndexOf(SEP);
    return at > 0 ? name.slice(0, at) : '';
};

/** 造型属于哪个物体：盖得住它的最长那个标记（和 collision-shapes、编辑器 objects.ts、fx-core host.js 同一条规则）。 */
const objectIdOf = (marks, full) => {
    const folder = costumeFolder(full);
    let best = '';
    for (const m of marks) {
        if ((folder === m || folder.indexOf(m + SEP) === 0) && m.length > best.length) best = m;
    }
    return best;
};

const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const clamp01 = v => Math.max(0, Math.min(1, v));

/** 存档里的一条属性轨道整理好：不认识的种类丢掉，关键帧按拍排好。 */
const cleanTrack = raw => {
    if (!isRecord(raw) || !Object.prototype.hasOwnProperty.call(TRACK_PROPS, raw.prop)) return null;
    const keys = (Array.isArray(raw.keys) ? raw.keys : [])
        .filter(k => Array.isArray(k) && Number.isFinite(Number(k[0])) && Number.isFinite(Number(k[1])))
        .map(k => [Number(k[0]), Number(k[1])])
        .sort((a, b) => a[0] - b[0]);
    return {prop: raw.prop, ease: ['step', 'linear', 'ease'].indexOf(raw.ease) >= 0 ? raw.ease : 'linear', keys};
};

/** 存档里的一个片段整理成运行时的样子；坏的字段换成缺省值，不抛。 */
const cleanClip = raw => {
    const frames = {};
    if (isRecord(raw.frames)) {
        for (const v of Object.keys(raw.frames)) {
            const list = Array.isArray(raw.frames[v]) ? raw.frames[v] : [];
            frames[v] = list.filter(f => f && typeof f.costume === 'string')
                .map(f => ({costume: f.costume, d: Number(f.d) > 0 ? Number(f.d) : 1}));
        }
    }
    const loop = ['once', 'hold', 'loop', 'pingpong'].indexOf(raw.loop) >= 0 ? raw.loop : 'loop';
    const fps = Math.max(1, Math.min(60, Number(raw.fps) || 8));
    return {
        id: String(raw.id || raw.name),
        name: String(raw.name),
        fps,
        loop,
        frames,
        events: Array.isArray(raw.events) ? raw.events.filter(e => e && typeof e.name === 'string') : [],
        sounds: Array.isArray(raw.sounds) ? raw.sounds.filter(s => s && typeof s.sound === 'string') : [],
        tracks: Array.isArray(raw.tracks) ? raw.tracks.map(cleanTrack).filter(Boolean) : [],
        // 由哪个按名字识别的片段改来的：改了名也不会让识别出来的那份再冒出来
        source: typeof raw.source === 'string' ? raw.source : null,
        auto: false
    };
};

/* ------------------------------------------------------------------ 图（动画机、动画层、子动画机都是一张图） */

const nodeOf = (graph, id) => {
    const list = graph && Array.isArray(graph.states) ? graph.states : [];
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
};

const entryOf = graph => {
    if (!graph || !Array.isArray(graph.states) || graph.states.length === 0) return null;
    return nodeOf(graph, graph.entry) ? graph.entry : graph.states[0].id;
};

const isMachineNode = node => Boolean(node && node.kind === 'machine' && isRecord(node.sub) && Array.isArray(node.sub.states) &&
    node.sub.states.length);

/** 进入一个状态：是子动画机就一路走到它入口的最里面。返回从这一层往里的路径。 */
const descend = (graph, id) => {
    const out = [];
    let g = graph;
    let at = id;
    // 子动画机最多套 8 层：坏数据（自己套自己）不会转死
    for (let depth = 0; at && depth < 8; depth++) {
        out.push(at);
        const node = nodeOf(g, at);
        if (!isMachineNode(node)) break;
        g = node.sub;
        at = entryOf(g);
    }
    return out;
};

/** 路径上每一层的图：graphs[i] 里有 path[i]。 */
const graphsAlong = (root, path) => {
    const out = [root];
    let g = root;
    for (let i = 0; i < path.length - 1; i++) {
        const node = nodeOf(g, path[i]);
        if (!isMachineNode(node)) break;
        g = node.sub;
        out.push(g);
    }
    return out;
};

/** 按名字（或 id）在整张图里找状态，返回从最外层到它的路径（再往里走到入口）。 */
const findPath = (graph, key, depth = 0) => {
    if (!graph || depth > 8) return null;
    for (const s of graph.states || []) {
        if (s.name === key || s.id === key) return descend(graph, s.id);
    }
    for (const s of graph.states || []) {
        if (isMachineNode(s)) {
            const inner = findPath(s.sub, key, depth + 1);
            if (inner) return [s.id].concat(inner);
        }
    }
    return null;
};

/** 这一层图运行时的样子。 */
const freshLayer = (def, id) => {
    const entry = entryOf(def);
    return {
        id,
        def,
        path: entry ? descend(def, entry) : [],
        finished: false,
        exited: {},
        locked: false,
        travel: null,
        lastEdge: null,
        history: [],
        head: freshHead()
    };
};

const freshHead = () => ({clip: null, pos: 0, lap: 0, last: -1, doneFired: false, carry: false, progress: 0});

const copyLayer = l => Object.assign({}, l, {
    path: l.path.slice(),
    exited: Object.assign({}, l.exited),
    travel: l.travel ? l.travel.slice() : null,
    history: [],
    head: Object.assign({}, l.head)
});

class AnimationManager {
    constructor (runtime) {
        this.runtime = runtime;
        /** 有播放状态的角色和克隆体。 */
        this.active = new Set();
        /** 别的模块给的参数来源：名字 → (target) => {键: 值}。物理扩展登记 'physics'。 */
        this.providers = Object.create(null);
        /** 作品在跑（绿旗之后、停止之前）：这段时间里有动画机的角色自动建播放状态。 */
        this.running = false;
        this._anyMachine = false;
        this._gen = 0;
        this._cache = new WeakMap();
        this._errors = new Set();
        this._clock = null;
        /** 这一步各干了多少（调试页看的）。 */
        this.stats = {players: 0, transitions: 0, ms: 0};
        this._transitions = 0;
        /**
         * 帧怎么数、条件怎么算、轨道怎么取值、混合空间挑哪个（machine.js）：编辑器的预览和转移列表直接用这一份，
         * 不在编辑器里再抄一遍规则。
         */
        this.lib = Object.assign({}, machineLib, {detectClips, framesFor, EXIT});

        runtime.on('PROJECT_START', () => this._start());
        runtime.on('PROJECT_STOP_ALL', () => this._stopAll());
    }

    static get EXTENSION_ID () {
        return EXT_ID;
    }

    static get DATA_VERSION () {
        return DATA_VERSION;
    }

    static get EXIT () {
        return EXIT;
    }

    get clock () {
        if (!this._clock) this._clock = sceneClockOf(this.runtime);
        return this._clock;
    }

    /** 编辑器改了动画数据、造型改了名：缓存作废。 */
    invalidate () {
        this._gen++;
    }

    /**
     * 登记一个参数来源（物理扩展装上时调）。
     * @param {string} name 来源名（存档里 `source.kind === 'physics'` 对应 'physics'）
     * @param {function(object): ?object} fn 给一只角色，返回 {键: 值}；不认识这只角色返回 null
     * @returns {function()} 撤销登记
     */
    registerProvider (name, fn) {
        this.providers[name] = fn;
        return () => {
            if (this.providers[name] === fn) delete this.providers[name];
        };
    }

    /* ------------------------------------------------------------------ 数据 */

    /**
     * 这只角色现在所在物体的动画：识别出来的片段和存档里的片段合在一起，外观组，动画机。
     * 按 (存档版本, 造型表, 物体, 作废代数) 缓存在 sprite 上。
     * @param {object} target 角色或克隆体
     * @param {string} [forObject] 问哪个物体（编辑器里选着的那个）；不给就是现在穿的造型所在的物体
     * @returns {?object} {objectId, variants, clips, byName, machine, index, frames}；舞台和没有造型的是 null
     */
    describe (target, forObject) {
        if (!target || target.isStage || !target.sprite) return null;
        const costumes = target.sprite.costumes || [];
        const store = storeOf(target);
        let objectId;
        if (typeof forObject === 'string') objectId = forObject;
        else if (typeof target._animObject === 'string') objectId = target._animObject;
        else objectId = objectIdOfTarget(target);
        const version = storeVersionOf(target);
        let perSprite = this._cache.get(target.sprite);
        if (!perSprite || perSprite.version !== version || perSprite.gen !== this._gen ||
                perSprite.costumes !== costumes || perSprite.length !== costumes.length || perSprite.store !== store) {
            perSprite = {version, gen: this._gen, costumes, length: costumes.length, store, byObject: new Map()};
            this._cache.set(target.sprite, perSprite);
        }
        const hit = perSprite.byObject.get(objectId);
        if (hit) return hit;
        const desc = this._build(store, objectId, costumes);
        perSprite.byObject.set(objectId, desc);
        return desc;
    }

    _build (store, objectId, costumes) {
        const marks = store && Array.isArray(store.marks) ? store.marks : [];
        const index = new Map();
        const frames = [];
        for (let i = 0; i < costumes.length; i++) {
            const full = pathNameOf(costumes[i]);
            if (!index.has(full)) index.set(full, i);
            if (objectIdOf(marks, full) === objectId) frames.push(full);
        }
        const detected = detectClips(frames, objectId);
        const row = store && isRecord(store.objects) ? store.objects[objectId] : null;
        const data = row && isRecord(row.data) && isRecord(row.data[NS]) ? row.data[NS] : null;
        const own = data && Array.isArray(data.clips) ? data.clips.filter(c => isRecord(c) && typeof c.name === 'string').map(cleanClip) : [];
        const clips = [];
        // 先后：识别出来的按造型顺序；存档里有同名的（或由它改来的）用存档那份，排在原位置；只在存档里的接在后面
        for (const c of detected.clips) {
            const mine = own.find(o => o.name === c.name || o.source === c.name);
            if (mine) {
                if (!clips.includes(mine)) clips.push(mine);
                continue;
            }
            const f = {};
            for (const v of Object.keys(c.frames)) f[v] = c.frames[v].map(costume => ({costume, d: 1}));
            clips.push({id: `auto:${c.name}`, name: c.name, fps: 8, loop: 'loop', frames: f, events: [], sounds: [], tracks: [],
                source: null, auto: true});
        }
        for (const c of own) {
            if (!clips.includes(c)) clips.push(c);
        }
        const byName = new Map(clips.map(c => [c.name, c]));
        const machine = data && isRecord(data.machine) && Array.isArray(data.machine.states) && data.machine.states.length ?
            data.machine : null;
        return {objectId, variants: detected.variants, clips, byName, machine, index, frames};
    }

    /** 作品里还有哪只角色带动画机（绿旗时问一次）。 */
    _scanMachines () {
        const scenes = this.runtime.scenes;
        const all = scenes ? scenes.allOriginalTargets() : this.runtime.targets;
        for (const t of all) {
            const s = t && !t.isStage ? storeOf(t) : null;
            if (!s || !isRecord(s.objects)) continue;
            for (const id of Object.keys(s.objects)) {
                const row = s.objects[id];
                const d = row && row.data && row.data[NS];
                if (d && isRecord(d.machine) && Array.isArray(d.machine.states) && d.machine.states.length) return true;
            }
        }
        return false;
    }

    /* ------------------------------------------------------------------ 生命周期 */

    _start () {
        this._stopAll();
        this.invalidate();
        this.running = true;
        this._anyMachine = this._scanMachines();
        if (this._anyMachine) this._adoptMachines();
    }

    _stopAll () {
        for (const t of this.active) {
            if (t._anim) {
                t._anim = null;
                if (t.setAnimVisual) t.setAnimVisual(null);
            }
        }
        this.active.clear();
        this.running = false;
    }

    /** 作品在跑时，有动画机却还没有播放状态的角色（刚上场的场景、新加的角色）补上。 */
    _adoptMachines () {
        const targets = this.runtime.targets;
        for (let i = 0; i < targets.length; i++) {
            const t = targets[i];
            if (t.isStage || t._anim) continue;
            const d = this.describe(t);
            if (d && d.machine) this._player(t, d);
        }
    }

    _player (target, d) {
        if (target._anim) return target._anim;
        const desc = d || this.describe(target);
        const a = {
            obj: desc ? desc.objectId : '',
            base: null,
            shot: null,
            override: false,
            stopped: false,
            paused: false,
            yielded: false,
            speed: 1,
            variant: null,
            // 第一层的播放头：直接放在 a 上（clip / pos / lap / last / doneFired / carry / progress）
            clip: null,
            pos: 0,
            lap: 0,
            last: -1,
            doneFired: false,
            carry: false,
            progress: 0,
            applying: false,
            finishCount: 0,
            finishedName: null,
            events: {},
            vis: null,
            fade: null,
            layerWeights: {},
            px: target.x,
            py: target.y,
            faceX: 0,
            faceY: -1,
            vx: 0,
            vy: 0,
            m: desc && desc.machine ? this._freshMachine(desc.machine) : null
        };
        target._anim = a;
        // 编辑器「试一试」的沙盒角色不进每一步的名单：它由编辑器自己推
        if (!target._animSandbox) this.active.add(target);
        return a;
    }

    _freshMachine (machine) {
        const values = {};
        for (const p of machine.params || []) values[p.id] = p.type === 'number' ? 0 : false;
        const base = freshLayer(machine, 'base');
        const layers = (Array.isArray(machine.layers) ? machine.layers : [])
            .filter(l => isRecord(l) && Array.isArray(l.states) && l.states.length)
            .map(l => freshLayer(l, String(l.id)));
        return {
            def: machine,
            base,
            layers,
            values,
            trig: {},
            // 老接口：第一层最里面那个状态
            get state () {
                return this.base.path[this.base.path.length - 1] || null;
            },
            set state (id) {
                const p = findPath(this.def, id);
                if (p) this.base.path = p;
            },
            get history () {
                return this.base.history;
            },
            get lastEdge () {
                return this.base.lastEdge;
            }
        };
    }

    /** 克隆的那一刻抄一份本体的播放状态（rendered-target 的 makeClone 调）。 */
    onClone (parent, clone) {
        const a = parent && parent._anim;
        if (!a) return;
        const copy = Object.assign({}, a, {events: Object.assign({}, a.events), layerWeights: Object.assign({}, a.layerWeights),
            fade: null, vis: null});
        if (a.m) {
            copy.m = this._freshMachine(a.m.def);
            copy.m.values = Object.assign({}, a.m.values);
            copy.m.trig = Object.assign({}, a.m.trig);
            copy.m.base = copyLayer(a.m.base);
            copy.m.layers = a.m.layers.map(copyLayer);
        }
        clone._anim = copy;
        this.active.add(clone);
        // 画面上的叠加量也跟着：克隆体的 drawable 是按本体的属性建的，没有叠加
        if (a.vis && clone.setAnimVisual) {
            clone.setAnimVisual(a.vis);
            copy.vis = a.vis;
        }
    }

    /** 角色、克隆体被删（rendered-target 的 dispose 调）。 */
    onDispose (target) {
        if (target && target._anim) {
            target._anim = null;
            this.active.delete(target);
        }
    }

    /**
     * 「换成 X 造型」「下一个造型」：这只角色的动画让位，停在这一帧，直到下一次播放 / 到状态 / 继续。
     * @param {object} target 角色
     */
    yieldTo (target) {
        const a = target && target._anim;
        if (a) a.yielded = true;
    }

    /* ------------------------------------------------------------------ 每一步 */

    step () {
        if (this.running && this._anyMachine) this._adoptMachines();
        this._transitions = 0;
        if (this.active.size === 0) {
            this.stats.players = 0;
            this.stats.transitions = 0;
            this.stats.ms = 0;
            return;
        }
        const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : 0;
        for (const t of this.active) {
            try {
                this._stepOne(t);
            } catch (e) {
                const msg = String((e && e.message) || e);
                if (!this._errors.has(msg)) {
                    this._errors.add(msg);
                    log.warn('动画这一步出错了', e);
                }
            }
        }
        this.stats.players = this.active.size;
        this.stats.transitions = this._transitions;
        this.stats.ms = t0 ? performance.now() - t0 : 0;
    }

    _stepOne (target) {
        const a = target._anim;
        if (!a) {
            this.active.delete(target);
            return;
        }
        const d = this.describe(target);
        if (!d) return;
        const dt = target._animSandbox ? target._animDt : this.clock.deltaFor(target);
        // 位移算出来的速度：没装物理也能用（俯视角的 Scratch 运动积木）
        if (dt > 0) {
            a.vx = (target.x - a.px) / dt;
            a.vy = (target.y - a.py) / dt;
            // 最近一次在动时朝哪（停下以后待机朝着那边）
            const sp = Math.hypot(a.vx, a.vy);
            if (sp > 1) {
                a.faceX = a.vx / sp;
                a.faceY = a.vy / sp;
            }
        }
        a.px = target.x;
        a.py = target.y;
        this._syncMachine(a, d);
        if (a.paused || a.yielded || a.stopped) return;
        const m = a.m;
        const machineOn = m && !a.override;
        let stateSpeed = 1;
        let stateClip = null;
        if (m) {
            this._readParams(target, a, m);
            if (machineOn) {
                this._stepGraph(target, a, m, m.base, d);
                const leaf = nodeOf(graphsAlong(m.def, m.base.path).pop(), m.base.path[m.base.path.length - 1]);
                stateClip = this._clipOfNode(leaf, m);
                stateSpeed = this._speedOfNode(leaf, m);
                this._blendCarry(a, leaf, stateClip);
            }
            for (const layer of m.layers) {
                this._stepGraph(target, a, m, layer, d);
            }
        }
        const name = a.shot || (machineOn ? stateClip : a.base);
        const clip = name ? d.byName.get(name) : null;
        const variant = a.variant !== null && d.variants.indexOf(a.variant) >= 0 ? a.variant : (d.variants[0] || '');
        let vis = emptyVisual();
        if (clip) {
            const r = this._advance(target, a, a, clip, variant, d, dt * a.speed * stateSpeed, true);
            if (r) {
                this._apply(target, a, d.index.get(r.costume));
                addTracks(vis, clip.tracks, r.trackPos, 1);
                if (r.finished) {
                    a.finishCount++;
                    a.finishedName = name;
                    if (machineOn && !a.shot) {
                        m.base.finished = true;
                        if (m.base.locked) m.base.locked = false;
                    }
                    this._hat(HAT_FINISHED, target, {clip: name});
                    // 一次性的播完了，回到平时动画（没有就交回动画机；都没有就停在最后一帧）
                    if (a.shot === name && ONCE[clip.loop]) a.shot = null;
                }
            }
        }
        // 动画层：只叠属性轨道，按权重
        if (m) {
            for (const layer of m.layers) {
                const w = this._layerWeight(a, layer);
                const leaf = nodeOf(graphsAlong(layer.def, layer.path).pop(), layer.path[layer.path.length - 1]);
                const lname = this._clipOfNode(leaf, m);
                this._blendCarry(layer.head, leaf, lname);
                const lclip = lname ? d.byName.get(lname) : null;
                if (!lclip) continue;
                const r = this._advance(target, a, layer.head, lclip, variant, d, dt * this._speedOfNode(leaf, m), false);
                if (!r) continue;
                if (w > 0) addTracks(vis, lclip.tracks, r.trackPos, w);
                if (r.finished) {
                    layer.finished = true;
                    if (layer.locked) layer.locked = false;
                }
            }
        }
        // 属性过渡：换状态时从刚才的样子慢慢过去
        if (a.fade) {
            a.fade.t += dt;
            const k = a.fade.dur > 0 ? clamp01(a.fade.t / a.fade.dur) : 1;
            vis = mixVisual(a.fade.from, vis, k);
            if (k >= 1) a.fade = null;
        }
        const out = isEmptyVisual(vis) ? null : vis;
        if (!sameVisual(out, a.vis)) {
            a.vis = out;
            if (target.setAnimVisual) target.setAnimVisual(out);
        }
    }

    /** 动画机的数据换了（编辑器改了、换了物体）：播放状态跟上。 */
    _syncMachine (a, d) {
        if (d.objectId !== a.obj) {
            // 换了一套造型（克隆体换物体）：换成那个物体的动画机，从入口开始
            a.obj = d.objectId;
            a.m = d.machine ? this._freshMachine(d.machine) : null;
            a.clip = null;
            return;
        }
        if (a.m && d.machine && a.m.def !== d.machine) {
            // 编辑器改了动画机：当前状态还在就留着，参数留着
            const keep = a.m;
            a.m = this._freshMachine(d.machine);
            const leaf = keep.state;
            const p = leaf ? findPath(d.machine, leaf) : null;
            if (p) a.m.base.path = p;
            for (const k of Object.keys(a.m.values)) {
                if (Object.prototype.hasOwnProperty.call(keep.values, k)) a.m.values[k] = keep.values[k];
            }
        } else if (a.m && !d.machine) {
            a.m = null;
        } else if (!a.m && d.machine && this.running) {
            a.m = this._freshMachine(d.machine);
        }
    }

    /** 这个节点播哪个片段：片段状态是它的片段，混合空间按参数挑。 */
    _clipOfNode (node, m) {
        if (!node) return null;
        if ((node.kind === 'blend1d' || node.kind === 'blend2d') && isRecord(node.blend)) {
            const bx = Cast.toNumber(m.values[node.blend.x]);
            const by = node.kind === 'blend2d' ? Cast.toNumber(m.values[node.blend.y]) : null;
            return blendPick(node.blend, bx, by);
        }
        return node.clip || null;
    }

    /** 混合空间里换了片段（转向）：接着原来的进度，走路不从头迈步。 */
    _blendCarry (head, node, clipName) {
        const blend = Boolean(node && (node.kind === 'blend1d' || node.kind === 'blend2d'));
        if (blend && head.blendOf === node.id && head.clip && clipName && head.clip !== clipName) head.carry = true;
        head.blendOf = blend ? node.id : null;
    }

    _speedOfNode (node, m) {
        if (!node || !node.speedParam) return 1;
        const v = Math.abs(Number(m.values[node.speedParam]) || 0);
        return Math.min(8, (v * (Number(node.speedScale) || 1)) / 100);
    }

    _layerWeight (a, layer) {
        if (Object.prototype.hasOwnProperty.call(a.layerWeights, layer.id)) return a.layerWeights[layer.id];
        const def = layer.def;
        if (def.on === false) return 0;
        return clamp01((typeof def.weight === 'number' ? def.weight : 100) / 100);
    }

    /**
     * 推一个播放头：换片段时从头（或接着进度）、按时长数帧、记播完。第一层的还管事件、声音。
     * @returns {?{costume: string, trackPos: number, finished: boolean}} 这一步落在哪；片段没有帧是 null
     */
    _advance (target, a, head, clip, variant, d, dbeatTime, primary) {
        if (head.clip !== clip.name) {
            head.clip = clip.name;
            if (!head.carry) head.pos = 0;
            head.carry = false;
            head.lap = 0;
            head.last = -1;
            head.doneFired = false;
        }
        const {frames} = framesFor(clip, variant, d.variants);
        if (frames.length === 0) return null;
        head.pos += dbeatTime * clip.fps;
        const beats = beatsOf(frames);
        let pos = head.pos;
        if (pos < 0 && (clip.loop === 'loop' || clip.loop === 'pingpong')) {
            // 倒放的循环片段：往前绕
            pos = ((pos % beats) + beats) % beats;
        }
        const r = frameAtBeat(frames, clip.loop, pos);
        const once = Boolean(ONCE[clip.loop]);
        let finished = false;
        if (once) {
            const backDone = head.pos <= 0 && head.last >= 0 && dbeatTime < 0;
            if ((r.done || backDone) && !head.doneFired) {
                head.doneFired = true;
                finished = true;
            }
        } else if (r.lap !== head.lap) {
            head.lap = r.lap;
            finished = true;
        }
        if (r.index !== head.last) {
            head.last = r.index;
            this._frameEntered(target, a, clip, r.index, primary);
        }
        // 这一遍里的位置（属性轨道按它取值）和进度（「至少播到 N%」看它）
        let trackPos;
        if (clip.loop === 'loop') trackPos = ((pos % beats) + beats) % beats;
        else if (clip.loop === 'pingpong') {
            const span = 2 * beats;
            const p = ((pos % span) + span) % span;
            trackPos = p > beats ? span - p : p;
        } else trackPos = Math.max(0, Math.min(beats, pos));
        head.progress = once ? Math.max(0, pos) / beats : (Math.max(0, head.pos) / beats);
        return {costume: frames[r.index].costume, trackPos, finished};
    }

    /** 换到这一帧的造型。打上标记：这是动画自己换的，setCostume 不当成「积木换造型」让位。 */
    _apply (target, a, idx) {
        if (typeof idx !== 'number' || idx === target.currentCostume) return;
        a.applying = true;
        try {
            target.setCostume(idx);
        } finally {
            a.applying = false;
        }
    }

    /** 这只角色所在场景的时间（沙盒用自己的钟）。 */
    _now (target) {
        return target._animSandbox ? target._animNow : this.clock.nowFor(target);
    }

    _readParams (target, a, m) {
        const now = this._now(target);
        let physics;
        for (const p of m.def.params || []) {
            const src = p.source || {kind: 'blocks'};
            if (p.type === 'trigger') {
                if (m.values[p.id] === true && m.trig[p.id] !== undefined && now > m.trig[p.id]) m.values[p.id] = false;
                continue;
            }
            // 沙盒里参数由编辑器直接拨，不读物理、变量、位移
            if (target._animSandbox) continue;
            let v;
            if (src.kind === 'var' && src.name) {
                const variable = target.lookupVariableByNameAndType(String(src.name), '');
                if (!variable) continue;
                v = variable.value;
            } else if (src.kind === 'physics' && src.key) {
                if (physics === undefined) {
                    const fn = this.providers.physics;
                    physics = fn ? fn(target) : null;
                }
                if (physics && Object.prototype.hasOwnProperty.call(physics, src.key)) {
                    v = physics[src.key];
                } else {
                    v = this._fallback(a, src.key);
                    if (v === undefined) continue;
                }
            } else if (src.kind === 'motion' && src.key) {
                v = this._fallback(a, src.key);
                if (v === undefined) continue;
            } else {
                continue;
            }
            m.values[p.id] = p.type === 'bool' ? Cast.toBoolean(v) : Cast.toNumber(v);
        }
    }

    /** 没有物理时，几个能从位移算出来的读数（也是参数来源「位移」那一组）。 */
    _fallback (a, key) {
        switch (key) {
        case 'vx': return a.vx;
        case 'vy': return a.vy;
        case 'speed': return Math.hypot(a.vx, a.vy);
        case 'moving': return Math.abs(a.vx) + Math.abs(a.vy) > 1;
        case 'reversing': return false;
        case 'faceX': return a.faceX;
        case 'faceY': return a.faceY;
        default: return undefined;
        }
    }

    /**
     * 一层图走一步：从最外层往里，每一层先看任意状态出发的、再看从这一层当前节点出发的，第一条满足的就走，
     * 整步最多走一条。子动画机里走到「出口」，就让外面那一层「播完就走」的转移能走。
     */
    _stepGraph (target, a, m, layer, d) {
        const params = m.def.params || [];
        if (layer.travel && layer.travel.length) {
            const next = layer.travel[0];
            if (next.from !== layer.path[0]) {
                layer.travel = null;
            } else {
                const leafNode = nodeOf(layer.def, layer.path[0]);
                const done = layer.path.length > 1 ? Boolean(layer.exited[0]) : layer.finished;
                if (next.timing !== 'end' || done || !leafNode) {
                    layer.travel.shift();
                    if (!layer.travel.length) layer.travel = null;
                    this._enter(target, a, m, layer, 0, next.to, next);
                    return;
                }
            }
        }
        const graphs = graphsAlong(layer.def, layer.path);
        const depth = graphs.length;
        for (let i = 0; i < depth; i++) {
            const leaf = i === depth - 1;
            const finished = leaf ? layer.finished : Boolean(layer.exited[i]);
            const progress = leaf ? (layer === m.base ? a.progress : layer.head.progress) : Infinity;
            const tr = pickTransition(graphs[i], layer.path[i], m.values, finished, leaf && layer.locked, params, progress);
            if (!tr) continue;
            if (tr.to === EXIT) {
                if (i > 0 && !layer.exited[i - 1]) {
                    layer.exited[i - 1] = true;
                    this._consume(m, tr);
                    this._transitions++;
                }
                // 出口那条走过了：这一层就停在原地，等外面接走
                if (i > 0) continue;
                return;
            }
            this._enter(target, a, m, layer, i, tr.to, tr);
            return;
        }
    }

    _consume (m, tr) {
        for (const c of tr.when || []) {
            const p = (m.def.params || []).find(x => x.id === c.param);
            if (p && p.type === 'trigger') m.values[p.id] = false;
        }
    }

    /**
     * 第 level 层换到 to（在那一层的图里）。
     * @param {object} target 角色
     * @param {object} a 播放状态
     * @param {object} m 动画机
     * @param {object} layer 哪一层
     * @param {number} level 子动画机的第几级（0 是最外层）
     * @param {string} to 那一级里的状态 id
     * @param {?object} tr 走的哪条转移（积木直接切是 null）
     * @param {Array.<string>} [forcePath] 换完之后的整条路径（直接切到子动画机里面的某个状态时给）
     */
    _enter (target, a, m, layer, level, to, tr, forcePath) {
        const graphs = graphsAlong(layer.def, layer.path);
        const g = graphs[level];
        const into = nodeOf(g, to);
        if (!into) return;
        const oldPath = layer.path.slice();
        const fromLeafNode = nodeOf(graphs[graphs.length - 1], oldPath[oldPath.length - 1]);
        const newPath = forcePath ? forcePath.slice() : oldPath.slice(0, level).concat(descend(g, to));
        layer.path = newPath;
        layer.finished = false;
        layer.locked = Boolean(tr && tr.interrupt === false);
        for (const k of Object.keys(layer.exited)) if (Number(k) >= level) delete layer.exited[k];
        layer.lastEdge = tr ? tr.id : null;
        layer.history.push({from: oldPath[oldPath.length - 1] || null, to: newPath[newPath.length - 1], edge: tr ? tr.id : null,
            at: this._now(target)});
        if (layer.history.length > 20) layer.history.shift();
        this._transitions++;
        if (tr) this._consume(m, tr);
        // 播放头：接着进度的、同一个片段的接着走，否则从头
        const head = layer === m.base ? a : layer.head;
        const newLeaf = nodeOf(graphsAlong(layer.def, newPath).pop(), newPath[newPath.length - 1]);
        const fromClip = this._clipOfNode(fromLeafNode, m);
        const toClip = this._clipOfNode(newLeaf, m);
        if (tr && tr.start === 'carry') {
            if (fromClip !== toClip) head.carry = true;
        } else {
            head.clip = null;
        }
        // 属性过渡
        if (layer === m.base && tr && Number(tr.fade) > 0) {
            a.fade = {from: a.vis || emptyVisual(), t: 0, dur: Number(tr.fade)};
        }
        // 离开的（从最里面往外）和进入的（从外往里）各发一次帽子
        for (let i = oldPath.length - 1; i >= level; i--) {
            const n = nodeOf(graphsAlong(layer.def, oldPath)[i], oldPath[i]);
            if (n) this._hat(HAT_EXIT, target, {exit: n.name});
        }
        const newGraphs = graphsAlong(layer.def, newPath);
        for (let i = level; i < newPath.length; i++) {
            const n = nodeOf(newGraphs[i], newPath[i]);
            if (n) this._hat(HAT_ENTER, target, {enter: n.name});
        }
    }

    _frameEntered (target, a, clip, index, primary) {
        for (const ev of clip.events) {
            if (ev.at !== index) continue;
            a.events[ev.name] = (a.events[ev.name] || 0) + 1;
            this._hat(HAT_EVENT, target, {event: ev.name});
        }
        if (!primary || target._animSandbox) return;
        for (const s of clip.sounds) {
            if (s.at !== index) continue;
            const sounds = target.sprite.sounds || [];
            const sound = sounds.find(x => x.name === s.sound);
            if (sound && target.sprite.soundBank) {
                try {
                    target.sprite.soundBank.playSound(target, sound.soundId);
                } catch (e) {
                    // 声音没解出来：不影响动画
                }
            }
        }
    }

    _hat (opcode, target, info) {
        if (target._animSandbox) return;
        const runtime = this.runtime;
        if (typeof runtime.startHats !== 'function') return;
        runtime.startHats(opcode, null, target, {animation: info});
    }

    /* ------------------------------------------------------------------ 积木用 */

    /**
     * 积木「播放动画」：循环 / 来回的片段记成平时动画，只播一次的盖在上面播（设计稿 4.4）。
     * @param {object} target 角色
     * @param {string} name 片段名
     * @param {boolean} restart 从头（下拉选了「从头」）
     * @returns {boolean} 有这个片段
     */
    play (target, name, restart) {
        const d = this.describe(target);
        const clip = d && d.byName.get(name);
        if (!clip) return false;
        const a = this._player(target, d);
        a.paused = false;
        a.yielded = false;
        a.stopped = false;
        if (ONCE[clip.loop]) {
            if (a.shot !== name || restart) {
                a.shot = name;
                a.clip = null;
            }
            return true;
        }
        a.base = name;
        if (a.m) a.override = true;
        if (restart && !a.shot) a.clip = null;
        return true;
    }

    /**
     * 「播放并等待」：开始等的那一刻记一下（返回值交回给 finishedOnce）。
     * @param {object} target 角色
     * @returns {{count: number, seen: boolean}} 记号
     */
    waitMark (target) {
        const a = target._anim;
        return {count: a ? a.finishCount : 0, seen: false};
    }

    /**
     * 等的那个片段播完一遍了没有：这之后播完过一次；或者已经轮到它播过、现在换成了别的（一次性的播完回去了、
     * 被别的积木换掉了）；或者停了。
     * @param {object} target 角色
     * @param {string} name 片段名
     * @param {{count: number, seen: boolean}} mark waitMark 给的记号
     * @returns {boolean} 不用再等了
     */
    finishedOnce (target, name, mark) {
        const a = target._anim;
        if (!a || a.stopped) return true;
        if (a.clip === name) mark.seen = true;
        if (a.finishCount > mark.count && a.finishedName === name) return true;
        return mark.seen && a.clip !== name;
    }

    /**
     * 「等待动画事件」：开始等时这个事件到过几次。
     * @param {object} target 角色
     * @param {string} name 事件名
     * @returns {number} 次数
     */
    eventCount (target, name) {
        const a = target._anim;
        return a ? (a.events[name] || 0) : 0;
    }

    /** 这只角色已经没有动画在走了（停了、没有播放状态）：等事件的积木不用再等。 */
    isIdle (target) {
        const a = target._anim;
        return !a || a.stopped;
    }

    stop (target) {
        const a = target._anim;
        if (!a) return;
        a.shot = null;
        a.base = null;
        a.stopped = true;
    }

    pause (target) {
        const a = target._anim;
        if (a) a.paused = true;
    }

    resume (target) {
        const d = this.describe(target);
        if (!target._anim && !(d && d.machine)) return;
        const a = this._player(target, d);
        a.paused = false;
        a.yielded = false;
        a.stopped = false;
        a.override = false;
    }

    setSpeed (target, percent) {
        const a = this._player(target);
        a.speed = Cast.toNumber(percent) / 100;
    }

    setFrame (target, n) {
        const a = target._anim;
        const d = this.describe(target);
        if (!a || !d || !a.clip) return;
        const clip = d.byName.get(a.clip);
        if (!clip) return;
        const variant = a.variant !== null ? a.variant : (d.variants[0] || '');
        const {frames} = framesFor(clip, variant, d.variants);
        if (!frames.length) return;
        const k = Math.max(0, Math.min(frames.length - 1, Math.round(Cast.toNumber(n)) - 1));
        let pos = 0;
        for (let i = 0; i < k; i++) pos += frames[i].d;
        a.pos = pos + 1e-6;
        a.last = -1;
        a.doneFired = false;
        this._apply(target, a, d.index.get(frames[k].costume));
    }

    _paramOf (m, name) {
        const key = Cast.toString(name);
        return (m.def.params || []).find(p => p.name === key || p.id === key) || null;
    }

    setParam (target, name, value, add) {
        const d = this.describe(target);
        if (!d || !d.machine) return;
        const a = this._player(target, d);
        if (!a.m) return;
        const p = this._paramOf(a.m, name);
        if (!p) return;
        if (p.type === 'trigger') {
            if (Cast.toBoolean(value)) this.trigger(target, name);
            return;
        }
        if (p.type === 'bool') a.m.values[p.id] = Cast.toBoolean(value);
        else a.m.values[p.id] = (add ? Cast.toNumber(a.m.values[p.id]) : 0) + Cast.toNumber(value);
    }

    trigger (target, name) {
        const d = this.describe(target);
        if (!d || !d.machine) return;
        const a = this._player(target, d);
        if (!a.m) return;
        const p = this._paramOf(a.m, name);
        if (!p || p.type !== 'trigger') return;
        a.m.values[p.id] = true;
        a.m.trig[p.id] = this._now(target) + (Number(p.keep) > 0 ? Number(p.keep) : TRIGGER_KEEP);
    }

    /**
     * 「[走过去 / 直接切] 到状态 [ ]」。走过去：在最外层沿转移的最短路一段一段走（每段守它自己的时机），
     * 走不通、或者状态在子动画机里面，就直接切。
     * @param {object} target 角色
     * @param {string} name 状态名
     * @param {boolean} walk 走过去
     */
    travel (target, name, walk) {
        const d = this.describe(target);
        if (!d || !d.machine) return;
        const a = this._player(target, d);
        if (!a.m) return;
        const key = Cast.toString(name);
        const layer = a.m.base;
        const full = findPath(a.m.def, key);
        if (!full) return;
        a.override = false;
        a.shot = null;
        a.paused = false;
        a.yielded = false;
        a.stopped = false;
        const top = full.length === 1 ? nodeOf(a.m.def, full[0]) : null;
        const path = walk && top ? pathTo(a.m.def, layer.path[0], top.id) : null;
        if (path && path.length) {
            layer.travel = path;
            return;
        }
        if (full.join('/') === layer.path.join('/')) return;
        // 直接切：从第一个不一样的那一级换过去，一路换到它
        const old = layer.path;
        let level = 0;
        while (level < old.length && level < full.length - 1 && old[level] === full[level]) level++;
        this._enter(target, a, a.m, layer, level, full[level], null, full);
    }

    setVariant (target, name) {
        const d = this.describe(target);
        if (!d) return;
        const a = this._player(target, d);
        const key = Cast.toString(name);
        if (d.variants.indexOf(key) >= 0) a.variant = key;
    }

    /**
     * 「把动画层 [ ] 的权重设为 [ ] %」：只改这一只，停止后回到动画页里设的。
     * @param {object} target 角色
     * @param {string} name 层名（或 id）
     * @param {number} percent 0–100
     */
    setLayerWeight (target, name, percent) {
        const d = this.describe(target);
        if (!d || !d.machine) return;
        const a = this._player(target, d);
        if (!a.m) return;
        const key = Cast.toString(name);
        const layer = a.m.layers.find(l => l.def.name === key || l.id === key);
        if (layer) a.layerWeights[layer.id] = clamp01(Cast.toNumber(percent) / 100);
    }

    /** 读数。 */
    info (target) {
        const a = target._anim;
        const d = this.describe(target);
        if (!a || !d) return {clip: '', state: '', variant: d ? (d.variants[0] || '') : '', frame: 0, progress: 0, playing: false};
        let state = '';
        if (a.m) {
            const graphs = graphsAlong(a.m.def, a.m.base.path);
            const leaf = nodeOf(graphs[graphs.length - 1], a.m.base.path[a.m.base.path.length - 1]);
            state = leaf ? leaf.name : '';
        }
        const clip = a.clip ? d.byName.get(a.clip) : null;
        let progress = 0;
        if (clip) {
            const variant = a.variant !== null ? a.variant : (d.variants[0] || '');
            const {frames} = framesFor(clip, variant, d.variants);
            const beats = beatsOf(frames) || 1;
            const pos = ONCE[clip.loop] ? Math.min(a.pos, beats) : ((a.pos % beats) + beats) % beats;
            progress = Math.round((pos / beats) * 100);
        }
        return {
            clip: a.clip || '',
            state,
            variant: a.variant !== null ? a.variant : (d.variants[0] || ''),
            frame: a.last >= 0 ? a.last + 1 : 0,
            progress,
            playing: Boolean(a.clip) && !a.paused && !a.yielded && !a.stopped
        };
    }

    /** 「在状态 [ ]？」：第一层路径上（子动画机和它里面的）任何一个叫这个名字都算。 */
    inState (target, name) {
        const a = target._anim;
        if (!a || !a.m) return false;
        const key = Cast.toString(name);
        const graphs = graphsAlong(a.m.def, a.m.base.path);
        return a.m.base.path.some((id, i) => {
            const n = nodeOf(graphs[i], id);
            return Boolean(n && (n.name === key || n.id === key));
        });
    }

    paramValue (target, name) {
        const a = target._anim;
        if (!a || !a.m) return 0;
        const p = this._paramOf(a.m, name);
        if (!p) return 0;
        const v = a.m.values[p.id];
        return p.type === 'number' ? (Number(v) || 0) : Boolean(v);
    }

    /** 编辑器「运行时跟随」看的：这只角色此刻的动画机。 */
    live (target) {
        const a = target && target._anim;
        if (!a) return null;
        return {
            clip: a.clip,
            frame: a.last,
            state: a.m ? a.m.state : null,
            path: a.m ? a.m.base.path.slice() : [],
            layers: a.m ? a.m.layers.map(l => ({id: l.id, path: l.path.slice(), weight: this._layerWeight(a, l), lastEdge: l.lastEdge})) : [],
            values: a.m ? Object.assign({}, a.m.values) : {},
            lastEdge: a.m ? a.m.base.lastEdge : null,
            history: a.m ? a.m.base.history.slice() : [],
            paused: a.paused,
            yielded: a.yielded,
            stopped: a.stopped,
            override: a.override
        };
    }

    /**
     * 编辑器「试一试」用的沙盒：同一套规则推一个不在舞台上的替身，参数由编辑器拨，不换角色的造型、不发帽子、
     * 不出声。编辑器拿它画状态图上的当前状态和预览，规则只有这一份。
     * @param {object} target 角色（本体）
     * @param {string} objectId 物体
     * @returns {object} {reset, setValue, trigger, travel, step(dt) → 快照}
     */
    sandbox (target, objectId) {
        const original = originalOf(target);
        const fake = {
            isStage: false,
            isOriginal: true,
            id: `${original.id}:sandbox`,
            sprite: original.sprite,
            runtime: this.runtime,
            extensionStorage: original.extensionStorage,
            x: 0,
            y: 0,
            currentCostume: original.currentCostume,
            _animSandbox: true,
            _animObject: objectId,
            _animDt: 0,
            _animNow: 0,
            _anim: null,
            vis: null,
            setCostume (i) {
                this.currentCostume = i;
            },
            setAnimVisual (v) {
                this.vis = v;
            },
            lookupVariableByNameAndType: () => null
        };
        const api = {
            reset: () => {
                fake._anim = null;
                fake._animNow = 0;
                fake.vis = null;
                this._player(fake);
                return api;
            },
            setValue: (id, value) => {
                const a = fake._anim;
                if (a && a.m) a.m.values[id] = value;
            },
            trigger: name => this.trigger(fake, name),
            travel: (name, walk) => this.travel(fake, name, walk),
            step: dt => {
                if (!fake._anim) api.reset();
                const a = fake._anim;
                fake._animDt = dt;
                fake._animNow += dt;
                this._stepOne(fake);
                const costume = original.sprite.costumes[fake.currentCostume];
                return {
                    path: a.m ? a.m.base.path.slice() : [],
                    layers: a.m ? a.m.layers.map(l => ({id: l.id, path: l.path.slice(), weight: this._layerWeight(a, l),
                        lastEdge: l.lastEdge})) : [],
                    clip: a.clip,
                    frame: a.last,
                    costume: costume ? pathNameOf(costume) : null,
                    vis: fake.vis,
                    lastEdge: a.m ? a.m.base.lastEdge : null,
                    values: a.m ? Object.assign({}, a.m.values) : {},
                    exited: a.m ? Object.assign({}, a.m.base.exited) : {}
                };
            }
        };
        return api.reset();
    }

    /** 作品里有动画数据或用了积木，积木栏里就该有「动画」那一类：还没装就装上（同瓦片地图）。 */
    ensureBlocks () {
        const manager = this.runtime.extensionManager;
        if (!manager || typeof manager.loadExtensionIdSync !== 'function') return;
        try {
            if (!manager.isExtensionLoaded(EXT_ID)) manager.loadExtensionIdSync(EXT_ID);
        } catch (error) {
            log.warn('动画积木没装上', error);
        }
    }
}

module.exports = AnimationManager;
