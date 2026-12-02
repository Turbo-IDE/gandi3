/**
 * 「可扩展积木」共用的词汇表。
 *
 * 有几个原版积木在编辑器里右下角多了个 ➕：连接可以连三段四段，如果否则可以长
 * 成「否则如果」的链。多出来的格子没有新 opcode，就靠 input 名字的约定表达
 * ——`STRING3`、`CONDITION2`、`SUBSTACK3` ——有几个则记在积木的 mutation 上。
 *
 * 这个「有几个」要在三个互相独立的地方读，而且必须读出同一个答案：
 *
 *   - 解释器   src/blocks/scratch3_*.js
 *   - 编译器   src/compiler/irgen.js（TurboWarp 那条路，和解释器完全分开）
 *   - 存档     src/serialization/sb3.js（存的时候要降级成原版嵌套积木）
 *
 * 三处各读各的必然会漂 —— 而且漂了不会报错，只会算错：编译器少看一个格子，结
 * 果就是少连了一段字符串，脚本照跑，人得盯着输出才发现。所以读法在这里只写一
 * 份。
 *
 * 两条不是我们能选的约束，来自 mutation 本身怎么走的：
 *
 *   - mutation 是从 Blockly 的 XML 过来的，属性名会被小写化（见
 *     engine/mutation-adapter.js），所以键名一律全小写，不能用驼峰。
 *   - 属性值一律是字符串，`items="3"` 读出来是 `'3'` 不是 `3`。
 *
 * 还有一条兼容性底线：老项目里的连接积木**没有** mutation。读不到就必须当成原
 * 版的两个格子，不能当成零个。
 */

/** 格子数的上限。防的是坏掉的 mutation 让循环跑飞，不是产品限制。 */
const MAX_ITEMS = 64;

/**
 * 把 mutation 上的一个计数属性读成整数。
 *
 * @param {object|undefined} mutation 积木的 mutation，可能没有。
 * @param {string} key 属性名，必须全小写。
 * @param {number} fallback 读不到或读出来不合法时用的值。
 * @param {number} min 下限，低于它一律取它。
 * @returns {number} 夹在 [min, MAX_ITEMS] 里的整数。
 */
const readCount = function (mutation, key, fallback, min) {
    const raw = mutation && mutation[key];
    if (typeof raw === 'undefined' || raw === null || raw === '') {
        return fallback;
    }
    const value = Math.floor(Number(raw));
    if (!Number.isFinite(value)) {
        return fallback;
    }
    return Math.min(MAX_ITEMS, Math.max(min, value));
};

/** 可变元数积木的 mutation 上记槽数的属性名。 */
const JOIN_ITEMS = 'items';

/** 连接积木的 opcode。 */
const JOIN_OPCODE = 'operator_join';

/**
 * 连接积木有几个格子。
 *
 * 没有 mutation 的就是原版那两个 —— 老项目里全是这种。
 *
 * @param {object|undefined} mutation 积木的 mutation。
 * @returns {number} 格子数，至少 2。
 */
const joinInputCount = function (mutation) {
    return readCount(mutation, JOIN_ITEMS, 2, 2);
};

/**
 * 连接积木第 n 个格子的 input 名。
 *
 * 从 1 开始数，因为原版就叫 STRING1 / STRING2 —— 老项目里存的就是这两个名字，
 * 不能为了好看改成 0 基。
 *
 * @param {number} index 第几个，1 起。
 * @returns {string} input 名。
 */
const joinInputName = function (index) {
    return `STRING${index}`;
};

/* 如果 / 否则如果链 ------------------------------------------------------- */

/*
 * 「如果」和「如果否则」中间可以插任意多条「否则如果」。记在 mutation 的 `elif`
 * 上，值是**多出来的那几条**的条数 —— 不是分支总数。这样原版形态就是 0，读不到
 * mutation 的老积木自然落在原版形态上，不用特判。
 *
 * input 名字是被原版钉死的，只能顺着它排：
 *
 *   CONDITION   SUBSTACK    第一条「如果」
 *   CONDITION2  SUBSTACK3   第一条「否则如果」
 *   CONDITION3  SUBSTACK4   第二条「否则如果」
 *   ...
 *   —           SUBSTACK2   末尾那条「否则」（只有 control_if_else 有）
 *
 * SUBSTACK2 被原版占去当「否则」了，所以第二条分支的 substack 只能从 SUBSTACK3
 * 起跳，条件和 substack 的序号差一位。看着别扭，但换来的是：没点过 ➕ 的积木和
 * 原版一个字节都不差，连 mutation 都不写。
 *
 * `else` 显式记末尾的无条件分支，让两个 opcode 都支持 1 ↔ 2 ↔ 3… 个口。
 * 没有该属性的旧作品仍按「opcode 是 control_if_else，或者条件分支数 > 1」推断。
 * 原版兼容存档按实际外形选择 opcode；原始 opcode 用 mutation 的 `base` 记住，
 * 单条件的两种变体和降级后的多条件链都能无损还原。
 *
 * 序号还必须和 VM 的分支号对得上 —— `Blocks.getBranch(id, n)` 认的就是
 * SUBSTACK（n=1）和 SUBSTACK{n}（n>1），所以第 i 条分支的分支号正好是
 * i===1 ? 1 : i+1，解释器直接拿去 startBranch。
 */

/** 「否则如果」条数记在 mutation 上的属性名。 */
const IF_ELIF = 'elif';

/**
 * 记「这块积木本来是哪一种」的属性名，值就是 opcode。
 *
 * 只有 `control_if` 长出分支之后才写 —— 降级会把根的 opcode 改掉，靠它收回来。
 */
const IF_BASE = 'base';

/** 原版的两个 opcode，降级/还原都只认这两个。 */
const IF_OPCODE = 'control_if';
const IF_ELSE_OPCODE = 'control_if_else';

/** 末尾那条「否则」的 input 名。 */
const IF_ELSE_BRANCH = 'SUBSTACK2';

/**
 * 一块「如果」有几条带条件的分支。
 *
 * 数的是条件，不含末尾那条「否则」。没有 mutation 的老积木就是原版的一条。
 *
 * @param {object|undefined} mutation 积木的 mutation。
 * @returns {number} 条件分支数，至少 1。
 */
const ifConditionCount = function (mutation) {
    return readCount(mutation, IF_ELIF, 0, 0) + 1;
};

/**
 * 第 i 条分支的条件 input 名。
 *
 * @param {number} index 第几条，1 起。
 * @returns {string} input 名。
 */
const ifConditionName = function (index) {
    return index <= 1 ? 'CONDITION' : `CONDITION${index}`;
};

/**
 * 第 i 条分支的 substack input 名。
 *
 * @param {number} index 第几条，1 起。
 * @returns {string} input 名。
 */
const ifBranchName = function (index) {
    return index <= 1 ? 'SUBSTACK' : `SUBSTACK${index + 1}`;
};

/**
 * 第 i 条分支在 VM 里的分支号（`startBranch` / `getBranch` 用的那个）。
 *
 * @param {number} index 第几条，1 起。
 * @returns {number} 分支号。
 */
const ifBranchNumber = function (index) {
    return index <= 1 ? 1 : index + 1;
};

/**
 * 这块「如果」末尾有没有那条无条件的「否则」。
 *
 * @param {string} opcode 积木的 opcode。
 * @param {object|undefined} mutation 积木的 mutation。
 * @returns {boolean} 有的话它就是 2 号分支。
 */
const ifHasElse = function (opcode, mutation) {
    if (mutation && (mutation.else === 'true' || mutation.else === 'false')) {
        return mutation.else === 'true';
    }
    return opcode === IF_ELSE_OPCODE || ifConditionCount(mutation) > 1;
};

/* 匹配（switch） --------------------------------------------------------- */

/*
 * 「匹配 (值)」是原版增强的新 opcode（反馈 #601），一块积木装下所有分支，不是外壳
 * 加分支积木那种拼法：
 *
 *   VALUE                  要匹配的值
 *   CASE        SUBSTACK   第一条「当等于 () 时」
 *   CASE2       SUBSTACK3  第二条
 *   CASE3       SUBSTACK4  第三条
 *   ...
 *   —           SUBSTACK2  末尾的「其他情况」，始终在
 *
 * 排法照抄「否则如果」：SUBSTACK2 留给「其他情况」，第 i 条（i ≥ 2）的口是
 * SUBSTACK{i+1}，分支号就是 i===1 ? 1 : i+1，解释器直接拿去 startBranch。
 *
 * 条数记在 mutation 的 `items` 上（含第一条），`prefix` 写 `CASE,SUBSTACK+1` ——
 * 通用的 isStaleVariadicExtensionInput 按它认出 ➖ 收掉的格子（SUBSTACK+1：口的编号
 * 比条数多 1，SUBSTACK2 永远不算过期）。只有一条时不写 mutation。
 */

/** 匹配积木的 opcode。 */
const SWITCH_OPCODE = 'control_switch';

/** 匹配积木 mutation 上的 prefix。 */
const SWITCH_PREFIX = 'CASE,SUBSTACK+1';

/** 「其他情况」那张口的分支号。 */
const SWITCH_DEFAULT_BRANCH = 2;

/**
 * 匹配积木有几条「当等于」。没有 mutation 就是一条。
 *
 * @param {object|undefined} mutation 积木的 mutation。
 * @returns {number} 条数，至少 1。
 */
const switchCaseCount = function (mutation) {
    return readCount(mutation, JOIN_ITEMS, 1, 1);
};

/**
 * 第 i 条「当等于」的值 input 名。
 *
 * @param {number} index 第几条，1 起。
 * @returns {string} input 名。
 */
const switchCaseName = function (index) {
    return index <= 1 ? 'CASE' : `CASE${index}`;
};

/** 第 i 条的口叫什么、分支号是几：和「否则如果」同一套。 */
const switchBranchName = ifBranchName;
const switchBranchNumber = ifBranchNumber;

/* 运算分类里的可变元数积木 ------------------------------------------------- */

/*
 * 三块：
 *
 *   operator_arithmetic  ( ) [+▾] ( ) [×▾] ( )   加减乘除
 *   operator_compare     ( ) [>▾] ( ) [>▾] ( )   大于小于等于
 *   operator_logic       <> [与▾] <> [或▾] <>    与或
 *
 * 三块都是**新 opcode**，长相和行为是同一套：中间的运算符是下拉，一个空隙一个，
 * 可以混用，一律**从左往右**算，没有优先级。原版的 operator_and / operator_or
 * 一个字都没动 —— 两条路做同一件事只会让人犯迷糊，而且给原版积木挂 mutation 本
 * 身就是风险（老作品和从原版拖过来的积木都会经过那段代码）。
 *
 * 运算符是**字段**（OP1、OP2…），不是 mutation。字段本来就会序列化，再往
 * mutation 里抄一份就有两个真相，改个下拉还得同步发 mutation 事件。所以运行时
 * mutation 只记个数（`items`），运算符一律从字段读。
 *
 * 只有降级产物例外：拆成原版嵌套之后运算符藏在各节的 opcode 里，字段没了，所以
 * 降级时要把整串运算符写进 mutation（算术是 `ops`，比较是 `cmps`，与或是
 * `lops`）。写的是**序列化产物上一个新造的 mutation 对象**，不是运行时那个 ——
 * `serializeBlock` 里 `obj.mutation = block.mutation` 是活引用，就地改会污染用户
 * 正在编辑的积木。
 */

/** 新 opcode：带下拉的算术。 */
const ARITH_OPCODE = 'operator_arithmetic';

/** 新 opcode：带下拉的比较。 */
const COMPARE_OPCODE = 'operator_compare';

/** 新 opcode：带下拉的与/或。 */
const LOGIC_OPCODE = 'operator_logic';

/** 降级时记整串运算符的 mutation 属性名。 */
const ARITH_OPS = 'ops';
const COMPARE_OPS = 'cmps';
const LOGIC_OPS = 'lops';

/**
 * 运算符 -> opcode。降级和还原都查这两张表。
 *
 * 大多数是原版积木。`^` 和 `≡` 原版表达不了，落到两块 Gandi 自己的隐藏积木
 * （operator_power / operator_strictequals）上：降级产物里只有这一节不是原版的，
 * 其余照旧拆成原版嵌套，还原时一起收回。
 */
const ARITH_BY_OP = {
    '+': 'operator_add',
    '-': 'operator_subtract',
    '*': 'operator_multiply',
    '/': 'operator_divide',
    '^': 'operator_power'
};
const COMPARE_BY_OP = {
    '>': 'operator_gt',
    '<': 'operator_lt',
    '=': 'operator_equals',
    // 原版没有「大于等于」「小于等于」，降级时写成「不成立(a<b)」「不成立(a>b)」
    '≥': 'operator_lt',
    '≤': 'operator_gt',
    // 不等于就是「不成立(a=b)」，和 = 一样不区分大小写
    '≠': 'operator_equals',
    // 区分大小写的等于，原版没有
    '≡': 'operator_strictequals'
};

/** 上面这张表里哪几个要再套一层「不成立」。 */
const COMPARE_NEGATED = {'≥': true, '≤': true, '≠': true};

/** 原版的「不成立」。≥ / ≤ 降级后就藏在它底下。 */
const NOT_OPCODE = 'operator_not';

/**
 * 把一块积木套进一层原版的「不成立」里 —— ≥ / ≤ 降级后就是这个样子。
 *
 * @param {object} blocks 序列化后的积木字典，会被就地修改。
 * @param {string} id 要被套起来的那块。
 * @param {string} parentId 「不成立」挂在谁底下。
 * @param {!Function} makeId 生成新 id。
 * @returns {string} 「不成立」那块的 id。
 */
const wrapInNot = function (blocks, id, parentId, makeId) {
    const notId = makeId();
    blocks[id].parent = notId;
    blocks[notId] = {
        opcode: NOT_OPCODE,
        next: null,
        parent: parentId,
        inputs: {OPERAND: [2, id]},
        fields: {},
        shadow: false,
        topLevel: false
    };
    return notId;
};

/**
 * 反过来：认出一节降级过的比较，把它读回来。
 *
 * @param {object} blocks 反序列化前的积木字典。
 * @param {*} ref 指向这一节的 input 值。
 * @param {string} op 这一节**应该**是哪个运算符（从 mutation 里读出来的）。
 * @returns {?{ids: !Array.<string>, block: !object}} 要扔掉的 id 和真正那块比较；对不上就是 null。
 */
const readCompareNode = function (blocks, ref, op) {
    const ids = inputBlockIds(ref);
    let block = ids.length === 1 ? blocks[ids[0]] : null;
    if (!block || block.mutation || block.shadow) {
        return null;
    }
    const chain = [ids[0]];
    if (COMPARE_NEGATED[op]) {
        if (block.opcode !== NOT_OPCODE) {
            return null;
        }
        const innerIds = inputBlockIds(block.inputs && block.inputs.OPERAND);
        const inner = innerIds.length === 1 ? blocks[innerIds[0]] : null;
        if (!inner || inner.mutation || inner.shadow) {
            return null;
        }
        chain.push(innerIds[0]);
        block = inner;
    }
    if (block.opcode !== COMPARE_BY_OP[op]) {
        return null;
    }
    return {ids: chain, block: block};
};

/** 原版的与/或。比较链拿它串起来，与或积木降级也落到它们身上。 */
const AND_OPCODE = 'operator_and';
const OR_OPCODE = 'operator_or';

/*
 * 与/或的运算符值用单字符（`&` / `|`），不是 `and` / `or`。
 *
 * 降级时整串运算符是拼成一个字符串写进 mutation 的（`lops="&|"`），一个空隙一个
 * 字符才拆得开 —— `andor` 没法判断是「and+or」还是「an+dor」。字段值是内部值，
 * 界面上显示的是下拉里那两个词，不受影响。
 */
const LOGIC_BY_OP = {
    '&': AND_OPCODE,
    '|': OR_OPCODE
};

/*
 * 读不到运算符字段时用的默认值。
 *
 * 必须和编辑器里下拉的**第一项**一致：字段是 ➕ 当场加出来的，理论上会跟着一个
 * field 事件送到 VM，但万一那条路没走通（老存档、别的编辑器、事件被吞），四个地
 * 方（解释器、编译器、降级、编辑器）读出来的必须还是同一个运算符，不然就是「编
 * 辑器显示 >、跑起来按 = 算」这种不吭声的错。
 */
const ARITH_DEFAULT_OP = '+';
const COMPARE_DEFAULT_OP = '>';
const LOGIC_DEFAULT_OP = '&';

/**
 * 每一块可变元数积木的槽怎么数、怎么起名。
 *
 * 「如果」不在这张表里 —— 它的编号是跳着的（SUBSTACK2 被「否则」占了），单独处理。
 */
const VARIADIC = {
    [JOIN_OPCODE]: {prefix: 'STRING', min: 2},
    [ARITH_OPCODE]: {prefix: 'NUM', min: 2},
    [COMPARE_OPCODE]: {prefix: 'OPERAND', min: 2},
    [LOGIC_OPCODE]: {prefix: 'OPERAND', min: 2}
};

/* 带参数的广播 ------------------------------------------------------------ */

/*
 * 发的那头（广播 / 广播并等待）多出 ARG1、ARG2…，收的那头（当接收到）多出 PARAM1、
 * PARAM2…，里面是可拖出来的参数椭圆。两边按**位置**对应，所以椭圆可以随便改名。
 * 个数都记在 mutation 的 `items` 上，`prefix` 让通用的 isStaleInput 认出收掉的格子；
 * 不带参数的积木没有 mutation，和原版一个字节都不差。
 */

/** 广播积木上第 n 个参数的 input 名。 */
const broadcastArgName = index => `ARG${index}`;

/** 接收积木上第 n 颗椭圆的 input 名。 */
const broadcastParamName = index => `PARAM${index}`;

/**
 * 广播积木带了几个参数。
 * @param {object|undefined} mutation 积木的 mutation。
 * @returns {number} 参数个数，老积木是 0。
 */
const broadcastArgCount = function (mutation) {
    return readCount(mutation, JOIN_ITEMS, 0, 0);
};

/**
 * 把一次广播带的值按位置绑到这顶帽子的椭圆名字上。
 *
 * 结果就是普通的 `thread.hatParam`，所以椭圆在解释器和编译器里都不用改。
 *
 * @param {!object} blocks 帽子所在的积木容器（Blocks）。
 * @param {string} hatId 帽子的 id。
 * @param {!Array} values 广播带的值。
 * @returns {?object} 名字 → 值；帽子没有椭圆时 null。
 */
const bindBroadcastParams = function (blocks, hatId, values) {
    const compiled = blocks._compiledScripts && blocks._compiledScripts.get(hatId);
    if (compiled) {
        const names = compiled.script.broadcastParams;
        if (names.length === 0) return null;
        const bound = {};
        for (let i = 0; i < names.length && i < values.length; i++) {
            if (names[i] !== null) bound[names[i]] = values[i];
        }
        return bound;
    }
    const hat = blocks.getBlock(hatId);
    const count = hat ? broadcastArgCount(hat.mutation) : 0;
    if (count === 0) {
        return null;
    }
    const bound = {};
    for (let i = 1; i <= count && i <= values.length; i++) {
        const input = hat.inputs[broadcastParamName(i)];
        const oval = input && blocks.getBlock(input.block);
        const field = oval && oval.fields && oval.fields.VALUE;
        if (field) {
            bound[field.value] = values[i - 1];
        }
    }
    return bound;
};

/** 带运算符下拉的那三块。 */
const HAS_OPERATOR_FIELDS = [ARITH_OPCODE, COMPARE_OPCODE, LOGIC_OPCODE];

/**
 * 一块可变元数积木有几个槽。
 *
 * @param {string} opcode 积木的 opcode。
 * @param {object|undefined} mutation 积木的 mutation。
 * @returns {number} 槽数；不是这类积木就返回 0。
 */
const variadicCount = function (opcode, mutation) {
    const spec = VARIADIC[opcode];
    return spec ? readCount(mutation, JOIN_ITEMS, spec.min, spec.min) : 0;
};

/**
 * 第 n 个槽的 input 名。
 *
 * @param {string} opcode 积木的 opcode。
 * @param {number} index 第几个，1 起。
 * @returns {string} input 名。
 */
const variadicInputName = function (opcode, index) {
    return VARIADIC[opcode].prefix + index;
};

/**
 * 第 n 个空隙的运算符字段名。算术和比较各有 count-1 个。
 *
 * @param {number} index 第几个空隙，1 起。
 * @returns {string} 字段名。
 */
const operatorFieldName = function (index) {
    return `OP${index}`;
};

/**
 * 把一块积木上的运算符字段读成一串。
 *
 * 读不到的那一位按默认补上 —— 存档这一步不该因为一个洞就整份存不出去。
 *
 * @param {object} fields 序列化后的 fields（`{OP1: [值]}`）。
 * @param {number} count 槽数。
 * @param {string} fallback 读不到时用的运算符。
 * @returns {string} count-1 个字符。
 */
const readOperators = function (fields, count, fallback) {
    let out = '';
    for (let i = 1; i < count; i++) {
        const entry = fields && fields[operatorFieldName(i)];
        const value = Array.isArray(entry) ? entry[0] : null;
        out += typeof value === 'string' && value ? value : fallback;
    }
    return out;
};

/* 收缩之后留下的空 input --------------------------------------------------- */

/** 扩展积木的可变参数在 mutation 上记输入名前缀的属性名。 */
const VARIADIC_PREFIX = 'prefix';

/** 前缀要拼进正则，先限死成标识符 —— 扩展写个 `.*` 就会把别的输入也匹配掉。 */
const PREFIX_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 一块积木上几段可扩展参数之间的分隔符，`items` / `prefix` 都用它。 */
const SEGMENT_SEP = ';';

/**
 * 扩展积木的可变参数：这一格是不是已经被 ➖ 收掉了。
 *
 * 核心积木（连接、算术、比较、与或、如果否则）的槽数靠 opcode 查表认，扩展积
 * 木没法查表 —— 谁都可以声明一块带 ➕➖ 的积木。所以约定改成写在 mutation 上：
 * 编辑器侧的 `mutationToDom`（gandi-gui-3.0 的 `src/blocks/expandableBlocks.ts`）
 * 除了 `items` 还写一个 `prefix`，这里按 `^<prefix>(\d+)$` 与 `items` 比，超出
 * 的就是已经不该存在的那几格。一条规则管所有扩展。
 *
 * **一个可重复单元可以由好几个输入组成**（`[键] = [值]` 就是两个），这时
 * `prefix` 是逗号隔开的一串名字：`prefix="KEY,VALUE"`，每个名字各自按
 * `^<name>(\d+)$` 判。逗号在标识符里不可能出现，所以拆开就是拆开，不会和单名字
 * 的老 mutation（`prefix="SCENE"`）冲突 —— 老作品照旧。
 *
 * **一块积木也可以有好几段可扩展参数**，每段各自增删。这时两个属性都按段用分号
 * 再分一层，第 k 段的名字对第 k 段的槽数：`items="3;2"`、`prefix="KEY,VALUE;TAG"`。
 * 只有一段时写出来一个分号都没有，所以老作品、以及只有一段的新作品，读出来与从
 * 前逐字一致 —— 不需要迁移。段数对不上（分号个数不一样）时一律返回 false：宁可
 * 留下一个孤儿 input，也不能把还在的那几格判成过期的。
 *
 * 少了这一条，点 ➖ 收掉的 `SCENE3` 会永远赖在 `block.inputs` 里跟着存进
 * project.json，下次打开是一个连在空气上的孤儿 input，而且解释器和编译器都会
 * 照常求值它。
 *
 * 两道护栏：每个名字必须是标识符（要拼进正则）；`items` 必须真的写了 —— 读不
 * 到就返回 false，不能按 0 算，否则一个只写了 `prefix` 的 mutation 会把整块积
 * 木的输入全判成过期的。
 *
 * @param {!object} mutation 积木的 mutation。
 * @param {string} inputName input 名。
 * @returns {boolean} true 表示这一格已经不该存在。
 */
const isStaleVariadicExtensionInput = function (mutation, inputName) {
    const raw = mutation[JOIN_ITEMS];
    if (typeof raw === 'undefined' || raw === null || raw === '') {
        return false;
    }
    const declared = mutation[VARIADIC_PREFIX];
    if (typeof declared !== 'string' || declared === '') {
        return false;
    }
    const groups = declared.split(SEGMENT_SEP);
    const counts = String(raw).split(SEGMENT_SEP);
    if (groups.length !== counts.length) {
        return false;
    }
    for (let k = 0; k < groups.length; k++) {
        /*
         * `NAME+N`：带 C 口的段里那张口。第 i 个槽的口叫 `NAME<N + i>`（`SUBSTACK3`…），
         * 编号接在积木固定的那几张口后面，所以比较前先减掉 N；N 号及以前的口是固定的，
         * 永远不算过期。
         */
        const prefixes = groups[k].split(',').map(one => {
            const plus = /^([A-Za-z_][A-Za-z0-9_]*)\+(\d+)$/.exec(one);
            return plus ? {name: plus[1], offset: Number(plus[2])} : {name: one, offset: 0};
        });
        if (!prefixes.every(prefix => PREFIX_PATTERN.test(prefix.name))) {
            return false;
        }
        /*
         * 槽数可以是 0（可扩展段允许减到一个槽都不剩），这时那一段**每一格都是
         * 过期的**。所以这里只挡「读不出数」，不像从前那样把 0 也挡掉 —— 上面
         * 已经确认 `items` 真的写了，0 就是真的 0。
         */
        const count = readCount({n: counts[k]}, 'n', -1, 0);
        if (count < 0) {
            return false;
        }
        const hit = prefixes.some(prefix => {
            const match = new RegExp(`^${prefix.name}(\\d+)$`).exec(inputName);
            if (!match) return false;
            const n = Number(match[1]);
            return n > prefix.offset && n - prefix.offset > count;
        });
        if (hit) {
            return true;
        }
    }
    return false;
};

/**
 * 这个 input 名是不是已经被 ➖ 收掉了的那一格。
 *
 * 编辑器点 ➖ 时只发一个 mutation 变更事件 —— input 的删除本身没有事件。所以
 * 「哪些 input 已经不存在了」只能从 mutation 反推，而且必须只从 mutation 反推：
 * 判据跟事件先后无关，换条路径触发也拦得住。
 *
 * 一律先按 opcode 认人，再看 mutation —— 万一哪个扩展的 mutation 里也有个
 * `items`，别误伤它。核心积木认完之后还有一条**通用分支**给扩展积木用，见
 * `isStaleVariadicExtensionInput`。都不认识的一律 false。
 *
 * @param {object|undefined} block 积木（要有 mutation）。
 * @param {string} inputName input 名。
 * @returns {boolean} true 表示这一格已经不该存在。
 */
const isStaleInput = function (block, inputName) {
    const mutation = block && block.mutation;
    if (!mutation) {
        return false;
    }
    const spec = VARIADIC[block.opcode];
    if (spec) {
        const match = new RegExp(`^${spec.prefix}(\\d+)$`).exec(inputName);
        return !!match &&
            Number(match[1]) > variadicCount(block.opcode, mutation);
    }
    if (typeof mutation[IF_ELIF] !== 'undefined' &&
            (block.opcode === IF_OPCODE || block.opcode === IF_ELSE_OPCODE)) {
        const count = ifConditionCount(mutation);
        let match = /^CONDITION(\d+)$/.exec(inputName);
        if (match) {
            return Number(match[1]) > count;
        }
        match = /^SUBSTACK(\d+)$/.exec(inputName);
        if (match && match[1] === '2') {
            // 「否则」跟着多分支状态走：「如果」减光了分支就没有「否则」了。
            return !ifHasElse(block.opcode, mutation);
        }
        if (match) {
            return Number(match[1]) > count + 1;
        }
    }
    return isStaleVariadicExtensionInput(mutation, inputName);
};

/**
 * 这个字段名是不是已经被 ➖ 收掉了的那个运算符下拉。
 *
 * 和 input 一样，字段的删除也没有事件。留着不管的话，一块「3 个操作数减回 2 个」
 * 的算术积木身上会一直挂着一个没人看的 OP2。
 *
 * @param {object|undefined} block 积木（要有 mutation）。
 * @param {string} fieldName 字段名。
 * @returns {boolean} true 表示这个字段已经不该存在。
 */
const isStaleField = function (block, fieldName) {
    const mutation = block && block.mutation;
    if (!mutation || HAS_OPERATOR_FIELDS.indexOf(block.opcode) === -1) {
        return false;
    }
    const match = /^OP(\d+)$/.exec(fieldName);
    return !!match &&
        Number(match[1]) > variadicCount(block.opcode, mutation) - 1;
};

/**
 * 这个字段名是不是这块积木现在该有的一个运算符下拉。
 *
 * 字段的**新增**在 Blockly 里没有事件（只有值变了才有 change 事件），所以点 ➕
 * 加出来的 OP2 到不了 VM。编辑器那边会在 mutation 事件之后补发一个 field 事件，
 * VM 收到时得认得出「这是一个该有但还没有的字段」，把它建出来。
 *
 * @param {object|undefined} block 积木。
 * @param {string} fieldName 字段名。
 * @returns {boolean} true 表示可以按这个名字建一个字段。
 */
const isOperatorField = function (block, fieldName) {
    if (!block || HAS_OPERATOR_FIELDS.indexOf(block.opcode) === -1) {
        return false;
    }
    const match = /^OP(\d+)$/.exec(fieldName);
    return !!match &&
        Number(match[1]) <= variadicCount(block.opcode, block.mutation) - 1;
};

/* 存档时的降级与还原 ----------------------------------------------------- */

/*
 * 存 .sb3 的时候，多出来的格子要拆成原版积木，原版 Scratch 才打得开。
 *
 * 「打得开」这三个字是硬要求，不是好意：原版 scratch-blocks 碰到不认识的 opcode
 * 会在 Blockly.Block 的构造里直接 assert 抛异常，**整个工作区加载失败** —— 不是
 * 那一块积木显示不出来，是整个作品打不开。所以降级的产物必须是严格合法的原版
 * 结构。
 *
 * 四格的连接拆成右折叠的嵌套（和编译器 irgen 的折叠方向一致）：
 *
 *     连接(a,b,c,d)  →  连接(a, 连接(b, 连接(c, d)))
 *
 * 否则如果链拆成嵌套的「如果否则」，也是同一个方向：
 *
 *     如果 c1 {s1} 否则如果 c2 {s2} 否则 {e}
 *       →  如果否则 c1 {s1} 否则 { 如果否则 c2 {s2} 否则 {e} }
 *
 * 链最里面那一节的 opcode 就是根积木原来的 opcode：根是「如果」（没有否则）时最
 * 里面那节也是「如果」，根是「如果否则」时最里面那节也是「如果否则」、末尾的
 * 「否则」挂在它身上。这样还原时不用另立标记就知道根该收回成哪一种 —— 而根积木
 * 自己在降级产物里一律是「如果否则」，因为它得有个「否则」来装下面那一节。
 *
 * 还原的标记就留在**根积木自己的 mutation** 上，不另外建一张表。
 *
 * 为什么不建表：表要用 block id 索引，而 block id 在这个 VM 里是会被重写的 ——
 * `new-block-ids.js`（复制角色、跨角色拖积木）和 `tw-compress-sb3.js`（保存时压
 * 缩 id）都会重排 id，而且**两个都不碰 mutation**。表会当场失效，mutation 不会。
 * 顺带还白拿了：单独导出 sprite3、复制粘贴、背包，标记都跟着积木走。
 *
 * 原版拿到这个 mutation 会怎样：scratch-parser 的 schema 对 mutation 没有
 * additionalProperties 限制，放行；原版 VM 原样透传；原版 scratch-blocks 的
 * `operator_join` / `control_if_else` 没有 domToMutation，静默忽略。所以原版能正
 * 常打开、正常运行。只有当用户**在原版编辑器里动了这块积木**，Blockly 重新生成
 * XML 时才会把 mutation 丢掉 —— 那时我们再打开，看到的就是一串等价的原版嵌套积
 * 木，语义完全正确，只是不再是紧凑形态。这是可接受的退化。
 *
 * 还原前会把整条链验一遍（每一节都得是没有 mutation 的对应 opcode、不是 shadow、
 * 没有 next、且只被上一节引用）。验不过就原样留着，宁可显示成嵌套也不能拼错。
 *
 * 算术和比较是**从左往右**折叠的，和它们的求值顺序一致：
 *
 *     ( a )[+]( b )[×]( c )  →  乘( 加(a, b), c )        2+3×4 = 20，不是 14
 *
 * 比较是链式的，相邻两两比一遍再用「与」串起来：
 *
 *     ( a )[>]( b )[>]( c )  →  与( a>b, b>c )
 *
 * 注意中间那个操作数在降级产物里**出现了两次**，原版没有别的写法（没地方存一个
 * 中间值）。所以降级要把它整棵子树复制一份，还原时再验两份长得一模一样、把多的
 * 那份连同它下面的积木一起删掉。验不过就不收 —— 有人在原版编辑器里只改了其中一
 * 份，收回去会把他的改动悄悄吞掉。
 *
 * 代价是原版打开时中间那个操作数会被求值两次。操作数都是报告器，正常没有副作用；
 * 编译出来的代码也是这么算的（`(a>b) && (b>c)`），只有解释器那条路是算一次。
 */

/**
 * 一个序列化后的 input 里引用到的积木 id。
 *
 * 序列化后的 input 是 `[1, x]` / `[2, x]` / `[3, x, y]`，其中 x、y 要么是积木
 * id（字符串），要么是被 `compressInputTree` 内联进来的 primitive 数组。
 *
 * @param {Array} input 序列化后的 input。
 * @returns {!Array.<string>} 里面出现的积木 id。
 */
const inputBlockIds = function (input) {
    const ids = [];
    if (!Array.isArray(input)) {
        return ids;
    }
    for (let i = 1; i < input.length; i++) {
        if (typeof input[i] === 'string') {
            ids.push(input[i]);
        }
    }
    return ids;
};

/**
 * 把一个 input 引用到的积木的 parent 改指到新的父积木。
 *
 * @param {object} blocks 序列化后的积木字典。
 * @param {Array} input 序列化后的 input。
 * @param {string} parentId 新的父积木 id。
 */
const repointInput = function (blocks, input, parentId) {
    for (const id of inputBlockIds(input)) {
        if (blocks[id]) {
            blocks[id].parent = parentId;
        }
    }
};

/** 递归走积木树时的深度上限。防的是坏数据里的环，不是真有这么深的积木。 */
const MAX_DEPTH = 60;

/**
 * 把一个 input 底下挂的积木整棵删掉。
 *
 * @param {object} blocks 序列化后的积木字典，会被就地修改。
 * @param {Array} input 序列化后的 input。
 * @param {number=} depth 递归深度。
 */
const deleteSubtree = function (blocks, input, depth = 0) {
    if (depth > MAX_DEPTH) {
        return;
    }
    for (const id of inputBlockIds(input)) {
        const block = blocks[id];
        if (!block) {
            continue;
        }
        delete blocks[id];
        for (const name of Object.keys(block.inputs || {})) {
            deleteSubtree(blocks, block.inputs[name], depth + 1);
        }
    }
};

/**
 * 把一棵积木子树整份复制一遍，所有 id 都是新的。
 *
 * 比较链降级时中间那个操作数要出现两次，原版没有共享子表达式的写法，只能复制。
 *
 * @param {object} blocks 序列化后的积木字典，副本会被塞进去。
 * @param {Array} input 要复制的 input。
 * @param {string} parentId 副本挂在谁身上。
 * @param {!Function} makeId 生成新 id。
 * @param {!Function} onCopy 每复制一块就回调一次 (旧 id, 新 id)。
 * @param {number=} depth 递归深度。
 * @returns {Array} 新的 input 描述。
 */
const copyInput = function (blocks, input, parentId, makeId, onCopy, depth = 0) {
    if (!Array.isArray(input) || depth > MAX_DEPTH) {
        return input;
    }
    const seen = {};
    const out = [input[0]];
    for (let i = 1; i < input.length; i++) {
        const value = input[i];
        if (typeof value !== 'string') {
            // 被 compressInputTree 内联进来的 primitive，本来就是纯数据。
            out.push(Array.isArray(value) ? value.slice() : value);
            continue;
        }
        // `[3, id, id]` 这种同一块积木被引用两次的，只能复制成同一块。
        if (seen[value]) {
            out.push(seen[value]);
            continue;
        }
        const src = blocks[value];
        if (!src) {
            out.push(value);
            continue;
        }
        const id = makeId();
        seen[value] = id;
        const clone = {
            opcode: src.opcode,
            next: null,
            parent: parentId,
            inputs: {},
            fields: JSON.parse(JSON.stringify(src.fields || {})),
            shadow: !!src.shadow,
            topLevel: false
        };
        if (src.mutation) {
            clone.mutation = src.mutation;
        }
        blocks[id] = clone;
        onCopy(value, id);
        for (const name of Object.keys(src.inputs || {})) {
            clone.inputs[name] =
                copyInput(blocks, src.inputs[name], id, makeId, onCopy, depth + 1);
        }
        out.push(id);
    }
    return out;
};

/**
 * 把一个 input 底下的结构写成一个字符串，用来判断两棵子树是不是一模一样。
 *
 * 逐字段逐 input 地比，键排过序，所以两份独立复制出来的副本会得到同一个串。
 *
 * @param {object} blocks 序列化后的积木字典。
 * @param {Array} input 序列化后的 input。
 * @param {number=} depth 递归深度。
 * @returns {string} 结构指纹。
 */
const describeInput = function (blocks, input, depth = 0) {
    if (!Array.isArray(input)) {
        return JSON.stringify(input);
    }
    if (depth > MAX_DEPTH) {
        return '…';
    }
    const parts = [String(input[0])];
    for (let i = 1; i < input.length; i++) {
        const value = input[i];
        if (typeof value !== 'string') {
            parts.push(JSON.stringify(value));
            continue;
        }
        const block = blocks[value];
        if (!block) {
            parts.push('?');
            continue;
        }
        const fields = Object.keys(block.fields || {}).sort()
            .map(n => `${n}=${JSON.stringify(block.fields[n])}`)
            .join(';');
        const inputs = Object.keys(block.inputs || {}).sort()
            .map(n => `${n}:${describeInput(blocks, block.inputs[n], depth + 1)}`)
            .join(';');
        parts.push(`[${block.opcode}|${fields}|${inputs}|${block.shadow ? 's' : ''}|` +
            `${block.mutation ? JSON.stringify(block.mutation) : ''}]`);
    }
    return `(${parts.join(',')})`;
};

/**
 * 顺着左边那条边往里走，把降级出来的嵌套链拆成一串节点。
 *
 * 算术、比较、与/或降级出来的都是左折叠的嵌套，形状一样，只是每一节的 opcode 和
 * 「左边那个 input 叫什么」不同。
 *
 * @param {object} blocks 序列化后的积木字典。
 * @param {!object} root 根积木。
 * @param {number} steps 要往里走几步。
 * @param {string} leftName 左边那个 input 的名字。
 * @param {!Function} opcodeOk 第 i 步（0 起）该是什么 opcode，传 opcode 进去判。
 * @returns {?Array.<{id: string, block: object}>} 从根往里数的节点；验不过返回 null。
 */
const walkLeftSpine = function (blocks, root, steps, leftName, opcodeOk) {
    const spine = [];
    let node = root;
    for (let i = 0; i < steps; i++) {
        const link = node.inputs && node.inputs[leftName];
        const ids = inputBlockIds(link);
        const next = ids.length === 1 ? blocks[ids[0]] : null;
        if (!next || !opcodeOk(next.opcode, i) || next.mutation || next.shadow) {
            return null;
        }
        spine.push({id: ids[0], block: next});
        node = next;
    }
    return spine;
};

/**
 * 把 N 格的连接积木拆成嵌套的原版两格连接。
 *
 * 在**序列化产物**上做，不碰运行时的积木：`serializeBlocks` 产出的是全新对象，
 * 而 `target.blocks` 是活引用，就地改会污染用户正在编辑的积木。
 *
 * 根积木保留原来的 id —— 周围脚本对它的 parent / next / input 引用都还指着它，
 * 换 id 就全断了。新造的那几节用调用方给的 id 生成器。
 *
 * @param {object} blocks 序列化后的积木字典，会被就地修改。
 * @param {string} rootId 根积木的 id。
 * @param {!object} root 根积木。
 * @param {!Function} makeId 生成一个新的、本 target 内没被用过的积木 id。
 * @returns {boolean} 有没有拆。
 */
const downgradeJoin = function (blocks, rootId, root, makeId) {
    const count = joinInputCount(root.mutation);
    if (count <= 2) {
        return false;
    }
    // 先把每一格的值取下来，取不到的算空 —— 编辑器不该产出有洞的积木，但存
    // 档这一步不该因为一个洞就整份存不出去。
    const slots = [];
    for (let i = 1; i <= count; i++) {
        slots.push(root.inputs[joinInputName(i)]);
    }
    for (let i = 3; i <= count; i++) {
        delete root.inputs[joinInputName(i)];
    }

    /*
     * 从最里面往外造。最里那一节装最后两格，往外每一节装一格加上里面那一
     * 节。造完根积木的 STRING2 指向最外面那一节。
     */
    let innerId = null;
    for (let i = count - 1; i >= 2; i--) {
        const id = makeId();
        const inputs = {};
        if (slots[i - 1]) {
            inputs[joinInputName(1)] = slots[i - 1];
            repointInput(blocks, slots[i - 1], id);
        }
        if (innerId === null) {
            if (slots[i]) {
                inputs[joinInputName(2)] = slots[i];
                repointInput(blocks, slots[i], id);
            }
        } else {
            inputs[joinInputName(2)] = [2, innerId];
            blocks[innerId].parent = id;
        }
        blocks[id] = {
            opcode: JOIN_OPCODE,
            next: null,
            parent: rootId,
            inputs: inputs,
            fields: {},
            shadow: false,
            topLevel: false
        };
        innerId = id;
    }
    blocks[innerId].parent = rootId;
    root.inputs[joinInputName(2)] = [2, innerId];
    return true;
};

/**
 * 把多分支的「如果」拆成嵌套的原版「如果否则」。
 *
 * 根积木保留原来的 id，但 opcode 会被改成 `control_if_else` —— 它得有个「否则」
 * 才能装下面那一节。原来是哪一种记在 mutation 的 `base` 上，编辑器写的。
 *
 * @param {object} blocks 序列化后的积木字典，会被就地修改。
 * @param {string} rootId 根积木的 id。
 * @param {!object} root 根积木。
 * @param {!Function} makeId 生成一个新的、本 target 内没被用过的积木 id。
 * @returns {boolean} 有没有拆。
 */
const downgradeIf = function (blocks, rootId, root, makeId) {
    const count = ifConditionCount(root.mutation);
    if (count <= 1) {
        // 单条件也可能经 ➕➖ 改成另一种外形；给原版读的 opcode 必须对应实际分支。
        const opcode = ifHasElse(root.opcode, root.mutation) ? IF_ELSE_OPCODE : IF_OPCODE;
        if (opcode !== root.opcode) {
            root.mutation[IF_BASE] = root.opcode;
            root.opcode = opcode;
            return true;
        }
        return false;
    }
    const conditions = [];
    const branches = [];
    for (let i = 1; i <= count; i++) {
        conditions.push(root.inputs[ifConditionName(i)]);
        branches.push(root.inputs[ifBranchName(i)]);
    }
    // 多分支状态下「如果」也有那条「否则」，见上面对 ifHasElse 的说明。
    const elseBranch = ifHasElse(root.opcode, root.mutation) ?
        root.inputs[IF_ELSE_BRANCH] : null;
    for (let i = 2; i <= count; i++) {
        delete root.inputs[ifConditionName(i)];
        delete root.inputs[ifBranchName(i)];
    }

    // 从最里面往外造，最里那一节继承根积木的 opcode（和它的「否则」）。
    let innerId = null;
    for (let i = count; i >= 2; i--) {
        const id = makeId();
        const inputs = {};
        if (conditions[i - 1]) {
            inputs[ifConditionName(1)] = conditions[i - 1];
            repointInput(blocks, conditions[i - 1], id);
        }
        if (branches[i - 1]) {
            inputs[ifBranchName(1)] = branches[i - 1];
            repointInput(blocks, branches[i - 1], id);
        }
        if (innerId === null) {
            if (elseBranch) {
                inputs[IF_ELSE_BRANCH] = elseBranch;
                repointInput(blocks, elseBranch, id);
            }
        } else {
            inputs[IF_ELSE_BRANCH] = [2, innerId];
            blocks[innerId].parent = id;
        }
        blocks[id] = {
            opcode: IF_ELSE_OPCODE,
            next: null,
            parent: rootId,
            inputs: inputs,
            fields: {},
            shadow: false,
            topLevel: false
        };
        innerId = id;
    }
    blocks[innerId].parent = rootId;
    root.inputs[IF_ELSE_BRANCH] = [2, innerId];
    root.opcode = IF_ELSE_OPCODE;
    return true;
};

/**
 * 把一串操作数从左往右折叠成嵌套的原版积木。
 *
 * 算术、与、或长得一模一样，只是槽名和每一节的 opcode 不同：
 *
 *     a op1 b op2 c   →   op2( op1(a, b), c )
 *
 * 根积木原地变成最外面那一节（保留 id，周围对它的引用都还指着它），里面那几节
 * 是新造的。
 *
 * @param {object} blocks 序列化后的积木字典，会被就地修改。
 * @param {string} rootId 根积木的 id。
 * @param {!object} root 根积木。
 * @param {!Function} makeId 生成新 id。
 * @param {string} prefix 槽名前缀（`NUM` / `OPERAND`）。
 * @param {number} count 操作数个数。
 * @param {!Function} opcodeAt 第 k 次运算（1 起）该用哪个原版 opcode。
 */
const downgradeLeftFold = function (blocks, rootId, root, makeId, prefix, count, opcodeAt) {
    const name = i => prefix + i;
    // 先把操作数取下来，取不到的算空 —— 编辑器不该产出有洞的积木，但存档这一步
    // 不该因为一个洞就整份存不出去。
    const slots = [];
    for (let i = 1; i <= count; i++) {
        slots.push(root.inputs[name(i)]);
    }
    for (let i = 1; i <= count; i++) {
        delete root.inputs[name(i)];
    }

    let innerId = null;
    for (let k = 1; k <= count - 2; k++) {
        const id = makeId();
        const inputs = {};
        if (innerId === null) {
            for (const j of [1, 2]) {
                if (slots[j - 1]) {
                    inputs[name(j)] = slots[j - 1];
                    repointInput(blocks, slots[j - 1], id);
                }
            }
        } else {
            inputs[name(1)] = [2, innerId];
            blocks[innerId].parent = id;
            if (slots[k]) {
                inputs[name(2)] = slots[k];
                repointInput(blocks, slots[k], id);
            }
        }
        blocks[id] = {
            opcode: opcodeAt(k),
            next: null,
            parent: rootId,
            inputs: inputs,
            fields: {},
            shadow: false,
            topLevel: false
        };
        innerId = id;
    }

    if (innerId === null) {
        for (const j of [1, 2]) {
            if (slots[j - 1]) {
                root.inputs[name(j)] = slots[j - 1];
            }
        }
    } else {
        blocks[innerId].parent = rootId;
        root.inputs[name(1)] = [2, innerId];
        if (slots[count - 1]) {
            root.inputs[name(2)] = slots[count - 1];
            repointInput(blocks, slots[count - 1], rootId);
        }
    }
    root.opcode = opcodeAt(count - 1);
};

/**
 * 把带下拉的算术积木拆成嵌套的原版加减乘除。
 *
 * 运算符原本在字段里，拆开之后藏进各节的 opcode，字段就没了 —— 所以整串运算符
 * 要写进 mutation 才收得回来。写在**新造的 mutation 对象**上，运行时那个是活引
 * 用，动不得。
 *
 * @param {object} blocks 序列化后的积木字典，会被就地修改。
 * @param {string} rootId 根积木的 id。
 * @param {!object} root 根积木。
 * @param {!Function} makeId 生成新 id。
 * @returns {boolean} 有没有拆。
 */
const downgradeArith = function (blocks, rootId, root, makeId) {
    const count = variadicCount(ARITH_OPCODE, root.mutation);
    const ops = readOperators(root.fields, count, ARITH_DEFAULT_OP);
    downgradeLeftFold(blocks, rootId, root, makeId, 'NUM', count,
        k => ARITH_BY_OP[ops[k - 1]] || ARITH_BY_OP[ARITH_DEFAULT_OP]);
    root.fields = {};
    root.mutation = Object.assign({}, root.mutation, {[ARITH_OPS]: ops});
    return true;
};

/**
 * 把带下拉的与/或拆成嵌套的原版「与」「或」。
 *
 * 和算术积木一套做法：从左往右折叠，根积木原地变成最外面那一次运算，整串运算符
 * 写进 mutation 的 `lops`。
 *
 * @param {object} blocks 序列化后的积木字典，会被就地修改。
 * @param {string} rootId 根积木的 id。
 * @param {!object} root 根积木。
 * @param {!Function} makeId 生成新 id。
 * @returns {boolean} 有没有拆。
 */
const downgradeLogic = function (blocks, rootId, root, makeId) {
    const count = variadicCount(LOGIC_OPCODE, root.mutation);
    const ops = readOperators(root.fields, count, LOGIC_DEFAULT_OP);
    downgradeLeftFold(blocks, rootId, root, makeId, 'OPERAND', count,
        k => LOGIC_BY_OP[ops[k - 1]] || LOGIC_BY_OP[LOGIC_DEFAULT_OP]);
    root.fields = {};
    root.mutation = Object.assign({}, root.mutation, {[LOGIC_OPS]: ops});
    return true;
};

/**
 * 把链式比较拆成「相邻两两比一遍，再用原版『与』串起来」。
 *
 *     a > b > c   →   与( a>b, b>c )
 *
 * 中间那个操作数要出现两次，原版没有共享子表达式的写法，只能整棵复制一份。每个
 * 原件都只用一次（第 k 次比较的右边是原件），左边一律用副本，还原时按这个约定挑
 * 原件、扔副本。
 *
 * @param {object} blocks 序列化后的积木字典，会被就地修改。
 * @param {string} rootId 根积木的 id。
 * @param {!object} root 根积木。
 * @param {!Function} makeId 生成新 id。
 * @param {!Function} onCopy 每复制一块回调 (旧 id, 新 id)。
 * @returns {boolean} 有没有拆。
 */
const downgradeCompare = function (blocks, rootId, root, makeId, onCopy) {
    const count = variadicCount(COMPARE_OPCODE, root.mutation);
    const cmps = readOperators(root.fields, count, COMPARE_DEFAULT_OP);
    const cmpOpcode = k => COMPARE_BY_OP[cmps[k - 1]] || COMPARE_BY_OP[COMPARE_DEFAULT_OP];

    root.fields = {};
    root.mutation = Object.assign({}, root.mutation, {[COMPARE_OPS]: cmps});
    if (count === 2) {
        if (!COMPARE_NEGATED[cmps[0]]) {
            // 只有一次比较，根积木自己就是那次比较，input 名也正好对得上。
            root.opcode = cmpOpcode(1);
            return true;
        }
        /*
         * ≥ / ≤ 外面还要一层「不成立」。根积木当那一层，比较本身另起一块，两个
         * 操作数搬过去。
         */
        const id = makeId();
        const inputs = {};
        for (const name of ['OPERAND1', 'OPERAND2']) {
            if (root.inputs[name]) {
                inputs[name] = root.inputs[name];
                delete root.inputs[name];
                repointInput(blocks, inputs[name], id);
            }
        }
        blocks[id] = {
            opcode: cmpOpcode(1),
            next: null,
            parent: rootId,
            inputs: inputs,
            fields: {},
            shadow: false,
            topLevel: false
        };
        root.opcode = NOT_OPCODE;
        root.inputs.OPERAND = [2, id];
        return true;
    }

    const slots = [];
    for (let i = 1; i <= count; i++) {
        slots.push(root.inputs[`OPERAND${i}`]);
        delete root.inputs[`OPERAND${i}`];
    }

    const cmpIds = [];
    for (let k = 1; k <= count - 1; k++) {
        const id = makeId();
        const inputs = {};
        const left = k === 1 ? slots[0] :
            copyInput(blocks, slots[k - 1], id, makeId, onCopy);
        if (left) {
            inputs.OPERAND1 = left;
            repointInput(blocks, left, id);
        }
        if (slots[k]) {
            inputs.OPERAND2 = slots[k];
            repointInput(blocks, slots[k], id);
        }
        blocks[id] = {
            opcode: cmpOpcode(k),
            next: null,
            parent: rootId,
            inputs: inputs,
            fields: {},
            shadow: false,
            topLevel: false
        };
        // ≥ / ≤ 外面还有一层「不成立」，串「与」的时候用的是最外面那一块
        cmpIds.push(COMPARE_NEGATED[cmps[k - 1]] ?
            wrapInNot(blocks, id, rootId, makeId) : id);
    }

    // 再用「与」把这些比较左折叠串起来，根积木就是最外面那个「与」。
    let innerId = null;
    for (let k = 1; k <= count - 3; k++) {
        const id = makeId();
        const leftId = innerId === null ? cmpIds[0] : innerId;
        blocks[leftId].parent = id;
        blocks[cmpIds[k]].parent = id;
        blocks[id] = {
            opcode: AND_OPCODE,
            next: null,
            parent: rootId,
            inputs: {OPERAND1: [2, leftId], OPERAND2: [2, cmpIds[k]]},
            fields: {},
            shadow: false,
            topLevel: false
        };
        innerId = id;
    }
    const leftId = innerId === null ? cmpIds[0] : innerId;
    blocks[leftId].parent = rootId;
    blocks[cmpIds[count - 2]].parent = rootId;
    root.opcode = AND_OPCODE;
    root.inputs.OPERAND1 = [2, leftId];
    root.inputs.OPERAND2 = [2, cmpIds[count - 2]];
    return true;
};

/**
 * 把可扩展积木拆成原版结构。
 *
 * 一轮一轮地扫，因为比较链会**复制积木**：副本里可能还藏着别的可扩展积木，漏掉
 * 它就有非原版 opcode 混进存档。已经拆过的积木的副本不用再拆一遍，靠 `visited`
 * 顺着复制关系传下去。
 *
 * @param {object} blocks 序列化后的积木字典，会被就地修改。
 * @param {!Function} makeId 生成一个新的、本 target 内没被用过的积木 id。
 * @returns {number} 拆开了几个积木。
 */
const downgradeBlocks = function (blocks, makeId) {
    let changed = 0;
    const visited = new Set();
    const onCopy = (oldId, newId) => {
        if (visited.has(oldId)) {
            visited.add(newId);
        }
    };
    let queue = Object.keys(blocks);
    while (queue.length) {
        const born = [];
        const track = () => {
            const id = makeId();
            born.push(id);
            return id;
        };
        for (const rootId of queue) {
            if (visited.has(rootId)) {
                continue;
            }
            visited.add(rootId);
            const root = blocks[rootId];
            if (!root || !root.mutation) {
                continue;
            }
            let did = false;
            switch (root.opcode) {
            case JOIN_OPCODE:
                did = downgradeJoin(blocks, rootId, root, track);
                break;
            case IF_OPCODE:
            case IF_ELSE_OPCODE:
                did = downgradeIf(blocks, rootId, root, track);
                break;
            case ARITH_OPCODE:
                did = downgradeArith(blocks, rootId, root, track);
                break;
            case COMPARE_OPCODE:
                did = downgradeCompare(blocks, rootId, root, track, onCopy);
                break;
            case LOGIC_OPCODE:
                did = downgradeLogic(blocks, rootId, root, track);
                break;
            }
            if (did) {
                changed++;
            }
        }
        queue = born;
    }
    return changed;
};

/**
 * 把降级过的嵌套连接收回紧凑形态。
 *
 * 整条链先验一遍：每一节都得是没有 mutation 的 `operator_join`、存在、不是
 * shadow。验不过说明这串东西被人在原版编辑器里动过（或者根本就是人手搭的嵌套连
 * 接），那就原样留着 —— 显示成嵌套只是不好看，拼错了才是 bug。
 *
 * @param {object} blocks 反序列化前的积木字典，会被就地修改。
 * @param {string} rootId 根积木的 id。
 * @param {!object} root 根积木。
 * @returns {boolean} 有没有收回。
 */
const restoreJoin = function (blocks, rootId, root) {
    const count = joinInputCount(root.mutation);
    if (count <= 2) {
        return false;
    }

    // 顺着 STRING2 往里走，边走边验。
    const spine = [];
    let node = root;
    for (let step = 0; step < count - 2; step++) {
        const link = node.inputs && node.inputs[joinInputName(2)];
        const ids = inputBlockIds(link);
        const next = ids.length === 1 ? blocks[ids[0]] : null;
        if (!next || next.opcode !== JOIN_OPCODE || next.mutation || next.shadow) {
            return false;
        }
        spine.push({id: ids[0], block: next});
        node = next;
    }

    // 每一节贡献它的第一格，最里面那节再多贡献一个第二格。
    const slots = [root.inputs[joinInputName(1)]];
    for (const link of spine) {
        slots.push(link.block.inputs[joinInputName(1)]);
    }
    slots.push(node.inputs[joinInputName(2)]);

    for (let i = 1; i <= count; i++) {
        const value = slots[i - 1];
        if (value) {
            root.inputs[joinInputName(i)] = value;
            repointInput(blocks, value, rootId);
        } else {
            delete root.inputs[joinInputName(i)];
        }
    }
    for (const link of spine) {
        delete blocks[link.id];
    }
    return true;
};

/**
 * 把降级过的嵌套「如果否则」收回多分支形态。
 *
 * 除了和连接一样的那几条验证，这里还多验一条 **next 必须是空的**：链上每一节都
 * 是装在上一节「否则」里的独苗，它后面接了东西就说明这串不是我们拆出来的，收回
 * 去会把那一段悄悄吞掉。
 *
 * @param {object} blocks 反序列化前的积木字典，会被就地修改。
 * @param {string} rootId 根积木的 id。
 * @param {!object} root 根积木。
 * @returns {boolean} 有没有收回。
 */
const restoreIf = function (blocks, rootId, root) {
    const count = ifConditionCount(root.mutation);
    if (count <= 1 && (root.mutation.else === 'true' || root.mutation.else === 'false') &&
            (root.mutation[IF_BASE] === IF_OPCODE || root.mutation[IF_BASE] === IF_ELSE_OPCODE)) {
        const original = root.mutation[IF_BASE];
        const changed = root.opcode !== original;
        root.opcode = original;
        return changed;
    }
    // 降级产物的根一律是「如果否则」，不是的话这串没被降级过。
    if (count <= 1 || root.opcode !== IF_ELSE_OPCODE) {
        return false;
    }

    const spine = [];
    let node = root;
    for (let step = 0; step < count - 1; step++) {
        const link = node.inputs && node.inputs[IF_ELSE_BRANCH];
        const ids = inputBlockIds(link);
        const next = ids.length === 1 ? blocks[ids[0]] : null;
        if (!next || next.opcode !== IF_ELSE_OPCODE || next.mutation ||
                next.shadow || next.next) {
            return false;
        }
        spine.push({id: ids[0], block: next});
        node = next;
    }

    // 每一节贡献一条「否则如果」，最里面那节还揣着末尾那条「否则」。
    for (let step = 0; step < spine.length; step++) {
        const inner = spine[step].block.inputs || {};
        const index = step + 2;
        for (const [name, value] of [
            [ifConditionName(index), inner[ifConditionName(1)]],
            [ifBranchName(index), inner[ifBranchName(1)]]
        ]) {
            if (value) {
                root.inputs[name] = value;
                repointInput(blocks, value, rootId);
            } else {
                delete root.inputs[name];
            }
        }
    }

    const tailElse = node.inputs[IF_ELSE_BRANCH];
    if (tailElse) {
        root.inputs[IF_ELSE_BRANCH] = tailElse;
        repointInput(blocks, tailElse, rootId);
    } else {
        delete root.inputs[IF_ELSE_BRANCH];
    }
    root.opcode = root.mutation[IF_BASE] === IF_OPCODE ? IF_OPCODE : IF_ELSE_OPCODE;

    for (const link of spine) {
        delete blocks[link.id];
    }
    return true;
};

/**
 * 把左折叠的嵌套链收回一串操作数。
 *
 * 只做「读出来 + 挂回根积木 + 删掉链上的节点」，opcode、字段、mutation 由调用方
 * 自己收尾 —— 三家收尾的方式各不一样。
 *
 * @param {object} blocks 反序列化前的积木字典，会被就地修改。
 * @param {string} rootId 根积木的 id。
 * @param {!object} root 根积木。
 * @param {string} prefix 槽名前缀。
 * @param {number} count 操作数个数。
 * @param {!Function} opcodeAt 第 k 次运算（1 起）该是哪个原版 opcode。
 * @returns {boolean} 验过了并收回来了没有。
 */
const restoreLeftFold = function (blocks, rootId, root, prefix, count, opcodeAt) {
    const name = i => prefix + i;
    if (root.opcode !== opcodeAt(count - 1)) {
        return false;
    }
    // 从根往里走，第 i 步那一节是第 (count-2-i) 次运算。
    const spine = walkLeftSpine(blocks, root, count - 2, name(1),
        (opcode, i) => opcode === opcodeAt(count - 2 - i));
    if (!spine) {
        return false;
    }
    const nodes = [root, ...spine.map(link => link.block)];
    // 最里面那一节贡献头两个操作数，往外每一节各贡献一个右操作数。
    const operands = [
        nodes[count - 2].inputs[name(1)],
        nodes[count - 2].inputs[name(2)]
    ];
    for (let k = 2; k <= count - 1; k++) {
        operands.push(nodes[count - 1 - k].inputs[name(2)]);
    }
    for (let i = 1; i <= count; i++) {
        const value = operands[i - 1];
        if (value) {
            root.inputs[name(i)] = value;
            repointInput(blocks, value, rootId);
        } else {
            delete root.inputs[name(i)];
        }
    }
    for (const link of spine) {
        delete blocks[link.id];
    }
    return true;
};

/**
 * 把 mutation 收拾成「运行时该长的样子」：只留个数，去掉降级用的运算符串。
 *
 * @param {!object} root 根积木。
 * @param {number} count 操作数个数。
 * @param {string} opsKey 降级时写进去的那个属性名。
 */
const settleVariadicMutation = function (root, count, opsKey) {
    delete root.mutation[opsKey];
    root.mutation[JOIN_ITEMS] = String(count);
    if (!root.mutation.tagName) {
        root.mutation.tagName = 'mutation';
    }
    if (!root.mutation.children) {
        root.mutation.children = [];
    }
};

/**
 * 从一串运算符还原出运算符字段。
 *
 * @param {!object} root 根积木。
 * @param {string} ops 运算符串。
 */
const rebuildOperatorFields = function (root, ops) {
    root.fields = {};
    for (let i = 1; i <= ops.length; i++) {
        root.fields[operatorFieldName(i)] = [ops[i - 1]];
    }
};

/**
 * 读出降级时记下的运算符串，顺便验一遍每个字符都认识。
 *
 * @param {object} mutation 根积木的 mutation。
 * @param {string} key 属性名。
 * @param {!object} table 运算符 -> opcode 的表。
 * @returns {?string} 运算符串；不合法返回 null。
 */
const readDowngradedOps = function (mutation, key, table) {
    const ops = mutation && mutation[key];
    if (typeof ops !== 'string' || !ops.length || ops.length >= MAX_ITEMS) {
        return null;
    }
    for (const ch of ops) {
        if (!table[ch]) {
            return null;
        }
    }
    return ops;
};

/**
 * 把嵌套的原版加减乘除收回一块带下拉的算术积木。
 *
 * @param {object} blocks 反序列化前的积木字典，会被就地修改。
 * @param {string} rootId 根积木的 id。
 * @param {!object} root 根积木。
 * @returns {boolean} 有没有收回。
 */
const restoreArith = function (blocks, rootId, root) {
    const ops = readDowngradedOps(root.mutation, ARITH_OPS, ARITH_BY_OP);
    if (!ops) {
        return false;
    }
    const count = ops.length + 1;
    if (!restoreLeftFold(blocks, rootId, root, 'NUM', count,
        k => ARITH_BY_OP[ops[k - 1]])) {
        return false;
    }
    root.opcode = ARITH_OPCODE;
    rebuildOperatorFields(root, ops);
    settleVariadicMutation(root, count, ARITH_OPS);
    return true;
};

/**
 * 把嵌套的原版「与」「或」收回一块带下拉的与/或积木。
 *
 * @param {object} blocks 反序列化前的积木字典，会被就地修改。
 * @param {string} rootId 根积木的 id。
 * @param {!object} root 根积木。
 * @returns {boolean} 有没有收回。
 */
const restoreLogic = function (blocks, rootId, root) {
    const ops = readDowngradedOps(root.mutation, LOGIC_OPS, LOGIC_BY_OP);
    if (!ops) {
        return false;
    }
    const count = ops.length + 1;
    if (!restoreLeftFold(blocks, rootId, root, 'OPERAND', count,
        k => LOGIC_BY_OP[ops[k - 1]])) {
        return false;
    }
    root.opcode = LOGIC_OPCODE;
    rebuildOperatorFields(root, ops);
    settleVariadicMutation(root, count, LOGIC_OPS);
    return true;
};

/**
 * 把「两两比较再用与串起来」收回一块链式比较积木。
 *
 * 除了链本身，还要验中间那些操作数的两份副本长得一模一样 —— 有人在原版编辑器里
 * 只改了其中一份的话，收回去就等于把他的改动吞了。验不过就原样留着。
 *
 * @param {object} blocks 反序列化前的积木字典，会被就地修改。
 * @param {string} rootId 根积木的 id。
 * @param {!object} root 根积木。
 * @returns {boolean} 有没有收回。
 */
const restoreCompare = function (blocks, rootId, root) {
    const cmps = readDowngradedOps(root.mutation, COMPARE_OPS, COMPARE_BY_OP);
    if (!cmps) {
        return false;
    }
    const count = cmps.length + 1;
    const cmpOpcode = k => COMPARE_BY_OP[cmps[k - 1]];

    if (count === 2) {
        if (COMPARE_NEGATED[cmps[0]]) {
            // ≥ / ≤ 降级成了「不成立(比较)」，根是那层「不成立」，操作数在底下
            if (root.opcode !== NOT_OPCODE) {
                return false;
            }
            const innerIds = inputBlockIds(root.inputs && root.inputs.OPERAND);
            const inner = innerIds.length === 1 ? blocks[innerIds[0]] : null;
            if (!inner || inner.opcode !== cmpOpcode(1) || inner.mutation || inner.shadow) {
                return false;
            }
            delete root.inputs.OPERAND;
            for (const name of ['OPERAND1', 'OPERAND2']) {
                if (inner.inputs[name]) {
                    root.inputs[name] = inner.inputs[name];
                    repointInput(blocks, root.inputs[name], rootId);
                }
            }
            delete blocks[innerIds[0]];
        } else if (root.opcode !== cmpOpcode(1)) {
            return false;
        }
        root.opcode = COMPARE_OPCODE;
        rebuildOperatorFields(root, cmps);
        settleVariadicMutation(root, count, COMPARE_OPS);
        return true;
    }

    if (root.opcode !== AND_OPCODE) {
        return false;
    }
    // 「与」串：一共 count-2 个，根是最外面那个。
    const andSpine = walkLeftSpine(blocks, root, count - 3, 'OPERAND1',
        opcode => opcode === AND_OPCODE);
    if (!andSpine) {
        return false;
    }
    const ands = [root, ...andSpine.map(link => link.block)];
    const innermost = ands[count - 3];
    const cmpRefs = [innermost.inputs.OPERAND1, innermost.inputs.OPERAND2];
    for (let k = count - 4; k >= 0; k--) {
        cmpRefs.push(ands[k].inputs.OPERAND2);
    }

    // 每一格都得是一次干净的原版比较（≥ / ≤ 还要连外面那层「不成立」一起认）。
    const cmpIds = [];
    const cmpBlocks = [];
    for (let i = 0; i < cmpRefs.length; i++) {
        const node = readCompareNode(blocks, cmpRefs[i], cmps[i]);
        if (!node) {
            return false;
        }
        for (const id of node.ids) {
            cmpIds.push(id);
        }
        cmpBlocks.push(node.block);
    }
    // 中间那些操作数的两份必须一模一样。
    for (let i = 1; i < cmpBlocks.length; i++) {
        if (describeInput(blocks, cmpBlocks[i].inputs.OPERAND1) !==
                describeInput(blocks, cmpBlocks[i - 1].inputs.OPERAND2)) {
            return false;
        }
    }

    const operands = [cmpBlocks[0].inputs.OPERAND1];
    for (const block of cmpBlocks) {
        operands.push(block.inputs.OPERAND2);
    }
    // 多出来的那些副本连同它们下面的积木一起扔掉。
    for (let i = 1; i < cmpBlocks.length; i++) {
        deleteSubtree(blocks, cmpBlocks[i].inputs.OPERAND1);
    }
    delete root.inputs.OPERAND1;
    delete root.inputs.OPERAND2;
    for (let i = 1; i <= count; i++) {
        const value = operands[i - 1];
        if (value) {
            root.inputs[`OPERAND${i}`] = value;
            repointInput(blocks, value, rootId);
        }
    }
    for (const link of andSpine) {
        delete blocks[link.id];
    }
    for (const id of cmpIds) {
        delete blocks[id];
    }
    root.opcode = COMPARE_OPCODE;
    rebuildOperatorFields(root, cmps);
    settleVariadicMutation(root, count, COMPARE_OPS);
    return true;
};

/**
 * 把降级过的嵌套积木收回紧凑形态。
 *
 * @param {object} blocks 反序列化前的积木字典，会被就地修改。
 * @returns {number} 收回了几个积木。
 */
const restoreBlocks = function (blocks) {
    let changed = 0;

    /*
     * 比较链得先收，而且要从最外层往里收。
     *
     * 它认人的办法是「中间那个操作数的两份副本长得一模一样」。副本里要是也藏着
     * 一块可扩展积木，谁先收谁后收就有讲究了：先收了副本里那块，两份的形状当场
     * 就不一样了，外面这条比较链再也认不出来 —— 而且不报错，只是默默留成一串嵌
     * 套。所以先把所有比较链按嵌套深度从浅到深收完，再收别的。
     */
    const depthOf = id => {
        let depth = 0;
        let node = blocks[id];
        while (node && node.parent && depth < MAX_DEPTH) {
            node = blocks[node.parent];
            depth++;
        }
        return depth;
    };
    const isCompare = id => {
        const root = blocks[id];
        return !!root && !!root.mutation && typeof root.mutation[COMPARE_OPS] === 'string';
    };
    const compares = Object.keys(blocks).filter(isCompare)
        .sort((a, b) => depthOf(a) - depthOf(b));
    for (const rootId of compares) {
        // 外层收的时候会把副本整棵删掉，走到它时可能已经不在了。
        if (blocks[rootId] && restoreCompare(blocks, rootId, blocks[rootId])) {
            changed++;
        }
    }

    for (const rootId of Object.keys(blocks)) {
        const root = blocks[rootId];
        // 链上的节点会被上面某一轮删掉，走到它时已经不在了。
        if (!root || !root.mutation || isCompare(rootId)) {
            continue;
        }
        /*
         * 先按 mutation 上那个降级标记认人，不是按 opcode —— 比较链和与或积木降
         * 完之后根积木的 opcode 都可能是 `operator_and`，撞在一起了，只有标记分
         * 得清：比较写的是 `cmps`，与或写的是 `lops`。
         */
        let did = false;
        if (typeof root.mutation[ARITH_OPS] === 'string') {
            did = restoreArith(blocks, rootId, root);
        } else if (typeof root.mutation[LOGIC_OPS] === 'string') {
            did = restoreLogic(blocks, rootId, root);
        } else if (root.opcode === JOIN_OPCODE) {
            did = restoreJoin(blocks, rootId, root);
        } else if (root.opcode === IF_OPCODE || root.opcode === IF_ELSE_OPCODE) {
            did = restoreIf(blocks, rootId, root);
        }
        if (did) {
            changed++;
        }
    }
    return changed;
};

module.exports = {
    MAX_ITEMS,
    broadcastArgName,
    broadcastParamName,
    broadcastArgCount,
    bindBroadcastParams,
    JOIN_ITEMS,
    JOIN_OPCODE,
    joinInputCount,
    joinInputName,
    IF_ELIF,
    IF_BASE,
    IF_OPCODE,
    IF_ELSE_OPCODE,
    IF_ELSE_BRANCH,
    ifConditionCount,
    ifConditionName,
    ifBranchName,
    ifBranchNumber,
    ifHasElse,
    SWITCH_OPCODE,
    SWITCH_PREFIX,
    SWITCH_DEFAULT_BRANCH,
    switchCaseCount,
    switchCaseName,
    switchBranchName,
    switchBranchNumber,
    ARITH_OPCODE,
    COMPARE_OPCODE,
    LOGIC_OPCODE,
    AND_OPCODE,
    OR_OPCODE,
    ARITH_BY_OP,
    COMPARE_BY_OP,
    LOGIC_BY_OP,
    variadicCount,
    variadicInputName,
    operatorFieldName,
    isStaleInput,
    isStaleField,
    isOperatorField,
    ARITH_DEFAULT_OP,
    COMPARE_DEFAULT_OP,
    LOGIC_DEFAULT_OP,
    readCount,
    inputBlockIds,
    downgradeBlocks,
    restoreBlocks
};
