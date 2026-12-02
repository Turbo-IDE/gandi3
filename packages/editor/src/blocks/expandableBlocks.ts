import {t as i18nT, tm} from '@/i18n';
/**
 * 扩展积木的**可扩展参数段**：积木上那一段可以增删的参数，末尾一对 ➕➖。
 *
 * 原版只有 `operator_join`、`operator_arithmetic`、`control_if` 那几块**核心**积
 * 木能长格子（实现在 gandi-blocks 的 `blocks_vertical/operators.js`，配套的 VM 词
 * 汇表在 scratch-vm 的 `src/util/extensible-blocks.js`）。扩展积木一直没有这个能
 * 力：`getInfo()` 声明几个参数就是几个。
 *
 * 这里把它做成**平台能力**：扩展作者只在 `getInfo()` 里写一段 `expandable`，
 * 不碰 Blockly、不引任何工具、不代理 `Blockly.Blocks`：
 *
 *     {
 *         opcode: 'switchToWithParams',
 *         text: '切换到场景 [SCENE]，参数 [EXPAND]',
 *         arguments: {SCENE: {type: ArgumentType.STRING, menu: 'scenes'}},
 *         expandable: {
 *             slot: [
 *                 {name: 'KEY', type: ArgumentType.STRING, defaultValue: '关卡'},
 *                 {text: '='},
 *                 {name: 'VALUE', type: ArgumentType.STRING, defaultValue: '1'}
 *             ],
 *             between: '，', min: 1, max: 12, start: 1
 *         }
 *     }
 *
 * **一块积木可以有好几段**，每段自己一对 ➕➖、自己增删、自己一套右键菜单：
 * `[EXPAND]` 在 text 里写几次，`expandable` 就写成几段的数组。记号可以起名字
 * （`[EXPAND:ARGS]` 对 `{id: 'ARGS', …}`），这样改文案不会让段错位；`label` 是
 * 右键菜单上这一段的叫法，几段并存时用得上。
 *
 *     text: '调用 [NAME]，参数 [EXPAND:ARGS]，标签 [EXPAND:TAGS]',
 *     expandable: [
 *         {id: 'ARGS', label: '参数', slot: [{name: 'ARG'}], between: '，'},
 *         {id: 'TAGS', label: '标签', slot: [{name: 'TAG'}], between: '、'}
 *     ]
 *
 * 声明的**解析与摊平在 VM 侧**（`scratch-vm/src/extension-support/expandable-blocks.js`），
 * 到这里拿到的已经是一份纯数据的规格：函数求值成了数组、shadow 类型算好了、
 * 每个 `[EXPAND]` 已经就地展开成那一段起始槽数那么多个具体参数。这样远程扩展、
 * 沙箱扩展都能用同一套 —— 编辑器不认识任何 ArgumentType，只照着规格摆。
 *
 * 这个文件负责的是**形状**：
 *
 *   - 把 VM 生成的积木 JSON 按名字拆成「头 +（段 + 段间那截）×N + 尾」，头尾照常
 *     jsonInit，中间那些段自己长（所以段**可以夹在积木中间**，前后都能有固定文字
 *     和固定参数，段与段之间也可以）；
 *   - 每段自己的 ➕➖、右键菜单、逐槽选类型、逐槽改名；
 *   - 槽数与逐槽类型记在 mutation 上（`items` / `prefix` / `argtypes`），存盘往返。
 *
 * **mutation 怎么写**：一直以来是 `items="3" prefix="KEY,VALUE" argtypes="ss"`。
 * 多段之后每个属性再按段用**分号**分一层：`items="3;2"`、
 * `prefix="KEY,VALUE;TAG"`、`argtypes="ss;n"`。只有一段时写出来一个分号都没有，
 * 和从前逐字一致 —— 老作品照旧打开，不需要迁移；VM 侧读它的
 * `isStaleVariadicExtensionInput` 也按同一条规则分层。
 *
 * **为什么不走 `isDynamic`**：那条路会把整份 blockInfo JSON 复制进每一个积木实例
 * 的 mutation 并跟着存进作品；而且 gandi-blocks 里根本没有实现对应的
 * `domToMutation`，`core/xml.js` 会把 `<mutation>` 静默丢掉。详见
 * `pmap-3-extension.md` §1.3–1.5 与 `SCENES-V2-DESIGN.md` 第九节。
 *
 * **四条必须原样保留的事件顺序**（逐条抄自 `VARIADIC_OPERATOR_MIXIN`，每条的原因
 * 写在用到它的那个函数上）：
 *
 *   1. 删槽先 `setShadowDom(null)` 再 `disconnect`；
 *   2. 先发 mutation 事件，再垫 shadow，再补发 field 事件；
 *   3. 字段的「新增」在 Blockly 里没有事件，要手工补一条 `oldValue` 为 `null` 的
 *      `BlockChange`；
 *   4. 整组操作包在一个 `Blockly.Events.setGroup(true)` 里。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 一个可重复单元里的一项：一个输入，或者一段字面文字。 */
export interface ExpandableMember {
    /** `branch` 是一张 C 口：第 i 个槽的口是 `SUBSTACK<branchBase + i>`。 */
    kind: 'input' | 'text' | 'branch';
    /** kind === 'text' 时的文字。 */
    text?: string;
    /** kind === 'input' 时的名字。第 i 个槽的 input 名是 `name + i`，**从 1 起**。 */
    name?: string;
    /** 这个槽是不是跟着用户逐槽选的类型走。 */
    typed?: boolean;
    /** Blockly 的 `check`；布尔槽是 `'Boolean'`。 */
    check?: string | null;
    /** 槽里垫哪块 shadow、值写在它哪个字段上。null 表示不垫（布尔槽是空六边形）。 */
    shadow?: {type: string; field: string} | null;
    /** 逐槽可选类型时，每个类型字母对应的形状。VM 先算好，这里照抄。 */
    byType?: Record<string, {check: string | null; shadow: {type: string; field: string} | null}> | null;
}

/** VM 摊平之后的规格，一段一份，原样出现在 `blockInfo.info.expandable`。 */
export interface ExpandableSpec {
    /** `[EXPAND:id]` 里那个 id，只在 VM 侧配对时用得上。 */
    id?: string | null;
    /** 这一段在右键菜单上的叫法；没写就是「第 N 段」。 */
    label?: string | null;
    members: ExpandableMember[];
    /** 单元里所有输入项的名字，按顺序。写进 mutation 的 `prefix`。 */
    names: string[];
    min: number;
    max: number;
    start: number;
    /** 段后面第一个参数叫什么；段后面没有固定参数时 null。 */
    after: string | null;
    /** 段后面没有固定参数时，后半句话。它跟这一段的 ➕➖ 挂在同一格上。 */
    tailText: string;
    /** `between[i]`：第 i 个槽**前面**那个词（i 从 2 起）。 */
    between: string[];
    /** `prefixText[n]`：有 n 个槽时段首那句话（n 从 0 起）。没声明时 null。 */
    prefixText: string[] | null;
    /** 逐槽可选的类型字母（`s` / `n` / `b`）。没声明或只有一种时 null。 */
    types: string[] | null;
    defaultType: string | null;
    /** 允许右键改槽里那颗椭圆／占位积木上的名字。 */
    rename: boolean;
    addTooltip: string | null;
    removeTooltip: string | null;
    /** `defaults[name][i - 1]`：第 i 个槽里这一项的默认值。 */
    defaults: Record<string, unknown[]>;
    /**
     * 带 C 口的段：第 i 个槽的口是第 `branchBase + i` 号分支（input 名 `SUBSTACK<branchBase + i>`）。
     * 不带口的段是 null；老一版 VM 没有这个字段。
     */
    branchBase?: number | null;
    /** 段所在那一行在积木 JSON 里的行号（messageN 的 N）。老一版 VM 没有，按 0 算。 */
    jsonLine?: number;
}

/**
 * 第一段的 ➕➖ 那一格的名字。
 *
 * 叫 `VARIADIC_TAIL` 是 W4a 留下的名字，**故意不改**：它已经出现在探针、在别人
 * 的调试笔记里，而且 dummy input 的名字不进序列化，改了只有坏处。往后的段依次是
 * `VARIADIC_TAIL_1`、`VARIADIC_TAIL_2`……
 */
const TAIL = 'VARIADIC_TAIL';

/** 随槽数变的那句前缀话单独占一格，这样减到 0 个槽它也还在。 */
const PREFIX_INPUT = 'EXPAND_PREFIX';

/** 第 k 段那一格叫什么。第一段保持老名字，后面的加后缀。 */
const segInputName = (base: string, k: number): string => (k === 0 ? base : `${base}_${k}`);

/** mutation 里分隔各段的符号。标识符和逗号里都不会出现它。 */
const SEGMENT_SEP = ';';

/** 类型字母 → 菜单上怎么说。 */
const TYPE_LABEL: Record<string, string> = {s: tm('文本'), n: tm('数字'), b: tm('布尔')};

/** 只警告一次的那些告警，按内容去重。 */
const warned = new Set<string>();

const warnOnce = (message: string): void => {
    if (warned.has(message)) {
        return;
    }
    warned.add(message);
    // eslint-disable-next-line no-console
    console.warn(`[expandable] ${message}`);
};

/**
 * 最后一次鼠标落点。
 *
 * `Blockly.ContextMenu.show` 要一个带 clientX/clientY 的事件，而
 * `Blockly.FieldPlus` 的 `showEditor_` 调回调时不带事件（它只是「这个字段被点
 * 了」）。与其改 gandi-blocks，不如自己记一下指针在哪 —— 捕获阶段监听，任何人
 * 都拦不掉。
 */
const pointer = {x: 0, y: 0};
let pointerBound = false;

const bindPointer = (): void => {
    if (pointerBound || typeof document === 'undefined') {
        return;
    }
    pointerBound = true;
    document.addEventListener('mousedown', (e: MouseEvent) => {
        pointer.x = e.clientX;
        pointer.y = e.clientY;
    }, true);
};

/**
 * 在页面里问一个短文本问题，而不是把编辑器交给浏览器的原生 prompt。
 *
 * 右键菜单的回调本身可以很快返回，但改名动作必须等用户明确提交之后才发生；
 * Promise 让这两个时序保持分开，也让 Escape、取消按钮和点遮罩都走同一条取消路径。
 */
const requestTextInPage = (title: string, initial: string): Promise<string | null> => {
    if (typeof document === 'undefined' || !document.body) {
        return Promise.resolve(null);
    }
    return new Promise(resolve => {
        const backdrop = document.createElement('div');
        const dialog = document.createElement('div');
        const heading = document.createElement('div');
        const input = document.createElement('input');
        const buttons = document.createElement('div');
        const cancel = document.createElement('button');
        const confirm = document.createElement('button');
        let settled = false;

        const finish = (value: string | null): void => {
            if (settled) {
                return;
            }
            settled = true;
            document.removeEventListener('keydown', onKeyDown, true);
            backdrop.remove();
            resolve(value);
        };
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') {
                event.preventDefault();
                finish(null);
            } else if (event.key === 'Enter' && document.activeElement === input) {
                event.preventDefault();
                finish(input.value);
            }
        };

        backdrop.setAttribute('role', 'presentation');
        backdrop.style.cssText = [
            'position:fixed', 'inset:0', 'z-index:320', 'display:flex',
            'align-items:flex-start', 'justify-content:center', 'padding-top:18vh',
            'background:rgb(0 0 0 / 28%)'
        ].join(';');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', 'gandi-expandable-input-title');
        dialog.style.cssText = [
            'box-sizing:border-box', 'width:min(360px, calc(100vw - 32px))',
            'padding:16px', 'border:1px solid var(--g-border, #555)',
            'border-radius:calc(8px * var(--g-radius, 1))',
            'background:var(--g-panel, #2b2b2b)', 'color:var(--g-text, #fff)',
            'box-shadow:0 12px 32px rgb(0 0 0 / 35%)', 'font:14px system-ui, sans-serif'
        ].join(';');
        heading.id = 'gandi-expandable-input-title';
        heading.textContent = title;
        heading.style.cssText = 'margin-bottom:10px;font-weight:600;';
        input.type = 'text';
        input.value = initial;
        input.setAttribute('aria-label', title);
        input.style.cssText = [
            'box-sizing:border-box', 'width:100%', 'height:34px', 'padding:6px 9px',
            'border:1px solid var(--g-border, #777)', 'border-radius:5px',
            'background:var(--g-input, #1f1f1f)', 'color:inherit', 'font:inherit'
        ].join(';');
        buttons.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:14px;';
        for (const button of [cancel, confirm]) {
            button.type = 'button';
            button.style.cssText = [
                'min-width:72px', 'padding:6px 12px', 'border:1px solid var(--g-border, #777)',
                'border-radius:5px', 'background:var(--g-button, #444)', 'color:inherit',
                'font:inherit', 'cursor:pointer'
            ].join(';');
        }
        cancel.textContent = i18nT('取消');
        confirm.textContent = i18nT('确定');
        cancel.addEventListener('click', () => finish(null));
        confirm.addEventListener('click', () => finish(input.value));
        backdrop.addEventListener('mousedown', event => {
            if (event.target === backdrop) {
                finish(null);
            }
        });
        document.addEventListener('keydown', onKeyDown, true);
        buttons.append(cancel, confirm);
        dialog.append(heading, input, buttons);
        backdrop.append(dialog);
        document.body.append(backdrop);
        input.focus();
        input.select();
    });
};

/** 一份规格看上去是不是 VM 摊平过的。 */
const isFlatSpec = (spec: Any): boolean =>
    !!spec && typeof spec === 'object' && Array.isArray(spec.members) &&
        Array.isArray(spec.names) && spec.names.length > 0;

/**
 * 从 VM 给的 `blockInfo.info` 上读各段可扩展参数的规格。
 *
 * VM 那边解析失败时会把原样的声明留在 `expandable` 上（没有 `members`），这里当
 * 成「没有」处理：积木照常按 VM 那份定死形状的 JSON 注册，只是没有 ➕➖。
 *
 * 单段的积木在 VM 那边也是一个长度 1 的数组；一个**对象**也认，那是老一版 VM 的
 * 写法 —— 两个仓库各自更新，中间总有一段时间是错开的。
 *
 * @param info VM 的 blockInfo（`convertedBlock.info`）。
 * @returns 一段一份的规格，按段在积木上的顺序；没有或不是摊平过的规格时 null。
 */
export const readExpandableSpecs = (info: Any): ExpandableSpec[] | null => {
    const raw = info && info.expandable;
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const list: Any[] = Array.isArray(raw) ? raw : [raw];
    if (list.length === 0 || !list.every(isFlatSpec)) {
        return null;
    }
    return list as ExpandableSpec[];
};

/** 把 `%1`、`%12` 这些占位符连同它们在字符串里的位置找出来。 */
const placeholders = (message: string): {num: number; start: number; end: number}[] => {
    const out: {num: number; start: number; end: number}[] = [];
    const re = /%(\d+)/g;
    let m = re.exec(message);
    while (m) {
        out.push({num: Number(m[1]), start: m.index, end: re.lastIndex});
        m = re.exec(message);
    }
    return out;
};

/** 把一段 message 里的 `%n` 整体减掉 offset —— 摘掉前面几个参数之后要重排号。 */
const renumber = (message: string, offset: number): string =>
    message.replace(/%(\d+)/g, (_all, n) => `%${Number(n) - offset}`);

/** 积木 JSON 里的一行：`messageN` / `argsN` / `lastDummyAlignN`。 */
interface Line {
    message: string;
    args: Any[];
    align?: string;
}

/** 一段可扩展参数在这块积木上长什么样、摆在哪。 */
interface SegmentPlan {
    /** 第几段，0 起。 */
    index: number;
    spec: ExpandableSpec;
    /** 单元里那些真会长成插槽的项。 */
    inputMembers: ExpandableMember[];
    /**
     * 一个单元最后一个插槽**后面**还挂着的字面文字（`[键] = [值] ；` 里那个 `；`）。
     * Blockly 的字段永远画在自己那个插槽前面，所以它只能挂到下一个槽的头上；最后
     * 一个槽的那一份挂在这一段的 ➕➖ 那一格上。
     */
    trailing: string[];
    /** 段后面那半句话（后面没有固定参数时），挂在 ➕➖ 那一格上。 */
    tailText: string;
    /** 这一段 ➕➖ 那一格的 input 名。 */
    tailInput: string;
    /** 这一段随槽数变的前缀那一格的 input 名。 */
    prefixInput: string;
    /**
     * 段后面那一截**固定**参数，`init` 里这一段长完立刻用 `interpolate_` 接上去。
     * 段与段之间的固定参数也走这里。
     */
    afterMessage: string;
    afterArgs: Any[];
    /**
     * 段后面第一个有名字的静态插槽 —— 增删槽之后 `moveInputBefore` 的锚点。
     * 段后面直接跟着下一段时是 null，那时锚点取下一段的头一格。
     */
    staticAnchor: string | null;
    /** 声明了不止一种逐槽类型。 */
    canType: boolean;
    defaultType: string;
    addTooltip: string;
    removeTooltip: string;
    /** 右键菜单上这一段的叫法，只有几段并存时才写出来。 */
    label: string;
}

/** 拆开之后的结果。 */
interface Split {
    /** 头：jsonInit 用它，颜色、图标、输出形状、tooltip 全在里面。 */
    baseJson: Any;
    /** 各段，按它们在积木上的顺序。 */
    segments: SegmentPlan[];
    /**
     * 最后一段所在那一行**之后**的整行，原样收着，`init` 里照原序补回去。
     *
     * C 形积木的分支（`input_statement`）和 LOOP 底部那个循环箭头就在这里。它们
     * 必须**晚于**段接上去：`jsonInit` 是按行号顺序铺的，留在 baseJson 里的话
     * SUBSTACK 会排在可扩展段前面，积木就成了「重复 { } 3 次」。
     */
    extraLines: Line[];
    /** extraLines 里第一个有名字的插槽（`SUBSTACK`），最后一段的兜底锚点。 */
    branchAnchor: string | null;
}

/**
 * 段所在那行之后的行收起来，并从 baseJson 里删掉。
 *
 * @param json VM 那份 JSON（只读）。
 * @param baseJson 要交给 jsonInit 的那份浅拷贝，会就地删键。
 * @param from 从第几行开始收（段所在行的下一行）。
 * @returns 收起来的行，按原序。
 */
const takeLinesAfter = (json: Any, baseJson: Any, from: number): Line[] => {
    const lines: Line[] = [];
    for (let i = from; json[`message${i}`] !== undefined; i++) {
        lines.push({
            message: String(json[`message${i}`]),
            args: Array.isArray(json[`args${i}`]) ? json[`args${i}`] : [],
            align: json[`lastDummyAlign${i}`]
        });
        delete baseJson[`message${i}`];
        delete baseJson[`args${i}`];
        delete baseJson[`lastDummyAlign${i}`];
    }
    return lines;
};

/** 一行里第一个有名字的插槽（分支或参数）。 */
const firstSlotName = (lines: Line[]): string | null => {
    for (const line of lines) {
        for (const arg of line.args) {
            if (arg && (arg.type === 'input_value' || arg.type === 'input_statement') && arg.name) {
                return String(arg.name);
            }
        }
    }
    return null;
};

/** 一段起始那几个槽的 input 名，按它们在 args 里该有的顺序。 */
const startSlotNames = (spec: ExpandableSpec): string[] => {
    const out: string[] = [];
    for (let i = 1; i <= spec.start; i++) {
        for (const member of spec.members) {
            if (member.kind === 'input') {
                out.push(`${member.name}${i}`);
            }
        }
    }
    return out;
};

/**
 * 把 VM 生成的积木 JSON 拆成「头 +（段 + 段间那截）×N + 尾」。
 *
 * 拆的是 `message0`/`args0` 这一对：`_convertPlaceholders` 是按占位符在文本里出现
 * 的顺序往 `args0` 里推的，所以 `args0` 的下标就是 `%n` 的 n 减一。每一段的位置按
 * **名字**认（`KEY1`…`VALUE<start>`），不靠数数；几段之间名字不会撞（VM 那边用同
 * 一份查重表），所以从上一段结束的地方接着往后找就是对的。
 *
 * 起始槽数是 0 的那种（可以减到一个槽都不剩的段）JSON 里没有任何标记，只能靠 VM
 * 记下来的 `tailText` 从尾巴往回量 —— VM 那边保证这时它是**最后一段**、而且后面
 * 没有固定参数。
 *
 * @param json VM 生成的 scratch-blocks JSON。
 * @param specs 摊平后的各段规格。
 * @returns 拆出来的几段；拆不动时 null（调用方保留 VM 那份定死形状的定义）。
 */
const splitJson = (json: Any, specs: ExpandableSpec[]): Split | null => {
    if (!json || typeof json.message0 !== 'string') {
        warnOnce(i18nT('{p} 没有 message0，按普通积木注册', {p: json && json.type}));
        return null;
    }
    /*
     * 段在**哪一行**。
     *
     * 一块积木不止一行：C 形积木的每个分支占一行（`messageN = '%1'`，
     * `argsN = [{input_statement, SUBSTACK…}]`），LOOP 底部那个循环箭头还要再占
     * 一行。`text` 写成数组时文字行和分支行是交替的，所以可扩展段不一定在第 0 行。
     *
     * 按**名字**找：哪一行的 args 里有第一段的 `KEY1`，段就在那一行。几段一定在
     * 同一行 —— 它们来自同一个 `text` 字符串。第一段起始 0 个槽的那种 JSON 里一点
     * 痕迹都没有（而且那时只可能有这一段），只能落在第 0 行 —— 这也是它一直以来
     * 的行为，不改。
     */
    const firstWanted = startSlotNames(specs[0]);
    let lineNum = Number(specs[0].jsonLine) || 0;
    if (firstWanted.length) {
        for (let i = 0; json[`message${i}`] !== undefined; i++) {
            const args: Any[] = Array.isArray(json[`args${i}`]) ? json[`args${i}`] : [];
            if (args.some(arg => arg && arg.name === firstWanted[0])) {
                lineNum = i;
                break;
            }
        }
    }
    const args0: Any[] = Array.isArray(json[`args${lineNum}`]) ? json[`args${lineNum}`] : [];
    const message: string = String(json[`message${lineNum}`]);
    const tokens = placeholders(message);
    if (tokens.length !== args0.length || tokens.some((t, i) => t.num !== i + 1)) {
        warnOnce(i18nT('{type} 的 message{lineNum} 与 args{lineNum2} 对不上，按普通积木注册', {type: json.type, lineNum, lineNum2: lineNum}));
        return null;
    }

    /** 每一段在 args0 / message 里占的那一截。 */
    const found: {first: number; last: number; segStart: number; segEnd: number}[] = [];
    let searchFrom = 0;
    for (let k = 0; k < specs.length; k++) {
        const wanted = startSlotNames(specs[k]);
        if (wanted.length) {
            let first = -1;
            for (let i = searchFrom; i < args0.length; i++) {
                if (args0[i] && args0[i].name === wanted[0]) {
                    first = i;
                    break;
                }
            }
            const last = first + wanted.length - 1;
            const fits = first >= 0 && last < args0.length &&
                wanted.every((name, j) => args0[first + j] &&
                    args0[first + j].type === 'input_value' && args0[first + j].name === name);
            if (!fits) {
                warnOnce(i18nT('{type} 的 args{lineNum} 里找不到连成一段的 ', {type: json.type, lineNum}) +
                    i18nT('{p}，按普通积木注册', {p: wanted.join(' / ')}));
                return null;
            }
            found.push({first, last, segStart: tokens[first].start, segEnd: tokens[last].end});
            searchFrom = last + 1;
        } else {
            /*
             * 起始 0 个槽：JSON 里什么都没有，从尾巴上那句话往回量。VM 只在这一段
             * 是**最后一段**、后面又没有固定参数时才允许 0，所以这里也只认这一种。
             */
            if (k !== specs.length - 1) {
                warnOnce(i18nT('{type} 的第 {p} 段起始 0 个槽却不是最后一段，按普通积木注册', {type: json.type, p: k + 1}));
                return null;
            }
            if (!message.endsWith(specs[k].tailText)) {
                warnOnce(i18nT('{type} 的 message{lineNum} 结尾对不上 tailText，按普通积木注册', {type: json.type, lineNum}));
                return null;
            }
            const at = message.length - specs[k].tailText.length;
            found.push({first: args0.length, last: args0.length - 1, segStart: at, segEnd: at});
        }
    }

    const baseJson = Object.assign({}, json);
    baseJson[`message${lineNum}`] = message.slice(0, found[0].segStart);
    baseJson[`args${lineNum}`] = args0.slice(0, found[0].first);
    // 段所在这一行之后的整行收起来，`init` 里补回去 —— 留在 baseJson 里的话
    // jsonInit 会把 SUBSTACK 铺在段前面。
    const extraLines = takeLinesAfter(json, baseJson, lineNum + 1);
    // 段在第 0 行以外、而且那一行摘完什么都不剩（「[EXPAND] 否则」这种）：整行拿掉，
    // 不然 jsonInit 会留一个空的 dummy input。
    if (lineNum > 0 && !String(baseJson[`message${lineNum}`]).trim() && !baseJson[`args${lineNum}`].length) {
        delete baseJson[`message${lineNum}`];
        delete baseJson[`args${lineNum}`];
        delete baseJson[`lastDummyAlign${lineNum}`];
    }
    const branchAnchor = firstSlotName(extraLines);

    const segments: SegmentPlan[] = [];
    for (let k = 0; k < specs.length; k++) {
        const spec = specs[k];
        const nextStart = k + 1 < found.length ? found[k + 1].segStart : message.length;
        const nextFirst = k + 1 < found.length ? found[k + 1].first : args0.length;
        const chunkArgs = args0.slice(found[k].last + 1, nextFirst);
        const chunkText = message.slice(found[k].segEnd, nextStart);

        let tailText = '';
        let afterMessage = '';
        let afterArgs: Any[] = [];
        let staticAnchor: string | null = null;
        if (chunkArgs.length === 0) {
            // 这一段后面（到下一段／到句末为止）没有参数了：那半句话由我们自己挂
            // 在这一段的 ➕➖ 那一格上。
            tailText = chunkText;
        } else {
            const anchor = chunkArgs.find(arg => arg &&
                (arg.type === 'input_value' || arg.type === 'input_statement'));
            if (!anchor) {
                // 段后面只剩下拉、图标这类**字段**：它们会被 Blockly 收进一个匿名的
                // dummy input，我们没有名字可以 moveInputBefore，段就挪不回原位。
                warnOnce(i18nT('{type} 的可扩展段后面只有字段没有插槽，按普通积木注册', {type: json.type}));
                return null;
            }
            afterMessage = renumber(chunkText, found[k].last + 1);
            afterArgs = chunkArgs;
            staticAnchor = String(anchor.name);
        }

        /*
         * 一个单元最后一个插槽后面还挂着的字面文字。它属于**下一个**槽或者 ➕➖
         * 那一格，所以单独收着。
         */
        const trailing: string[] = [];
        for (let j = spec.members.length - 1; j >= 0; j--) {
            if (spec.members[j].kind !== 'text') {
                break;
            }
            if ((spec.members[j].text ?? '').trim()) {
                trailing.unshift(spec.members[j].text as string);
            }
        }

        segments.push({
            index: k,
            spec,
            inputMembers: spec.members.filter(m => m.kind === 'input'),
            trailing,
            tailText,
            tailInput: segInputName(TAIL, k),
            prefixInput: segInputName(PREFIX_INPUT, k),
            afterMessage,
            afterArgs,
            staticAnchor,
            canType: !!(spec.types && spec.types.length > 1),
            defaultType: spec.defaultType ?? 's',
            addTooltip: spec.addTooltip ?? i18nT('再添加一个'),
            removeTooltip: spec.removeTooltip ?? i18nT('减少一个'),
            label: spec.label ?? i18nT('第 {p} 段', {p: k + 1})
        });
    }

    return {baseJson, segments, extraLines, branchAnchor};
};

/**
 * 给一个扩展 opcode 造一份带可扩展参数段的 Blockly 定义。
 *
 * 返回的对象直接赋给 `Blockly.Blocks[opcode]`，**必须排在
 * `defineBlocksWithJsonArray` 之后**，否则会被那一份定死形状的定义盖掉。
 *
 * @param blockly 全局 Blockly。
 * @param json VM 生成的 scratch-blocks JSON。
 * @param specs VM 摊平后的各段规格。
 * @param options.canGrow 现在能不能加槽；不给就是一直能。不能时 ➕ 不出现，已有的槽照常能减。
 * @returns Blockly 积木定义；这块积木撑不起可扩展段时 null（调用方保留原定义）。
 */
export const makeExpandableExtensionBlock = (
    blockly: Any,
    json: Any,
    specs: ExpandableSpec[],
    options: {canGrow?: () => boolean} = {}
): Any | null => {
    const canGrow = (): boolean => !options.canGrow || options.canGrow();
    const split = splitJson(json, specs);
    if (!split) {
        return null;
    }
    const segments = split.segments;
    /*
     * 段后面还有固定参数时，那一截是在 init 里用 `interpolate_` 单独接上去的
     * （`jsonInit` 自己用的就是它）。它带下划线，万一哪天的积木产物压掉了这个名字，
     * 就退成没有 ➕➖ 的普通积木，而不是让整块积木建不出来。
     */
    const needsInterpolate = segments.some(seg => seg.afterArgs.length > 0) || split.extraLines.length > 0;
    if (needsInterpolate && typeof blockly.Block.prototype.interpolate_ !== 'function') {
        warnOnce(i18nT('{type} 的段后面还有东西，但这份积木产物里没有 Block.prototype.interpolate_，按普通积木注册', {type: json.type}));
        return null;
    }
    bindPointer();
    /*
     * ➕➖ 那个字段来自 gandi-blocks 的 `core/field_image.js`，已经编进了
     * `blockly_compressed_vertical.js`。万一加载的是没有它的旧产物，退成「槽数不能
     * 改」而不是让整个工作区加载失败 —— mutation 的读写照留，所以存过 5 个槽的老作
     * 品打开还是 5 个槽，只是用户点不了加减号。
     */
    const FieldPlus = blockly.FieldPlus;
    if (!FieldPlus) {
        warnOnce(i18nT('积木产物中缺少 Blockly.FieldPlus，可扩展积木将退化为固定槽数（重新编译 gandi-blocks 的 core 即可）'));
    }
    /** 几段并存时，菜单项要说清楚点的是哪一段。 */
    const multi = segments.length > 1;
    const menuHead = (k: number): string => (multi ? `${segments[k].label}：` : '');

    /** 第 k 段第 i 个槽里 member 那一项的 input 名。 */
    const slotName = (member: ExpandableMember, i: number): string => `${member.name}${i}`;

    /** 第 k 段第 i 个槽的那张 C 口：接在积木固定的几张口后面编号，和 VM、编译器认的是同一个名字。 */
    const branchName = (k: number, i: number): string => `SUBSTACK${(segments[k].spec.branchBase ?? 1) + i}`;

    /** C 口上面那行的尾巴字（「否则如果 ⟨ ⟩ **那么**」）挂在一格 dummy 上，这是它的名字。 */
    const branchLabelName = (k: number, i: number): string => `EXPAND_BRANCH_LABEL_${k}_${i}`;

    /**
     * 第 k 段第 i 个槽**可能**占的那几格，按积木上的顺序：输入、C 口上面那行的尾巴字、C 口。
     * 尾巴字那一格只在真有字时才建，用的地方要先 getInput 看在不在。
     */
    const unitInputNames = (k: number, i: number): string[] => {
        const out: string[] = [];
        for (const member of segments[k].spec.members) {
            if (member.kind === 'input') {
                out.push(slotName(member, i));
            } else if (member.kind === 'branch') {
                out.push(branchLabelName(k, i), branchName(k, i));
            }
        }
        return out;
    };

    /** 第 i 个槽里 member 那一项现在是什么形状（跟着逐槽类型走）。 */
    const shapeOf = (member: ExpandableMember, letter: string): {
        check: string | null;
        shadow: {type: string; field: string} | null;
    } => {
        if (member.typed && member.byType && member.byType[letter]) {
            return member.byType[letter];
        }
        return {check: member.check ?? null, shadow: member.shadow ?? null};
    };

    return {
        /**
         * @this Blockly.Block
         */
        init(this: Any): void {
            // 颜色、扩展图标、输出形状、tooltip 全部沿用 VM 那份 JSON，只是把可扩展
            // 的那几段摘掉了 —— 起始槽数时和不带 ➕➖ 的版本一模一样。
            this.jsonInit(split.baseJson);
            this.expandCounts_ = segments.map(() => 0);
            this.expandTypes_ = segments.map(() => [] as string[]);
            this.itemCount_ = 0;
            /*
             * 一段一段往后长：先长这一段，再把它后面那截固定参数接上，然后才是下
             * 一段。顺序就是积木上从左到右的顺序，所以这一轮跑完**不需要**任何
             * moveInputBefore —— 锚点在这时候还都不存在，reorder 会退成「挪到最
             * 后」，那正是对的。
             */
            for (let k = 0; k < segments.length; k++) {
                this.updateExpandShape_(k, segments[k].spec.start, null, false);
                if (segments[k].afterArgs.length) {
                    this.interpolate_(segments[k].afterMessage, segments[k].afterArgs);
                }
            }
            /*
             * 最后一段所在那行之后的整行：C 形积木的分支、LOOP 底部那个循环箭头。
             *
             * 现在才接上去，顺序才对（头 → 各段 → 段后的固定参数 → 分支）。
             * `interpolate_` 就是 `jsonInit` 逐行调的那一个，第三个参数是
             * `lastDummyAlign` —— 循环箭头要靠它靠右。
             */
            for (const line of split.extraLines) {
                this.interpolate_(line.message, line.args, line.align);
            }
        },

        /**
         * 每段有几个槽、每个槽是什么类型，记在 mutation 上。
         *
         * `prefix` 也写进去：VM 的 `isStaleInput`（`util/extensible-blocks.js`）靠它
         * 认出「这块积木的输入是按 `<name>N` 编号的」，从而把点 ➖ 收掉的那一格从
         * `block.inputs` 里删掉。不写的话被收掉的槽会一直赖在作品文件里，下次打开是
         * 一个连在空气上的孤儿 input。一个单元有好几个输入时是逗号隔开的一串。
         *
         * **几段之间用分号再分一层**：`items="3;2"`、`prefix="KEY,VALUE;TAG"`。只有
         * 一段时一个分号都写不出来，所以和从前、和老作品逐字一致。
         *
         * `argtypes` 只有声明了逐槽类型的段才有内容 —— 类型是用户在这一块积木上选
         * 的，不是声明的一部分，所以必须跟着作品走；没有逐槽类型的段留一个空位，段
         * 的位置才对得上。一段都没有逐槽类型时整个属性不写。
         *
         * @returns {!Element} mutation 元素。
         * @this Blockly.Block
         */
        mutationToDom(this: Any): Element {
            const container = document.createElement('mutation');
            container.setAttribute('items', (this.expandCounts_ ?? []).join(SEGMENT_SEP));
            /*
             * 带 C 口的段多写一项 `SUBSTACK+<branchBase>`：VM 按它认出「第 branchBase 号以后的
             * 口是这一段的，按槽数算过期」（`util/extensible-blocks.js` 的
             * isStaleVariadicExtensionInput）。老 VM 不认这种写法，整段判定退成「不过期」。
             */
            container.setAttribute('prefix', segments.map(seg => {
                const names = seg.spec.names.slice();
                if (seg.spec.members.some(m => m.kind === 'branch')) {
                    names.push(`SUBSTACK+${seg.spec.branchBase ?? 1}`);
                }
                return names.join(',');
            }).join(SEGMENT_SEP));
            if (segments.some(seg => seg.canType)) {
                container.setAttribute('argtypes', segments
                    .map((seg, k) => (seg.canType ? ((this.expandTypes_ ?? [])[k] ?? []).join('') : ''))
                    .join(SEGMENT_SEP));
            }
            return container;
        },

        /**
         * 从 mutation 恢复每段的槽数与逐槽类型。
         *
         * 这里只建 input，不建 shadow：XML 加载时 `<value name="KEY3">` 里本来就带着
         * 自己的 shadow，Blockly 会在处理完 mutation 之后接上去。这时候自作主张再生
         * 一个就会和 XML 里那个撞车。
         *
         * 读不出某一段的那一位（老作品只有一段、或者扩展作者后来给积木加了一段）就
         * 按那一段的起始槽数算 —— 不能按 0 算，那会把积木上本来该有的槽收光。
         *
         * @param {!Element} xmlElement mutation 元素。
         * @this Blockly.Block
         */
        domToMutation(this: Any, xmlElement: Element): void {
            const rawItems = (xmlElement.getAttribute('items') ?? '').split(SEGMENT_SEP);
            const rawTypes = (xmlElement.getAttribute('argtypes') ?? '').split(SEGMENT_SEP);
            for (let k = 0; k < segments.length; k++) {
                // mutation 的属性值一律是字符串（`items="3"` 读出来是 '3'），必须显式
                // 转 —— 直接拿去比大小会走字符串比较，'10' < '9'。
                const raw = rawItems[k];
                const items = typeof raw === 'string' && raw !== '' ? Number(raw) : NaN;
                const letters = (rawTypes[k] ?? '').split('');
                this.updateExpandShape_(
                    k,
                    Number.isFinite(items) ? Math.floor(items) : segments[k].spec.start,
                    segments[k].canType ? letters : null,
                    false);
            }
        },

        /**
         * mutation 的 XML 文本，永远是一个真元素。
         *
         * 发 BlockChange 事件时不能用 null —— VM 那边 `mutationAdapter(null)` 会直接抛。
         *
         * @returns {string} XML 文本。
         * @this Blockly.Block
         */
        expandMutationText_(this: Any): string {
            const dom = this.mutationToDom();
            return dom ? blockly.Xml.domToText(dom) : '<mutation items="0"></mutation>';
        },

        /**
         * 第 k 段第 i 个槽现在是什么类型（字母）。
         * @param {number} k 第几段，0 起。
         * @param {number} i 第几个槽，1 起。
         * @returns {string} 类型字母。
         * @this Blockly.Block
         */
        expandTypeAt_(this: Any, k: number, i: number): string {
            const seg = segments[k];
            if (!seg.canType) {
                return seg.defaultType;
            }
            const letter = ((this.expandTypes_ ?? [])[k] ?? [])[i - 1];
            return seg.spec.types && seg.spec.types.indexOf(letter) >= 0 ? letter : seg.defaultType;
        },

        /**
         * 接上第 k 段第 i 个槽的那几个输入。
         *
         * 一个槽可以由好几项组成（`[键] = [值]`）：字面文字挂在**后一项**的插槽上，
         * 因为 Blockly 的字段永远画在自己那个插槽前面；槽与槽之间的连接词同理，挂在
         * 后一个槽的头一项上。
         *
         * @param {number} k 第几段，0 起。
         * @param {number} i 第几个槽，1 起。
         * @param {boolean=} opt_withShadow 要不要顺手垫一个占位积木。
         * @private
         * @this Blockly.Block
         */
        appendExpandSlot_(this: Any, k: number, i: number, opt_withShadow?: boolean): void {
            const seg = segments[k];
            const letter = this.expandTypeAt_(k, i);
            // 上一个槽结尾那段文字，加上槽与槽之间的连接词。只有真是个词才挂 ——
            // 英文那句拆出来是一个空格，挂上去是个空标签。
            let pending: string[] = i > 1 ? seg.trailing.slice() : [];
            if (i > 1 && (seg.spec.between[i] ?? '').trim()) {
                pending.push(seg.spec.between[i]);
            }
            for (const member of seg.spec.members) {
                if (member.kind === 'text') {
                    if ((member.text ?? '').trim()) {
                        pending.push(member.text as string);
                    }
                    continue;
                }
                if (member.kind === 'branch') {
                    /*
                     * 一张 C 口。口前面还没挂出去的字（「那么」）要留在上一行的末尾，
                     * 所以先挂在一格 dummy 上；字段挂在口自己身上的话会画到口那一行去。
                     */
                    if (pending.length) {
                        const label = this.appendDummyInput(branchLabelName(k, i));
                        for (const text of pending) {
                            label.appendField(text);
                        }
                        pending = [];
                    }
                    this.appendStatementInput(branchName(k, i));
                    continue;
                }
                const shape = shapeOf(member, letter);
                const input = this.appendValueInput(slotName(member, i));
                if (shape.check) {
                    input.setCheck(shape.check);
                }
                for (const text of pending) {
                    input.appendField(text);
                }
                pending = [];
                if (opt_withShadow) {
                    this.attachExpandShadow_(input, shape.shadow,
                        (seg.spec.defaults[member.name as string] ?? [])[i - 1]);
                }
            }
            // 循环末尾 pending 里剩下的正是 `trailing`，它属于**下一个**槽或者
            // ➕➖ 那一格，这里不挂。
        },

        /**
         * 给一个槽垫一个占位积木。
         *
         * 建 shadow 的过程本身不进事件流（它不是用户单独做的一件事），但**连接那一步
         * 必须开着事件**：VM 那边的 `block.inputs` 只在 `move` 事件里长出来，连接不发
         * 事件的话，编辑器上明明有三个槽，VM 只知道两个 —— 存出去缺参数、跑起来少一
         * 项。
         *
         * 没有 shadow 的（布尔槽）不垫，和原版的空六边形一致。
         *
         * @param {!Blockly.Input} input 刚建出来的槽。
         * @param {?object} shadowInfo `{type, field}`。
         * @param {*} value 默认值；undefined 表示不写，让字段自己取默认。
         * @private
         * @this Blockly.Block
         */
        attachExpandShadow_(this: Any, input: Any, shadowInfo: Any, value: unknown): void {
            if (!shadowInfo) {
                return;
            }
            let shadow: Any;
            blockly.Events.disable();
            try {
                shadow = this.workspace.newBlock(shadowInfo.type);
                /*
                 * 只在声明里写了值时才设。
                 *
                 * 下拉字段的构造函数本来就会把值设成第一项，从积木栏拖出来的那一份也
                 * 是这样（`_convertPlaceholders` 只在参数有 defaultValue 时才往 XML
                 * 里写 `<field>`）。硬塞一个不在选项里的值，积木上会显示成那个值本身。
                 */
                if (shadowInfo.field && value !== undefined && value !== null) {
                    shadow.setFieldValue(String(value), shadowInfo.field);
                }
                shadow.setShadow(true);
                if (!this.isInsertionMarker()) {
                    shadow.initSvg();
                    shadow.render(false);
                }
            } finally {
                blockly.Events.enable();
            }
            if (!blockly.Events.getGroup()) {
                blockly.Events.setGroup(true);
            }
            // Create 事件带的是 blockToDom 的结果，字段的值就在里面 —— 这是新槽的默认
            // 值到 VM 的唯一一条路。
            blockly.Events.fire(new blockly.Events.Create(shadow));
            shadow.outputConnection.connect(input.connection);
            input.connection.setShadowDom(blockly.Xml.blockToDom(shadow));
        },

        /**
         * 挂上第 k 段的 ➕➖ 那一格：单元结尾的文字、段后面的那半句话，加那对按钮。
         *
         * 积木栏里照样画 —— 看得见才知道这块积木能扩展。点了不会有反应，拦在
         * `Blockly.FieldPlus.showEditor_` 里。
         *
         * @param {number} k 第几段，0 起。
         * @private
         * @this Blockly.Block
         */
        appendExpandTail_(this: Any, k: number): void {
            const seg = segments[k];
            const grows = canGrow();
            // 这一格什么都不用放时连格子都不建，积木和没有可扩展段时一样宽
            if (!grows && this.expandCounts_[k] === 0 && !seg.tailText.trim()) {
                return;
            }
            const tail = this.appendDummyInput(seg.tailInput);
            if (this.expandCounts_[k] > 0) {
                for (const text of seg.trailing) {
                    tail.appendField(text);
                }
            }
            /*
             * 后半句话摆在按钮**前面**还是**后面**，看这是不是最后一段。
             *
             * 最后一段的那半句是整块积木的收尾（「在后台运行 … 个场景」），按钮跟在
             * 它后头才是积木的末尾。夹在中间的那些段，后面那半句是**引出下一段**的
             * 连接词（「…，标签 …」），按钮要是排在它后面，看上去就成了下一段的加减
             * 号 —— 点谁全凭猜。所以中间的段先按钮、后连接词。
             */
            const leadsIn = k + 1 < segments.length;
            if (!leadsIn && seg.tailText.trim()) {
                tail.appendField(seg.tailText);
            }
            if (!FieldPlus) {
                if (leadsIn && seg.tailText.trim()) {
                    tail.appendField(seg.tailText);
                }
                return;
            }
            // ➖ 只在多于下限时出现 —— 减到下限就不该再减了。
            const minus = this.expandCounts_[k] > seg.spec.min ?
                new FieldPlus(function (this: Any) {
                    this.sourceBlock_.removeExpandItem_(k);
                }, seg.removeTooltip, true) :
                null;
            const plus = grows && this.expandCounts_[k] < seg.spec.max ?
                new FieldPlus(function (this: Any) {
                    this.sourceBlock_.onExpandPlus_(k, this);
                }, seg.addTooltip) :
                null;
            /*
             * 两颗按钮挨在一起时，把中间多出来的留白收掉。
             *
             * 实测（工作区单位，量的是两个圆之间的空当）：「参数 → ➖」是 **10.9**，
             * 而「➖ → ➕」是 **22.1** —— 两颗按钮之间足足宽出一倍，一眼看得出来。
             * 差的这一截正好是 `MARGIN`(3) + `SEP_SPACE_X`(8)：`FieldPlus` 给自己留的宽度是
             * `DIAMETER + 2 * MARGIN`（圆画在中间、左右各 3），而两个字段挨着时中间还会多摊到
             * 一个字段间距，「输入 → 字段」那一对则没有。从减号那格的宽度里减掉这 11，两处就齐了。
             *
             * 只动这一个实例的 `size_`：`FieldPlus.getSize()` 原样返回它、`render_` 是空的，
             * 所以改了不会被重新量回去；也不碰全局的 `MARGIN`（原版的「与 / 或 / 连接」也在用它）。
             */
            if (minus && plus) {
                const margin = (blockly as Any).FieldPlus?.MARGIN ?? 3;
                const sep = (blockly as Any).BlockSvg?.SEP_SPACE_X ?? 8;
                minus.size_.width -= margin + sep;
            }
            if (minus) {
                tail.appendField(minus);
            }
            if (plus) {
                tail.appendField(plus);
            }
            if (leadsIn && seg.tailText.trim()) {
                tail.appendField(seg.tailText);
            }
        },

        /**
         * 第 k 段段首那句随槽数变的话。没声明 `prefixText` 的段不占这一格。
         * @param {number} k 第几段，0 起。
         * @param {number} count 槽数。
         * @private
         * @this Blockly.Block
         */
        updateExpandPrefix_(this: Any, k: number, count: number): void {
            const seg = segments[k];
            if (!seg.spec.prefixText) {
                return;
            }
            const text = seg.spec.prefixText[Math.min(count, seg.spec.prefixText.length - 1)] ?? '';
            // 这个槽数下没有前缀：空标签也占宽度，整格拿掉
            if (!text) {
                if (this.getInput(seg.prefixInput)) {
                    this.removeInput(seg.prefixInput);
                }
                return;
            }
            if (!this.getInput(seg.prefixInput)) {
                this.appendDummyInput(seg.prefixInput).appendField(
                    new blockly.FieldLabel(text), seg.prefixInput);
            } else {
                this.setFieldValue(text, seg.prefixInput);
            }
        },

        /**
         * 第 k 段现在最靠前的那一格叫什么 —— 后面的段拿它当锚点。
         *
         * 一段至少有 ➕➖ 那一格，所以只要这一段已经长出来了就一定有答案；还没长出
         * 来（init 里轮到它之前）就是 null。
         *
         * @param {number} k 第几段，0 起。
         * @returns {?string} input 名。
         * @private
         * @this Blockly.Block
         */
        firstExpandInputOf_(this: Any, k: number): string | null {
            const seg = segments[k];
            if (seg.spec.prefixText && this.getInput(seg.prefixInput)) {
                return seg.prefixInput;
            }
            if (this.expandCounts_[k] > 0) {
                const name = slotName(seg.inputMembers[0], 1);
                if (this.getInput(name)) {
                    return name;
                }
            }
            return this.getInput(seg.tailInput) ? seg.tailInput : null;
        },

        /**
         * 第 k 段之后紧挨着的那一格叫什么 —— `moveInputBefore` 的锚点。
         *
         * 依次问：这一段后面那截固定参数里的第一个插槽、再后面每一段的头一格、最后
         * 是 C 形积木的分支。都没有（或者都还没长出来）就返回 null，那就是「挪到最
         * 后」。
         *
         * 锚点可能还不存在：init 里段是先长出来的，段后面那些固定参数和分支要等
         * `interpolate_` 跑完才有。这时按「挪到最后」处理就对了 —— 它们接上去自然
         * 排在段后面。不判这一下的话 moveInputBefore 拿到 refIndex = -1，断言在压缩
         * 产物里是空操作，➕➖ 会被塞到第一个槽前面。
         *
         * 而**之后**每次点 ➕➖ 就非有锚点不可了：新槽是追加到最末尾的，没有锚点就
         * 会落到后面那些参数、甚至 SUBSTACK 的后面去。
         *
         * @param {number} k 第几段，0 起。
         * @returns {?string} input 名。
         * @private
         * @this Blockly.Block
         */
        expandAnchorAfter_(this: Any, k: number): string | null {
            const seg = segments[k];
            if (seg.staticAnchor && this.getInput(seg.staticAnchor)) {
                return seg.staticAnchor;
            }
            for (let j = k + 1; j < segments.length; j++) {
                const name = this.firstExpandInputOf_(j);
                if (name) {
                    return name;
                }
            }
            return split.branchAnchor && this.getInput(split.branchAnchor) ? split.branchAnchor : null;
        },

        /**
         * 把第 k 段挪回它该在的位置。
         *
         * 新加的 input 一律接在最后面，所以每次改完形状都要重排一遍。段在最末尾时
         * `moveInputBefore(name, null)` 就是「挪到最后」。
         *
         * @param {number} k 第几段，0 起。
         * @param {number} count 槽数。
         * @private
         * @this Blockly.Block
         */
        reorderExpandSegment_(this: Any, k: number, count: number): void {
            const seg = segments[k];
            const order: string[] = [];
            if (seg.spec.prefixText) {
                order.push(seg.prefixInput);
            }
            for (let i = 1; i <= count; i++) {
                order.push(...unitInputNames(k, i));
            }
            order.push(seg.tailInput);
            const anchor = this.expandAnchorAfter_(k);
            for (const name of order) {
                if (this.getInput(name)) {
                    this.moveInputBefore(name, anchor);
                }
            }
        },

        /**
         * 把第 k 段的槽数改成 count。
         *
         * @param {number} k 第几段，0 起。
         * @param {number} count 想要几个，会被夹进 [min, max]。
         * @param {?Array.<string>} letters 逐槽类型；null 表示沿用现在的。
         * @param {boolean} withShadows 新槽要不要顺手垫占位积木。用户点 ➕ 时要（新槽
         *     是空的，得有东西填）；XML 加载时不要（见 domToMutation）。
         * @private
         * @this Blockly.Block
         */
        updateExpandShape_(this: Any, k: number, count: number, letters: string[] | null,
            withShadows: boolean): void {
            const seg = segments[k];
            count = Math.max(seg.spec.min, Math.min(seg.spec.max, count));
            if (seg.canType) {
                const next = (letters ?? this.expandTypes_[k] ?? []).slice(0, count);
                while (next.length < count) {
                    next.push(seg.defaultType);
                }
                this.expandTypes_[k] = next.map((letter: string) =>
                    (seg.spec.types && seg.spec.types.indexOf(letter) >= 0 ? letter : seg.defaultType));
            }
            const wasRendered = this.rendered;
            // ➕➖ 那一格先摘掉，加完槽再挂回去，按钮才一直在这一段的末尾。
            if (this.getInput(seg.tailInput)) {
                this.removeInput(seg.tailInput);
            }
            for (let i = this.expandCounts_[k]; i > count; i--) {
                this.removeExpandSlot_(k, i);
            }
            this.updateExpandPrefix_(k, count);
            for (let i = this.expandCounts_[k] + 1; i <= count; i++) {
                this.appendExpandSlot_(k, i, withShadows);
            }
            this.expandCounts_[k] = count;
            // 老名字，留给探针和别处顺手读一眼「有几个槽」用：第一段的槽数。
            this.itemCount_ = this.expandCounts_[0];
            this.appendExpandTail_(k);
            this.reorderExpandSegment_(k, count);
            if (wasRendered && !this.isInsertionMarker()) {
                this.initSvg();
                this.render();
            }
        },

        /**
         * 拆掉第 k 段第 i 个槽的那几个输入。
         *
         * @param {number} k 第几段，0 起。
         * @param {number} i 第几个槽，1 起。
         * @private
         * @this Blockly.Block
         */
        removeExpandSlot_(this: Any, k: number, i: number): void {
            for (const name of unitInputNames(k, i)) {
                const doomed = this.getInput(name);
                if (doomed && doomed.connection) {
                    /*
                     * 顺序要紧：先摘掉 shadowDom，再断连接。
                     *
                     * 反过来的话，disconnect 会走 `respawnShadow_` 当场把占位块重新生
                     * 出来 —— 它的 create/move 事件排在我们的 mutation 事件**后面**到
                     * 达 VM，于是 VM 刚按新的个数清掉的 input 又被装了回去，留下一个
                     * `block: null` 的孤儿条目跟着存进 project.json。
                     */
                    doomed.connection.setShadowDom(null);
                    const child = doomed.connection.targetBlock();
                    // 用户自己插进去的东西不能跟着槽一起消失 —— 断开，留在工作区上。
                    // shadow 是我们自己垫的占位符，跟着槽走没问题。
                    if (child && !child.isShadow()) {
                        child.unplug();
                        if (child.bumpNeighbours_) {
                            child.bumpNeighbours_();
                        }
                    }
                }
                if (doomed) {
                    this.removeInput(name, true);
                }
            }
        },

        /**
         * 第 k 段的 ➕ 点下去。
         *
         * 声明了不止一种逐槽类型时，先弹一张小菜单问「加一个什么」——参照物那个
         * 「+ ▽」按钮就是这个意思，我们用同一个 ➕ 加一张菜单，不多画一个按钮。
         *
         * @param {number} k 第几段，0 起。
         * @param {!Blockly.Field} field 被点的那个字段，用来定位菜单。
         * @private
         * @this Blockly.Block
         */
        onExpandPlus_(this: Any, k: number, field: Any): void {
            const seg = segments[k];
            if (this.expandCounts_[k] >= seg.spec.max) {
                return;
            }
            if (!seg.canType || !blockly.ContextMenu || typeof blockly.ContextMenu.show !== 'function') {
                this.addExpandItem_(k, seg.defaultType);
                return;
            }
            const options = (seg.spec.types ?? []).map(letter => ({
                text: i18nT('添加{p}参数', {p: TYPE_LABEL[letter] ? i18nT(TYPE_LABEL[letter]) : letter}),
                enabled: true,
                callback: () => this.addExpandItem_(k, letter)
            }));
            const rect = field && field.fieldGroup_ && field.fieldGroup_.getBoundingClientRect();
            const at = rect ?
                {clientX: rect.left + (rect.width / 2), clientY: rect.bottom} :
                {clientX: pointer.x, clientY: pointer.y};
            blockly.ContextMenu.show(at, options, this.RTL);
        },

        /**
         * 第 k 段多一个槽。
         * @param {number} k 第几段，0 起。
         * @param {string} letter 新槽的类型字母。
         * @private
         * @this Blockly.Block
         */
        addExpandItem_(this: Any, k: number, letter: string): void {
            const seg = segments[k];
            if (this.expandCounts_[k] >= seg.spec.max) {
                return;
            }
            const letters = seg.canType ? (this.expandTypes_[k] ?? []).slice() : null;
            if (letters) {
                letters[this.expandCounts_[k]] = letter;
            }
            this.changeExpandShape_(k, this.expandCounts_[k] + 1, letters, true);
        },

        /**
         * 第 k 段的 ➖ 点下去：少一个槽。
         * @param {number} k 第几段，0 起。
         * @private
         * @this Blockly.Block
         */
        removeExpandItem_(this: Any, k: number): void {
            if (this.expandCounts_[k] <= segments[k].spec.min) {
                return;
            }
            this.changeExpandShape_(k, this.expandCounts_[k] - 1, null, false);
        },

        /**
         * 改第 k 段的形状并把变更告诉 VM。
         *
         * 改形状和发 mutation 事件包在同一个事件组里，撤销才是一步退回去，而不是先退
         * 掉 shadow 再退掉 input。mutation 里带着**所有**段的槽数，所以撤销一步就把
         * 整块积木恢复成动手之前的样子，别的段不会被捎带改掉。
         *
         * @param {number} k 第几段，0 起。
         * @param {number} count 新的槽数。
         * @param {?Array.<string>} letters 新的逐槽类型。
         * @param {boolean} withShadows 新槽要不要垫占位积木。
         * @private
         * @this Blockly.Block
         */
        changeExpandShape_(this: Any, k: number, count: number, letters: string[] | null,
            withShadows: boolean): void {
            blockly.Events.setGroup(true);
            try {
                const from = this.expandCounts_[k];
                const oldMutation = this.expandMutationText_();
                /*
                 * 先只改形状，**mutation 事件发完了**再往新槽里垫占位、再补发 field
                 * 事件。
                 *
                 * 顺序是硬要求，不是讲究：VM 收到占位积木的 move 事件时会拿父积木**当
                 * 前**的 mutation 判断「这一格还在不在」（`blocks.js` 的 `isStaleInput`
                 * 那道闸）。mutation 要是还没到，这一格会被当成过期的东西丢掉 —— 编辑
                 * 器上明明是三个槽，VM 只知道两个，而且不报错。
                 */
                this.updateExpandShape_(k, count, letters, false);
                const newMutation = this.expandMutationText_();
                blockly.Events.fire(new blockly.Events.BlockChange(
                    this, 'mutation', null, oldMutation, newMutation));
                if (count > from) {
                    this.publishNewSlots_(k, from + 1, count, withShadows);
                }
                // 变宽之后可能压到旁边没连上的积木，推开它们。
                if (this.rendered && this.bumpNeighbours_) {
                    this.bumpNeighbours_();
                }
            } finally {
                blockly.Events.setGroup(false);
            }
        },

        /**
         * 把第 k 段新加出来那几个槽的内容告诉 VM。
         *
         * 两件事：垫占位积木（连接会发 move 事件，VM 的 `block.inputs` 由此长出来），
         * 以及**补发新槽上那些字段的 field 事件**。
         *
         * 字段的**新增**在 Blockly 里没有事件，只有值变了才有。所以不自己补一条的话，
         * 槽上带的下拉永远到不了 VM。补的时候旧值必须写 `null`：`Change.isNull()` 判
         * 的是 `oldValue == newValue`，一样的话这条事件会在 `Blockly.Events.filter` 里
         * 被当成空操作**直接扔掉**，VM 永远收不到 —— 症状是编辑器上显示对，跑起来算
         * 错，还不报错。
         *
         * @param {number} k 第几段，0 起。
         * @param {number} from 第一个新槽的序号。
         * @param {number} to 最后一个新槽的序号。
         * @param {boolean} withShadows 要不要垫占位积木。
         * @private
         * @this Blockly.Block
         */
        publishNewSlots_(this: Any, k: number, from: number, to: number, withShadows: boolean): void {
            const seg = segments[k];
            for (let i = from; i <= to; i++) {
                const letter = this.expandTypeAt_(k, i);
                for (const member of seg.inputMembers) {
                    const input = this.getInput(slotName(member, i));
                    if (!input) {
                        continue;
                    }
                    if (withShadows) {
                        this.attachExpandShadow_(input, shapeOf(member, letter).shadow,
                            (seg.spec.defaults[member.name as string] ?? [])[i - 1]);
                    }
                    for (const field of input.fieldRow ?? []) {
                        if (!field.name || field.SERIALIZABLE === false) {
                            continue;
                        }
                        blockly.Events.fire(new blockly.Events.BlockChange(
                            this, 'field', field.name, null, field.getValue()));
                    }
                }
            }
            if (this.rendered && !this.isInsertionMarker()) {
                this.render();
            }
        },

        /**
         * 换掉第 k 段第 i 个槽的类型：形状（六边形／圆角）和垫的占位积木都跟着换。
         *
         * @param {number} k 第几段，0 起。
         * @param {number} i 第几个槽，1 起。
         * @param {string} letter 类型字母。
         * @private
         * @this Blockly.Block
         */
        setExpandType_(this: Any, k: number, i: number, letter: string): void {
            const seg = segments[k];
            if (!seg.canType || this.expandTypeAt_(k, i) === letter) {
                return;
            }
            blockly.Events.setGroup(true);
            try {
                const oldMutation = this.expandMutationText_();
                this.expandTypes_[k][i - 1] = letter;
                for (const member of seg.inputMembers) {
                    if (!member.typed) {
                        continue;
                    }
                    const input = this.getInput(slotName(member, i));
                    if (!input || !input.connection) {
                        continue;
                    }
                    const shape = shapeOf(member, letter);
                    input.connection.setShadowDom(null);
                    const child = input.connection.targetBlock();
                    if (child) {
                        input.connection.disconnect();
                        if (child.isShadow()) {
                            child.dispose(false);
                        } else if (child.bumpNeighbours_) {
                            // 用户自己插进去的东西不跟着类型一起消失：换成布尔槽之后
                            // 圆的报告积木插不回去，那就把它留在工作区上。
                            child.bumpNeighbours_();
                        }
                    }
                    input.setCheck(shape.check);
                    this.attachExpandShadow_(input, shape.shadow,
                        (seg.spec.defaults[member.name as string] ?? [])[i - 1]);
                }
                blockly.Events.fire(new blockly.Events.BlockChange(
                    this, 'mutation', null, oldMutation, this.expandMutationText_()));
                if (this.rendered && !this.isInsertionMarker()) {
                    this.render();
                }
            } finally {
                blockly.Events.setGroup(false);
            }
        },

        /**
         * 第 k 段第 i 个槽里那颗椭圆的名字能不能直接点着改。
         *
         * 能的话就不该再往右键菜单里塞改名那一行，见 `customContextMenu`。
         *
         * @param {number} k 第几段，0 起。
         * @param {number} i 第几个槽，1 起。
         * @return {boolean} 名字是个可编辑字段就是 true。
         * @private
         * @this Blockly.Block
         */
        expandSlotEditable_(this: Any, k: number, i: number): boolean {
            const member = segments[k].inputMembers[0];
            const input = this.getInput(slotName(member, i));
            const shadow = input && input.connection && input.connection.targetBlock();
            const shape = shapeOf(member, this.expandTypeAt_(k, i));
            if (!shadow || !shape.shadow) {
                return false;
            }
            const field = shadow.getField(shape.shadow.field);
            return !!(field && field.EDITABLE);
        },

        /**
         * 给第 k 段第 i 个槽里的占位积木改名。
         *
         * 用在 hat 上那种「参数名就是取值的键」的槽（`ccw_hat_parameter` 的椭圆里写的
         * 什么，运行时就按什么名字去 `thread.hatParam` 里取）。改的是 shadow 上那个
         * 字段的值，所以它跟着作品存、跟着作品回来。
         *
         * `Blockly.prompt` 在这个编辑器里被换成了「新建变量」那个对话框（带作用域选
         * 择、还会去查变量重名），套在这里不合适；这里用轻量的页内输入框，并保留
         * 取消时不改积木的行为。
         *
         * @param {number} k 第几段，0 起。
         * @param {number} i 第几个槽，1 起。
         * @private
         * @this Blockly.Block
         */
        async renameExpandSlot_(this: Any, k: number, i: number): Promise<void> {
            const seg = segments[k];
            const member = seg.inputMembers[0];
            const input = this.getInput(slotName(member, i));
            const shadow = input && input.connection && input.connection.targetBlock();
            const shape = shapeOf(member, this.expandTypeAt_(k, i));
            if (!input || !input.connection || !shadow || !shape.shadow) {
                return;
            }
            const old = String(shadow.getFieldValue(shape.shadow.field) ?? '');
            const next = await requestTextInPage(i18nT('{p}参数 {i} 的名称', {p: menuHead(k), i}), old);
            if (next === null || next === '' || next === old) {
                return;
            }
            blockly.Events.setGroup(true);
            try {
                shadow.setFieldValue(next, shape.shadow.field);
                input.connection.setShadowDom(blockly.Xml.blockToDom(shadow));
                if (this.rendered && !this.isInsertionMarker()) {
                    this.render();
                }
            } finally {
                blockly.Events.setGroup(false);
            }
        },

        /**
         * 右键菜单：每段各自的加一个、减一个，以及（声明了的话）逐槽改类型、逐槽改名。
         *
         * 和 ➕➖ 是同一条路 —— 有人习惯右键，有人找不到积木右下角那两个小圆点。
         *
         * 几段并存时每一行都带上这一段的叫法（`label`，没写就是「第 N 段」），不然一
         * 块积木上会有两行一模一样的「加一个参数」，点哪个全凭运气。
         *
         * @param {!Array.<!object>} options Blockly 传进来的菜单项数组，就地往里加。
         * @this Blockly.Block
         */
        customContextMenu(this: Any, options: Any[]): void {
            if (this.isInFlyout || !options) {
                return;
            }
            for (let k = 0; k < segments.length; k++) {
                const seg = segments[k];
                const head = menuHead(k);
                const count = this.expandCounts_[k];
                if (count < seg.spec.max && canGrow()) {
                    if (seg.canType) {
                        for (const letter of seg.spec.types ?? []) {
                            options.push({
                                text: i18nT('{head}添加{p}参数', {head, p: TYPE_LABEL[letter] ? i18nT(TYPE_LABEL[letter]) : letter}),
                                enabled: true,
                                callback: () => this.addExpandItem_(k, letter)
                            });
                        }
                    } else {
                        options.push({
                            text: i18nT('{head}添加参数', {head}),
                            enabled: true,
                            callback: () => this.addExpandItem_(k, seg.defaultType)
                        });
                    }
                }
                if (count > seg.spec.min) {
                    options.push({
                        text: i18nT('{head}删除第 {count} 个参数', {head, count}),
                        enabled: true,
                        callback: () => this.removeExpandItem_(k)
                    });
                }
                if (seg.canType) {
                    for (let i = 1; i <= count; i++) {
                        const now = this.expandTypeAt_(k, i);
                        for (const letter of seg.spec.types ?? []) {
                            if (letter === now) {
                                continue;
                            }
                            options.push({
                                text: i18nT('{head}将第 {i} 个参数改为{p}', {head, i, p: TYPE_LABEL[letter] ? i18nT(TYPE_LABEL[letter]) : letter}),
                                enabled: true,
                                callback: () => this.setExpandType_(k, i, letter)
                            });
                        }
                    }
                }
                /*
                 * 改名只在「点不动」的槽上才进菜单。
                 *
                 * 槽里那颗椭圆的名字如果是个可编辑字段（`ccw_hat_parameter` 就是），
                 * 点它本身就能改 —— 那才是改一个名字该有的样子。再往菜单里塞一行
                 * 「给第 N 个参数改名…」的话，三个参数就是三行，右键菜单比积木还长，
                 * 而且点进去还要面对一个浏览器自己的输入框。
                 *
                 * 扩展作者可以把槽声明成一颗不可编辑的占位积木，那种没别的入口，菜单
                 * 里还是给一行。
                 */
                if (seg.spec.rename) {
                    for (let i = 1; i <= count; i++) {
                        if (this.expandSlotEditable_(k, i)) {
                            continue;
                        }
                        options.push({
                            text: i18nT('{head}重命名第 {i} 个参数…', {head, i}),
                            enabled: true,
                            callback: () => this.renameExpandSlot_(k, i)
                        });
                    }
                }
            }
        }
    };
};
