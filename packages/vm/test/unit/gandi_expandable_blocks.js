const test = require('tap').test;
const Runtime = require('../../src/engine/runtime');
const ArgumentType = require('../../src/extension-support/argument-type');
const BlockType = require('../../src/extension-support/block-type');
const ScratchCommon = require('../../src/extension-support/tw-extension-api-common');
const {
    applyExpandable,
    normalizeExpandable,
    expandedSlots,
    expandedValues
} = require('../../src/extension-support/expandable-blocks');
const {isStaleInput} = require('../../src/util/extensible-blocks');

/*
 * 可扩展参数段（扩展积木上那对 ➕➖）的 VM 那一半。
 *
 * 分四块看：
 *  1. 声明怎么被摊平（函数求值成数组、上下限夹好、菜单必须 acceptReporters…）；
 *  2. `[EXPAND]` 就地展开之后，`_convertBlockForScratchBlocks` 生成的积木 JSON 和
 *     **积木栏 XML**长什么样 —— 积木栏那一份自带 shadow 与默认值，编辑器再从
 *     JSON 里把这一段摘出来自己长，两边错一位就是「拖出来少一个槽」；
 *  3. 运行时帮手 `expandedSlots` / `expandedValues`（只认键名，不读 mutation）；
 *  4. mutation 往返的 VM 那一头：`isStaleInput` 认不认得被 ➖ 收掉的那几格
 *     （单名字的老 mutation 与逗号隔开的多名字都要认）。
 */

/**
 * 一份最小的 categoryInfo，够 `_convertBlockForScratchBlocks` 用。
 * @param {object} menus 菜单表（`menuInfo`）。
 * @returns {object} categoryInfo。
 */
const category = (menus = {}) => ({
    id: 'demo',
    name: 'Demo',
    color1: '#111111',
    color2: '#222222',
    color3: '#333333',
    customFieldTypes: {},
    menuInfo: menus
});

/**
 * 摊平一份声明。
 * @param {object} blockInfo 积木声明。
 * @param {object} extensionInfo 扩展声明（id 与 menus）。
 * @returns {object} `{blockInfo, spec}`，blockInfo 是展开后的那一份。
 */
const prepare = (blockInfo, extensionInfo = {id: 'demo', menus: {}}) => {
    const copy = Object.assign({arguments: {}}, blockInfo);
    const specs = applyExpandable(copy, extensionInfo);
    return {blockInfo: copy, spec: specs && specs[0], specs};
};

const keyValueBlock = () => ({
    opcode: 'switchToWithParams',
    blockType: BlockType.COMMAND,
    text: '切换到场景 [SCENE]，参数 [EXPAND]',
    arguments: {SCENE: {type: ArgumentType.STRING, menu: 'scenes'}},
    expandable: {
        slot: [
            {name: 'KEY', type: ArgumentType.STRING, defaultValue: i => `键${i}`},
            {text: '='},
            {name: 'VALUE', type: ArgumentType.STRING, defaultValue: ['一', '二']}
        ],
        between: '，',
        min: 1,
        max: 12,
        start: 2
    }
});

test('声明摊平：函数与数组都变成按槽序号排好的数组', t => {
    const {spec} = prepare(keyValueBlock(), {id: 'demo', menus: {scenes: {acceptReporters: true}}});

    t.same(spec.names, ['KEY', 'VALUE'], '单元里两个输入，顺序就是写的顺序');
    t.same(spec.members.map(m => m.kind), ['input', 'text', 'input'], '中间那项是字面文字');
    t.equal(spec.members[1].text, '=', '字面文字原样留着');
    t.equal(spec.min, 1);
    t.equal(spec.max, 12);
    t.equal(spec.start, 2);

    t.equal(spec.defaults.KEY.length, 12, '默认值按最大槽数摊平（下标 0 就是第 1 个槽）');
    t.same(spec.defaults.KEY.slice(0, 3), ['键1', '键2', '键3'], '函数形式按槽序号求值，从 1 起');
    // 数组短了就一直用最后一个 —— 和参照物的 defaultValues 数组语义一致
    t.same(spec.defaults.VALUE.slice(0, 3), ['一', '二', '二'], '数组形式短了就重复最后一个');

    t.equal(typeof spec.defaults.KEY[0], 'string', '摊平之后一个函数都不剩');
    t.same(JSON.parse(JSON.stringify(spec)), spec, '整份规格是纯数据：过一次结构化克隆不掉东西');
    t.end();
});

test('声明摊平：上下限、起始槽数、逐槽类型都夹在合法范围里', t => {
    const {spec} = prepare({
        opcode: 'demo',
        text: '来点 [EXPAND]',
        expandable: {
            slot: [{name: 'A', type: ArgumentType.STRING}],
            min: 5,
            max: 3,
            start: 99,
            types: ['string', 'number', 'boolean', '不存在的类型']
        }
    });
    t.equal(spec.max, 3, 'max 至少 1，且不超过硬上限');
    t.equal(spec.min, 3, 'min 不许大于 max');
    t.equal(spec.start, 3, 'start 夹进 [min, max]');
    t.same(spec.types, ['s', 'n', 'b'], '类型名与字母都认，认不出的丢掉');
    t.equal(spec.defaultType, 's', '默认类型是列表里的头一个');
    t.ok(spec.members[0].byType.b.shadow === null, '布尔槽不垫 shadow（空六边形）');
    t.equal(spec.members[0].byType.n.shadow.type, 'math_number', '数字槽垫 math_number');
    t.equal(spec.members[0].byType.b.check, 'Boolean', '布尔槽的形状是六边形');
    t.end();
});

test('声明摊平：认不出来的声明一律拒绝，积木退成普通积木', t => {
    const cases = [
        ['text 里没有 [EXPAND]', {
            opcode: 'a',
            text: '没有占位符',
            expandable: {slot: [{name: 'A'}]}
        }],
        ['text 里有两个 [EXPAND] 却只声明了一段', {
            opcode: 'b',
            text: '[EXPAND] 又一个 [EXPAND]',
            expandable: {slot: [{name: 'A'}]}
        }],
        ['声明了两段 text 里却只有一个 [EXPAND]', {
            opcode: 'b2',
            text: '只有一个 [EXPAND]',
            expandable: [{slot: [{name: 'A'}]}, {slot: [{name: 'B'}]}]
        }],
        ['两段的参数名撞了', {
            opcode: 'b3',
            text: '[EXPAND] 和 [EXPAND]',
            expandable: [{slot: [{name: 'A'}]}, {slot: [{name: 'A'}]}]
        }],
        ['名字不是标识符', {
            opcode: 'c',
            text: '[EXPAND]',
            expandable: {slot: [{name: '1A'}]}
        }],
        ['名字和固定参数撞了', {
            opcode: 'd',
            text: '[X] [EXPAND]',
            arguments: {X: {type: ArgumentType.STRING}},
            expandable: {slot: [{name: 'X'}]}
        }],
        ['单元里一个输入都没有', {
            opcode: 'e',
            text: '[EXPAND]',
            expandable: {slot: [{text: '只有字'}]}
        }],
        ['[EXPAND] 分在 text 的两行里', {
            opcode: 'f',
            blockType: BlockType.CONDITIONAL,
            text: ['[EXPAND:A]', '[EXPAND:B]'],
            expandable: [{id: 'A', slot: [{name: 'A'}]}, {id: 'B', slot: [{name: 'B'}]}]
        }],
        ['C 口放在不是 C 形的积木上', {
            opcode: 'f',
            blockType: BlockType.COMMAND,
            text: '[EXPAND]',
            expandable: {slot: [{name: 'A'}, {branch: true}]}
        }],
        ['一个槽里两张 C 口', {
            opcode: 'f',
            blockType: BlockType.LOOP,
            text: '[EXPAND]',
            expandable: {slot: [{name: 'A'}, {branch: true}, {branch: true}]}
        }],
        ['带 C 口的段后面还有参数', {
            opcode: 'f',
            blockType: BlockType.LOOP,
            text: '[EXPAND] [X]',
            arguments: {X: {type: ArgumentType.STRING}},
            expandable: {slot: [{name: 'A'}, {branch: true}]}
        }]
    ];
    for (const [why, blockInfo] of cases) {
        t.equal(normalizeExpandable(Object.assign({arguments: {}}, blockInfo), {id: 'demo', menus: {}}),
            null, `拒绝：${why}`);
    }

    // 不带 acceptReporters 的菜单在积木上是**下拉字段**不是插槽，加减号管不了它
    const withMenu = (opcode, menu) => ({
        opcode,
        text: '[EXPAND]',
        arguments: {},
        expandable: {slot: [{name: 'A', type: ArgumentType.STRING, menu}]}
    });
    t.equal(normalizeExpandable(withMenu('g', 'plain'), {
        id: 'demo',
        menus: {plain: {items: ['x']}}
    }), null, '拒绝：菜单没有 acceptReporters');
    t.ok(normalizeExpandable(withMenu('h', 'ok'), {
        id: 'demo',
        menus: {ok: {acceptReporters: true, items: ['x']}}
    }), '收下：菜单声明了 acceptReporters');
    t.end();
});

test('[EXPAND] 就地展开：text 与 arguments 长出起始槽数那么多个具体参数', t => {
    const {blockInfo, spec} = prepare(keyValueBlock(), {id: 'demo', menus: {scenes: {acceptReporters: true}}});

    t.notMatch(blockInfo.text, /\[EXPAND]/, '占位符自己不留在 text 里');
    t.match(blockInfo.text, /\[KEY1].*\[VALUE1].*\[KEY2].*\[VALUE2]/, '两个槽、每槽两个输入，按顺序');
    t.match(blockInfo.text, /^切换到场景 \[SCENE\]，参数/, '段前面那半句话原样留着');
    t.same(Object.keys(blockInfo.arguments).sort(),
        ['KEY1', 'KEY2', 'SCENE', 'VALUE1', 'VALUE2'], '固定参数与两个槽的参数都在');
    t.equal(blockInfo.arguments.KEY1.defaultValue, '键1', '第 1 个槽的默认值');
    t.equal(blockInfo.arguments.KEY2.defaultValue, '键2', '第 2 个槽的默认值');
    t.equal(blockInfo.arguments.VALUE2.defaultValue, '二');
    t.equal(blockInfo.arguments.KEY1.type, ArgumentType.STRING);

    t.equal(spec.after, null, '段排在最末尾时没有锚点');
    t.equal(spec.tailText, '', '后面也没有话了');
    t.end();
});

test('[EXPAND] 可以夹在积木中间：段后面的固定参数与后半句话都还在', t => {
    const {blockInfo, spec} = prepare({
        opcode: 'middle',
        blockType: BlockType.COMMAND,
        text: '前 [A] [EXPAND] 后 [B]',
        arguments: {
            A: {type: ArgumentType.STRING, defaultValue: 'a'},
            B: {type: ArgumentType.STRING, defaultValue: 'b'}
        },
        expandable: {slot: [{name: 'M', type: ArgumentType.STRING, defaultValue: 'm'}], start: 1}
    });
    t.equal(spec.after, 'B', '锚点就是段后面第一个参数');
    t.match(blockInfo.text, /前 \[A\].*\[M1\].*后 \[B\]/, '段夹在两个固定参数中间');
    t.ok(blockInfo.arguments.A && blockInfo.arguments.B && blockInfo.arguments.M1, '三个参数都在');
    t.end();
});

test('起始 0 个槽：只有段排在最末尾时才允许，中间的会被抬到 1', t => {
    const last = prepare({
        opcode: 'hat',
        text: '当场景开始[EXPAND]',
        expandable: {slot: [{name: 'P', type: ArgumentType.CCW_HAT_PARAMETER}], min: 0, start: 0}
    });
    t.equal(last.spec.start, 0, '段在最末尾：0 个槽是允许的');
    t.equal(last.blockInfo.text, '当场景开始', '展开出来就是干净的一句话');
    t.same(Object.keys(last.blockInfo.arguments), [], '一个参数都不声明');
    t.equal(last.spec.tailText, '', 'tailText 记着段后面那半句（这里是空的）');

    const middle = prepare({
        opcode: 'mid',
        text: '前 [EXPAND] 后 [B]',
        arguments: {B: {type: ArgumentType.STRING}},
        expandable: {slot: [{name: 'P', type: ArgumentType.STRING}], min: 0, start: 0}
    });
    t.equal(middle.spec.start, 1, '段夹在中间时 JSON 里必须留一个槽当标记，否则编辑器找不到插哪');

    const tail = prepare({
        opcode: 'tail',
        text: 'run [EXPAND] in the background',
        expandable: {slot: [{name: 'P', type: ArgumentType.STRING}], start: 1}
    });
    t.equal(tail.spec.after, null);
    t.equal(tail.spec.tailText, ' in the background', '段后面的话记在 tailText 上，编辑器把它挂到 ➕➖ 那一格');
    t.end();
});

test('随槽数变的前缀文字：摊平成 0..max 的数组，而且不进 text', t => {
    const {blockInfo, spec} = prepare({
        opcode: 'p',
        text: '切换[EXPAND]',
        expandable: {
            slot: [{name: 'K', type: ArgumentType.STRING}],
            prefixText: n => (n === 0 ? '，不带参数' : '，参数'),
            min: 0,
            max: 4,
            start: 0
        }
    });
    t.equal(spec.prefixText.length, 5, '下标就是槽数，0..max');
    t.equal(spec.prefixText[0], '，不带参数');
    t.equal(spec.prefixText[3], '，参数');
    t.equal(blockInfo.text, '切换',
        '前缀不进 text —— 它随槽数变，交给编辑器画一个标签管，不然改槽数还要去改 message0');
    t.end();
});

test('W4a 的老声明 variadic 自动翻成新声明，第三方扩展一个字都不用改', t => {
    const {blockInfo, spec} = prepare({
        opcode: 'runScenes',
        text: '在后台运行场景 [SCENE1] [SCENE2]',
        arguments: {
            SCENE1: {type: ArgumentType.STRING, menu: 'scenes'},
            SCENE2: {type: ArgumentType.STRING, menu: 'scenes'}
        },
        variadic: {prefix: 'SCENE', min: 1, max: 16}
    }, {id: 'demo', menus: {scenes: {acceptReporters: true}}});

    t.same(spec.names, ['SCENE'], '一个前缀就是一个只有一个输入的单元');
    t.equal(spec.start, 2, '起始槽数从 text 里数出来');
    t.equal(spec.min, 1);
    t.equal(spec.max, 16);
    t.equal(spec.between[2], ' ', '槽间的连接词就是 text 里那两个占位符之间的东西');
    t.equal(spec.members[0].shadow.type, 'demo_menu_scenes', '菜单槽垫的是扩展菜单那块 shadow');
    t.equal(spec.members[0].shadow.field, 'scenes', 'shadow 里那个字段叫**菜单名**，不是参数名');
    t.same(Object.keys(blockInfo.arguments).sort(), ['SCENE1', 'SCENE2'], '展开回同样两个槽');
    // 展开出来的 text 与原来等价。空白无关紧要 —— Blockly 的 interpolate_ 会 trim
    // 每一段文字，多一个空格既不影响积木长相也不影响 args 的编号。
    t.equal(blockInfo.text.replace(/\s+/g, ' ').trim(), '在后台运行场景 [SCENE1] [SCENE2]',
        '展开出来的 text 与原来等价');
    t.end();
});

test('展开之后生成的积木 JSON 与积木栏 XML：槽自带 shadow 和默认值', t => {
    const runtime = new Runtime();
    const {blockInfo} = prepare(keyValueBlock(), {id: 'demo', menus: {scenes: {acceptReporters: true}}});
    blockInfo.func = () => {};
    const converted = runtime._convertForScratchBlocks(
        blockInfo, category({scenes: {acceptReporters: true, items: ['一号']}}));

    const names = converted.json.args0.filter(arg => arg.type === 'input_value').map(arg => arg.name);
    t.same(names, ['SCENE', 'KEY1', 'VALUE1', 'KEY2', 'VALUE2'],
        '可扩展段在 args0 里是**连成一段**的，编辑器就是按名字在这里找它');
    // 这份 categoryInfo 没有扩展图标，所以 %1 就是第一个参数（真的扩展会在最前面
    // 多两个 field_image / field_vertical_separator，编号整体后移两位）。
    t.match(converted.json.message0, /%1.*%2.*%3.*%4.*%5/, 'message0 里的占位符顺序与 args0 一致');
    t.match(converted.json.message0, /%2\s*=\s*%3\s*，\s*%4\s*=\s*%5\s*$/,
        '两个槽连成一段排在最后，中间是声明里那个 = 和槽间的 ，');

    // 积木栏那一份：从积木栏拖出来的积木，两个槽里就该已经垫着 text shadow
    t.match(converted.xml, /<value name="KEY1"><shadow type="text"><field name="TEXT">键1<\/field>/,
        '积木栏 XML 里第 1 个槽带着自己的默认值');
    t.match(converted.xml, /<value name="VALUE2"><shadow type="text"><field name="TEXT">二<\/field>/,
        '第 2 个槽也是');
    t.match(converted.xml, /<value name="SCENE"><shadow type="demo_menu_scenes">/,
        '固定的菜单参数没被动过');

    t.ok(converted.info.expandable && Array.isArray(converted.info.expandable[0].members),
        '摊平后的规格原样挂在 info 上，编辑器从这里读');
    t.end();
});

test('运行时帮手 expandedSlots / expandedValues：只认键名', t => {
    const args = {
        SCENE: 'x',
        KEY1: '关卡',
        VALUE1: '1',
        KEY2: '难度',
        VALUE2: '3',
        // 解释器无条件塞进来的 mutation：不该被当成一个槽
        mutation: {items: '2', prefix: 'KEY,VALUE'}
    };
    t.same(expandedSlots(args, ['KEY', 'VALUE']),
        [{KEY: '关卡', VALUE: '1'}, {KEY: '难度', VALUE: '3'}], '按槽分组，顺序就是槽的顺序');
    t.same(expandedValues(args, 'KEY'), ['关卡', '难度'], '只要一列时的简写');

    // 不传名字就按键名推；固定参数 SCENE 没有序号，落不进任何一组
    t.same(expandedSlots(args), [{KEY: '关卡', VALUE: '1'}, {KEY: '难度', VALUE: '3'}],
        '不传名字也能推出来');

    // SCENE10 按字典序会排到 SCENE2 前面 —— 必须按数字排
    t.same(expandedValues({SCENE1: 'a', SCENE10: 'j', SCENE2: 'b'}, 'SCENE'), ['a', 'b', 'j'],
        '按序号排，不是按字典序');
    t.same(expandedSlots({}), [], '没有槽时是空数组');
    t.same(expandedSlots(null), [], '没有 args 时也不抛');
    t.same(expandedValues({KEY1: '', KEY2: 0}, 'KEY'), ['', 0], '空串和 0 都是值，不能被当成没有');
    t.end();
});

test('Scratch 上挂着这个帮手：远程扩展不引任何东西就能用', t => {
    t.type(ScratchCommon.expandedSlots, 'function', 'Scratch.expandedSlots');
    t.type(ScratchCommon.expandedValues, 'function', 'Scratch.expandedValues');
    t.same(ScratchCommon.expandedSlots({A1: 'x'}), [{A: 'x'}]);
    t.end();
});

test('mutation 往返的 VM 那一头：isStaleInput 认得被 ➖ 收掉的那几格', t => {
    // 单名字：W4a 存下来的老 mutation
    const old = {opcode: 'demo_runScenes', mutation: {items: '2', prefix: 'SCENE'}};
    t.equal(isStaleInput(old, 'SCENE2'), false, '还在的槽不算过期');
    t.equal(isStaleInput(old, 'SCENE3'), true, '超出 items 的那一格是过期的');
    t.equal(isStaleInput(old, 'OTHER1'), false, '不按这个名字编号的输入不受影响');

    // 逗号隔开的多名字：一个单元由好几个输入组成
    const pair = {opcode: 'demo_switchToWithParams', mutation: {items: '2', prefix: 'KEY,VALUE'}};
    ['KEY1', 'KEY2', 'VALUE1', 'VALUE2'].forEach(name =>
        t.equal(isStaleInput(pair, name), false, `${name} 还在`));
    ['KEY3', 'VALUE3', 'KEY9'].forEach(name =>
        t.equal(isStaleInput(pair, name), true, `${name} 已经被收掉了`));
    t.equal(isStaleInput(pair, 'SCENE'), false, '固定参数没有序号，永远不过期');

    // 减到 0 个槽：每一格都是过期的
    const empty = {opcode: 'demo_hat', mutation: {items: '0', prefix: 'PARAM'}};
    t.equal(isStaleInput(empty, 'PARAM1'), true, 'items=0 时第 1 格也是过期的');

    // 两道护栏
    t.equal(isStaleInput({opcode: 'x', mutation: {prefix: 'A'}}, 'A1'), false,
        '只写了 prefix 没写 items：一律不算过期，否则整块积木的输入会被清空');
    t.equal(isStaleInput({opcode: 'x', mutation: {items: '1', prefix: '.*'}}, 'A2'), false,
        'prefix 不是标识符就不认（不然扩展写个 .* 能把别的输入全匹配掉）');
    t.equal(isStaleInput({opcode: 'x'}, 'A2'), false, '没有 mutation 的老积木不受影响');
    t.end();
});

/*
 * 多段可扩展参数：一块积木上好几对 ➕➖，各增各的。
 *
 * 声明写成数组，`text` 里写同样多个 `[EXPAND]`；记号可以起名字，按 `id` 认人 ——
 * 顺序对应在改文案时最容易悄悄错位，而错位的症状只是「加错了那一段」，不报错。
 */

const twoSegmentBlock = () => ({
    opcode: 'callWithParams',
    blockType: BlockType.COMMAND,
    text: '调用 [NAME]，参数 [EXPAND]，标签 [EXPAND]',
    arguments: {NAME: {type: ArgumentType.STRING, defaultValue: 'f'}},
    expandable: [
        {
            label: '参数',
            slot: [{name: 'ARG', type: ArgumentType.STRING, defaultValue: i => `a${i}`}],
            between: '，',
            min: 0,
            max: 8,
            start: 2
        },
        {
            label: '标签',
            slot: [{name: 'TAG', type: ArgumentType.NUMBER, defaultValue: 0}],
            between: '、',
            min: 1,
            max: 4,
            start: 1
        }
    ]
});

test('多段：一块积木上两段各自摊平，参数名不许撞', t => {
    const {blockInfo, specs} = prepare(twoSegmentBlock());

    t.equal(specs.length, 2, '两个 [EXPAND] 就是两段');
    t.same(specs[0].names, ['ARG']);
    t.same(specs[1].names, ['TAG']);
    t.equal(specs[0].start, 2);
    t.equal(specs[1].start, 1);
    t.equal(specs[0].label, '参数');
    t.equal(specs[1].label, '标签');

    t.notMatch(blockInfo.text, /\[EXPAND]/, '两个记号都被展开掉了');
    t.match(blockInfo.text, /\[NAME].*\[ARG1].*\[ARG2].*标签.*\[TAG1]/,
        '两段按声明的顺序长在各自那个记号的位置上');
    t.same(Object.keys(blockInfo.arguments).sort(),
        ['ARG1', 'ARG2', 'NAME', 'TAG1'], '固定参数和两段的参数都在');
    t.equal(blockInfo.arguments.ARG2.defaultValue, 'a2', '按下标取默认值是按**这一段**的槽号');
    t.equal(blockInfo.arguments.TAG1.type, ArgumentType.NUMBER);

    // 前一段后面那截（「，标签 」）归前一段管：它没有固定参数，所以整句留在 tailText
    t.equal(specs[0].after, null, '第一段后面直接跟着第二段，没有固定参数当锚点');
    t.equal(specs[0].tailText, '，标签 ', '两段之间那半句话记在前一段的 tailText 上');
    t.equal(specs[1].tailText, '', '最后一段后面没话了');
    t.end();
});

test('多段：[EXPAND:名字] 按 id 认人，声明的顺序可以和文案里的顺序不一样', t => {
    const {blockInfo, specs} = prepare({
        opcode: 'named',
        text: '先 [EXPAND:B] 后 [EXPAND:A]',
        expandable: [
            {id: 'A', slot: [{name: 'AA', type: ArgumentType.STRING}], start: 1},
            {id: 'B', slot: [{name: 'BB', type: ArgumentType.STRING}], start: 2}
        ]
    });
    t.same(specs.map(spec => spec.names[0]), ['BB', 'AA'], '按记号在 text 里的顺序排，不是按数组顺序');
    t.equal(specs[0].start, 2, '第一段是声明里的 B');
    t.match(blockInfo.text, /先.*\[BB1].*\[BB2].*后.*\[AA1]/);

    t.equal(normalizeExpandable(Object.assign({arguments: {}}, {
        opcode: 'badname',
        text: '[EXPAND:X]',
        expandable: [{id: 'Y', slot: [{name: 'A'}]}]
    }), {id: 'demo', menus: {}}), null, 'id 对不上就整块拒绝，不猜');
    t.end();
});

test('多段：段之间可以夹固定参数，只有最后一段能起始 0 个槽', t => {
    const {specs} = prepare({
        opcode: 'mixed',
        text: '[EXPAND] 然后 [MID] 再 [EXPAND]',
        arguments: {MID: {type: ArgumentType.STRING}},
        expandable: [
            {slot: [{name: 'P', type: ArgumentType.STRING}], start: 1},
            {slot: [{name: 'Q', type: ArgumentType.STRING}], min: 0, start: 0}
        ]
    });
    t.equal(specs[0].after, 'MID', '第一段的锚点是夹在中间那个固定参数');
    t.equal(specs[1].start, 0, '最后一段可以一个槽都不起');

    const forced = prepare({
        opcode: 'forced',
        text: '[EXPAND] 再 [EXPAND]',
        expandable: [
            {slot: [{name: 'P', type: ArgumentType.STRING}], min: 0, start: 0},
            {slot: [{name: 'Q', type: ArgumentType.STRING}], start: 1}
        ]
    });
    t.equal(forced.specs[0].start, 1,
        '不是最后一段的起始槽数被抬到 1 —— 0 个槽在积木 JSON 里没有任何标记，编辑器量不出位置');
    t.end();
});

test('多段：运行时靠名字分段，expandedSlots 传名字就只拿那一段', t => {
    const args = {NAME: 'f', ARG1: 'x', ARG2: 'y', TAG1: 7};
    t.same(expandedValues(args, 'ARG'), ['x', 'y'], '第一段');
    t.same(expandedValues(args, 'TAG'), [7], '第二段');
    t.same(expandedSlots(args, ['ARG']), [{ARG: 'x'}, {ARG: 'y'}]);
    t.end();
});

test('多段的 mutation：items / prefix 按段用分号再分一层，一段时和从前逐字一致', t => {
    // 编辑器写出来的就是这个形状，见 gandi-gui-3.0 的 expandableBlocks.ts
    const two = {opcode: 'demo_callWithParams', mutation: {items: '2;1', prefix: 'ARG;TAG'}};
    ['ARG1', 'ARG2', 'TAG1'].forEach(name =>
        t.equal(isStaleInput(two, name), false, `${name} 还在`));
    t.equal(isStaleInput(two, 'ARG3'), true, '第一段超出 2 的那一格是过期的');
    t.equal(isStaleInput(two, 'TAG2'), true, '第二段超出 1 的那一格是过期的');
    t.equal(isStaleInput(two, 'NAME'), false, '固定参数没有序号，永远不过期');

    const pairs = {opcode: 'demo_x', mutation: {items: '1;2', prefix: 'KEY,VALUE;TAG'}};
    t.equal(isStaleInput(pairs, 'VALUE2'), true, '一个单元里好几个输入时，逗号与分号两层都要认');
    t.equal(isStaleInput(pairs, 'TAG2'), false);

    // 只有一段时写出来一个分号都没有 —— 老作品读回来走的是同一条路
    const one = {opcode: 'demo_y', mutation: {items: '2', prefix: 'SCENE'}};
    t.equal(isStaleInput(one, 'SCENE2'), false);
    t.equal(isStaleInput(one, 'SCENE3'), true);

    // 段数对不上时宁可留下孤儿，也不能把还在的判成过期的
    t.equal(isStaleInput({opcode: 'z', mutation: {items: '2', prefix: 'A;B'}}, 'B9'), false,
        '分号个数对不上就一律不认');
    t.end();
});

test('C 口：text 写成数组时段落在它那一行，槽里的口接在固定的口后面编号', t => {
    const blockInfo = {
        opcode: 'ifChain',
        blockType: BlockType.CONDITIONAL,
        branchCount: 2,
        text: ['如果 [COND] 那么', '[EXPAND] 否则'],
        arguments: {COND: {type: ArgumentType.BOOLEAN}},
        expandable: {
            slot: [{text: '否则如果'}, {name: 'C', type: ArgumentType.BOOLEAN}, {text: '那么'}, {branch: true}],
            min: 0,
            start: 2
        }
    };
    const specs = applyExpandable(blockInfo, {id: 'demo', menus: {}});
    t.ok(specs, '收下');
    t.equal(specs[0].branchBase, 2, '口从 branchCount 后面接着编号');
    t.equal(specs[0].jsonLine, 2, '第二行文字是积木 JSON 的第 2 行（中间隔着一张口）');
    t.same(specs[0].members.map(m => m.kind), ['text', 'input', 'text', 'branch']);
    t.equal(blockInfo.text[0], '如果 [COND] 那么', '别的行原样');
    t.notOk(/否则如果/.test(blockInfo.text[1]), '带口的段只摆插槽，字由编辑器长');
    t.ok(/[C1].*[C2]/.test(blockInfo.text[1]), '两个槽的插槽都在');
    t.ok(blockInfo.text[1].endsWith(' 否则'), '后半句话还在');
    t.end();
});

test('C 口：mutation 里的 SUBSTACK+N 让 ➖ 收掉的口过期，固定的口永远不过期', t => {
    const block = {opcode: 'demo_ifChain', mutation: {items: '2', prefix: 'C,SUBSTACK+2'}};
    t.equal(isStaleInput(block, 'SUBSTACK'), false);
    t.equal(isStaleInput(block, 'SUBSTACK2'), false);
    t.equal(isStaleInput(block, 'SUBSTACK3'), false);
    t.equal(isStaleInput(block, 'SUBSTACK4'), false);
    t.equal(isStaleInput(block, 'SUBSTACK5'), true, '第 3 张口已经收掉了');
    t.equal(isStaleInput(block, 'C3'), true);
    t.equal(isStaleInput({opcode: 'demo_ifChain', mutation: {items: '0', prefix: 'C,SUBSTACK+2'}}, 'SUBSTACK2'), false,
        '减到 0 条也不动固定的口');
    t.end();
});

test('expandedSlots：每个槽带一个不可枚举的 index，空着的布尔槽不会让位置错开', t => {
    const slots = expandedSlots({C3: true, C1: false, COND: true}, ['C']);
    t.same(slots.map(s => s.index), [1, 3]);
    t.same(Object.keys(slots[1]), ['C'], 'index 不可枚举');
    t.equal(JSON.stringify(slots), '[{"C":false},{"C":true}]');
    t.end();
});
