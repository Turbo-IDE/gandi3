/**
 * 角色、造型、声音的文件夹：独立的 `folder` 字段，名字不再带前缀。
 *
 * 以前文件夹是名字里的前缀（角色 `敌人/史莱姆` 或 Gandi 2.0 的 `UI//鼠标指针`，造型 / 声音
 * `X//y`），移动就是改名。现在每个条目有自己的 `folder`（路径用 `/` 分隔，空串是所在容器的根），
 * Gandi 3 里新建的 `name` 是纯名字，移动只改 folder：
 *
 * - 舞台级命名空间：舞台 target 的 `folders` 清单，里面放角色（`sprite.folder`）、舞台自己的
 *   造型 / 声音 / 积木页和 owner 为空或舞台 id 的代码文件；
 * - 角色级命名空间：该角色自己的 `folders` 清单，里面放它的造型 / 声音 / 积木页和 owner 是它的代码文件。
 *
 * 清单里是「存在的文件夹」（含所有层级的祖先、含空的），条目的 `folder` 指向清单里的一项；清单漏写
 * 的（别的编辑器改过）由读取方按条目补齐，所以清单不是真相、只负责「空文件夹也要记得」。
 *
 * `name` 是运行名，导入后一个字节不改（老作品里的 `A//1` 就叫 `A//1`）；`folder` 只给界面分层用，
 * 老作品载入时从 name 前缀算出一次（`migrateLegacyFolders`）。界面显示的名字现算，见 displayNameOf。
 * 版本 2 的作品（上一版把前缀拆掉改了名并记别名表）载入时按别名表还原。
 */

const log = require('./log');

/** 写进作品的格式版本；没有它就是老作品，要迁移。 */
const TREE_VERSION = 3;

/**
 * 默认文件夹的名字：[放造型的, 放声音的]。
 *
 * 它们按需出现：新建的角色 / 舞台只为手上真有的那一类建（有造型建「造型」，有声音才建「声音」），
 * 没有的那一类记在 `sprite.autoFolders` 里，等第一次加进那类东西时再建。用户删掉、改名、挪走之后
 * 不再自动建。清单里有这个名字的文件夹时，没说放哪的新造型 / 声音默认放进去。
 */
const DEFAULT_FOLDERS = ['造型', '声音'];

/** `sprite.autoFolders` 里的种类，下标和默认文件夹名对齐：0 造型 / 背景，1 声音。 */
const AUTO_FOLDER_KINDS = ['costume', 'sound'];

/**
 * 规范化「等第一次用到再建」的清单：只留认识的种类、去重。
 * @param {*} list 任何东西
 * @returns {Array.<string>} 干净的清单
 */
const normalizeAutoFolders = function (list) {
    if (!Array.isArray(list)) return [];
    return AUTO_FOLDER_KINDS.filter(kind => list.includes(kind));
};

/**
 * 手动顺序里一项的写法：`种类:标识`。f 子文件夹（标识是文件夹名，只在它那一层里有意义）、s 角色 id、
 * p 积木页 id、c 造型 id、n 声音 id、x 代码文件 id。
 */
const ORDER_KEY = /^[fspcnx]:./;

/**
 * 规范化「每层的手动顺序」：`{文件夹路径（根是空串）: [这一层的子项, …]}`。
 *
 * 没有某一层的记录 = 那一层按默认规则排；记录里多出来的（东西已经不在这一层）读取方会跳过，
 * 少了的（新来的）读取方按默认规则插进同类的末尾，所以这份记录坏一点也只是丢顺序，不丢东西。
 * @param {*} order 任何东西
 * @returns {object} 干净的记录；空的层不留
 */
/**
 * 文件夹的样式：`{文件夹路径: {icon?, colour?}}`。只是显示，都是别人给的数据，所以只留认得的写法；
 * 图标 id 不查表，新版本加的图标在旧版本里画成普通文件夹，存回去也不丢。
 * @param {*} styles 存档或界面给的值
 * @returns {object} 规范化后的样式表，什么都没设的文件夹不留
 */
const normalizeFolderStyles = function (styles) {
    const out = {};
    if (styles === null || typeof styles !== 'object' || Array.isArray(styles)) return out;
    for (const raw of Object.keys(styles)) {
        const one = styles[raw];
        const path = normalizePath(raw);
        if (!path || one === null || typeof one !== 'object') continue;
        const style = {};
        if (typeof one.icon === 'string' && /^[a-z0-9-]{1,32}$/.test(one.icon)) style.icon = one.icon;
        if (typeof one.colour === 'string' && /^#[0-9a-f]{6}$/i.test(one.colour)) style.colour = one.colour;
        if (Object.keys(style).length) out[path] = style;
    }
    return out;
};

const normalizeOrder = function (order) {
    const out = {};
    if (order === null || typeof order !== 'object' || Array.isArray(order)) return out;
    for (const raw of Object.keys(order)) {
        if (!Array.isArray(order[raw])) continue;
        const seen = new Set();
        const list = [];
        for (const key of order[raw]) {
            if (typeof key !== 'string' || !ORDER_KEY.test(key) || seen.has(key)) continue;
            seen.add(key);
            list.push(key);
        }
        if (list.length) out[normalizePath(raw)] = list;
    }
    return out;
};

/** 舞台的那两个：背景放「背景」。顺序和 DEFAULT_FOLDERS 对齐（0 图、1 声音）。 */
const STAGE_DEFAULT_FOLDERS = ['背景', '声音'];

/**
 * 一个 target 的默认文件夹名：舞台和角色各一套。
 * @param {?{isStage: boolean}} target 角色或舞台
 * @returns {Array.<string>} [放图的, 放声音的]
 */
const defaultFoldersOf = target => (target && target.isStage ? STAGE_DEFAULT_FOLDERS : DEFAULT_FOLDERS);

/** 引擎层把存档挂在 extensionStorage 的这个键下，造型的「全名」是它的索引，见 pathNameOf。 */
const ENGINE_STORE_KEY = 'gandi3.engine';

const isModuleName = name => typeof name === 'string' && name.startsWith('#modules/');

/**
 * 路径规范化：每段 trim、去空段、用 `/` 连起来；`''` 是根。
 * @param {*} path 任何东西
 * @returns {string} 规范路径
 */
const normalizePath = function (path) {
    if (typeof path !== 'string') return '';
    return path.split('/').map(part => part.trim()).filter(Boolean)
        .join('/');
};

/**
 * 一个路径和它所有的祖先，从外往里：`a/b/c` → `['a', 'a/b', 'a/b/c']`。
 * @param {string} path 路径
 * @returns {Array.<string>} 含自己
 */
const withAncestors = function (path) {
    const parts = normalizePath(path).split('/')
        .filter(Boolean);
    const out = [];
    let at = '';
    for (const part of parts) {
        at = at ? `${at}/${part}` : part;
        out.push(at);
    }
    return out;
};

/**
 * 规范化一份文件夹清单：去重、补齐祖先（祖先排在前面）。保持原来的先后，不排序：清单的顺序就是
 * 文件夹在树里显示的顺序，默认的「造型」「声音」要按这个顺序出现。
 * @param {*} list 任何东西
 * @returns {Array.<string>} 干净的清单
 */
const normalizeFolders = function (list) {
    const all = new Set();
    if (Array.isArray(list)) {
        for (const item of list) {
            for (const path of withAncestors(item)) all.add(path);
        }
    }
    return Array.from(all);
};

/**
 * 引擎层（碰撞体 / 光 / 粒子）认的造型「全名」：文件夹各级用 `//` 连上名字。
 *
 * 引擎存档里的物体标记（marks）和逐造型数据（costumes[全名]）一直是这个写法，作品里已经存着；
 * 这里按现在的字段算出同一个字符串，存档就不用改格式。
 * @param {{name: string, folder: ?string}} item 造型
 * @returns {string} 如 `敌人//走路//1`
 */
const pathNameOf = function (item) {
    // 每帧每个角色都会问一次，所以不再规范化：folder 字段写入时已经规范过
    const folder = item && typeof item.folder === 'string' ? item.folder : '';
    const name = item && typeof item.name === 'string' ? item.name : '';
    // 名字带老前缀（`A//1`，导入的旧名字）时只取显示名拼，否则会拼成 `A//A//1`；根里的条目就是 name 本身
    return folder ? `${folder.split('/').join('//')}//${displayNameOf(name)}` : name;
};

/**
 * 造型换了全名（进了文件夹、出了文件夹、改了名）：引擎存档里按全名当键的两处跟着改 ——
 * 逐造型的那一套 `costumes[全名]`，和挂点按帧记位置的 `anchors[].frames[全名]`。
 * 新名字上已经有数据的不覆盖（那一条原样留在旧键上）。
 * @param {?object} store `extensionStorage['gandi3.engine']`
 * @param {Array.<Array.<string>>} pairs [旧全名, 新全名]
 * @returns {boolean} 有没有改
 */
const rekeyEngineCostumes = function (store, pairs) {
    if (!store || typeof store !== 'object' || !Array.isArray(pairs) || pairs.length === 0) return false;
    let changed = false;
    const move = table => {
        if (!table || typeof table !== 'object' || Array.isArray(table)) return;
        // 先全部取出来再放回去：一批里甲的新名字可以是乙的旧名字
        const taken = [];
        for (const [from, to] of pairs) {
            if (from === to || !Object.prototype.hasOwnProperty.call(table, from)) continue;
            taken.push([to, table[from], from]);
            delete table[from];
        }
        for (const [to, value, from] of taken) {
            if (Object.prototype.hasOwnProperty.call(table, to)) {
                table[from] = value;
            } else {
                table[to] = value;
                changed = true;
            }
        }
    };
    const rows = [];
    for (const key of ['objects', 'costumes']) {
        const group = store[key];
        if (group && typeof group === 'object' && !Array.isArray(group)) {
            for (const id of Object.keys(group)) rows.push(group[id]);
        }
    }
    move(store.costumes);
    for (const row of rows) {
        for (const anchor of (row && Array.isArray(row.anchors) ? row.anchors : [])) {
            if (anchor) move(anchor.frames);
        }
    }
    // 动画片段的帧按全名引用造型（`data.animation.clips[].frames[外观][].costume`）
    const renamed = new Map(pairs.filter(([from, to]) => from !== to));
    for (const row of rows) {
        const anim = row && row.data && row.data.animation;
        if (!anim || !Array.isArray(anim.clips)) continue;
        for (const clip of anim.clips) {
            const groups = clip && clip.frames && typeof clip.frames === 'object' ? clip.frames : null;
            if (!groups) continue;
            for (const v of Object.keys(groups)) {
                for (const f of Array.isArray(groups[v]) ? groups[v] : []) {
                    if (f && renamed.has(f.costume)) {
                        f.costume = renamed.get(f.costume);
                        changed = true;
                    }
                }
            }
        }
    }
    return changed;
};

/**
 * 把老的名字前缀拆开。
 *
 * `//`（Gandi 2.0 和造型 / 声音的约定）取最后一个切，前面各段是嵌套的文件夹；角色名没有 `//` 时
 * 单个 `/` 也认（allowSingle），模块名（`#modules/` 开头）不是文件夹。拆不出来（没有分隔符、有空段、
 * 文件夹部分规范后为空）返回 null，名字原样不动。
 * @param {*} name 老的全名
 * @param {boolean} allowSingle 是否认单个斜杠（只有角色名认）
 * @returns {?{folder: string, name: string}} 文件夹与纯名字
 */
const splitLegacyName = function (name, allowSingle) {
    if (typeof name !== 'string' || isModuleName(name)) return null;
    if (name.indexOf('//') !== -1) {
        const parts = name.split('//');
        if (parts.some(part => part === '')) return null;
        const folder = normalizePath(parts.slice(0, -1).join('/'));
        if (!folder) return null;
        return {folder, name: parts[parts.length - 1]};
    }
    if (allowSingle) {
        const at = name.lastIndexOf('/');
        if (at > 0 && at < name.length - 1) {
            const folder = normalizePath(name.slice(0, at));
            if (!folder) return null;
            return {folder, name: name.slice(at + 1)};
        }
    }
    return null;
};

/**
 * 显示名：界面、积木下拉、路径、重名取号都走这一个函数。
 *
 * 为了和 TurboWarp / Scratch 往返不出差错，`name` 是运行名、导入后一个字节不改：老作品里的造型
 * `A//1` 就叫 `A//1`，脚本、读名字积木、别的编辑器看到的都是它。文件夹只是 `folder` 字段，给界面分层用，
 * 所以界面上要显示的名字是现算的 —— 去掉 `splitLegacyName` 认得的那段前缀（最后一个 `//` 之前；
 * 角色没有 `//` 时最后一个单 `/` 之前）。认不出前缀的（模块名、空段、没有分隔符）原样返回。
 * 不另存 label 字段：存了就有两份真相。
 * @param {*} name 运行名
 * @param {boolean} [isSprite] 角色名还认单个 `/`（只影响显示，运行用的还是 name）
 * @returns {string} 显示名
 */
const displayNameOf = function (name, isSprite) {
    if (typeof name !== 'string') return name === null || name === undefined ? '' : String(name);
    const split = splitLegacyName(name, !!isSprite);
    return split ? split.name : name;
};

/**
 * 一组条目在同一个下拉里的显示文字：value 永远是真实 name；只有显示名重复的才加上文件夹区分
 * （`A/1`、`B/1`），不重复的就是显示名。
 * @param {Array.<{name: string, folder: ?string}>} items 同一个下拉里的条目
 * @param {boolean} [isSprite] 角色
 * @returns {Array.<string>} 和 items 一一对应的显示文字
 */
const menuLabelsOf = function (items, isSprite) {
    const shown = items.map(item => displayNameOf(item && item.name, isSprite));
    const count = new Map();
    for (const text of shown) count.set(text, (count.get(text) || 0) + 1);
    return items.map((item, index) => {
        if (count.get(shown[index]) < 2) return shown[index];
        const folder = item && typeof item.folder === 'string' ? item.folder : '';
        return folder ? `${folder}/${shown[index]}` : shown[index];
    });
};

/**
 * 取名时「新条目放在哪」：folder 是它所在的文件夹，folders 和 used 一一对应、是已占用条目各自的文件夹。
 * @typedef {object} NamePlace
 * @property {string} folder 新条目的文件夹（根是空串）
 * @property {Array.<?string>} folders 已占用的条目各自的文件夹，下标对着 used
 */

/**
 * 复制 / 新建 / 重命名时取一个唯一的 name（判重判的是 name，不是显示名）。
 *
 * - 没撞名：原样保留（导入的旧名字 `A//1` 不动）。
 * - 撞了，拿显示名当想要的短名：
 *   - 占着短名的条目和新条目在同一个文件夹：按「加数字」取号（`yu 2`）；
 *   - 在不同文件夹、新条目的文件夹非空（place 有）：name 用 `文件夹各级//短名`（`备用//yu`），界面上仍显示 `yu`，
 *     脚本里写 `"备用//yu"` 或（短名不含糊时）`"yu"` 都找得到它；这个全名也被占着才加数字；
 *   - 新条目在根目录，或没给 place：加数字。
 * 所以没有撞名时 Gandi 3 自己产生的 name 永远不带 `//`。
 * @param {string} name 想要的名字
 * @param {Array.<string>} used 已占用的 name
 * @param {boolean} [isSprite] 角色
 * @param {boolean} [forceDisplay] 无论重不重名都用显示名（复制角色）
 * @param {NamePlace} [place] 新条目放哪；不给就只会加数字
 * @returns {string} 唯一的 name
 */
const uniqueNameFor = function (name, used, isSprite, forceDisplay, place) {
    const StringUtil = require('./string-util');
    if (!forceDisplay && used.indexOf(name) < 0) return name;
    const short = displayNameOf(name, isSprite);
    const folder = place ? normalizePath(place.folder) : '';
    if (folder && Array.isArray(place.folders)) {
        const at = used.indexOf(short);
        if (at >= 0 && normalizePath(place.folders[at]) !== folder) {
            return StringUtil.unusedName(`${folder.split('/').join('//')}//${short}`, used);
        }
    }
    return StringUtil.unusedName(short, used);
};

/**
 * 脚本里写的名字找不到「完整 name 相同」的条目之后的后备查找（第 1 步「完整 name 相等」由调用方先做，
 * 命中就不会走到这里，所以每帧切造型没有额外开销）：
 * 2. 含 `//`：拆成文件夹路径 + 短名，找 folder 等于该路径、显示名等于短名的条目（角色也只认 `//`，
 *    不认单个 `/`，免得 km/h 这种名字被当路径）；
 * 3. 不含 `//`：显示名等于 s 且**恰好只有一个**条目时命中；好几个都匹配就算没找到（和原版找不到一致，不取第一个）。
 * 只给运行时「按名字找」的入口用；内部要精确匹配完整 name 的地方（改名、排序……）别走它。
 * @param {Array.<object>} items 条目（有 name / folder），或者要靠 pick 取条目的东西（如 target）
 * @param {*} s 脚本里的字符串
 * @param {function(object): ?{name: string, folder: ?string}} [pick] 取条目；返回 null 表示它不参与（别的场景、克隆体）
 * @returns {number} items 里的下标；没有是 -1
 */
const findIndexByPath = function (items, s, pick) {
    if (typeof s !== 'string' || s === '' || !items || items.length === 0) return -1;
    if (s.indexOf('//') !== -1) {
        const split = splitLegacyName(s, false);
        if (!split) return -1;
        for (let i = 0; i < items.length; i++) {
            const item = pick ? pick(items[i]) : items[i];
            if (!item || typeof item.name !== 'string' || item.folder !== split.folder) continue;
            if (displayNameOf(item.name) === split.name) return i;
        }
        return -1;
    }
    let found = -1;
    for (let i = 0; i < items.length; i++) {
        const item = pick ? pick(items[i]) : items[i];
        if (!item || typeof item.name !== 'string') continue;
        // 没有 `//` 的名字显示名就是它自己，而它与 s 全等的情形第 1 步已经处理过，这里不必比
        if (item.name.indexOf('//') === -1) continue;
        if (displayNameOf(item.name) !== s) continue;
        if (found !== -1) return -1;
        found = i;
    }
    return found;
};

/**
 * 按名字引用角色 / 造型 / 声音的积木字段：opcode → [[字段名, 种类]]；字段名 '*' 是该积木所有字段。
 * 造型菜单看的是执行这块积木的角色自己的造型，背景菜单看的是同一场景舞台的造型。
 * 只有版本 2 的老作品还原时用它（把迁移改过的名字改回去）；运行时不再需要。
 */
const NAME_FIELDS = {
    looks_costume: [['COSTUME', 'costume']],
    looks_backdrops: [['BACKDROP', 'backdrop']],
    event_whenbackdropswitchesto: [['BACKDROP', 'backdrop']],
    sound_sounds_menu: [['SOUND_MENU', 'sound']],
    sensing_of_object_menu: [['OBJECT', 'sprite']],
    control_create_clone_of_menu: [['CLONE_OPTION', 'sprite']],
    motion_goto_menu: [['TO', 'sprite']],
    motion_glideto_menu: [['TO', 'sprite']],
    motion_pointtowards_menu: [['TOWARDS', 'sprite']],
    sensing_touchingobjectmenu: [['TOUCHINGOBJECTMENU', 'sprite']],
    sensing_distancetomenu: [['DISTANCETOMENU', 'sprite']],
    pen_menu_stampSprite: [['*', 'sprite']],
    gandiTilemap_menu_sprites: [['*', 'sprite']],
    gandiTilemap_menu_mapSprites: [['*', 'sprite']]
};

/**
 * 扩展积木的菜单字段不在 NAME_FIELDS 里（穷举不了）。还原时对这些积木的字段值另有一条保守规则：
 * 内置类别的积木（变量、自定义积木、运算……的字段是变量名 / 参数名，不是素材名）一律不碰。
 */
const CORE_CATEGORIES = new Set([
    'motion', 'looks', 'sound', 'event', 'control', 'sensing', 'operator', 'data', 'procedures', 'argument',
    'colour', 'math', 'matrix', 'note', 'text', 'music', 'pen'
]);

const emptyAliases = () => ({sprite: {}, costume: {}, sound: {}});

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {*} data 作品里的 gandi.aliases 或任何东西
 * @returns {{sprite: object, costume: object, sound: object}} 每个字段都在
 */
const normalizeAliases = function (data) {
    const out = emptyAliases();
    if (!isPlainObject(data)) return out;
    const copyFlat = source => {
        const flat = {};
        if (isPlainObject(source)) {
            for (const key of Object.keys(source)) {
                if (typeof source[key] === 'string') flat[key] = source[key];
            }
        }
        return flat;
    };
    out.sprite = copyFlat(data.sprite);
    for (const kind of ['costume', 'sound']) {
        if (!isPlainObject(data[kind])) continue;
        for (const owner of Object.keys(data[kind])) {
            const flat = copyFlat(data[kind][owner]);
            if (Object.keys(flat).length) out[kind][owner] = flat;
        }
    }
    return out;
};

const aliasesAreEmpty = aliases => !aliases || (
    Object.keys(aliases.sprite).length === 0 &&
    Object.keys(aliases.costume).length === 0 &&
    Object.keys(aliases.sound).length === 0);

/**
 * 别名表兜底：精确匹配失败之后再来问。新流程不再写别名（name 不改了），留着是给没法还原的老数据当防御。
 * @param {?object} aliases runtime.treeAliases
 * @param {string} kind 'sprite' | 'costume' | 'sound'
 * @param {?string} ownerId 造型 / 声音属于哪个角色（原始角色的 id）；角色名不需要
 * @param {*} name 找不到的名字
 * @returns {?string} 新名字，没有别名就是 null
 */
const resolveAlias = function (aliases, kind, ownerId, name) {
    if (!aliases || (typeof name !== 'string' && typeof name !== 'number')) return null;
    const table = kind === 'sprite' ? aliases.sprite : (aliases[kind] && aliases[kind][ownerId]);
    if (!table) return null;
    const key = String(name);
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null;
};

/**
 * 迁移规划里的结果。
 * @typedef {object} MigrationResult
 * @property {boolean} migrated 这次是不是真的做了迁移
 * @property {?Error} error 迁移出错就原样保持并记在这里
 * @property {object} aliases 恒为空（新流程不写别名），保留字段是为了调用方不用改
 */

/**
 * 把一个容器（一个场景：舞台 + 角色 + 监视器）里的文件夹信息整理好。只规划，不改任何东西；
 * 返回一串落实用的闭包，调用方在全部规划成功之后才逐个执行。
 *
 * mode 'derive'（没有版本号的老作品）：name 一个字节不动，folder 从 name 前缀算出来；
 * mode 'restore'（版本 2）：上一版把前缀拆掉改了名，按别名表把 name 和脚本里的引用改回旧全名。
 * @param {Array.<object>} targets sb3 target 对象
 * @param {Array.<object>} monitors 监视器
 * @param {object} context 共用的上下文（mode、别名表、是否单角色、全局资源）
 * @returns {Array.<Function>} 落实闭包
 */
const planContainer = function (targets, monitors, context) {
    const applies = [];
    const restore = context.mode === 'restore';
    const list = targets.filter(target => target && typeof target === 'object' && typeof target.name === 'string');
    const stage = list.find(target => target.isStage) || null;
    const sprites = list.filter(target => !target.isStage);

    // 要改回去的名字：新名 → 旧全名。只认别名表里有记录的，没有别名的纯名字绝不加前缀。
    const restoreMap = (items, table) => {
        const map = {};
        if (!table) return map;
        const names = new Set(items.map(item => item && item.name));
        const seen = new Set();
        for (const item of items) {
            if (!item || typeof item.name !== 'string') continue;
            for (const old of Object.keys(table)) {
                if (table[old] !== item.name || old === item.name) continue;
                // 旧全名已经被别的条目占着、或者同一个新名对着好几个旧名（说不清是哪个）：保持现状
                if (names.has(old) || seen.has(item.name)) continue;
                if (Object.keys(table).filter(key => table[key] === item.name).length !== 1) continue;
                seen.add(item.name);
                map[item.name] = old;
            }
        }
        return map;
    };

    // ---- 角色名 ----
    let spriteMap = {};
    if (restore) {
        spriteMap = restoreMap(sprites, context.aliases.sprite);
        for (const item of sprites) {
            if (Object.prototype.hasOwnProperty.call(spriteMap, item.name)) {
                const next = spriteMap[item.name];
                applies.push(() => {
                    item.name = next;
                });
            }
        }
    } else {
        for (const item of sprites) {
            const split = splitLegacyName(item.name, true);
            if (!split) continue;
            // 已经有 folder 的（没写版本号的残留）以它为准
            if (isPlainObject(item.gandi) && typeof item.gandi.folder === 'string' && item.gandi.folder) continue;
            applies.push(() => {
                item.gandi = Object.assign(item.gandi || {}, {folder: split.folder});
            });
        }
    }

    // ---- 每个 target 自己的造型、声音、积木页、文件夹清单 ----
    const costumeMaps = new Map();
    const soundMaps = new Map();
    const foldersOf = new Map();
    for (const target of list) {
        const folders = new Set();
        const addFolder = path => {
            for (const p of withAncestors(path)) folders.add(p);
        };
        foldersOf.set(target, folders);

        const costumeMap = {};
        const soundMap = {};
        costumeMaps.set(target, costumeMap);
        soundMaps.set(target, soundMap);

        const kinds = [
            ['costumes', 'costume', costumeMap],
            ['sounds', 'sound', soundMap]
        ];
        for (const [key, kind, map] of kinds) {
            const items = Array.isArray(target[key]) ? target[key].filter(item => item && typeof item === 'object') : [];
            if (restore) {
                const owner = typeof target.id === 'string' ? target.id : null;
                const table = owner && context.aliases[kind][owner];
                const found = restoreMap(items, table);
                for (const item of items) {
                    if (!Object.prototype.hasOwnProperty.call(found, item.name)) continue;
                    const fresh = item.name;
                    const old = found[fresh];
                    map[fresh] = old;
                    applies.push(() => {
                        item.name = old;
                    });
                    // 引擎存档里逐造型的数据按「文件夹//显示名」当键：上一版键里是去重后的纯名字，换回旧全名后
                    // 显示名可能不同（`1 2` → `1`），键跟着改
                    if (kind === 'costume') {
                        const before = pathNameOf({name: fresh, folder: item.folder});
                        const after = pathNameOf({name: old, folder: item.folder});
                        if (before !== after) {
                            applies.push(() => {
                                const store = target.extensionStorage && target.extensionStorage[ENGINE_STORE_KEY];
                                rekeyEngineCostumes(store, [[before, after]]);
                            });
                        }
                    }
                }
            } else {
                for (const item of items) {
                    const split = splitLegacyName(item.name, false);
                    if (!split) continue;
                    if (typeof item.folder === 'string' && item.folder) {
                        addFolder(item.folder);
                        continue;
                    }
                    addFolder(split.folder);
                    applies.push(() => {
                        item.folder = split.folder;
                    });
                }
            }
        }

        // 积木页和代码文件的老记录（只有没版本号的老作品有）
        const gandi = isPlainObject(target.gandi) ? target.gandi : null;
        const record = !restore && gandi && isPlainObject(gandi.codeFiles) ? gandi.codeFiles : null;
        if (record) {
            for (const folder of (Array.isArray(record.folders) ? record.folders : [])) addFolder(folder);
            const asset = isPlainObject(record.assetFolders) ? record.assetFolders : null;
            if (asset) {
                for (const kind of ['costume', 'sound']) {
                    for (const folder of (Array.isArray(asset[kind]) ? asset[kind] : [])) {
                        if (typeof folder === 'string') addFolder(folder.split('//').join('/'));
                    }
                }
            }
            const files = Array.isArray(record.files) ? record.files.filter(file => file && typeof file.path === 'string') : [];
            for (const file of files) {
                const cut = file.path.lastIndexOf('/');
                if (cut > 0) addFolder(file.path.slice(0, cut));
            }
            // 根页（顺序最小的）以前存名固定是 main 且界面不显示；现在名字可以改，默认空
            const ordered = files.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
            if (ordered.length && ordered[0].path === 'main') {
                const root = ordered[0];
                applies.push(() => {
                    root.path = '';
                });
            }
            applies.push(() => {
                delete record.folders;
                delete record.assetFolders;
            });
        }
        // 这个角色名下的代码文件的文件夹
        if (!restore && !context.isSingleSprite && typeof target.id === 'string' && Array.isArray(context.assets)) {
            for (const file of context.assets) {
                if (file && file.owner === target.id && typeof file.folder === 'string' && file.folder) {
                    addFolder(file.folder);
                }
            }
        }
    }

    // 文件夹清单：版本 2 已经写好了，只有老作品要补。舞台的清单同时是舞台级命名空间：角色所在的文件夹也记在这里
    if (!restore) {
        if (stage) {
            const folders = foldersOf.get(stage);
            for (const item of sprites) {
                const split = splitLegacyName(item.name, true);
                if (split) for (const p of withAncestors(split.folder)) folders.add(p);
            }
        }
        for (const target of list) {
            const folders = foldersOf.get(target);
            applies.push(() => {
                if (folders.size === 0) return;
                target.gandi = Object.assign(target.gandi || {}, {folders: Array.from(folders).sort()});
            });
        }
        return applies;
    }

    // ---- 版本 2 还原：脚本里的引用 ----
    const stageCostumes = stage ? costumeMaps.get(stage) : {};
    const has = (map, key) => !!map && Object.prototype.hasOwnProperty.call(map, key);
    for (const target of list) {
        const blocks = target.blocks;
        if (!isPlainObject(blocks)) continue;
        const mine = {costume: costumeMaps.get(target), sound: soundMaps.get(target), sprite: spriteMap, backdrop: stageCostumes};
        for (const blockId of Object.keys(blocks)) {
            const block = blocks[blockId];
            if (!isPlainObject(block) || typeof block.opcode !== 'string' || !isPlainObject(block.fields)) continue;
            const rules = NAME_FIELDS[block.opcode];
            if (rules) {
                for (const [fieldName, kind] of rules) {
                    const names = fieldName === '*' ? Object.keys(block.fields) : [fieldName];
                    for (const name of names) {
                        const field = block.fields[name];
                        if (!Array.isArray(field) || typeof field[0] !== 'string') continue;
                        const map = mine[kind];
                        if (has(map, field[0])) {
                            const next = map[field[0]];
                            applies.push(() => {
                                field[0] = next;
                            });
                        }
                    }
                }
                continue;
            }
            // 扩展积木的字段 / shadow 菜单字面量：v2 下用户从扩展下拉选的值已经是纯名字。
            // 保守：内置类别不碰；字段不带 id（变量、广播、列表带）；值完全等于某个别名的新名字，
            // 并且只在角色 / 造型 / 声音三种里唯一对得上才改，对得上两种以上说不清就不改。
            const category = block.opcode.split('_')[0];
            if (CORE_CATEGORIES.has(category)) continue;
            for (const name of Object.keys(block.fields)) {
                const field = block.fields[name];
                if (!Array.isArray(field) || typeof field[0] !== 'string') continue;
                if (field.length > 1 && field[1] !== null && field[1] !== undefined) continue;
                const hits = ['sprite', 'costume', 'sound'].filter(kind => has(mine[kind], field[0]));
                if (hits.length !== 1) continue;
                const next = mine[hits[0]][field[0]];
                applies.push(() => {
                    field[0] = next;
                });
            }
        }
        // 瓦片地图里存的名字：图块集记着造型名（按 id 找不到才用），图层记着「排在哪个角色前面」
        const tilemap = isPlainObject(target.gandi) && isPlainObject(target.gandi.tilemap) ? target.gandi.tilemap : null;
        if (tilemap) {
            const costumes = costumeMaps.get(target);
            for (const tileset of (Array.isArray(tilemap.tilesets) ? tilemap.tilesets : [])) {
                if (tileset && typeof tileset.costumeName === 'string' && has(costumes, tileset.costumeName)) {
                    const next = costumes[tileset.costumeName];
                    applies.push(() => {
                        tileset.costumeName = next;
                    });
                }
            }
            for (const map of (Array.isArray(tilemap.maps) ? tilemap.maps : [])) {
                for (const layer of (map && Array.isArray(map.layers) ? map.layers : [])) {
                    if (layer && typeof layer.above === 'string' && has(spriteMap, layer.above)) {
                        const next = spriteMap[layer.above];
                        applies.push(() => {
                            layer.above = next;
                        });
                    }
                }
            }
        }
    }

    // ---- 监视器 ----
    for (const monitor of (Array.isArray(monitors) ? monitors : [])) {
        if (!isPlainObject(monitor)) continue;
        if (typeof monitor.spriteName === 'string' && has(spriteMap, monitor.spriteName)) {
            const next = spriteMap[monitor.spriteName];
            applies.push(() => {
                monitor.spriteName = next;
            });
        }
        const params = monitor.params;
        if (isPlainObject(params) && typeof params.OBJECT === 'string' && has(spriteMap, params.OBJECT)) {
            const next = spriteMap[params.OBJECT];
            applies.push(() => {
                params.OBJECT = next;
            });
        }
    }

    return applies;
};

/**
 * 载入时的一次性整理。就地改传进来的 JSON；先规划完全部、没出错才落实，出错就一个字不动。
 * 幂等：版本 3 的直接返回。
 *
 * - 没有版本号（原版 Scratch、TurboWarp、Gandi 2、上一轮之前的作品）：name 不改，folder 从前缀算出来。
 * - 版本 2（上一版把前缀拆掉改了名，记了别名表）：按别名表还原 name 和脚本引用，然后清掉别名表。
 * 单角色（.sprite3）没有别名表可依，版本 2 的只补版本号。
 * @param {object} json 作品 JSON，或单个角色（.sprite3）的 JSON
 * @param {{isSingleSprite?: boolean}} [options] 选项
 * @returns {{migrated: boolean, error: ?Error, aliases: object}} 结果
 */
const migrateLegacyFolders = function (json, options = {}) {
    const result = {migrated: false, error: null, aliases: emptyAliases()};
    if (!isPlainObject(json)) return result;
    const isSingleSprite = !!options.isSingleSprite;
    const gandi = isPlainObject(json.gandi) ? json.gandi : null;
    const version = gandi ? Number(gandi.treeVersion) || 0 : 0;
    if (version >= TREE_VERSION) return result;
    try {
        const restore = version === 2;
        const context = {
            mode: restore ? 'restore' : 'derive',
            isSingleSprite,
            aliases: normalizeAliases(gandi && gandi.aliases),
            assets: gandi && Array.isArray(gandi.assets) ? gandi.assets : []
        };
        let applies = [];
        if (!(restore && isSingleSprite)) {
            if (isSingleSprite) {
                applies = planContainer([json], [], context);
            } else {
                if (Array.isArray(json.targets)) {
                    applies = applies.concat(planContainer(json.targets, json.monitors, context));
                }
                for (const scene of (Array.isArray(json.scenes) ? json.scenes : [])) {
                    if (scene && Array.isArray(scene.targets)) {
                        applies = applies.concat(planContainer(scene.targets, scene.monitors, context));
                    }
                }
            }
        }
        // 全部规划好了才动手：落实阶段只有赋值，不会再出错
        for (const apply of applies) apply();
        json.gandi = Object.assign(json.gandi || {}, {treeVersion: TREE_VERSION});
        // 还原完别名表就没用了（指着的名字已经变回去）；找不到对应条目的记录也一并丢弃
        if (restore) delete json.gandi.aliases;
        result.migrated = true;
    } catch (error) {
        result.error = error;
        result.migrated = false;
        log.error('旧作品的文件夹转换失败，保持原样：', error);
    }
    return result;
};

module.exports = {
    TREE_VERSION,
    DEFAULT_FOLDERS,
    STAGE_DEFAULT_FOLDERS,
    AUTO_FOLDER_KINDS,
    defaultFoldersOf,
    normalizeAutoFolders,
    normalizeOrder,
    normalizeFolderStyles,
    ENGINE_STORE_KEY,
    NAME_FIELDS,
    isModuleName,
    normalizePath,
    withAncestors,
    normalizeFolders,
    pathNameOf,
    rekeyEngineCostumes,
    splitLegacyName,
    displayNameOf,
    menuLabelsOf,
    uniqueNameFor,
    findIndexByPath,
    emptyAliases,
    normalizeAliases,
    aliasesAreEmpty,
    resolveAlias,
    migrateLegacyFolders
};
