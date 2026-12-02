const log = require('../../util/log');
const S = require('./sources');
const {DEFAULT_CONFIG, CONFIG_VERSION, MOVE_IDS} = require('./defaults');
const Gamepad = require('../../io/gamepad');

/**
 * 输入系统：动作、绑定、按键组、改键。
 *
 * 规则只在这里写一份：积木扩展 gandi_input 只是外壳，编辑器的输入面板、播放器的键位设置页只读写数据。
 *
 * 只有一种动作：按键，带力度 0–1。键盘键、手柄按键、触屏按钮按下是 1；摇杆的一个方向和扳机按推了多少给
 * 0–1（死区 0.2，超过的部分线性映射）。「按住」= 力度 ≥ 0.5；刚按下 / 刚松开是这个布尔的边沿。
 * 「移动输入」由 up / down / left / right 四个动作合成，斜向压回长度 1。
 *
 * 每帧开头（runtime._step 执行线程之前）`step()` 统一采样一次：读手柄，合并这一帧之前到达的键盘、
 * 鼠标、触屏事件，按组和优先级算出每个动作的状态。所以这一帧里所有脚本读到的值都一样。
 *
 * 作品里没有装 gandiInput 扩展时 `active` 是 false，键盘事件不记、手柄不读，开销为零。
 */

const HAT_ACTION = 'gandiInput_whenAction';
const HAT_DEVICE = 'gandiInput_whenDeviceChanged';
const HAT_BINDINGS = 'gandiInput_whenBindingsChanged';

/** 「任意动作」在积木字段里的值。 */
const ANY = '_any_';
/** 改键监听默认多久没有输入就自动取消（秒）；0 是不限时。 */
const LISTEN_SECONDS = 10;
/** 力度到多少算「按住」。 */
const PRESS_POINT = 0.5;
/** 按住了没有：留一点浮点余量（摇杆推 0.6 算出来是 0.49999…，应当算刚好一半）。 */
const isHeld = v => v >= PRESS_POINT - 1e-9;
/** 迁移出来的方向动作的名字后缀。 */
const DIR_NAMES = {up: '上', down: '下', left: '左', right: '右'};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = (v, d) => {
    const n = Number(v);
    return isFinite(n) ? n : d;
};
const clone = o => JSON.parse(JSON.stringify(o));
const round4 = n => Math.round(n * 1e4) / 1e4;
const newState = () => ({held: false, pressed: false, justPressed: false, released: false, heldSince: 0, bufferUntil: 0, strength: 0});

/**
 * 版本 1 的配置（有方向 / 数值两种动作类型、四键合成绑定）改写成版本 2：
 * - 方向动作拆成四个按键动作。默认的 `move` 拆成 up / down / left / right（已有同 id 的动作就把绑定并进去），
 *   别的拆成 `<id>_up` 这样的四个，名字「<名字>·上」。原来的 id 记进 `aliases`：老积木引用它照样能跑，
 *   按住 = 四个方向任一按住，「方向」积木按四个算。
 * - 数值动作变成按键动作（扳机的力度语义不变）。两键合成 / 整根摇杆的那一半（负方向）另建 `<id>_neg`，
 *   `aliases[id] = {neg, pos}`，老的「数值」积木读到的仍是 正 − 负。
 * - 按钮动作上的四键合成拆成几条单键（原来就是「任一方向按着就算」）。
 * - 绑整根摇杆、触屏摇杆的方向动作拆成四个方向来源（`pad:leftStick.up`、`touch:stick.up`）。
 * @param {object} src 配置
 * @returns {object} 新对象（未规整）
 */
const migrate = function (src) {
    const actions = (Array.isArray(src.actions) ? src.actions : []).filter(a => a && typeof a.id === 'string' && a.id);
    const binds = Array.isArray(src.binds) ? src.binds : [];
    const touchSticks = new Set((Array.isArray(src.touch) ? src.touch : []).filter(t => t && t.kind === 'stick').map(t => t.id));
    const taken = new Set(actions.map(a => a.id));
    const unique = base => {
        let id = base;
        for (let n = 2; taken.has(id); n++) id = `${base}${n}`;
        taken.add(id);
        return id;
    };
    const aliases = Object.assign({}, src.aliases && typeof src.aliases === 'object' ? src.aliases : {});
    const out = [];
    /** 老 id → {up, down, left, right}（方向）或 {neg, pos}（数值）。 */
    const plan = new Map();
    const bare = a => {
        const o = Object.assign({}, a);
        delete o.type;
        delete o.deadzone;
        return o;
    };
    for (const a of actions) {
        if (a.type === 'vector') {
            const map = {};
            const isMove = a.id === 'move';
            for (const d of S.DIRS) {
                let id = isMove ? d : `${a.id}_${d}`;
                // 默认的 move 并进已有的 up / down / left / right；别的撞了 id 就另取一个
                const exists = taken.has(id);
                if (exists && !isMove) id = unique(id);
                else taken.add(id);
                map[d] = id;
                if (!(isMove && exists)) {
                    const name = isMove && a.name === '移动' ? DIR_NAMES[d] : `${a.name || a.id}·${DIR_NAMES[d]}`;
                    out.push(Object.assign(bare(a), {id, name}));
                }
            }
            plan.set(a.id, map);
            aliases[a.id] = map;
        } else if (a.type === 'value') {
            out.push(bare(a));
            plan.set(a.id, {pos: a.id, neg: null, name: a.name || a.id, base: bare(a)});
        } else {
            out.push(bare(a));
        }
    }
    const negOf = id => {
        const p = plan.get(id);
        if (!p.neg) {
            p.neg = unique(`${id}_neg`);
            const at = out.findIndex(x => x.id === id);
            out.splice(at + 1, 0, Object.assign({}, p.base, {id: p.neg, name: `${p.name}·反向`}));
            aliases[id] = {neg: p.neg, pos: id};
        }
        return p.neg;
    };
    const outBinds = [];
    const push = (action, group, b) => outBinds.push(Object.assign({}, b, {action, group}));
    for (const b of binds) {
        if (!b || typeof b !== 'object') continue;
        const p = plan.get(b.action);
        if (p && !('pos' in p)) {
            const parts = S.splitComposite(b, touchSticks);
            if (parts) for (const d of S.DIRS) if (parts[d]) push(p[d], b.group, parts[d]);
            continue;
        }
        if (p) {
            const parts = S.splitComposite(b, touchSticks);
            if (!parts) {
                outBinds.push(Object.assign({}, b));
                continue;
            }
            const pos = parts.pos || parts.right;
            const neg = parts.neg || parts.left;
            if (pos) push(b.action, b.group, pos);
            if (neg) push(negOf(b.action), b.group, neg);
            continue;
        }
        // 按钮：合成绑定原来就是「任一方向按着」，拆成几条单键
        const parts = typeof b.input === 'string' ? null : S.splitComposite(b, touchSticks);
        if (parts) {
            for (const k of Object.keys(parts)) push(b.action, b.group, parts[k]);
            continue;
        }
        outBinds.push(Object.assign({}, b));
    }
    return Object.assign({}, src, {v: CONFIG_VERSION, actions: out, binds: outBinds, aliases});
};

/** 要不要迁移：版本旧、还有带类型的动作、还有合成绑定。 */
const needsMigration = src => src.v !== CONFIG_VERSION ||
    (Array.isArray(src.actions) && src.actions.some(a => a && (a.type === 'vector' || a.type === 'value'))) ||
    (Array.isArray(src.binds) && src.binds.some(b => b && typeof b === 'object' && typeof b.input !== 'string'));

/**
 * 规整作品里的输入配置。认不出的条目跳过，不认识的键原样带着走。版本旧的先迁移（`migrate`）。
 * @param {*} raw gandi.input
 * @returns {object} 新对象
 */
const normalizeConfig = function (raw) {
    let src = raw && typeof raw === 'object' ? raw : {};
    if (needsMigration(src)) src = migrate(src);
    const actions = [];
    const actionIds = new Set();
    for (const a of Array.isArray(src.actions) ? src.actions : []) {
        if (!a || typeof a.id !== 'string' || !a.id || actionIds.has(a.id)) continue;
        actionIds.add(a.id);
        const o = Object.assign({}, a, {name: typeof a.name === 'string' && a.name ? a.name : a.id});
        delete o.type;
        actions.push(o);
    }
    const groups = [];
    const groupIds = new Set();
    for (const g of Array.isArray(src.groups) ? src.groups : []) {
        if (!g || typeof g.id !== 'string' || !g.id || groupIds.has(g.id)) continue;
        groupIds.add(g.id);
        groups.push(Object.assign({}, g, {
            name: typeof g.name === 'string' && g.name ? g.name : g.id,
            priority: num(g.priority, 0),
            on: g.on !== false,
            consume: g.consume === true
        }));
    }
    if (!groups.length) {
        groups.push({id: 'main', name: '通用', priority: 0, on: true, consume: false});
        groupIds.add('main');
    }
    const binds = [];
    const seen = new Set();
    for (const b of Array.isArray(src.binds) ? src.binds : []) {
        if (!b || !actionIds.has(b.action)) continue;
        const norm = S.normalizeBinding(b);
        if (!norm) continue;
        const group = groupIds.has(b.group) ? b.group : groups[0].id;
        // 迁移会把「WASD」和「方向键」拆出同样的单键：同一个动作、同一个组里一模一样的只留一条
        const key = `${b.action}|${group}|${S.bindingKey(norm)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const out = Object.assign({}, b, norm, {group});
        // 规整丢掉的字段（摇杆上的触发方式）不能被原对象带回来
        for (const k of ['with', 'how', 'time']) if (!(k in norm)) delete out[k];
        for (const k of ['up', 'down', 'left', 'right', 'neg', 'pos']) delete out[k];
        binds.push(out);
    }
    const touch = [];
    const touchIds = new Set();
    for (const t of Array.isArray(src.touch) ? src.touch : []) {
        if (!t || typeof t.id !== 'string' || !t.id || touchIds.has(t.id)) continue;
        touchIds.add(t.id);
        touch.push(Object.assign({}, t, {kind: t.kind === 'stick' ? 'stick' : 'button'}));
    }
    // 别名：老积木里的方向 / 数值动作 id → 迁移出来的几个动作。只留值都是字符串的
    const aliases = {};
    const rawAliases = src.aliases && typeof src.aliases === 'object' ? src.aliases : {};
    for (const id of Object.keys(rawAliases)) {
        const m = rawAliases[id];
        if (!m || typeof m !== 'object') continue;
        const keys = Object.keys(m).filter(k => typeof m[k] === 'string' && m[k]);
        const dirs = keys.length && keys.every(k => S.DIRS.indexOf(k) >= 0);
        const axis = keys.length === 2 && 'neg' in m && 'pos' in m;
        if (!dirs && !axis) continue;
        if (dirs && actionIds.has(id)) continue;
        aliases[id] = {};
        for (const k of keys) aliases[id][k] = m[k];
    }
    const out = Object.assign({}, src, {v: CONFIG_VERSION, actions, groups, binds, touch, selfSave: src.selfSave === true});
    if (Object.keys(aliases).length) out.aliases = aliases;
    else delete out.aliases;
    return out;
};

/** 绑定里只留规整后的字段（去掉 action / group 这些配置层的键）。 */
const bareBinding = b => S.normalizeBinding(b);

class InputManager {
    constructor (runtime) {
        this.runtime = runtime;
        /** 作品装了 gandiInput 扩展才是 true。 */
        this.active = false;
        /** 现在的时间（毫秒）。测试换成假的钟。 */
        this.now = () => Date.now();
        /** 读手柄。测试换成假的。 */
        this.getGamepads = Gamepad.browserGamepads;
        /** 内置自动保存用的存储。测试换成假的。 */
        this.storage = null;

        this.frame = 0;
        /** 来源 → {down, value, pressedAt, releasedAt, since}。pressedAt / releasedAt 是帧号。 */
        this._src = new Map();
        /** 摇杆 → {x, y}，y 向上为正（`pad:leftStick`、`touch:<id>`）。 */
        this._sticks = new Map();
        this._padConnected = false;

        /** 当前设备：'key' / 'pad' / 'touch'。 */
        this.device = 'key';
        this.brand = 'xbox';
        this._deviceChanged = false;

        /** 玩家改过的键位：动作 id → 设备 → 绑定数组。 */
        this.overrides = {};
        this._lastJSON = '';
        this._bindingsChanged = false;
        this._storageKey = null;

        /** 动作 id → 每帧的状态。 */
        this.state = new Map();
        /** 老方向动作的别名 id → 合成出来的状态（按住 = 四个方向任一按住）。 */
        this.aliasState = new Map();
        /** 动作 id → {tap, hold}：积木「模拟」的。 */
        this._sim = new Map();
        /** 组 id → 开着没有（运行时）。 */
        this._groupOn = new Map();
        /** 组 id → 下一帧要变成什么。 */
        this._groupPending = new Map();
        /** 绑定 → 触发方式要记的东西。重编译时整个换掉。 */
        this._bindState = new WeakMap();

        this._listen = null;
        this.touchVisible = true;
        /** 键位设置页开着：动作一律当没按（作品照跑，角色不会跟着设置页里的按键乱动）。 */
        this.suspended = false;

        this.customized = false;
        this._setConfig(clone(DEFAULT_CONFIG));

        runtime.on('PROJECT_START', () => this._resetRun());
        // 卸掉扩展就不再采样（装上时扩展的构造函数置 true）
        runtime.on('EXTENSION_DELETED', info => {
            if (info && info.id === 'gandiInput') {
                this.active = false;
                this.releaseAll();
            }
        });
        runtime.on('PROJECT_STOP_ALL', () => {
            this.cancelListen();
            this.releaseAll();
            this._resetRun();
        });
    }

    // ------------------------------------------------------------------ 配置

    _setConfig (cfg) {
        this.config = normalizeConfig(cfg);
        this._actions = new Map(this.config.actions.map(a => [a.id, a]));
        this._groupOn.clear();
        this._groupPending.clear();
        for (const g of this.config.groups) this._groupOn.set(g.id, g.on);
        for (const id of Array.from(this.state.keys())) if (!this._actions.has(id)) this.state.delete(id);
        this.aliasState.clear();
        for (const id of Object.keys(this.overrides)) if (!this._actions.has(id)) delete this.overrides[id];
        this._compile();
    }

    /**
     * 作品装载时调（sb3 反序列化）。玩家改过的键位清空、自动保存的 key 清空：换了作品，
     * 宿主要重新 setAutosaveKey。老配置在这里迁移成新格式（存档时写回新格式）。
     * @param {*} raw 作品的 gandi.input，没有是 null
     */
    loadProject (raw) {
        this.cancelListen();
        // 新作品装了扩展才会再置 true（扩展在这之后装）
        this.active = false;
        this.overrides = {};
        this._storageKey = null;
        this.customized = Boolean(raw && typeof raw === 'object');
        this._setConfig(this.customized ? raw : clone(DEFAULT_CONFIG));
        this._lastJSON = this.exportJSON();
        this._bindingsChanged = false;
        this.touchVisible = true;
    }

    /** 存档：作者没改过就不写（返回 null），老作品一个字节不多。 */
    serialize () {
        return this.customized ? clone(this.config) : null;
    }

    /** 给编辑器面板：一份可以随便改的副本。 */
    getConfig () {
        return clone(this.config);
    }

    /**
     * 编辑器面板改完写回来。之后这份配置跟着作品存。
     * @param {object} cfg 新配置
     */
    setConfig (cfg) {
        this.customized = true;
        this._setConfig(clone(cfg));
        this._changed();
        this.runtime.emit('GANDI_INPUT_CONFIG');
        // 积木的下拉（动作、组）和积木栏里的默认值跟着变
        if (typeof this.runtime.requestToolboxExtensionsUpdate === 'function') this.runtime.requestToolboxExtensionsUpdate();
        if (typeof this.runtime.emitProjectChanged === 'function') this.runtime.emitProjectChanged();
    }

    /** 恢复成新作品自带的那一套（作品里不再写 gandi.input）。 */
    resetConfig () {
        this.customized = false;
        this._setConfig(clone(DEFAULT_CONFIG));
        this._changed();
        this.runtime.emit('GANDI_INPUT_CONFIG');
        if (typeof this.runtime.requestToolboxExtensionsUpdate === 'function') this.runtime.requestToolboxExtensionsUpdate();
        if (typeof this.runtime.emitProjectChanged === 'function') this.runtime.emitProjectChanged();
    }

    /**
     * 按 id 或名字认动作（积木的下拉能塞变量，塞进来的可能是名字）。
     * @param {*} v 值
     * @returns {?object} 动作
     */
    actionOf (v) {
        const s = String(v);
        if (this._actions.has(s)) return this._actions.get(s);
        for (const a of this.config.actions) if (a.name === s) return a;
        return null;
    }

    /**
     * 老方向动作的别名（`move` → 四个方向动作）。真有这个 id 的动作时不算别名。
     * @param {*} v 积木里的值
     * @returns {?object} {up, down, left, right}
     */
    aliasOf (v) {
        const s = String(v);
        const al = this.config.aliases;
        if (!al || this._actions.has(s) || !Object.prototype.hasOwnProperty.call(al, s)) return null;
        return al[s].pos ? null : al[s];
    }

    /**
     * 积木里的引用认成什么：动作 id，或者老方向动作的别名 id。认不出是 null。
     * 帽子按这个 id 比对事件表。
     * @param {*} v 积木里的值
     * @returns {?string} id
     */
    refId (v) {
        const a = this.actionOf(v);
        if (a) return a.id;
        return this.aliasOf(v) ? String(v) : null;
    }

    groupOf (v) {
        const s = String(v);
        return this.config.groups.find(g => g.id === s) || this.config.groups.find(g => g.name === s) || null;
    }

    /**
     * 这个动作在这一列设备上，改键改的是哪个组：作者默认绑定里有这一列的、优先级最低的那个组；
     * 都没有就是优先级最低的组。按默认绑定算，所以玩家怎么改都落在同一个组里。
     */
    _baseGroup (actionId, device) {
        let best = null;
        for (const b of this.config.binds) {
            if (b.action !== actionId || S.deviceOfBinding(b) !== device) continue;
            const g = this.config.groups.find(x => x.id === b.group);
            if (g && (!best || g.priority < best.priority)) best = g;
        }
        if (best) return best.id;
        let low = this.config.groups[0];
        for (const g of this.config.groups) if (g.priority < low.priority) low = g;
        return low.id;
    }

    /** 作者给的默认绑定：这个动作、这个组、这一列。 */
    _defaultBinds (actionId, groupId, device) {
        return this.config.binds
            .filter(b => b.action === actionId && b.group === groupId && S.deviceOfBinding(b) === device)
            .map(bareBinding);
    }

    /** 现在生效的绑定（玩家改过的盖在默认上）：这个动作在它改键那个组里的这一列。 */
    bindsFor (actionId, device) {
        const over = this.overrides[actionId];
        if (over && Array.isArray(over[device])) return over[device].map(b => Object.assign({}, b));
        return this._defaultBinds(actionId, this._baseGroup(actionId, device), device);
    }

    /** 把默认绑定和玩家改过的合成每个组的一张表，按优先级从高到低排。 */
    _compile () {
        const groups = this.config.groups
            .map((g, i) => ({g, i}))
            .sort((a, b) => (b.g.priority - a.g.priority) || (a.i - b.i))
            .map(({g}) => ({id: g.id, consume: g.consume, binds: []}));
        const byId = new Map(groups.map(g => [g.id, g]));
        const add = (actionId, groupId, b) => {
            const action = this._actions.get(actionId);
            const group = byId.get(groupId);
            if (!action || !group || !b) return;
            group.binds.push({
                action, b,
                main: b.input,
                mods: b.with || [],
                analog: S.isAnalog(b.input),
                claims: [b.input]
            });
        };
        for (const b of this.config.binds) {
            const device = S.deviceOfBinding(b);
            const over = this.overrides[b.action];
            if (over && Array.isArray(over[device]) && b.group === this._baseGroup(b.action, device)) continue;
            add(b.action, b.group, bareBinding(b));
        }
        for (const actionId of Object.keys(this.overrides)) {
            for (const device of S.DEVICES) {
                const list = this.overrides[actionId][device];
                if (!Array.isArray(list)) continue;
                const groupId = this._baseGroup(actionId, device);
                for (const b of list) add(actionId, groupId, b);
            }
        }
        this._groups = groups;
        this._bindState = new WeakMap();
    }

    // ------------------------------------------------------------------ 原始输入

    _rec (source) {
        let r = this._src.get(source);
        if (!r) {
            r = {down: false, value: 0, pressedAt: -1, releasedAt: -1, since: 0};
            this._src.set(source, r);
        }
        return r;
    }

    _press (source, value, at) {
        const r = this._rec(source);
        r.value = value;
        if (r.down) return;
        r.down = true;
        r.pressedAt = at;
        r.since = this.now();
        this._noteDevice(S.deviceOfSource(source));
    }

    _release (source, at) {
        const r = this._src.get(source);
        if (!r || !r.down) return;
        r.down = false;
        r.value = 0;
        r.releasedAt = at;
    }

    /**
     * 宿主一开始就知道的设备（手机、平板打开时是触屏），不发「当切换设备」。
     * @param {string} device 'key' | 'pad' | 'touch'
     */
    setInitialDevice (device) {
        if (S.DEVICES.indexOf(device) >= 0) this.device = device;
    }

    /** 舞台上有手指按下（不一定按在控件上）：当前设备换成触屏，触屏控件随之出现。 */
    noteTouch () {
        if (this.active) this._noteDevice('touch');
    }

    /**
     * 键位设置页开 / 关。开的时候全部松开一次。
     * @param {boolean} on 开着没有
     */
    setSuspended (on) {
        const v = Boolean(on);
        if (v === this.suspended) return;
        this.suspended = v;
        if (v) this.releaseAll();
        // 触屏控件在设置页开着时收起来
        this.runtime.emit('GANDI_INPUT_SUSPENDED', v);
    }

    _noteDevice (device) {
        if (!device || device === this.device) return;
        this.device = device;
        this._deviceChanged = true;
    }

    /** io/keyboard.js 转过来的键盘事件。 */
    onKey (data) {
        if (!this.active) return;
        const source = S.keySourceOf(data);
        if (!source) return;
        if (data.isDown) this._press(source, 1, this.frame + 1);
        else this._release(source, this.frame + 1);
    }

    /** io/mouse.js 转过来的鼠标按钮事件。 */
    onMouseButton (button, isDown) {
        if (!this.active) return;
        const source = S.mouseSourceOf(button);
        if (isDown) this._press(source, 1, this.frame + 1);
        else this._release(source, this.frame + 1);
    }

    /** 滚轮：按下又松开在同一帧，算轻点一下。 */
    onWheel (deltaY) {
        if (!this.active || !deltaY) return;
        const source = deltaY < 0 ? 'mouse:wheelUp' : 'mouse:wheelDown';
        this._press(source, 1, this.frame + 1);
        this._release(source, this.frame + 1);
    }

    /**
     * 触屏控件（舞台叠加层）报上来的值：按钮给 0 / 1，摇杆给 {x, y}（y 向上为正，长度不超过 1）。
     * 摇杆的四个方向是 `touch:<id>.up` 这样的来源，按那个方向上的分量给力度。
     * @param {string} id 控件 id
     * @param {number|{x: number, y: number}} value 值
     */
    setTouch (id, value) {
        if (!this.active) return;
        const source = `touch:${id}`;
        if (value && typeof value === 'object') {
            const x = clamp(num(value.x, 0), -1, 1);
            const y = clamp(num(value.y, 0), -1, 1);
            this._sticks.set(source, {x, y});
            if (Math.hypot(x, y) >= PRESS_POINT) this._noteDevice('touch');
            return;
        }
        const v = clamp(num(value, 0), 0, 1);
        if (v >= PRESS_POINT) this._press(source, v, this.frame + 1);
        else this._release(source, this.frame + 1);
    }

    /**
     * 全部松开（页面失焦、作品停止、开始改键）。各发一次「松开」：下一帧照常算出 released。
     * 否则切出窗口再回来，角色会一直往前走。
     */
    releaseAll () {
        for (const source of this._src.keys()) this._release(source, this.frame + 1);
        for (const v of this._sticks.values()) {
            v.x = 0;
            v.y = 0;
        }
        this._sim.clear();
    }

    _pollPads () {
        const merged = Gamepad.mergePads(this.getGamepads());
        if (!merged) {
            if (this._padConnected) {
                this._padConnected = false;
                for (const name of S.PAD_BUTTONS) this._release(`pad:${name}`, this.frame);
                this._sticks.set('pad:leftStick', {x: 0, y: 0});
                this._sticks.set('pad:rightStick', {x: 0, y: 0});
            }
            return;
        }
        this._padConnected = true;
        this.brand = S.brandOf(merged.id);
        for (let i = 0; i < S.PAD_BUTTONS.length; i++) {
            const source = `pad:${S.PAD_BUTTONS[i]}`;
            const v = merged.buttons[i];
            if (v >= PRESS_POINT) this._press(source, v, this.frame);
            else this._release(source, this.frame);
            // 扳机的力度按这一帧的读数（推了一点、还没到按下也有力度）
            this._rec(source).value = v;
        }
        const ax = merged.axes;
        const sticks = [['pad:leftStick', ax[0], -ax[1]], ['pad:rightStick', ax[2], -ax[3]]];
        for (const [source, x, y] of sticks) {
            this._sticks.set(source, {x, y});
            if (Math.hypot(x, y) >= PRESS_POINT) this._noteDevice('pad');
        }
    }

    /**
     * 来源此刻的力度 0–1：摇杆方向取那个方向的分量（去掉死区），整根摇杆是推了多远，扳机按推了多少，
     * 其余按下是 1。
     * @param {string} source 来源
     * @returns {number} 力度
     */
    _strengthOf (source) {
        const sd = S.stickDirOf(source);
        if (sd) {
            const st = this._sticks.get(sd.stick);
            return st ? S.stickStrength(st, sd.dir) : 0;
        }
        const st = this._sticks.get(source);
        if (st) return S.stickStrength(st);
        const r = this._src.get(source);
        if (S.PAD_ANALOG.has(source)) return r ? S.deadzoneMap(r.value) : 0;
        return r && r.down ? 1 : 0;
    }

    // ------------------------------------------------------------------ 每帧

    step () {
        if (!this.active) return;
        this.frame++;
        const now = this.now();
        if (this._groupPending.size) {
            for (const [id, on] of this._groupPending) this._groupOn.set(id, on);
            this._groupPending.clear();
        }
        this._pollPads();

        const acc = new Map();
        for (const a of this.config.actions) acc.set(a.id, {strength: 0, fired: false, edge: false});
        if (this._listen) {
            this._stepListen(now);
        } else if (!this.suspended) {
            this._evaluate(now, acc);
        }
        const events = this._finish(now, acc);

        const rt = this.runtime;
        const has = op => typeof rt.hasScriptsForOpcode !== 'function' || rt.hasScriptsForOpcode(op);
        try {
            if (this._bindingsChanged) {
                this._bindingsChanged = false;
                if (has(HAT_BINDINGS)) rt.startInputHats(HAT_BINDINGS);
            }
            if (this._deviceChanged) {
                this._deviceChanged = false;
                rt.emit('GANDI_INPUT_DEVICE', this.device);
                if (has(HAT_DEVICE)) rt.startInputHats(HAT_DEVICE);
            }
            if (events.length && has(HAT_ACTION)) rt.startInputHats(HAT_ACTION, null, {gandiInput: events});
        } catch (e) {
            log.warn('gandiInput: 发帽子出错', e);
        }
    }

    /** 开着的组，从高到低；遇到「吃掉输入」的组就停。 */
    _liveGroups () {
        const out = [];
        for (const g of this._groups) {
            if (!this._groupOn.get(g.id)) continue;
            out.push(g);
            if (g.consume) break;
        }
        return out;
    }

    _modsOk (c, mainRec) {
        for (const m of c.mods) {
            const r = this._src.get(m);
            if (!r || !r.down) return false;
            if (mainRec && r.since > mainRec.since && mainRec.down) return false;
        }
        return true;
    }

    _evaluate (now, acc) {
        const frame = this.frame;
        const groups = this._liveGroups();

        // 组合键：同一个主键上，修饰键都按着的绑定里修饰键最多的那几条才算，少的被挡住
        const chord = new Map();
        for (const g of groups) {
            for (const c of g.binds) {
                if (!c.mods.length) continue;
                const r = this._src.get(c.main);
                if (!r || !(r.down || r.pressedAt === frame)) continue;
                if (!this._modsOk(c, r)) continue;
                if ((chord.get(c.main) || 0) < c.mods.length) chord.set(c.main, c.mods.length);
            }
        }

        // 同一个来源只有开着的组里优先级最高的那个组能用
        const claimed = new Set();
        for (const g of groups) {
            const mine = [];
            for (const c of g.binds) {
                if (c.claims.some(s => claimed.has(s))) continue;
                const suppressed = (chord.get(c.main) || 0) > c.mods.length;
                const got = this._evalBind(c, now, suppressed);
                // 组合键只在修饰键按着时占住主键：Ctrl+S 在高的组里，单按 S 照样给低的组
                if (!c.mods.length || got) mine.push(...c.claims);
                const a = acc.get(c.action.id);
                if (!a || !got) continue;
                // 几条绑定同时给力度时取最大的（键盘 1 + 摇杆 0.3 还是 1）
                if (got.strength > a.strength) a.strength = got.strength;
                if (got.fired) a.fired = true;
                // 摇杆、扳机没有按下事件：推过一半那一刻算刚按下
                if (c.analog) a.edge = true;
            }
            for (const s of mine) claimed.add(s);
        }
    }

    /**
     * 一条绑定这一帧给了什么。返回 null 表示什么都没给（组合键的修饰键没按着时，主键也不占）。
     * @returns {?{strength: number, fired: boolean}} 贡献
     */
    _evalBind (c, now, suppressed) {
        const b = c.b;
        // 摇杆方向、扳机：只有力度，刚按下由 _finish 按「按住」的边沿算
        if (c.analog) return {strength: this._strengthOf(b.input), fired: false};
        const out = {strength: 0, fired: false};
        const r = this._src.get(b.input);
        if (!r) return c.mods.length ? null : out;
        const modsOk = this._modsOk(c, r);
        if (c.mods.length && !modsOk) return null;
        if (suppressed) return out;
        const frame = this.frame;
        const pressEdge = r.pressedAt === frame;
        const releaseEdge = r.releasedAt === frame;
        const down = r.down;
        let held = false;
        let bs = this._bindState.get(c);
        if (!bs) {
            bs = {armed: false, since: 0, fired: false, last: -Infinity, dbl: false, next: 0};
            this._bindState.set(c, bs);
        }
        const time = num(b.time, S.HOW_TIME[b.how] || 0) * 1000;
        switch (b.how) {
        case 'release':
            if (pressEdge) bs.armed = true;
            if (releaseEdge && bs.armed) {
                bs.armed = false;
                out.fired = true;
                held = true;
            }
            break;
        case 'hold':
            if (pressEdge) bs.fired = false;
            if (down && now - r.since >= time) {
                held = true;
                if (!bs.fired) {
                    bs.fired = true;
                    out.fired = true;
                }
            }
            break;
        case 'tap':
            if (pressEdge) {
                bs.armed = true;
                bs.since = now;
            }
            if (releaseEdge && bs.armed) {
                bs.armed = false;
                if (now - bs.since < time) out.fired = true;
            }
            if (bs.armed && now - bs.since >= time) bs.armed = false;
            break;
        case 'double':
            if (pressEdge) {
                if (now - bs.last <= time) {
                    out.fired = true;
                    bs.dbl = true;
                    bs.last = -Infinity;
                } else {
                    bs.last = now;
                }
            }
            if (!down && !pressEdge) bs.dbl = false;
            held = down && bs.dbl;
            break;
        case 'repeat':
            if (pressEdge) {
                out.fired = true;
                bs.next = now + time;
            } else if (down && now >= bs.next) {
                out.fired = true;
                bs.next = now + Math.max(time, 1);
            }
            held = down;
            break;
        default:
            // 一帧之内按下又松开：held 是假，但这一帧照样算刚按下
            out.fired = pressEdge;
            held = down;
        }
        out.strength = held ? 1 : 0;
        return out;
    }

    /**
     * 一份按键状态往前推一帧：按住、刚按下、刚松开、缓冲。返回 [刚按下, 刚松开]。
     * 刚按下 = 键自己的按下事件（`fired`，一帧之内按下又松开也算），或者「按住」的上升沿（`edge`：
     * 摇杆、扳机、模拟按住、老方向动作这些没有按下事件的）。键盘键不按上升沿算：切组那一刻还按着的键，
     * 在新组里只是按住、不算刚按下。
     */
    _advance (st, held, fired, edge, buffer, now) {
        const press = fired || (edge && held && !st.held);
        const was = st.held;
        st.released = was && !held;
        if (held && !was) st.heldSince = now;
        st.held = held;
        st.justPressed = press;
        if (press) {
            const buf = clamp(num(buffer, 0), 0, 2);
            st.bufferUntil = buf > 0 ? now + (buf * 1000) : 0;
            if (!held) st.heldSince = now;
        }
        st.pressed = press || now < st.bufferUntil;
        return [press, st.released];
    }

    _finish (now, acc) {
        const events = [];
        for (const a of this.config.actions) {
            let st = this.state.get(a.id);
            if (!st) {
                st = newState();
                this.state.set(a.id, st);
            }
            const r = acc.get(a.id);
            let strength = clamp(r.strength, 0, 1);
            let fired = r.fired;
            let edge = r.edge;
            const sim = this._sim.get(a.id);
            if (sim) {
                if (sim.hold) {
                    strength = 1;
                    edge = true;
                }
                if (sim.tap) {
                    fired = true;
                    sim.tap = false;
                }
                if (!sim.hold && !sim.tap) this._sim.delete(a.id);
            }
            st.strength = strength;
            const [press, release] = this._advance(st, isHeld(strength), fired, edge, a.buffer, now);
            if (press) events.push({action: a.id, event: 'press'});
            if (release) events.push({action: a.id, event: 'release'});
        }
        // 老方向动作（别名）：四个方向任一按住就算按住，边沿照常算；事件带 alias，「任意动作」不重复算
        const al = this.config.aliases || {};
        for (const id of Object.keys(al)) {
            const dirs = this.aliasOf(id);
            if (!dirs) continue;
            let st = this.aliasState.get(id);
            if (!st) {
                st = Object.assign(newState(), {angle: 90});
                this.aliasState.set(id, st);
            }
            const vec = this._dirsVector(dirs);
            if (vec.m > 1e-6) st.angle = Math.atan2(vec.x, vec.y) * 180 / Math.PI;
            st.strength = vec.m;
            let held = false;
            for (const d of S.DIRS) {
                const s = dirs[d] && this.state.get(dirs[d]);
                if (s && s.held) held = true;
            }
            const [press, release] = this._advance(st, held, false, true, 0, now);
            if (press) events.push({action: id, event: 'press', alias: true});
            if (release) events.push({action: id, event: 'release', alias: true});
        }
        return events;
    }

    // ------------------------------------------------------------------ 读（积木）

    _st (actionId) {
        return this.state.get(actionId) || null;
    }

    /** 积木里的引用此刻的按键状态：动作自己的，或者老方向动作合成的。 */
    _stOf (v) {
        const a = this.actionOf(v);
        if (a) return this._st(a.id);
        return this.aliasOf(v) ? (this.aliasState.get(String(v)) || null) : null;
    }

    /**
     * @param {*} action 动作 id / 名字 / ANY / 老方向动作的 id
     * @param {string} which 'held' | 'pressed' | 'released'
     * @returns {boolean} 是不是
     */
    is (action, which) {
        const key = which === 'pressed' ? 'pressed' : (which === 'released' ? 'released' : 'held');
        if (String(action) === ANY) {
            for (const st of this.state.values()) if (st[key]) return true;
            return false;
        }
        const st = this._stOf(action);
        return Boolean(st && st[key]);
    }

    /** 一个动作此刻的力度（不认名字以外的东西，删掉的动作是 0）。 */
    _strength (id) {
        const st = id ? this.state.get(id) : null;
        return st ? st.strength : 0;
    }

    /** 四个方向动作合成的向量：x = 右 − 左，y = 上 − 下，长度超过 1 按比例压回 1（斜向不更快）。 */
    _dirsVector (dirs) {
        let x = this._strength(dirs.right) - this._strength(dirs.left);
        let y = this._strength(dirs.up) - this._strength(dirs.down);
        const m = Math.hypot(x, y);
        if (m > 1) {
            x /= m;
            y /= m;
        }
        return {x, y, m: Math.min(1, m)};
    }

    /**
     * 「移动输入」：默认的 up / down / left / right 四个动作合成。作品删了它们就当 0，不报错。
     * @param {string} axis 'x' | 'y'
     * @returns {number} −1..1
     */
    moveInput (axis) {
        const v = this._dirsVector(MOVE_IDS);
        return round4(axis === 'y' ? v.y : v.x);
    }

    /**
     * 「输入轴」：力度(正) − 力度(负)。
     * @param {*} neg 负方向动作
     * @param {*} pos 正方向动作
     * @returns {number} −1..1
     */
    axis (neg, pos) {
        const n = this.actionOf(neg);
        const p = this.actionOf(pos);
        return round4(this._strength(p && p.id) - this._strength(n && n.id));
    }

    /**
     * 动作的力度 0–1。老数值动作（迁移时拆成了正负两个）读到的仍是 正 − 负；老方向动作是推了多远。
     * @param {*} action 动作
     * @returns {number} 力度
     */
    strength (action) {
        const s = String(action);
        const al = this.config.aliases;
        if (al && al[s] && al[s].pos) return round4(this._strength(al[s].pos) - this._strength(al[s].neg));
        const a = this.actionOf(action);
        if (a) return round4(this._strength(a.id));
        const dirs = this.aliasOf(action);
        return dirs ? round4(this._dirsVector(dirs).m) : 0;
    }

    /**
     * 老积木「方向 [ ] 的 x / y / 角度 / 大小」：按老方向动作迁移出来的四个动作算（和「移动输入」同一规则）。
     * 给的是普通动作时 x 是它的力度。
     * @param {*} action 动作
     * @param {string} axis 'x' | 'y' | 'angle' | 'size'
     * @returns {number} 值
     */
    vector (action, axis) {
        const dirs = this.aliasOf(action);
        if (!dirs) {
            const v = this.strength(action);
            if (axis === 'x' || axis === 'size') return v;
            if (axis === 'angle') return 90;
            return 0;
        }
        const v = this._dirsVector(dirs);
        const st = this.aliasState.get(String(action));
        switch (axis) {
        case 'x': return round4(v.x);
        case 'y': return round4(v.y);
        case 'angle': return round4(st ? st.angle : 90);
        case 'size': return round4(v.m);
        default: return 0;
        }
    }

    heldTime (action) {
        const st = this._stOf(action);
        if (!st || !st.held) return 0;
        return Math.max(0, (this.now() - st.heldSince) / 1000);
    }

    /** 用掉这次按下：清掉缓冲，这一帧剩下的脚本也看不到「刚按下」了。 */
    consume (action) {
        const st = this._stOf(action);
        if (!st) return;
        st.pressed = false;
        st.justPressed = false;
        st.bufferUntil = 0;
    }

    /** 模拟点一下。老方向动作的别名没有单个键可按，什么都不做。 */
    simulateTap (action) {
        const a = this.actionOf(action);
        if (!a) return;
        const sim = this._sim.get(a.id) || {tap: false, hold: false};
        sim.tap = true;
        this._sim.set(a.id, sim);
    }

    simulateHold (action, on) {
        const a = this.actionOf(action);
        if (!a) return;
        const sim = this._sim.get(a.id) || {tap: false, hold: false};
        sim.hold = Boolean(on);
        this._sim.set(a.id, sim);
    }

    // ------------------------------------------------------------------ 按键组

    /** 下一帧开头生效：这一帧里所有脚本看到的状态一致。 */
    setGroupOn (group, on) {
        const g = this.groupOf(group);
        if (g) this._groupPending.set(g.id, Boolean(on));
    }

    /** 这一帧排了的也算：脚本刚开就问，得到的是刚开的结果。 */
    groupOn (group) {
        const g = this.groupOf(group);
        if (!g) return false;
        if (this._groupPending.has(g.id)) return this._groupPending.get(g.id);
        return Boolean(this._groupOn.get(g.id));
    }

    /** 绿旗、停止：组恢复成作者设的初始状态，积木模拟的丢掉。 */
    _resetRun () {
        this._groupPending.clear();
        for (const g of this.config.groups) this._groupOn.set(g.id, g.on);
        this._sim.clear();
        this.touchVisible = true;
        for (const st of this.state.values()) {
            st.bufferUntil = 0;
            st.pressed = false;
        }
    }

    // ------------------------------------------------------------------ 设备与按键名称

    isDevice (device) {
        return this.device === device;
    }

    _touchLabel (id) {
        const t = this.config.touch.find(x => x.id === id);
        return t && t.label ? String(t.label) : '';
    }

    /** 一个动作此刻在这一列该显示的绑定：开着的组里优先级最高的那条；都没开就不管开没开。 */
    _shownBinding (actionId, dev) {
        const pick = live => {
            for (const g of this._groups) {
                if (live && !this._groupOn.get(g.id)) continue;
                const c = g.binds.find(x => x.action.id === actionId && S.deviceOfBinding(x.b) === dev);
                if (c) return c.b;
            }
            return null;
        };
        return pick(true) || pick(false);
    }

    /**
     * 动作此刻该显示的按键名称：当前设备那一列，开着的组里优先级最高的那条。
     * 老方向动作的别名按四个方向各取一个键拼（WASD、方向键、左摇杆）。
     * @param {*} action 动作
     * @param {string} lang 'zh' | 'en'
     * @param {string=} device 不给就是当前设备
     * @returns {string} 字，没绑是 ''
     */
    keyName (action, lang, device) {
        const dev = device || this.device;
        const opts = {lang, brand: this.brand, touchLabel: id => this._touchLabel(id)};
        const a = this.actionOf(action);
        if (a) {
            const b = this._shownBinding(a.id, dev);
            return b ? S.labelOfBinding(b, opts) : '';
        }
        const dirs = this.aliasOf(action);
        if (!dirs) return '';
        const parts = {};
        for (const d of S.DIRS) {
            const b = dirs[d] ? this._shownBinding(dirs[d], dev) : null;
            if (b && !(b.with && b.with.length)) parts[d] = b.input;
        }
        return S.labelOfDirs(parts, opts);
    }

    labelOf (binding, lang) {
        return S.labelOfBinding(binding, {lang, brand: this.brand, touchLabel: id => this._touchLabel(id)});
    }

    rumble (strength, seconds) {
        Gamepad.rumble(this.getGamepads(), num(strength, 0), num(seconds, 0));
    }

    setTouchVisible (on) {
        const v = Boolean(on);
        if (v === this.touchVisible) return;
        this.touchVisible = v;
        this.runtime.emit('GANDI_INPUT_TOUCH_VISIBLE', v);
    }

    // ------------------------------------------------------------------ 改键

    /**
     * 开始监听下一个输入，录成这个动作在这一列的新键。只有一个监听：再开一个会取消前一个。
     * 手柄上按键、扳机、摇杆的一个方向都能录（推左摇杆向上录成「左摇杆 ↑」）。
     * @param {*} action 动作
     * @param {string} device 'key' | 'pad' | 'touch'
     * @param {number=} seconds 多久没有输入就取消（秒），0 是一直等；不给是 10 秒
     * @returns {{state: string, part: string}} 句柄：state 是 'waiting' / 'done' / 'cancelled'；part 留着恒为 ''
     */
    listen (action, device, seconds) {
        this.cancelListen();
        const handle = {state: 'waiting', part: ''};
        const a = this.actionOf(action);
        // 触屏控件是作者摆的，玩家没法「按一个新的」
        if (!a || a.rebind === false || device === 'touch' || S.DEVICES.indexOf(device) < 0) {
            handle.state = 'cancelled';
            return handle;
        }
        const secs = Number(seconds);
        const timeout = seconds === undefined || !Number.isFinite(secs) ? LISTEN_SECONDS * 1000 : Math.max(0, secs) * 1000;
        this._listen = {action: a, device, handle, start: this.frame, last: this.now(), timeout, mod: null, armed: new Set()};
        this.releaseAll();
        this.runtime.emit('GANDI_INPUT_LISTEN', {action: a.id, device, part: ''});
        return handle;
    }

    cancelListen () {
        const L = this._listen;
        if (!L) return;
        this._listen = null;
        L.handle.state = 'cancelled';
        this.runtime.emit('GANDI_INPUT_LISTEN', null);
    }

    /** 正在改哪一个动作（键位设置页用）。 */
    listening () {
        const L = this._listen;
        return L ? {action: L.action.id, device: L.device, part: ''} : null;
    }

    _stepListen (now) {
        const L = this._listen;
        if (L.timeout > 0 && now - L.last > L.timeout) {
            this.cancelListen();
            return;
        }
        const frame = this.frame;
        const fresh = [];
        for (const [source, r] of this._src) {
            if (r.pressedAt === frame && r.pressedAt > L.start && S.deviceOfSource(source) === L.device) fresh.push(source);
        }
        if (L.device === 'key') {
            for (const s of fresh) {
                if (s === 'key:escape') {
                    this.cancelListen();
                    return;
                }
                if (S.RESERVED.has(s)) continue;
                if (S.MODIFIERS.has(s)) {
                    if (!L.mod) L.mod = s;
                    continue;
                }
                L.mod = null;
                const mods = Array.from(S.MODIFIERS).filter(m => {
                    const r = this._src.get(m);
                    return r && r.down;
                });
                const b = {input: s};
                if (mods.length) b.with = mods;
                return this._commit(b);
            }
            // 只按修饰键再松开：录的是修饰键本身
            if (L.mod) {
                const r = this._src.get(L.mod);
                if (r && r.releasedAt === frame) {
                    const s = L.mod;
                    L.mod = null;
                    return this._commit({input: s});
                }
            }
            return;
        }
        // 手柄：按键（扳机按到底也是按下）
        for (const s of fresh) {
            if (s === 'pad:select') {
                this.cancelListen();
                return;
            }
            return this._commit({input: s});
        }
        // 摇杆的一个方向：先回中一次才认，开始监听时正推着的不算；推过 0.6 时取分量最大的那个方向
        for (const stick of S.PAD_STICKS.map(n => `pad:${n}`)) {
            const st = this._sticks.get(stick);
            const m = st ? Math.hypot(st.x, st.y) : 0;
            if (m < 0.3) {
                L.armed.add(stick);
            } else if (m >= 0.6 && L.armed.has(stick)) {
                const dir = Math.abs(st.x) > Math.abs(st.y) ? (st.x > 0 ? 'right' : 'left') : (st.y > 0 ? 'up' : 'down');
                return this._commit({input: `${stick}.${dir}`});
            }
        }
    }

    /**
     * 录好了：替换这一列的第一个绑定，其余的保留。新键在同一个组里已经给了别的动作时，交换。
     */
    _commit (binding) {
        const L = this._listen;
        this._listen = null;
        L.handle.state = 'done';
        L.handle.part = '';
        this.runtime.emit('GANDI_INPUT_LISTEN', null);
        this.rebind(L.action.id, L.device, binding);
    }

    /**
     * 直接改一个动作的第一个绑定（键位设置页、测试用；积木只走 listen）。
     * @param {string} actionId 动作 id
     * @param {string} device 列
     * @param {object} binding 新绑定
     * @param {string=} conflict 'swap'（默认）| 'keep'（仍然使用，不动别的动作）
     */
    rebind (actionId, device, binding, conflict) {
        const nb = S.normalizeBinding(binding);
        const a = this._actions.get(actionId);
        if (!nb || !a || S.deviceOfBinding(nb) !== device) return;
        const key = S.bindingKey(nb);
        const list = this.bindsFor(actionId, device);
        const old = list[0] || null;
        const group = this._baseGroup(actionId, device);
        if (conflict !== 'keep') {
            for (const other of this.config.actions) {
                if (other.id === actionId || this._baseGroup(other.id, device) !== group) continue;
                const olist = this.bindsFor(other.id, device);
                const i = olist.findIndex(x => S.bindingKey(x) === key);
                if (i < 0) continue;
                if (old && !olist.some(x => S.bindingKey(x) === S.bindingKey(old))) olist[i] = old;
                else olist.splice(i, 1);
                this._putOverride(other.id, device, olist);
            }
        }
        const rest = list.slice(1).filter(x => S.bindingKey(x) !== key);
        this._putOverride(actionId, device, [nb].concat(rest));
        this._compile();
        this._changed();
    }

    /** 跟默认一样就不记。 */
    _putOverride (actionId, device, list) {
        const def = this._defaultBinds(actionId, this._baseGroup(actionId, device), device);
        const same = def.length === list.length && def.every((b, i) => S.bindingKey(b) === S.bindingKey(list[i]));
        const over = this.overrides[actionId] || {};
        if (same) delete over[device];
        else over[device] = list.map(b => Object.assign({}, b));
        if (Object.keys(over).length) this.overrides[actionId] = over;
        else delete this.overrides[actionId];
    }

    /**
     * @param {*} action 动作
     * @param {string=} device 只恢复这一列（键位设置页的「恢复」）；不给就整个动作
     */
    resetAction (action, device) {
        const a = this.actionOf(action);
        if (!a || !this.overrides[a.id]) return;
        if (device && S.DEVICES.indexOf(device) >= 0) {
            if (!this.overrides[a.id][device]) return;
            delete this.overrides[a.id][device];
            if (!Object.keys(this.overrides[a.id]).length) delete this.overrides[a.id];
        } else {
            delete this.overrides[a.id];
        }
        this._compile();
        this._changed();
    }

    resetAll () {
        if (!Object.keys(this.overrides).length) return;
        this.overrides = {};
        this._compile();
        this._changed();
    }

    // ------------------------------------------------------------------ 键位配置 JSON

    /**
     * 只含玩家改过的部分，以动作 id 为键：`{"v":1,"over":{"jump":{"key":["key:k"]}}}`。
     * 体积小（云数据有长度限制）；作者改了默认键位，玩家没改过的动作跟着新默认走；动作改名不影响。
     * @returns {string} JSON
     */
    exportJSON () {
        const over = {};
        for (const id of Object.keys(this.overrides)) {
            const row = {};
            for (const d of S.DEVICES) {
                if (Array.isArray(this.overrides[id][d])) row[d] = this.overrides[id][d].map(S.compactBinding);
            }
            if (Object.keys(row).length) over[id] = row;
        }
        return JSON.stringify({v: 1, over});
    }

    /**
     * 载入：绝不让脚本报错。解析失败什么都不做；删掉的动作、不许改的动作跳过；保留键跳过
     * （除非作者的默认绑定里本来就有它）；版本更新的照样认能认的；空字符串等于恢复全部默认。
     * @param {*} text JSON
     * @param {boolean=} quiet true 时不触发「当键位改变」、不自动保存（从内置存储读回来时）
     */
    loadJSON (text, quiet) {
        const s = typeof text === 'string' ? text.trim() : String(text === null || typeof text === 'undefined' ? '' : text).trim();
        let next = {};
        if (s !== '') {
            let obj;
            try {
                obj = JSON.parse(s);
            } catch (e) {
                return;
            }
            if (!obj || typeof obj !== 'object' || !obj.over || typeof obj.over !== 'object') return;
            next = {};
            const over = this._splitAliasRows(obj.over);
            for (const id of Object.keys(over)) {
                const a = this._actions.get(id);
                const row = over[id];
                if (!a || a.rebind === false || !row || typeof row !== 'object') continue;
                for (const d of S.DEVICES) {
                    if (!Array.isArray(row[d])) continue;
                    const def = new Set(this._defaultBinds(id, this._baseGroup(id, d), d)
                        .reduce((all, b) => all.concat(S.sourcesOf(b)), []));
                    const list = row[d].map(S.normalizeBinding)
                        .filter(b => b && S.deviceOfBinding(b) === d && S.sourcesOf(b).every(x => !S.RESERVED.has(x) || def.has(x)));
                    next[id] = next[id] || {};
                    next[id][d] = list;
                }
            }
        }
        this.overrides = {};
        for (const id of Object.keys(next)) {
            for (const d of Object.keys(next[id])) this._putOverride(id, d, next[id][d]);
        }
        this._compile();
        if (quiet) {
            this._lastJSON = this.exportJSON();
            return;
        }
        this._changed();
    }

    /**
     * 老键位存档里按老方向 / 数值动作 id 记的那几行（`{"move":{"key":[{"up":"key:i",…}]}}`）拆到迁移出来的动作上：
     * 每个方向的键进那个方向动作的那一列。这一行没写到的方向不动（仍按默认）。
     * @param {object} over 存档里的 over
     * @returns {object} 新的 over
     */
    _splitAliasRows (over) {
        const al = this.config.aliases || {};
        const out = {};
        for (const id of Object.keys(over)) {
            if (this._actions.has(id) || !al[id]) {
                out[id] = over[id];
                continue;
            }
            const map = al[id];
            const row = over[id];
            if (!row || typeof row !== 'object') continue;
            for (const d of S.DEVICES) {
                if (!Array.isArray(row[d])) continue;
                const per = {};
                for (const b of row[d]) {
                    const raw = typeof b === 'string' ? S.normalizeBinding(b) : b;
                    const parts = S.splitComposite(raw) || (raw && raw.input ? {pos: raw} : null);
                    if (!parts) continue;
                    for (const k of Object.keys(parts)) {
                        // 数值动作的 left / right 合成也算负 / 正
                        const key = map[k] ? k : ({left: 'neg', right: 'pos', neg: 'left', pos: 'right'})[k];
                        const target = map[key];
                        if (!target) continue;
                        (per[target] = per[target] || []).push(parts[k]);
                    }
                }
                for (const target of Object.keys(per)) {
                    if (out[target] && out[target][d]) continue;
                    out[target] = Object.assign({}, out[target], {[d]: per[target]});
                }
            }
        }
        return out;
    }

    /** 键位真的变了才算：发「当键位改变」（下一帧开头）、自动保存、通知界面。 */
    _changed () {
        const json = this.exportJSON();
        if (json === this._lastJSON) return;
        this._lastJSON = json;
        this._bindingsChanged = true;
        this._autosave(json);
        this.runtime.emit('GANDI_INPUT_BINDINGS', json);
    }

    _store () {
        if (this.storage) return this.storage;
        try {
            return typeof localStorage === 'undefined' ? null : localStorage;
        } catch (e) {
            return null;
        }
    }

    _autosave (json) {
        if (!this._storageKey || this.config.selfSave) return;
        const store = this._store();
        if (!store) return;
        try {
            store.setItem(this._storageKey, json);
        } catch (e) {
            // 隐私模式、存满了：存不了就算了，这一局里照样生效
        }
    }

    /**
     * 宿主（编辑器、播放器）在作品装好之后告诉内置自动保存用哪个 key（`gandi.input:<作品 id>`），
     * 并当场读回上次存的。作品打开了「键位由作品自己保存」时什么都不做。
     * @param {?string} key 存储的 key，null 关掉
     */
    setAutosaveKey (key) {
        this._storageKey = typeof key === 'string' && key ? key : null;
        if (!this._storageKey || this.config.selfSave) return;
        const store = this._store();
        if (!store) return;
        let saved = null;
        try {
            saved = store.getItem(this._storageKey);
        } catch (e) {
            saved = null;
        }
        if (typeof saved === 'string' && saved) this.loadJSON(saved, true);
    }

    // ------------------------------------------------------------------ 编辑器「试一试」

    /**
     * 此刻每个动作的力度和按住状态，加「移动输入」，给面板看。
     * @returns {{actions: Array.<{id: string, held: boolean, strength: number}>, move: {x: number, y: number}}} 读数
     */
    peek () {
        return {
            actions: this.config.actions.map(a => {
                const st = this.state.get(a.id);
                return {id: a.id, held: Boolean(st && st.held), strength: st ? round4(st.strength) : 0};
            }),
            move: {x: this.moveInput('x'), y: this.moveInput('y')}
        };
    }
}

InputManager.ANY = ANY;
InputManager.MOVE_IDS = MOVE_IDS;
InputManager.PRESS_POINT = PRESS_POINT;
/** 来源命名、绑定规整、按键名称：编辑器面板录键、显示用这一份，别在编辑器里再抄。 */
InputManager.prototype.lib = S;
InputManager.normalizeConfig = normalizeConfig;

module.exports = InputManager;
