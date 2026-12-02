/**
 * 「可扩展参数段」：扩展积木上那对 ➕➖ 的**声明**这一半。
 *
 * 扩展作者在 `getInfo()` 的积木上写一段 `expandable`，就得到一段可以增删的参数：
 *
 *     {
 *         opcode: 'switchToWithParams',
 *         blockType: BlockType.COMMAND,
 *         text: '切换到场景 [SCENE]，参数 [EXPAND]',
 *         arguments: {SCENE: {type: ArgumentType.STRING, menu: 'scenes'}},
 *         expandable: {
 *             slot: [
 *                 {name: 'KEY', type: ArgumentType.STRING, defaultValue: '关卡'},
 *                 {text: '='},
 *                 {name: 'VALUE', type: ArgumentType.STRING, defaultValue: '1'}
 *             ],
 *             between: '，',
 *             min: 1,
 *             max: 12,
 *             start: 1
 *         }
 *     }
 *
 * 不用引任何工具、不碰 Blockly、不代理 `Blockly.Blocks`。运行时把参数读回来也只
 * 有一句：`Scratch.expandedSlots(args)` → `[{KEY: '关卡', VALUE: '1'}, …]`。
 *
 * **一块积木可以有好几段**，每段自己一对 ➕➖、自己增删：`[EXPAND]` 在 `text` 里
 * 写几次，`expandable` 就写成几段的数组，按出现顺序一一对应。段多了以后顺序对应
 * 容易在改文案时错位，所以也可以给记号起名字，按名字认人：
 *
 *     {
 *         opcode: 'callWithParams',
 *         text: '调用 [NAME]，参数 [EXPAND:ARGS]，标签 [EXPAND:TAGS]',
 *         arguments: {NAME: {type: ArgumentType.STRING}},
 *         expandable: [
 *             {id: 'ARGS', label: '参数', slot: [{name: 'ARG', …}], between: '，'},
 *             {id: 'TAGS', label: '标签', slot: [{name: 'TAG', …}], between: '、'}
 *         ]
 *     }
 *
 * 几段之间**参数名不许撞**（同一份 `taken` 查重）：运行时就是靠名字分段的 ——
 * `Scratch.expandedSlots(args, ['ARG'])` 只拿第一段，`…(args, ['TAG'])` 只拿第二
 * 段。不传名字的那种写法会把两段按序号并到一起，多段的积木里别用。
 *
 * 只有**最后一段**的 `start` 可以是 0（编辑器从整句话的尾巴往回量位置）；夹在中
 * 间的段起始至少一个槽，否则编辑器在积木 JSON 里找不到这一段该插在哪。
 *
 * 这个文件干三件事，都在 **VM 侧**、都不依赖 GUI（远程扩展也吃得到）：
 *
 *   1. `normalizeExpandable` 把声明**摊平成纯数据**：函数（`defaultValue: i => …`）
 *      在这里就被求值成数组。理由是沙箱扩展的 blockInfo 要过一次结构化克隆，函数
 *      根本活不过来 —— 摊平之后编辑器侧读到的永远是同一份东西。
 *   2. 把 `[EXPAND]` 就地展开成 `start` 个槽的具体 `text` 与 `arguments`，于是
 *      `runtime._convertBlockForScratchBlocks` 照常生成积木 JSON 和积木栏 XML，
 *      **积木栏里那一份自带 shadow 和默认值**。编辑器侧再把这一段摘出来自己长。
 *   3. `expandedSlots` 从 `args` 的**键名**反推有几组、每组是什么。
 *
 * **为什么运行时不读 `args.mutation`**：解释器（`execute.js` 的 `_argValues`）无
 * 条件把 mutation 塞进 args，编译器（`compiler/irgen.js`）只在
 * `mutation.blockInfo.isDynamic` 为真时才传。开了编译器的作品里 `args.mutation`
 * 是 undefined，那是一个「解释器对、编译器少算一组、还不报错」的分叉。键名两条路
 * 径完全一致（都遍历 `block.inputs`），所以只认键名。
 *
 * **为什么不走 `isDynamic`**：那条路把整份 blockInfo JSON 复制进每一个积木实例的
 * mutation 并跟着存盘；而且 gandi-blocks 里根本没有实现对应的 `domToMutation`，
 * `<mutation>` 会被静默丢掉。
 */

const ArgumentType = require('./argument-type');
const log = require('../util/log');

/** 可扩展段在积木文本里的占位符。 */
const EXPAND_PLACEHOLDER = 'EXPAND';

/** 连方括号的那一整个记号。 */
const EXPAND_TOKEN = `[${EXPAND_PLACEHOLDER}]`;

/**
 * 槽数硬上限。
 * 和 `util/extensible-blocks.js` 的 `MAX_ITEMS` 对齐 —— 两边读同一个 `items` 却夹
 * 在不同的范围里，就会出现「编辑器 70 个槽、VM 只认 64 个」这种不报错的分叉。
 */
const HARD_MAX = 64;

/** 名字要拼进正则（编辑器侧按 `^<name>(\d+)$` 认槽），先限死成标识符。 */
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 逐槽可选类型：一个字母对一种 ArgumentType。
 *
 * 只有这三种。存进 mutation 的是字母（`argtypes="snb"`），一个槽一个字节 ——
 * 类型是**用户在这一块积木上选的**，不是声明的一部分，所以必须跟着作品走。
 * @type {object}
 */
const TYPE_LETTERS = {
    s: ArgumentType.STRING,
    n: ArgumentType.NUMBER,
    b: ArgumentType.BOOLEAN
};

/** 反过来：写 `types: ['string', 'number', 'boolean']` 也认。 */
const LETTER_OF_TYPE = {
    s: 's',
    n: 'n',
    b: 'b',
    string: 's',
    number: 'n',
    boolean: 'b',
    Boolean: 'b'
};

/**
 * ArgumentType → 槽里垫哪块 shadow 积木、值写在它哪个字段上。
 *
 * 这张表是 `engine/runtime.js` 的 `ArgumentTypeMap` 的一个子集，**故意抄一份而不
 * 是引过来**：`util`/`extension-support` 引 `engine/runtime` 会绕成循环依赖
 * （runtime → extension-manager → 这里 → runtime），拿到的是半个模块。
 * 值必须与那边逐字一致，改那边要一起改这里；不在表里的类型不能当可扩展槽。
 *
 * `null` 表示不垫 shadow —— 布尔槽本来就是一个空六边形。
 * @type {object}
 */
const SLOT_SHADOWS = {
    [ArgumentType.STRING]: {type: 'text', field: 'TEXT'},
    [ArgumentType.NUMBER]: {type: 'math_number', field: 'NUM'},
    [ArgumentType.ANGLE]: {type: 'math_angle', field: 'NUM'},
    [ArgumentType.COLOR]: {type: 'colour_picker', field: 'COLOUR'},
    [ArgumentType.NOTE]: {type: 'note', field: 'NOTE'},
    [ArgumentType.MATRIX]: {type: 'matrix', field: 'MATRIX'},
    [ArgumentType.COSTUME]: {type: 'looks_costume', field: 'COSTUME'},
    [ArgumentType.SOUND]: {type: 'sound_sounds_menu', field: 'SOUND_MENU'},
    [ArgumentType.CCW_HAT_PARAMETER]: {type: 'ccw_hat_parameter', field: 'VALUE'},
    [ArgumentType.BOOLEAN]: null
};

/** 只警告一次，按内容去重 —— `getInfo()` 每次切角色都会被调一遍。 */
const warned = new Set();

/**
 * 说一次就够的告警。
 * @param {string} message 内容。
 */
const warnOnce = function (message) {
    if (warned.has(message)) return;
    warned.add(message);
    log.warn(`[expandable] ${message}`);
};

/**
 * 把「可以按下标给」的那些字段摊平成数组。
 *
 * 三种写法都收：常量（每个下标都一样）、数组（短了就一直用最后一个）、函数
 * （`i => …`，**下标一律是槽的序号，从 1 起**）。摊平是为了让沙箱扩展也能用 ——
 * blockInfo 过一次结构化克隆，函数活不过来，数组活得过来。
 *
 * @param {*} value 声明里写的东西。
 * @param {number} from 第一个下标。
 * @param {number} to 最后一个下标（含）。
 * @param {*} fallback 没写时用的值。
 * @returns {Array.<*>} 下标 0 对应 `from`，长度 `to - from + 1`。
 */
const resolveSeries = function (value, from, to, fallback) {
    const out = [];
    for (let i = from; i <= to; i++) {
        if (typeof value === 'undefined' || value === null) {
            out.push(fallback);
        } else if (typeof value === 'function') {
            let got;
            try {
                got = value(i);
            } catch (e) {
                warnOnce(`按下标取值的函数抛了：${e.message}`);
                got = fallback;
            }
            out.push(typeof got === 'undefined' || got === null ? fallback : got);
        } else if (Array.isArray(value)) {
            if (value.length === 0) {
                out.push(fallback);
            } else {
                const at = i - from;
                out.push(at < value.length ? value[at] : value[value.length - 1]);
            }
        } else {
            out.push(value);
        }
    }
    return out;
};

/**
 * 夹一个整数。
 * @param {*} raw 原始值。
 * @param {number} min 下限。
 * @param {number} max 上限。
 * @param {number} fallback 读不出数时用的值。
 * @returns {number} 夹好的整数。
 */
const clampInt = function (raw, min, max, fallback) {
    const value = Math.floor(Number(raw));
    if (!Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, value));
};

/**
 * W4a 那套老声明（`variadic: {prefix, …}` + `text` 里写死 `[SCENE1] [SCENE2]`）
 * 翻成新声明。
 *
 * 老声明只能表达「一个前缀 + 一串同类槽 + 排在最后」，正好是新声明的一个特例：
 * 一个只有一个输入的可重复单元。翻译在这里做一次，后面**只有一套实现**，不留两
 * 套半成品；照着老写法写的第三方扩展一个字都不用改。
 *
 * @param {object} blockInfo 积木声明（会被读 `text` 与 `arguments`，不修改）。
 * @returns {?object} 新声明；认不出老形状时 null。
 */
const legacyToExpandable = function (blockInfo) {
    const decl = blockInfo.variadic;
    if (!decl || typeof decl !== 'object' || typeof decl.prefix !== 'string' ||
            !NAME_PATTERN.test(decl.prefix) || typeof blockInfo.text !== 'string') {
        return null;
    }
    const re = new RegExp(`\\[${decl.prefix}(\\d+)\\]`, 'g');
    const hits = [];
    let m = re.exec(blockInfo.text);
    while (m) {
        hits.push({num: Number(m[1]), start: m.index, end: re.lastIndex});
        m = re.exec(blockInfo.text);
    }
    // 老声明的槽必须是 1..n 连成一段，这是 W4a 的 splitJson 本来就要求的形状。
    if (hits.length === 0 || hits.some((hit, i) => hit.num !== i + 1)) {
        warnOnce(`${blockInfo.opcode} 的 variadic 老声明在 text 里找不到 1..n 连成一段的槽，忽略`);
        return null;
    }
    const first = blockInfo.arguments && blockInfo.arguments[`${decl.prefix}1`];
    return {
        __legacy: true,
        __text: `${blockInfo.text.slice(0, hits[0].start)}${EXPAND_TOKEN}${blockInfo.text.slice(hits[hits.length - 1].end)}`,
        __drop: hits.map(hit => `${decl.prefix}${hit.num}`),
        slot: [{
            name: decl.prefix,
            type: (first && first.type) || ArgumentType.STRING,
            menu: (first && first.menu) || null,
            defaultValue: first && first.defaultValue
        }],
        between: hits.length > 1 ? blockInfo.text.slice(hits[0].end, hits[1].start) : ' ',
        min: decl.min,
        max: decl.max,
        start: hits.length,
        addTooltip: decl.addTooltip,
        removeTooltip: decl.removeTooltip
    };
};

/**
 * 一个可重复单元里的一项：输入或字面文字。
 *
 * @param {*} raw 声明里写的一项。
 * @param {object} taken 已经用掉的名字，用来查重。
 * @returns {?object} 摊平后的一项；不合法时 null。
 */
const readMember = function (raw, taken) {
    if (typeof raw === 'string') {
        return {kind: 'text', text: raw};
    }
    if (!raw || typeof raw !== 'object') return null;
    /*
     * 一个 C 口：`{branch: true}`。第 i 个槽的这张口是这块积木的第 `branchCount + i` 号
     * 分支（input 名 `SUBSTACK<branchCount + i>`），扩展照常 `util.startBranch(号)` 进去。
     * 用 SUBSTACK 编号而不是自己起名字，是为了让解释器（blocks.getBranch）、编译器
     * （irgen 按 SUBSTACK 收分支）、身体里读分支参数这些现成的路一行都不用改。
     */
    if (raw.branch === true) {
        return {kind: 'branch'};
    }
    if (typeof raw.text === 'string' && typeof raw.name !== 'string') {
        return {kind: 'text', text: raw.text};
    }
    if (typeof raw.name !== 'string' || !NAME_PATTERN.test(raw.name)) {
        warnOnce(`可扩展段里有一项的 name 不是合法标识符：${JSON.stringify(raw && raw.name)}`);
        return null;
    }
    if (taken[raw.name]) {
        warnOnce(`可扩展段里的名字 ${raw.name} 和别的参数撞了`);
        return null;
    }
    taken[raw.name] = true;
    const type = raw.type || ArgumentType.STRING;
    return {
        kind: 'input',
        name: raw.name,
        type,
        menu: typeof raw.menu === 'string' ? raw.menu : null,
        typed: raw.typed === true,
        defaultValue: raw.defaultValue
    };
};

/**
 * 一个输入项在编辑器里要垫哪块 shadow。
 *
 * 带 `menu` 的走扩展菜单那块 shadow —— 它的**字段名是菜单名**而不是参数名，这一
 * 条最容易写错（`runtime._convertPlaceholders` 里 `fieldName = argInfo.menu`）。
 *
 * @param {object} member 输入项。
 * @param {string} extensionId 扩展 id。
 * @returns {?object} `{type, field}`；不垫时 null。
 */
const shadowFor = function (member, extensionId) {
    if (member.menu) {
        return {type: `${extensionId}_menu_${member.menu}`, field: member.menu};
    }
    const shadow = SLOT_SHADOWS[member.type];
    return shadow ? {type: shadow.type, field: shadow.field} : null;
};

/**
 * 这个输入项在积木上真的会长成一个**插槽**吗。
 *
 * 不带 `acceptReporters` 的菜单在 `runtime._convertPlaceholders` 里变成
 * `field_dropdown` —— 那是一个**字段**，不是插槽，加减号那套按 input 名增删的机
 * 制对它无效（而且它的值存在积木自己的 fields 上，不在 `args` 的键名里）。
 * 拦在这里，比让作者拿到一块半坏的积木强。
 *
 * @param {object} member 输入项。
 * @param {object} menus 扩展声明的菜单表。
 * @param {string} opcode 积木 opcode，只用来报错。
 * @returns {boolean} 是插槽才为真。
 */
const isRealInput = function (member, menus, opcode) {
    if (!member.menu) {
        if (member.type === ArgumentType.IMAGE) {
            warnOnce(`${opcode} 的可扩展段里不能放 IMAGE（那是标签不是插槽）`);
            return false;
        }
        return true;
    }
    const menu = menus[member.menu];
    if (menu && menu.acceptReporters) return true;
    warnOnce(`${opcode} 的可扩展槽 ${member.name} 用了菜单 ${member.menu}，` +
        '它必须声明 acceptReporters: true（否则是下拉字段而不是插槽，加减号管不了它）');
    return false;
};

/**
 * 一个输入项的形状检查（布尔槽是六边形）。
 * @param {object} member 输入项。
 * @returns {?string} Blockly 的 `check`；不限时 null。
 */
const checkFor = function (member) {
    return member.type === ArgumentType.BOOLEAN ? 'Boolean' : null;
};

/**
 * 一段可扩展参数在积木文本里的记号：`[EXPAND]`，或者带名字的 `[EXPAND:PARAMS]`。
 *
 * 一块积木可以有**好几段**：写几个记号就写几段声明（`expandable` 写成数组）。
 * 不带名字时按出现顺序一一对应；带名字时按声明里的 `id` 认人 —— 段一多，光靠
 * 顺序对应，改一次文案就可能悄悄错位，而错位的症状是「加减号加错了那一段」。
 */
const EXPAND_TOKEN_RE = /\[EXPAND(?::([A-Za-z_][A-Za-z0-9_]*))?]/g;

/**
 * 把 text 里所有 `[EXPAND]` 记号连同位置找出来。
 *
 * @param {string} text 积木文本。
 * @returns {Array.<object>} `{id, start, end}`，按出现顺序；`id` 没写时是 null。
 */
const findExpandTokens = function (text) {
    const out = [];
    EXPAND_TOKEN_RE.lastIndex = 0;
    let m = EXPAND_TOKEN_RE.exec(text);
    while (m) {
        out.push({id: m[1] || null, start: m.index, end: EXPAND_TOKEN_RE.lastIndex});
        m = EXPAND_TOKEN_RE.exec(text);
    }
    return out;
};

/**
 * 把声明里 `expandable` 那一栏读成一串段声明。
 *
 * 单段写成一个对象（一直以来的写法），多段写成数组。
 *
 * @param {*} raw `blockInfo.expandable`。
 * @returns {?Array.<object>} 段声明；不是对象也不是数组时 null。
 */
const readDeclList = function (raw) {
    const list = Array.isArray(raw) ? raw : [raw];
    if (list.length === 0) return null;
    if (list.some(one => !one || typeof one !== 'object')) return null;
    return list;
};

/**
 * 把一段可扩展参数的声明摊平成一份**纯数据**的规格。
 *
 * @param {object} blockInfo 积木声明（只读 `arguments` 与 `opcode`）。
 * @param {object} extensionInfo 扩展声明（要 `id` 和 `menus`）。
 * @param {object} decl 这一段的声明。
 * @param {string} rest 这一段**后面**那截文本：到下一段的记号为止，最后一段就是
 *     到整句话的末尾。段后面还有没有参数、后半句话是什么，都从它身上量。
 * @param {boolean} isLast 是不是最后一段。
 * @param {object} taken 已经用掉的参数名（**几段共用一份**）：段与段之间名字也不
 *     许撞，运行时 `expandedSlots(args, names)` 就是靠名字分段的。
 * @returns {?object} 规格；声明不合法时 null。
 */
const normalizeSegment = function (blockInfo, extensionInfo, decl, rest, isLast, taken) {
    const args = blockInfo.arguments || {};
    const slot = Array.isArray(decl.slot) ? decl.slot : [decl.slot];
    const members = [];
    for (const raw of slot) {
        const member = readMember(raw, taken);
        if (!member) return null;
        members.push(member);
    }
    const names = members.filter(member => member.kind === 'input').map(member => member.name);
    if (names.length === 0) {
        warnOnce(`${blockInfo.opcode} 的可扩展段里一个输入都没有`);
        return null;
    }
    const branches = members.filter(member => member.kind === 'branch').length;
    const blockType = blockInfo.blockType;
    const isC = blockType === 'conditional' || blockType === 'loop';
    if (branches > 1) {
        warnOnce(`${blockInfo.opcode} 的可扩展段里一个槽最多一张 C 口`);
        return null;
    }
    if (branches && !isC) {
        warnOnce(`${blockInfo.opcode} 不是 CONDITIONAL / LOOP，可扩展段里不能有 C 口`);
        return null;
    }

    const max = clampInt(decl.max, 1, HARD_MAX, 16);
    const min = clampInt(decl.min, 0, max, 1);
    let start = clampInt(decl.start, min, max, Math.max(min, 1));

    /*
     * `[EXPAND]` 后面第一个占位符叫什么 —— 编辑器把这一段插回原位时的锚点。
     *
     * 后面还有别的参数（可扩展段夹在积木中间）而起始槽数又是 0 的话，编辑器在
     * JSON 里找不到任何标记，没法知道这一段该插在哪；那时把起始槽数抬到 1。
     * **不是最后一段的也一样**：后面就算只跟着另一段，那一段的槽也算它的「后
     * 面」，起始 0 个槽照样量不出位置。只有最后一段没有这个问题（编辑器从整句
     * 话的尾巴往回量），所以只有它的 start 可以是 0。
     */
    const afterMatch = /\[(.+?)]/.exec(rest);
    const after = afterMatch && Object.prototype.hasOwnProperty.call(args, afterMatch[1]) ?
        afterMatch[1] : null;
    if (start === 0 && (afterMatch || !isLast)) {
        warnOnce(`${blockInfo.opcode} 的可扩展段后面还有东西，起始槽数不能是 0，按 1 算`);
        start = Math.max(1, min);
    }
    /*
     * 带 C 口的段必须是最后一段、而且同一行里它后面不再有参数：C 口会把积木折成好几行，
     * 夹在中间的话后面的固定参数不知道该落在哪一行。
     */
    if (branches && (!isLast || afterMatch)) {
        warnOnce(`${blockInfo.opcode} 带 C 口的可扩展段必须是最后一段，同一行里后面不能再有参数`);
        return null;
    }

    const types = Array.isArray(decl.types) ?
        decl.types.map(one => LETTER_OF_TYPE[one]).filter(Boolean) : null;
    const typeChoices = types && types.length > 1 ? types : null;
    // 声明了逐槽类型但没有一项写 `typed: true` 时，所有输入项都跟着走 ——
    // 单输入的单元（参照物那种）不用多写一个字。
    const anyTyped = members.some(member => member.kind === 'input' && member.typed);
    for (const member of members) {
        if (member.kind === 'input') {
            member.typed = typeChoices ? (anyTyped ? member.typed : true) : false;
        }
    }

    const extensionId = extensionInfo && extensionInfo.id;
    const menus = (extensionInfo && extensionInfo.menus) || {};
    for (const member of members) {
        if (member.kind === 'input' && !isRealInput(member, menus, blockInfo.opcode)) return null;
    }
    /*
     * 逐槽类型可选的那些输入项，把三种类型的形状**先算好**摆在 `byType` 里。
     *
     * 编辑器侧于是不用认识 ArgumentType，也不用抄一份 shadow 对照表 —— 它只认
     * 存在 mutation 里的那个字母。少一份要跟着 runtime 一起改的表。
     */
    const byTypeOf = member => {
        if (!member.typed || !typeChoices) return null;
        const out = {};
        for (const letter of typeChoices) {
            // 逐槽选类型的槽不带菜单：类型一换菜单就没意义了。
            const as = {type: TYPE_LETTERS[letter], menu: null};
            out[letter] = {check: checkFor(as), shadow: shadowFor(as, extensionId)};
        }
        return out;
    };
    const spec = {
        /*
         * 这一段叫什么。
         *
         * `id` 是给 `[EXPAND:id]` 认人用的；`label` 只出现在右键菜单上（「参数：
         * 加一个」），几段并存时才看得见 —— 一块积木上两段都写「加一个参数」，
         * 用户没法知道点的是哪一段。没写就退成「第 N 段」。
         */
        id: typeof decl.id === 'string' ? decl.id : null,
        label: typeof decl.label === 'string' ? decl.label : null,
        members: members.map(member => (member.kind !== 'input' ? Object.assign({}, member) : {
            kind: 'input',
            name: member.name,
            type: member.type,
            menu: member.menu,
            typed: member.typed,
            check: checkFor(member),
            shadow: shadowFor(member, extensionId),
            byType: byTypeOf(member)
        })),
        names,
        min,
        max,
        start,
        after,
        // `[EXPAND]` 后面没有参数时，后半句话由编辑器自己挂在 ➕➖ 那一格上。
        tailText: after ? '' : rest,
        // 槽与槽之间：`between[i]` 是第 i 个槽**前面**那个词（i 从 2 起）。
        between: [''].concat(resolveSeries(decl.between, 1, max, '')),
        // 随槽数变的前缀：`prefixText[n]` 是有 n 个槽时的说法（n 从 0 起）。
        prefixText: typeof decl.prefixText === 'undefined' || decl.prefixText === null ?
            null : resolveSeries(decl.prefixText, 0, max, ''),
        types: typeChoices,
        defaultType: typeChoices ? typeChoices[0] : null,
        rename: decl.rename === true,
        addTooltip: typeof decl.addTooltip === 'string' ? decl.addTooltip : null,
        removeTooltip: typeof decl.removeTooltip === 'string' ? decl.removeTooltip : null,
        /*
         * 带 C 口的段：第 i 个槽的口是第 `branchBase + i` 号分支。`branchBase` 就是积木
         * 自己声明的 `branchCount`（固定的那几张口排在前面，编号不随槽数变）。
         * 不带 C 口的段是 null。
         */
        branchBase: branches ? (isC ? Math.max(1, Math.floor(Number(blockInfo.branchCount)) || 1) : 0) : null,
        // 段所在的那一行在积木 JSON 里是第几行（messageN 的 N），由 parseExpandable 填
        jsonLine: 0,
        defaults: {}
    };
    for (const member of members) {
        if (member.kind === 'input') {
            // 没写默认值就是 null：不写 `defaultValue`，让字段自己取它的默认。
            spec.defaults[member.name] = resolveSeries(member.defaultValue, 1, max, null);
        }
    }
    return spec;
};

/**
 * 把记号与段声明配对。
 *
 * 记号带名字的按 `id` 找；不带名字的按顺序取下一个**还没被认领**的声明。两种写
 * 法可以混着用，但个数必须一样多 —— 少一段就是有一段永远长不出加减号，多一段
 * 就是有一段记号原样印在积木上，两种都不该悄悄放过去。
 *
 * @param {Array.<object>} tokens `findExpandTokens` 的结果。
 * @param {Array.<object>} decls 段声明。
 * @param {string} opcode 积木 opcode，只用来报错。
 * @returns {?Array.<object>} 与 tokens 一一对应的声明；对不上时 null。
 */
const pairTokens = function (tokens, decls, opcode) {
    if (tokens.length !== decls.length) {
        warnOnce(`${opcode} 的 text 里有 ${tokens.length} 个 ${EXPAND_TOKEN}，` +
            `expandable 却声明了 ${decls.length} 段，个数要一样`);
        return null;
    }
    const used = new Set();
    const out = [];
    for (const token of tokens) {
        let at;
        if (token.id) {
            at = decls.findIndex((decl, i) => !used.has(i) && decl.id === token.id);
            if (at < 0) {
                warnOnce(`${opcode} 的 [${EXPAND_PLACEHOLDER}:${token.id}] ` +
                    '在 expandable 里找不到 id 对得上的那一段');
                return null;
            }
        } else {
            at = decls.findIndex((decl, i) => !used.has(i));
        }
        used.add(at);
        out.push(decls[at]);
    }
    return out;
};

/**
 * 把 `getInfo()` 上的可扩展声明摊平成一串**纯数据**的规格，一段一份。
 *
 * @param {object} blockInfo 积木声明。
 * @param {object} extensionInfo 扩展声明（要 `id` 和 `menus`）。
 * @returns {?object} `{text, drop, tokens, specs}`；声明缺失或不合法时 null。
 */
const parseExpandable = function (blockInfo, extensionInfo) {
    const legacy = blockInfo.expandable ? null : legacyToExpandable(blockInfo);
    const decls = readDeclList(blockInfo.expandable || legacy);
    if (!decls) return null;

    /*
     * `text` 可以是数组（C 形积木每张口上面一行）。可扩展段只能落在其中**一行**里：
     * 段是一串插槽，跨行就没法在一行里增删了。
     */
    const lines = legacy ? [legacy.__text] : (Array.isArray(blockInfo.text) ? blockInfo.text : [blockInfo.text]);
    if (lines.some(one => typeof one !== 'string')) {
        warnOnce(`${blockInfo.opcode} 的 text 不是字符串，可扩展参数用不了`);
        return null;
    }
    const lineIndex = lines.findIndex(one => findExpandTokens(one).length > 0);
    if (lineIndex < 0) {
        warnOnce(`${blockInfo.opcode} 的 text 里要有 ${EXPAND_TOKEN}`);
        return null;
    }
    if (lines.some((one, i) => i !== lineIndex && findExpandTokens(one).length > 0)) {
        warnOnce(`${blockInfo.opcode} 的 ${EXPAND_TOKEN} 要写在 text 的同一行里`);
        return null;
    }
    const text = lines[lineIndex];
    const tokens = findExpandTokens(text);
    const paired = pairTokens(tokens, decls, blockInfo.opcode);
    if (!paired) return null;

    // 几段共用一份「名字用掉了没有」：段之间也不许重名，运行时就是按名字分段的。
    const taken = {};
    for (const name of Object.keys(blockInfo.arguments || {})) taken[name] = true;

    const specs = [];
    for (let i = 0; i < tokens.length; i++) {
        // 这一段后面那截文本，到下一段的记号为止 —— 段与段之间的连接词、段后面
        // 的固定参数、最后那半句话，全从它身上量。
        const rest = text.slice(tokens[i].end, i + 1 < tokens.length ? tokens[i + 1].start : text.length);
        const spec = normalizeSegment(
            blockInfo, extensionInfo, paired[i], rest, i + 1 === tokens.length, taken);
        if (!spec) return null;
        specs.push(spec);
    }
    /*
     * 这一行在积木 JSON 里是第几行：`runtime._convertBlockForScratchBlocks` 是一行文字、
     * 一张口交替铺的，口用完了剩下的文字行接着往后排。编辑器在段一个插槽都没有时
     * （起始 0 个槽）靠它找到段在哪一行。
     */
    const isC = blockInfo.blockType === 'conditional' || blockInfo.blockType === 'loop';
    const branchCount = isC ? Math.max(1, Math.floor(Number(blockInfo.branchCount)) || 1) : 0;
    const jsonLine = lineIndex + Math.min(lineIndex, branchCount);
    for (const spec of specs) spec.jsonLine = jsonLine;
    return {lines, lineIndex, text, drop: legacy ? legacy.__drop : [], tokens, specs};
};

/**
 * 把 `getInfo()` 上的可扩展声明摊平。
 *
 * @param {object} blockInfo 积木声明。
 * @param {object} extensionInfo 扩展声明（要 `id` 和 `menus`）。
 * @returns {?Array.<object>} 一段一份的规格，按段在积木上的顺序；不合法时 null。
 */
const normalizeExpandable = function (blockInfo, extensionInfo) {
    const parsed = parseExpandable(blockInfo, extensionInfo);
    return parsed ? parsed.specs : null;
};

/**
 * 把每个 `[EXPAND]` 就地展开成那一段 `start` 个槽的具体 `text` 与 `arguments`。
 *
 * 展开之后 `runtime._convertBlockForScratchBlocks` 看到的就是一块**普通积木**：
 * JSON 和积木栏 XML 照常生成，积木栏里那一份自带 shadow 和默认值。编辑器侧再按
 * 名字把这几段从 JSON 里摘出来自己长（`gandi-gui-3.0/src/blocks/expandableBlocks.ts`）。
 *
 * **前缀文字不进这里**：`prefixText` 是随槽数变的，编辑器自己画一个标签管它，
 * 不然一改槽数就要去改 JSON 里那半句话。
 *
 * @param {object} blockInfo 积木声明（原地改，调用方已经拿到的是浅拷贝）。
 * @param {object} extensionInfo 扩展声明。
 * @returns {?Array.<object>} 一段一份的规格；这块积木没有可扩展段时 null。
 */
const applyExpandable = function (blockInfo, extensionInfo) {
    const parsed = parseExpandable(blockInfo, extensionInfo);
    if (!parsed) return null;
    const {lines, lineIndex, text, tokens, specs} = parsed;

    // arguments 是扩展自己那个对象，不能就地加东西 —— getInfo() 每次都返回同一份。
    const args = Object.assign({}, blockInfo.arguments);
    for (const name of parsed.drop) delete args[name];

    let out = '';
    let at = 0;
    for (let k = 0; k < tokens.length; k++) {
        const spec = specs[k];
        let segment = '';
        // 带 C 口的段只摆插槽：字、连接词和口都由编辑器自己长（口要把积木折成几行）
        const bare = spec.branchBase !== null;
        for (let i = 1; i <= spec.start; i++) {
            if (i > 1 && !bare) segment += ` ${spec.between[i]} `;
            for (const member of spec.members) {
                if (member.kind === 'branch' || (bare && member.kind === 'text')) continue;
                segment += member.kind === 'text' ? ` ${member.text} ` : ` [${member.name}${i}] `;
                if (member.kind !== 'input') continue;
                const arg = {type: member.type};
                if (member.menu) arg.menu = member.menu;
                const value = spec.defaults[member.name][i - 1];
                if (value !== null && typeof value !== 'undefined') arg.defaultValue = value;
                args[`${member.name}${i}`] = arg;
            }
        }
        out += text.slice(at, tokens[k].start) + segment;
        at = tokens[k].end;
    }
    const expanded = out + text.slice(at);
    if (lines.length === 1 && !Array.isArray(blockInfo.text)) {
        blockInfo.text = expanded;
    } else {
        blockInfo.text = lines.map((one, i) => (i === lineIndex ? expanded : one));
    }
    blockInfo.arguments = args;
    blockInfo.expandable = specs;
    return specs;
};

/** 一个 input 名拆成「名字 + 序号」。 */
const SLOT_KEY_PATTERN = /^([A-Za-z_][A-Za-z0-9_]*?)(\d+)$/;

/**
 * 把可扩展段的参数从 `args` 里读出来，按槽分组。
 *
 * ```js
 * // 「切换到场景 [X]，参数 [关卡]=[1]，[难度]=[3]」
 * Scratch.expandedSlots(args); // [{KEY: '关卡', VALUE: '1'}, {KEY: '难度', VALUE: '3'}]
 * ```
 *
 * 只认键名，不读 `args.mutation` —— 见文件头。同一块积木上固定参数（`SCENE`）不
 * 带序号，自然落不进任何一组；真有一个固定参数叫 `NUM2` 这种，传 `names` 把范围
 * 限死。
 *
 * **一块积木上有好几段可扩展参数时，`names` 不是可选的**：不传的话两段的第 1 个
 * 槽都是序号 1，会被并进同一个对象里。传这一段声明的那几个名字就只拿这一段。
 *
 * @param {object} args 积木参数。
 * @param {Array.<string>=} names 只认这几个名字（不传就按键名推）。
 * @returns {Array.<object>} 每个槽一个对象，按槽的序号排好。
 */
const expandedSlots = function (args, names) {
    if (!args || typeof args !== 'object') return [];
    const allow = Array.isArray(names) && names.length ? new Set(names) : null;
    const byIndex = new Map();
    for (const key of Object.keys(args)) {
        const match = SLOT_KEY_PATTERN.exec(key);
        if (!match) continue;
        if (allow && !allow.has(match[1])) continue;
        const index = Number(match[2]);
        if (!Number.isFinite(index) || index < 1) continue;
        if (!byIndex.has(index)) byIndex.set(index, {});
        byIndex.get(index)[match[1]] = args[key];
    }
    /*
     * 每个槽带一个**不可枚举**的 `index`：它是第几个槽（1 起）。空的布尔槽不进 args，
     * 后面的槽会顶上来，数组下标因此不可靠；要按位置做事（带 C 口的段里「第 i 个
     * 槽的口是 branchCount + i 号分支」）就读它。不可枚举，所以 Object.keys / JSON
     * 看到的还是原来那几个键。
     */
    return Array.from(byIndex.keys())
        .sort((a, b) => a - b)
        .map(index => {
            const slot = byIndex.get(index);
            if (!Object.prototype.hasOwnProperty.call(slot, 'index')) {
                Object.defineProperty(slot, 'index', {value: index, enumerable: false});
            }
            return slot;
        });
};

/**
 * 只要一个名字那一列的值。`expandedSlots(args).map(s => s[name])` 的简写。
 * @param {object} args 积木参数。
 * @param {string} name 输入项的名字。
 * @returns {Array.<*>} 按槽的顺序排好的值。
 */
const expandedValues = function (args, name) {
    return expandedSlots(args, [name]).map(slot => slot[name]);
};

module.exports = {
    EXPAND_PLACEHOLDER,
    EXPAND_TOKEN,
    HARD_MAX,
    TYPE_LETTERS,
    LETTER_OF_TYPE,
    SLOT_SHADOWS,
    normalizeExpandable,
    applyExpandable,
    expandedSlots,
    expandedValues
};
