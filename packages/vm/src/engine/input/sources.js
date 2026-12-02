/**
 * 输入来源的命名、绑定的规整、按键名称。纯函数，manager 和编辑器面板共用这一份。
 *
 * 来源是 `设备:名字` 的字符串，上线后只加不改（存在作品和玩家的键位存档里）：
 * - `key:a` `key:1` `key:space` `key:up` `key:shift` …… 按物理位置（KeyboardEvent.code）记，
 *   不受输入法、大小写、Shift 影响。
 * - `mouse:left` `mouse:middle` `mouse:right` `mouse:wheelUp` `mouse:wheelDown`
 * - `pad:south` `pad:east` …… 手柄按位置记（标准布局）。`pad:lt` `pad:rt` 是扳机（按推了多少给力度）。
 * - `pad:leftStick.up` `pad:rightStick.left` …… 摇杆的一个方向（后缀 `.up` `.down` `.left` `.right`）。
 *   整根摇杆 `pad:leftStick` 也还认（力度是推了多远），面板不再录它。
 * - `touch:<控件 id>` 触屏按钮；`touch:<摇杆 id>.up` …… 触屏摇杆的一个方向。
 *
 * 绑定（规整后）只有一种：`{input, with?, how?, time?}`，`with` 是修饰键（同时按），`how` 是触发方式。
 * 老作品里的四键合成 `{up, down, left, right}` 和两键合成 `{neg, pos}` 由 manager 的迁移拆成单个绑定
 * （`splitComposite`）。
 */

/** 键盘事件的 code → 来源名。没列的字母数字走下面的规则。 */
const CODE_NAMES = {
    Space: 'space', Enter: 'enter', NumpadEnter: 'enter', Escape: 'escape', Tab: 'tab',
    Backspace: 'backspace', Delete: 'delete', Insert: 'insert', Home: 'home', End: 'end',
    PageUp: 'pageup', PageDown: 'pagedown', CapsLock: 'capslock',
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    ShiftLeft: 'shift', ShiftRight: 'shift', ControlLeft: 'control', ControlRight: 'control',
    AltLeft: 'alt', AltRight: 'alt', MetaLeft: 'meta', MetaRight: 'meta', OSLeft: 'meta', OSRight: 'meta',
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';',
    Quote: '\'', Backquote: '`', Comma: ',', Period: '.', Slash: '/'
};

/** 没有 code 时（老播放器、模拟按键）从 key 推。 */
const KEY_NAMES = {
    ' ': 'space', 'Spacebar': 'space', 'Enter': 'enter', 'Escape': 'escape', 'Esc': 'escape', 'Tab': 'tab',
    'Backspace': 'backspace', 'Delete': 'delete', 'Insert': 'insert', 'Home': 'home', 'End': 'end',
    'PageUp': 'pageup', 'PageDown': 'pagedown', 'CapsLock': 'capslock',
    'ArrowUp': 'up', 'Up': 'up', 'ArrowDown': 'down', 'Down': 'down', 'ArrowLeft': 'left', 'Left': 'left',
    'ArrowRight': 'right', 'Right': 'right', 'Shift': 'shift', 'Control': 'control', 'Alt': 'alt', 'Meta': 'meta',
    // Scratch 的键名（模拟按键、老积木拖进来的值）
    'space': 'space', 'enter': 'enter', 'up arrow': 'up', 'down arrow': 'down', 'left arrow': 'left', 'right arrow': 'right'
};

const MODIFIERS = new Set(['key:shift', 'key:control', 'key:alt', 'key:meta']);

/** 改键时录不进去的键：Esc 用来取消，F11 全屏，F12 开发者工具，手柄的「选择 / 分享」用来取消。 */
const RESERVED = new Set(['key:escape', 'key:f11', 'key:f12', 'pad:select']);

/** 标准手柄（W3C standard mapping）按钮下标 → 来源名。 */
const PAD_BUTTONS = ['south', 'east', 'west', 'north', 'lb', 'rb', 'lt', 'rt', 'select', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right', 'home'];
const PAD_STICKS = ['leftStick', 'rightStick'];
/** 摇杆的四个方向后缀（上线后不能改）。 */
const DIRS = ['up', 'down', 'left', 'right'];
/** 一个方向在 x、y 上的单位向量（y 向上为正）。 */
const DIR_VEC = {up: [0, 1], down: [0, -1], left: [-1, 0], right: [1, 0]};
/** 有模拟量的手柄按钮：扳机。 */
const PAD_ANALOG = new Set(['pad:lt', 'pad:rt']);
/** 摇杆、扳机的死区：推得比这还轻当没推，超过的部分线性映射到 0–1。 */
const DEADZONE = 0.2;

const HOWS = new Set(['press', 'release', 'hold', 'tap', 'double', 'repeat']);
/** 触发方式的默认时限（秒）。 */
const HOW_TIME = {hold: 0.4, tap: 0.25, double: 0.3, repeat: 0.15};

/** 设备列：键盘鼠标 / 手柄 / 触屏。存档、积木下拉、键位设置页的列都用这三个键。 */
const DEVICES = ['key', 'pad', 'touch'];

/**
 * 键盘事件 → 来源。
 * @param {{code?: string, key?: *}} data postIOData('keyboard') 的负载
 * @returns {string} 来源，认不出来是 ''
 */
const keySourceOf = function (data) {
    const code = typeof data.code === 'string' ? data.code : '';
    if (code) {
        if (Object.prototype.hasOwnProperty.call(CODE_NAMES, code)) return `key:${CODE_NAMES[code]}`;
        let m = /^Key([A-Z])$/.exec(code);
        if (m) return `key:${m[1].toLowerCase()}`;
        m = /^(?:Digit|Numpad)([0-9])$/.exec(code);
        if (m) return `key:${m[1]}`;
        m = /^F([1-9]|1[0-2])$/.exec(code);
        if (m) return `key:f${m[1]}`;
    }
    const key = typeof data.key === 'string' ? data.key : '';
    if (!key) return '';
    if (Object.prototype.hasOwnProperty.call(KEY_NAMES, key)) return `key:${KEY_NAMES[key]}`;
    const f = /^[Ff]([1-9]|1[0-2])$/.exec(key);
    if (f) return `key:f${f[1]}`;
    if (key.length === 1) return `key:${key.toLowerCase()}`;
    return '';
};

/** 鼠标按钮号 → 来源。 */
const mouseSourceOf = button => (button === 1 ? 'mouse:middle' : (button === 2 ? 'mouse:right' : 'mouse:left'));

/**
 * 来源属于哪一列设备。
 * @param {string} source 来源
 * @returns {string} 'key' / 'pad' / 'touch'，认不出是 ''
 */
const deviceOfSource = function (source) {
    if (typeof source !== 'string') return '';
    if (source.startsWith('key:') || source.startsWith('mouse:')) return 'key';
    if (source.startsWith('pad:')) return 'pad';
    if (source.startsWith('touch:')) return 'touch';
    return '';
};

const isSource = s => typeof s === 'string' && deviceOfSource(s) !== '' && s.indexOf(':') < s.length - 1;
const isStick = s => s === 'pad:leftStick' || s === 'pad:rightStick';

/**
 * 摇杆方向来源拆开：`pad:leftStick.up` → {stick: 'pad:leftStick', dir: 'up'}；不是摇杆方向返回 null。
 * 触屏摇杆 `touch:stick.up` 同样拆（控件 id 里没有点号）。
 * @param {string} s 来源
 * @returns {?{stick: string, dir: string}} 拆开的
 */
const stickDirOf = function (s) {
    if (typeof s !== 'string') return null;
    const i = s.lastIndexOf('.');
    if (i < 0) return null;
    const dir = s.slice(i + 1);
    const stick = s.slice(0, i);
    if (DIRS.indexOf(dir) < 0) return null;
    if (stick.startsWith('pad:')) return isStick(stick) ? {stick, dir} : null;
    return stick.startsWith('touch:') && stick.length > 6 ? {stick, dir} : null;
};

/** 有连续力度、没有按下 / 松开事件的来源：摇杆（整根或一个方向）、扳机。触发方式和修饰键对它们不适用。 */
const isAnalog = s => isStick(s) || PAD_ANALOG.has(s) || stickDirOf(s) !== null;

/** 死区之外线性映射到 0–1。 */
const deadzoneMap = v => (v <= DEADZONE ? 0 : Math.min(1, (v - DEADZONE) / (1 - DEADZONE)));

/**
 * 摇杆读数 {x, y} 在一个方向上的力度：先按推了多远去掉死区（圆形死区，斜推不吃亏），再取那个方向的分量。
 * 斜着推满时上和右各是 0.707。
 * @param {{x: number, y: number}} st 读数，y 向上为正
 * @param {string=} dir 方向；不给是整根摇杆推了多远
 * @returns {number} 0–1
 */
const stickStrength = function (st, dir) {
    const m = Math.hypot(st.x, st.y);
    if (m <= DEADZONE) return 0;
    const k = deadzoneMap(Math.min(1, m)) / m;
    if (!dir) return Math.min(1, m * k);
    const v = DIR_VEC[dir];
    return Math.max(0, Math.min(1, ((st.x * v[0]) + (st.y * v[1])) * k));
};

/**
 * 老作品的合成绑定拆成「方向 → 单个绑定」：四键 `{up, down, left, right}` 每个方向一个键，两键 `{neg, pos}` 同理；
 * 整根摇杆 `{input: 'pad:leftStick'}`、触屏摇杆 `{input: 'touch:stick'}` 拆成四个方向来源。不是合成绑定返回 null。
 * @param {*} raw 存档里的绑定
 * @param {Set.<string>=} touchSticks 作品里触屏摇杆的控件 id
 * @returns {?object} {up?: 绑定, down?: …, neg?: …, pos?: …}
 */
const splitComposite = function (raw, touchSticks) {
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.input === 'string') {
        if (isStick(raw.input) || (touchSticks && raw.input.startsWith('touch:') && touchSticks.has(raw.input.slice(6)))) {
            const out = {};
            for (const d of DIRS) out[d] = {input: `${raw.input}.${d}`};
            return out;
        }
        return null;
    }
    const out = {};
    let any = false;
    for (const k of DIRS.concat(['neg', 'pos'])) {
        if (isSource(raw[k])) {
            out[k] = {input: raw[k]};
            any = true;
        }
    }
    return any ? out : null;
};

/**
 * 规整一条绑定。认得字符串简写 `key:control+key:s`，认不出返回 null（调用方跳过它，不报错）。
 * @param {*} raw 存档里的绑定
 * @returns {?object} 规整后的绑定（新对象）
 */
const normalizeBinding = function (raw) {
    if (typeof raw === 'string') {
        const parts = raw.split('+').map(s => s.trim()).filter(Boolean);
        if (!parts.length || !parts.every(isSource)) return null;
        const b = {input: parts[parts.length - 1]};
        if (parts.length > 1) b.with = parts.slice(0, -1);
        return b;
    }
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.input === 'string') {
        const head = normalizeBinding(raw.input);
        if (!head) return null;
        const mods = (Array.isArray(raw.with) ? raw.with : []).filter(isSource);
        const all = (head.with || []).concat(mods.filter(m => !(head.with || []).includes(m)));
        if (all.length) head.with = all;
        if (HOWS.has(raw.how) && raw.how !== 'press') {
            head.how = raw.how;
            const t = Number(raw.time);
            if (Object.prototype.hasOwnProperty.call(HOW_TIME, raw.how)) {
                head.time = isFinite(t) && t > 0 ? Math.min(t, 10) : HOW_TIME[raw.how];
            }
        }
        // 摇杆、扳机没有按下 / 松开事件：触发方式、修饰键对它们没意义
        if (isAnalog(head.input)) return {input: head.input};
        return head;
    }
    return null;
};

/** 绑定用到的全部来源（修饰键在前、主键在后）。 */
const sourcesOf = b => (b && b.input ? (b.with || []).concat([b.input]) : []);

/** 绑定属于哪一列设备（看第一个来源）。 */
const deviceOfBinding = b => deviceOfSource(sourcesOf(b)[0]);

/** 两条绑定是不是同一个按法（改键冲突、恢复默认的比较用）。 */
const bindingKey = function (b) {
    const mods = (b.with || []).slice().sort()
        .join('+');
    return `${mods ? `${mods}+` : ''}${b.input}|${b.how || ''}|${b.how ? b.time : ''}`;
};

/** 存进键位配置 JSON 的紧凑写法：没有触发方式的绑定写成字符串。 */
const compactBinding = function (b) {
    if (!b.how) return sourcesOf(b).join('+');
    return Object.assign({}, b);
};

// ------------------------------------------------------------------ 按键名称

const KEY_LABELS = {
    zh: {space: '空格', enter: '回车', escape: 'Esc', tab: 'Tab', backspace: '退格', delete: 'Delete', insert: 'Insert',
        home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', capslock: 'CapsLock',
        up: '↑', down: '↓', left: '←', right: '→', shift: 'Shift', control: 'Ctrl', alt: 'Alt', meta: 'Win'},
    en: {space: 'Space', enter: 'Enter', escape: 'Esc', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', insert: 'Insert',
        home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', capslock: 'CapsLock',
        up: '↑', down: '↓', left: '←', right: '→', shift: 'Shift', control: 'Ctrl', alt: 'Alt', meta: 'Win'}
};
const MOUSE_LABELS = {
    zh: {left: '鼠标左键', middle: '鼠标中键', right: '鼠标右键', wheelUp: '滚轮上', wheelDown: '滚轮下'},
    en: {left: 'Left click', middle: 'Middle click', right: 'Right click', wheelUp: 'Wheel up', wheelDown: 'Wheel down'}
};
/** 手柄按钮的字：[Xbox, PlayStation, Switch]。 */
const PAD_LABELS = {
    south: ['A', '✕', 'B'], east: ['B', '○', 'A'], west: ['X', '□', 'Y'], north: ['Y', '△', 'X'],
    lb: ['LB', 'L1', 'L'], rb: ['RB', 'R1', 'R'], lt: ['LT', 'L2', 'ZL'], rt: ['RT', 'R2', 'ZR'],
    select: ['View', 'Share', '−'], start: ['Menu', 'Options', '+'], ls: ['LS', 'L3', 'L 摇杆按下'], rs: ['RS', 'R3', 'R 摇杆按下'],
    up: ['十字键↑', '十字键↑', '十字键↑'], down: ['十字键↓', '十字键↓', '十字键↓'],
    left: ['十字键←', '十字键←', '十字键←'], right: ['十字键→', '十字键→', '十字键→'], home: ['Xbox', 'PS', 'Home']
};
const PAD_LABELS_EN = {up: 'D-pad ↑', down: 'D-pad ↓', left: 'D-pad ←', right: 'D-pad →', ls: 'L3', rs: 'R3'};
const STICK_LABELS = {zh: {leftStick: '左摇杆', rightStick: '右摇杆'}, en: {leftStick: 'Left stick', rightStick: 'Right stick'}};
const DIR_ARROWS = {up: '↑', down: '↓', left: '←', right: '→'};
const BRANDS = ['xbox', 'ps', 'switch'];

/**
 * 手柄的 id 认品牌，认不出来当 Xbox。
 * @param {string} id Gamepad.id
 * @returns {string} 'xbox' / 'ps' / 'switch'
 */
const brandOf = function (id) {
    const s = String(id || '').toLowerCase();
    if (/054c|playstation|dualsense|dualshock|wireless controller/.test(s)) return 'ps';
    if (/057e|nintendo|pro controller|joy-con/.test(s)) return 'switch';
    return 'xbox';
};

/**
 * 一个来源显示成什么字。
 * @param {string} source 来源
 * @param {object} opts {lang: 'zh'|'en', brand, touchLabel(id)}
 * @returns {string} 字
 */
const labelOfSource = function (source, opts) {
    const lang = opts && opts.lang === 'en' ? 'en' : 'zh';
    const sd = stickDirOf(source);
    if (sd) {
        let base = labelOfSource(sd.stick, opts);
        // 触屏摇杆没写字时叫「摇杆」
        if (sd.stick.startsWith('touch:') && base === sd.stick.slice(6)) base = lang === 'en' ? 'Stick' : '摇杆';
        return `${base} ${DIR_ARROWS[sd.dir]}`;
    }
    const i = source.indexOf(':');
    const dev = source.slice(0, i);
    const name = source.slice(i + 1);
    if (dev === 'key') {
        if (KEY_LABELS[lang][name]) return KEY_LABELS[lang][name];
        if (/^f\d+$/.test(name)) return name.toUpperCase();
        return name.toUpperCase();
    }
    if (dev === 'mouse') return MOUSE_LABELS[lang][name] || name;
    if (dev === 'pad') {
        if (STICK_LABELS[lang][name]) return STICK_LABELS[lang][name];
        if (lang === 'en' && PAD_LABELS_EN[name]) return PAD_LABELS_EN[name];
        const row = PAD_LABELS[name];
        if (!row) return name;
        return row[Math.max(0, BRANDS.indexOf(opts && opts.brand))];
    }
    if (dev === 'touch') {
        const label = opts && opts.touchLabel ? opts.touchLabel(name) : '';
        return label || name;
    }
    return source;
};

/**
 * 一条绑定显示成什么字：组合键 `Ctrl+S`。
 * @param {object} b 规整后的绑定
 * @param {object} opts 同 labelOfSource
 * @returns {string} 字
 */
const labelOfBinding = (b, opts) => sourcesOf(b).map(s => labelOfSource(s, opts)).join('+');

/**
 * 四个方向各一个来源合起来的名字（老积木问「移动」的按键名称时用）：四个字母写 `WASD`，方向键、十字键、
 * 同一根摇杆写成一个词，其余用 `/` 连。
 * @param {{up?: string, down?: string, left?: string, right?: string}} dirs 方向 → 来源
 * @param {object} opts 同 labelOfSource
 * @returns {string} 字
 */
const labelOfDirs = function (dirs, opts) {
    const en = opts && opts.lang === 'en';
    const all = DIRS.every(d => dirs[d]);
    if (all && DIRS.every(d => dirs[d] === `key:${d}`)) return en ? 'Arrow keys' : '方向键';
    if (all && DIRS.every(d => dirs[d] === `pad:${d}`)) return en ? 'D-pad' : '十字键';
    if (all) {
        const sd = stickDirOf(dirs.up);
        if (sd && DIRS.every(d => dirs[d] === `${sd.stick}.${d}`)) return labelOfSource(sd.stick, opts);
    }
    const parts = ['up', 'left', 'down', 'right'].filter(k => dirs[k]).map(k => labelOfSource(dirs[k], opts));
    if (parts.length === 4 && parts.every(p => p.length === 1)) return parts.join('');
    return parts.join('/');
};

module.exports = {
    MODIFIERS,
    RESERVED,
    PAD_BUTTONS,
    PAD_STICKS,
    PAD_ANALOG,
    DIRS,
    DIR_VEC,
    DEADZONE,
    HOW_TIME,
    DEVICES,
    keySourceOf,
    mouseSourceOf,
    deviceOfSource,
    isStick,
    isAnalog,
    stickDirOf,
    stickStrength,
    deadzoneMap,
    splitComposite,
    normalizeBinding,
    sourcesOf,
    deviceOfBinding,
    bindingKey,
    compactBinding,
    brandOf,
    labelOfSource,
    labelOfBinding,
    labelOfDirs
};
