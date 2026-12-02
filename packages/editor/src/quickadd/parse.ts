/**
 * @i18n-ignore-file
 *
 * 这个文件里的中文是**解析用的词汇表**（连接词「然后」「接着」、控制词「如果」「重复」），
 * 拿来和用户打的字比对，不是显示给人看的话 —— 翻译了这个功能当场就不认字了。
 * 界面文案在 QuickAdd.tsx。
 */

import {hasHan, spell} from '@/search/pinyin';
import {findNumbers, halfWidth, numberText, toNumber} from './numbers';
import type {Literal, Slot, Template} from './catalog';

/**
 * 把一句话拆成一串积木。
 *
 * 像输入法那样从左往右吃：每到一个位置，拿清单里所有积木来试 —— 积木的第一段字得从
 * 这里起（原文、拼音都算，允许漏字和简称），后面的字依次往后找，两段字之间夹着的就是
 * 槽的值。菜单认选项的字，数字从后往前取，布尔槽和吃得下的地方递归塞一块积木，剩下的
 * 算文字。
 *
 * 打分看三样：积木上的字对上了多少（覆盖率）、吃掉的字里有多少真派上了用场、以及
 * **白吃了多少** —— 一块积木把一截跟它无关的字囫囵吞下去（「移到 x: y:」拿
 * 「yidong 10 bu」里的 ong 当值）是最常见的错法，按吞掉的字数扣分就压得住。
 *
 * C 形积木的肚子、和夹在两个肚子中间的字（「否则」），在拆完这一块的头之后按 parts
 * 的顺序接着走：肚子一直吃到下一段字或者「然后」为止。
 *
 * 一块积木的值吃到哪儿为止，全看 breaksHere：句读、连接词、外面那块积木的下一段字，
 * 再就是控制词（「如果」「重复」「等待」，见 CONTROL_MARKERS）。这条线画不对，句子
 * 后半截就会被某个槽整个吞掉 —— 这是最常见的错法。
 */

export interface Candidate {
    template: Template;
    /** 槽的值：parts 的下标 → 写进字段的值。 */
    values: Map<number, string>;
    /** 塞进槽里的积木：布尔条件、报告块。 */
    blocks: Map<number, Candidate>;
    /** 这一段从原文的哪儿到哪儿。 */
    start: number;
    end: number;
    score: number;
    /** 积木上的字是不是全对上了。 */
    full: boolean;
    /** 打分的明细，调匹配时看的（见 explain）。 */
    detail?: Record<string, number>;
}

export interface Node extends Candidate {
    /** 这一段的所有候选，按分数排（含当前选中的这个）。 */
    all: Candidate[];
    /** 每个肚子里的积木，顺序和 template.statements 一致。 */
    bodies: Node[][];
}

const SEPARATORS = /^[\s，,、。；;！!？?：:·~～]+/;
/** 这些词只是把两块积木隔开，不是积木上的字。 */
const HARD_CONNECTORS = ['然后', '接着', '之后', '并且', '同时', '最后', '就是'];
/**
 * 这些也是连接词，但只有一个字，随随便便就撞上正经字（「再见」「就近」）。
 * 只有后面真跟着一块认得出的积木时才当隔断。
 */
const SOFT_CONNECTORS = ['再', '就', '并', '先'];
const CONNECTORS = [...HARD_CONNECTORS, ...SOFT_CONNECTORS];
/** 在 C 形肚子里碰到这几个，肚子到此为止。 */
const BREAKERS = ['然后', '接着', '之后', '最后'];
/**
 * 控制积木的关键字：碰到它们，说的就是下一条语句了，一块积木的值不能越过去。
 *
 * 「等待二十秒如果y坐标大于10那么重复执行」就栽在这儿：「等待 ◇」（等到条件成立）
 * 的条件槽一路吃到句尾，把「如果」后面整段当成了一个比较式的两个操作数，正经的
 * 「等待 (20) 秒」反倒没人要。这些词在句子里只会另起一句，拿它们收住值最省事。
 *
 * 但光看字面不行 ——「说重复吧」里的「重复」是要说的话。所以还要那儿真能整整齐齐
 * 起一块积木（anchorsAt）才算数。
 */
const CONTROL_MARKERS = ['如果', '要是', '假如', '重复', '等待'];
/**
 * 条件前面的虚词：「等待直到碰到边缘」的「直到」。
 *
 * 积木上没有这个字（那块积木就叫「等待 ◇」），不吃掉它，条件槽拿到的是
 * 「直到碰到边缘」，什么也对不上，槽就空着。
 */
const CONDITION_FILLERS = ['直到', '等到'];
/** 一段话前面最多跳过几个字去够一块完整的积木。 */
const MAX_SKIP = 4;
/**
 * 一段话最多列几个候选。只留 6 个时，搜「鼠标」这种词，同名前缀的积木远不止 6 块，
 * 排在后面的（「鼠标 左键 被按下」「鼠标滚轮速度」）永远出不来（#480）。列表本身可滚动。
 */
const MAX_CANDIDATES = 30;

const FULL_WIDTH: Record<string, string> = {
    '：': ':', '（': '(', '）': ')', '％': '%', '＋': '+', '－': '-', '＝': '=', '＜': '<', '＞': '>', '／': '/'
};

const lower = (s: string): string =>
    halfWidth(s).replace(/[：（）％＋－＝＜＞／]/g, ch => FULL_WIDTH[ch]).toLowerCase();

/**
 * 积木上那段字的小写形式和拼音。积木的字是固定的，一句话却要拿它们对上千次（扩展装得多，
 * 清单几百块，每个位置都试一遍），每次现算的话光转小写就占了解析的一大半
 *（装了十几个扩展的作品，打长串每个字卡半秒）。
 */
interface LiteralInfo {
    want: string;
    han: boolean;
    parts: string[] | null;
    /**
     * 一处能对上这段字的话，那儿的第一个字只可能是这几个：原文前三个字（打了个开头、
     * 漏字都从这里起）、同义词的头一个字、拼音的头一个字母。别的字直接跳过，结果不变。
     */
    starts: Set<string>;
}
const literalInfos = new Map<string, LiteralInfo>();
const literalInfo = (lit: string): LiteralInfo => {
    let info = literalInfos.get(lit);
    if (!info) {
        if (literalInfos.size > 20000) {
            literalInfos.clear();
        }
        const han = hasHan(lit);
        const want = lower(lit);
        const parts = han ? spell(lit).parts : null;
        // 按 UTF-16 单元取（input[p] 也是单元），new Set(字符串) 是按码点拆的，emoji 会对不上。
        const starts = new Set<string>([want[0], want[1], want[2]].filter(Boolean));
        // eslint-disable-next-line @typescript-eslint/no-use-before-define
        for (const word of SYNONYMS[want] ?? []) {
            starts.add(word[0]);
        }
        const first = parts?.find(Boolean);
        if (first) {
            starts.add(first[0]);
        }
        info = {want, han, parts, starts};
        literalInfos.set(lit, info);
    }
    return info;
};

/**
 * 运算积木上只有一个符号，嘴上说的却是词。
 *
 * 「原神启动等于米哈游牛逼」里的「等于」就是 =，不认这个词那块判断永远拼不出来。
 * 「与 / 或」没放进来：它们的口语说法「并且 / 或者」同时也是断句用的连接词，认了会
 * 把句子切错地方。
 */
const SYNONYMS: Record<string, string[]> = {
    '=': ['等于', '相等'],
    '>': ['大于', '超过', '高于', '多于'],
    '<': ['小于', '不到', '低于', '少于'],
    '+': ['加上', '加'],
    '-': ['减去', '减'],
    '*': ['乘以', '乘'],
    '/': ['除以', '除']
};

interface PoolIndex {
    /** 开头无槽的模板按第一个可能命中的字面量首字符建倒排，避免扩展多时全量遍历（#638）。 */
    byChar: Map<string, Template[]>;
    /** 开头带槽或无法提取首字符的少量模板（如算式、比较块），每次都试。 */
    wildcard: Template[];
}

const poolIndexCache = new WeakMap<Template[], PoolIndex>();

const indexOfPool = (pool: Template[]): PoolIndex => {
    let idx = poolIndexCache.get(pool);
    if (idx) {
        return idx;
    }
    const byChar = new Map<string, Template[]>();
    const wildcard: Template[] = [];
    const addChar = (ch: string, tpl: Template): void => {
        let list = byChar.get(ch);
        if (!list) {
            list = [];
            byChar.set(ch, list);
        }
        if (list[list.length - 1] !== tpl) {
            list.push(tpl);
        }
    };
    for (const tpl of pool) {
        let leadingSlot = false;
        const chars = new Set<string>();
        let hasLiteral = false;
        for (let i = 0; i < tpl.head; i++) {
            const part = tpl.parts[i];
            if ('slot' in part) {
                if (!hasLiteral) {
                    leadingSlot = true;
                }
                continue;
            }
            if ('stmt' in part) {
                continue;
            }
            hasLiteral = true;
            // matchAt 在 !anchored 时允许跳过开头缺失的字面量去够下一段字，所以把 head 内所有字面量的 starts 都登记进去。
            const info = literalInfo(part.core);
            for (const ch of info.starts) {
                chars.add(ch);
            }
        }
        if (leadingSlot || chars.size === 0) {
            wildcard.push(tpl);
        } else {
            for (const ch of chars) {
                addChar(ch, tpl);
            }
        }
    }
    idx = {byChar, wildcard};
    poolIndexCache.set(pool, idx);
    return idx;
};

/** 取出在 input[p]（及 p+1，matchAt 允许 1 字偏移）处可能起头的模板子集。 */
const narrowPool = (pool: Template[], input: string, p: number): Template[] => {
    if (pool.length <= 40) {
        return pool;
    }
    const idx = indexOfPool(pool);
    const c0 = input[p];
    const c1 = input[p + 1];
    const a = c0 ? idx.byChar.get(c0) : undefined;
    const b = c1 && c1 !== c0 ? idx.byChar.get(c1) : undefined;
    if (!a && !b) {
        return idx.wildcard;
    }
    if (!b && idx.wildcard.length === 0) {
        return a!;
    }
    const seen = new Set<Template>();
    const out: Template[] = [];
    for (const list of [a, b, idx.wildcard]) {
        if (!list) continue;
        for (const tpl of list) {
            if (!seen.has(tpl)) {
                seen.add(tpl);
                out.push(tpl);
            }
        }
    }
    return out;
};

interface Ctx {
    /** 能当一段话的积木（会往下接的那些）。 */
    stacks: Template[];
    /** 能塞进值槽的报告块。 */
    reporters: Template[];
    /** 能塞进条件槽的布尔块。 */
    booleans: Template[];
    /** 顶层候选池（stacks + reporters + booleans），复用同一数组以便命中 WeakMap 索引。 */
    allTemplates: Template[];
    depth: number;
    /** 某个位置起是不是有积木能整整齐齐对上，用来切文字槽；算过的记下来。 */
    anchorCache: Map<number, boolean>;
    /**
     * 「这一截整个是哪块积木」算过的记下来，整句解析共用一份（见 wholeBlock）。
     * 值槽里塞积木要拿整张清单逐块试，同一截字会被外面好多块积木反复问到。
     */
    wholeCache: Map<string, Candidate | null>;
    input: string;
    /** 单次 parseSentence 的时间上限（ms），避免极端超长文本卡死主线程（#638）。 */
    deadline: number;
    /**
     * 现在在谁的肚子里，那块积木的下一段字是什么（「否则」）。
     * 值也得在它跟前收住 —— 不然「说你好否则说再见」里的「你好」会一直吃到底。
     */
    stop?: string;
}

/**
 * 一段字（积木上的一段标签）能不能从 input 的 p 处起对上。
 * 返回吃掉多少字、对上了几个字（打分用）；对不上返回 null。
 */
const literalAt = (input: string, p: number, lit: string): {len: number; hit: number} | null => {
    const info = literalInfo(lit);
    const want = info.want;
    if (!want || !info.starts.has(input[p])) {
        return null;
    }
    if (input.startsWith(want, p)) {
        return {len: want.length, hit: want.length};
    }
    for (const word of SYNONYMS[want] ?? []) {
        if (input.startsWith(word, p)) {
            return {len: word.length, hit: want.length};
        }
    }
    // 拼音：积木上是汉字、打的是字母。每个字整个音节或只打首字母都行，字间的空格跳过。
    // 必须从一个词的开头起 —— 不然「nihao」里的 h 会被当成「或」，什么都能对上。
    const boundary = p === 0 || !/[a-z0-9]/.test(input[p - 1]);
    if (boundary && info.han && /[a-z]/.test(input[p] ?? '')) {
        const parts = info.parts ?? [];
        let q = p;
        let ok = true;
        let whole = 0;
        for (const s of parts) {
            while (input[q] === ' ') {
                q++;
            }
            if (!s) {
                continue;
            }
            if (input.startsWith(s, q)) {
                q += s.length;
                whole++;
            } else if (/[a-z]/.test(s[0]) && input[q] === s[0]) {
                q += 1;
            } else {
                ok = false;
                break;
            }
        }
        // 停在半个词上不算：「yidong」不该被「移到」认成 yi + d，剩个 ong 当值。
        const half = whole < parts.length && /[a-z]/.test(input[q] ?? '');
        if (ok && q > p && !half) {
            return {len: q - p, hit: lit.length};
        }
    }
    // 打了个开头，或者打的是简称：「重复」认出「重复执行」，「左转」认出「向左旋转」。
    // 只对三个字以上的标签开这个口子，而且得从标签的头两个字里起、至少对上一半，
    // 不然满屏都是候选。对上的算部分分，凑不满一整块，抢不过老老实实打全的。
    if (want.length >= 3) {
        let q = p;
        let w = 0;
        while (q < input.length) {
            const at = want.indexOf(input[q], w);
            if (at === -1 || (q === p && at > 2)) {
                break;
            }
            w = at + 1;
            q++;
        }
        const used = q - p;
        if (used >= 2 && used * 2 >= want.length) {
            return {len: used, hit: used};
        }
    }
    // 漏字：「滑到」对「滑行到」。第一个字得对上，其余按顺序在附近找，至少对上六成。
    if (want.length >= 2 && input[p] === want[0]) {
        let q = p + 1;
        let hit = 1;
        const limit = Math.min(input.length, p + want.length + 2);
        for (let i = 1; i < want.length; i++) {
            const at = input.indexOf(want[i], q);
            if (at !== -1 && at < limit) {
                hit++;
                q = at + 1;
            }
        }
        if (hit >= Math.ceil(want.length * 0.6)) {
            return {len: q - p, hit};
        }
    }
    return null;
};

/** 从 p 起最多往后看 gap 个字，这段标签第一次能对上的位置。 */
const findLiteral = (
    input: string, p: number, lit: string, gap: number
): {start: number; len: number; hit: number} | null => {
    const until = Math.min(input.length, p + gap);
    for (let start = p; start <= until; start++) {
        const r = literalAt(input, start, lit);
        if (r) {
            return {start, ...r};
        }
    }
    return null;
};

/**
 * 从 pos 起，到下一个连接词或句读为止有多远。
 *
 * 一块积木的两段字之间夹的是它自己的值，值里不会有「然后」——「说你好然后等待两秒」
 * 里的「秒」是后面那块的，不能让「说 … 秒」隔着连接词把它抢走。
 */
const gapTo = (input: string, pos: number, cap: number, ctx: Ctx): number => {
    const until = Math.min(input.length, pos + cap);
    for (let q = pos; q < until; q++) {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define
        if (breaksHere(input, q, ctx)) {
            return q - pos;
        }
    }
    return cap;
};

/** 选项的字（或拼音）在这段里出现在哪儿。 */
const findOption = (
    seg: string, options: Array<{label: string; value: string}>
): {start: number; end: number; value: string} | null => {
    let best: {start: number; end: number; value: string; len: number} | null = null;
    for (const opt of options) {
        const label = opt.label.trim();
        if (!label) {
            continue;
        }
        const r = findLiteral(seg, 0, label, seg.length);
        if (r && (!best || r.hit > best.len)) {
            best = {start: r.start, end: r.start + r.len, value: opt.value, len: r.hit};
        }
    }
    return best;
};

const cut = (s: string, start: number, end: number): string => s.slice(0, start) + ' ' + s.slice(end);

/** 从 p 处起，这一堆积木里哪块对得最好（字得全对上）。 */
const bestBlockAt = (input: string, p: number, pool: Template[], ctx: Ctx): Candidate | null => {
    if (ctx.depth >= 2 || !pool.length) {
        return null;
    }
    const inner: Ctx = {...ctx, depth: ctx.depth + 1};
    let best: Candidate | null = null;
    for (const tpl of narrowPool(pool, input, p)) {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define
        const c = matchAt(tpl, input, p, inner);
        if (c && c.full && (!best || c.score > best.score)) {
            best = c;
        }
    }
    return best;
};

/** 算式里的运算符：符号和口语都认。同一位置长的先试（「加上」先于「加」）。 */
const ARITH: Array<{op: string; opcode: string}> = [
    {op: '加上', opcode: 'operator_add'},
    {op: '减去', opcode: 'operator_subtract'},
    {op: '乘以', opcode: 'operator_multiply'},
    {op: '除以', opcode: 'operator_divide'},
    {op: '+', opcode: 'operator_add'},
    {op: '加', opcode: 'operator_add'},
    {op: '-', opcode: 'operator_subtract'},
    {op: '减', opcode: 'operator_subtract'},
    {op: '*', opcode: 'operator_multiply'},
    {op: '×', opcode: 'operator_multiply'},
    {op: '＊', opcode: 'operator_multiply'},
    {op: '乘', opcode: 'operator_multiply'},
    {op: '/', opcode: 'operator_divide'},
    {op: '÷', opcode: 'operator_divide'},
    {op: '除', opcode: 'operator_divide'}
];
const ARITH_HINT = /[+\-*/×÷＊加减乘除]/;

/** 括号外面的运算符都在哪儿。 */
const operatorsIn = (s: string): Array<{at: number; len: number; opcode: string}> => {
    const out: Array<{at: number; len: number; opcode: string}> = [];
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
        if (s[i] === '(') {
            depth++;
        } else if (s[i] === ')') {
            depth = Math.max(0, depth - 1);
        } else if (depth === 0) {
            const hit = ARITH.find(a => s.startsWith(a.op, i));
            if (hit) {
                out.push({at: i, len: hit.op.length, opcode: hit.opcode});
                i += hit.op.length - 1;
            }
        }
    }
    return out;
};

/** 开头的括号是不是正好在末尾合上（「(1+2)」是，「(1)+(2)」不是）。 */
const wrapped = (s: string): boolean => {
    if (s[0] !== '(' || s[s.length - 1] !== ')') {
        return false;
    }
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
        depth += s[i] === '(' ? 1 : s[i] === ')' ? -1 : 0;
        if (depth === 0 && i < s.length - 1) {
            return false;
        }
    }
    return depth === 0;
};

/**
 * 算式里的一个操作数：整段得是一块积木。
 *
 * 比 blockOnly 宽：运算符已经把边界划死了，字不必一字不差 ——「按键d被按下」对
 * 「按键 d 是否按下?」只差个说法。但不许跳字、不许白吃：「说x坐标」不能跳过「说」
 * 当成 x 坐标，不然整句「说x坐标*2」会被当成算式抢走。
 */
const operandBlock = (text: string, pool: Template[], ctx: Ctx): Candidate | null => {
    const inner: Ctx = {...ctx, depth: ctx.depth + 1, input: text, anchorCache: new Map()};
    let best: Candidate | null = null;
    for (const tpl of pool) {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define
        const c = matchAt(tpl, text, 0, inner);
        const d = c?.detail;
        // 白吃一个字放过：「按键d被按下」里的「被」。
        if (!c || !d || c.end < text.length || d.gapSkipped || d.wasted > 1) {
            continue;
        }
        if ((c.full || d.coverage >= 0.6) && (!best || c.score > best.score)) {
            best = c;
        }
    }
    return best;
};

interface Operand {
    value?: string;
    block?: Candidate;
    /** 用了几个运算符：0 就不是算式。 */
    ops: number;
}

/**
 * 整段是一个算式吗（「按键d被按下-按键a被按下*5」「(1+2)*3」「x坐标加10」）。
 *
 * 一块运算积木只认一个符号，「1+2*3」靠逐块匹配会被读成 1+3；这里把它拆成嵌套的
 * 运算积木。**不分先乘除后加减，一律从左往右**、括号优先：「a-b*5」是 (a-b)*5 ——
 * 嘴上这么说、手上这么拼的人多（「左右键之差乘速度」）。要先乘就加括号。每个操作数必须**整个**是一个数或
 * 一块报告 / 布尔积木，有一个对不上整个算式就不算 —— 所以「增加」里的「加」、
 * 「说你好-再见」里的减号不会被拆开。布尔积木也能当操作数（Scratch 里真是 1、假是 0）。
 */
const expressionAt = (seg: string, ctx: Ctx): Candidate | null => {
    const text = seg.trim();
    if (ctx.depth >= 2 || !text || !ARITH_HINT.test(text) || !ctx.reporters.length) {
        return null;
    }
    const pool = [...ctx.reporters, ...ctx.booleans];
    const memo = new Map<string, Operand | null>();
    const combine = (opcode: string, left: Operand, right: Operand): Operand | null => {
        const tpl = ctx.reporters.find(t => t.opcode === opcode);
        const slots = tpl ? tpl.parts.map((part, i) => ('slot' in part ? i : -1)).filter(i => i >= 0) : [];
        if (!tpl || slots.length !== 2) {
            return null;
        }
        const values = new Map<number, string>();
        const blocks = new Map<number, Candidate>();
        [left, right].forEach((operand, k) => {
            if (operand.block) {
                blocks.set(slots[k], operand.block);
            } else {
                values.set(slots[k], operand.value ?? '');
            }
        });
        return {
            block: {template: tpl, values, blocks, start: 0, end: 0, score: 0, full: true},
            ops: left.ops + right.ops + 1
        };
    };
    /** 一个操作数：括号里的算式、数、或者一块积木。 */
    const atom = (raw: string): Operand | null => {
        const s = raw.trim();
        if (!s) {
            return null;
        }
        if (wrapped(s)) {
            // eslint-disable-next-line @typescript-eslint/no-use-before-define
            return expr(s.slice(1, -1));
        }
        const n = toNumber(s);
        if (n !== null) {
            return {value: numberText(n), ops: 0};
        }
        const block = operandBlock(s, pool, ctx);
        return block ? {block, ops: 0} : null;
    };
    const expr = (raw: string): Operand | null => {
        const s = raw.trim();
        if (memo.has(s)) {
            return memo.get(s) ?? null;
        }
        memo.set(s, null);
        // 从右往左找运算符劈开：右边是一个操作数，左边还是算式，于是从左往右结合。
        // 劈不开（操作数对不上）就换前一个运算符 —— 「减」也可能是积木上的字。
        let result: Operand | null = null;
        for (const o of operatorsIn(s).reverse()) {
            const right = atom(s.slice(o.at + o.len));
            const left = right && expr(s.slice(0, o.at));
            result = left && right ? combine(o.opcode, left, right) : null;
            if (result) {
                break;
            }
        }
        result = result ?? atom(s);
        memo.set(s, result);
        return result;
    };
    const r = expr(text);
    if (!r?.block || !r.ops) {
        return null;
    }
    const at = Math.max(0, seg.indexOf(text[0]));
    return {...r.block, start: at, end: at + text.length, score: 100 + r.ops * 20};
};

/**
 * 整段正好是一块积木吗（「碰到边缘」「x坐标」「原神启动 = 米哈游牛逼」）。
 * 往值槽里塞的时候，整段是个算式就先按算式拆（见 expressionAt）。
 */
const wholeBlock = (seg: string, pool: Template[], ctx: Ctx): Candidate | null => {
    // 结果只看这一截字、哪堆积木、递归深度和外面那块的收尾字：blockOnly / expressionAt
    // 都拿这截字另起输入和锚点缓存，跟外面的句子无关。
    const kind = pool === ctx.reporters ? 'r' : pool === ctx.booleans ? 'b' : pool === ctx.stacks ? 's' : '';
    const key = kind && `${kind}\u0000${ctx.depth}\u0000${ctx.stop ?? ''}\u0000${seg}`;
    if (key && ctx.wholeCache.has(key)) {
        return ctx.wholeCache.get(key) ?? null;
    }
    const found = (pool === ctx.reporters ? expressionAt(seg, ctx) : null) ?? blockOnly(seg, pool, ctx);
    if (key) {
        ctx.wholeCache.set(key, found);
    }
    return found;
};

/**
 * 整段正好是一块积木吗，不管算式。
 *
 * 「吃得下整段」这个条件必须**在挑的时候就带上**，不能挑完再验 —— 分最高的那块要是
 * 只啃掉前半截，验一下发现不合格就整个作罢，真正吃得下的那块反倒没人问了。
 */
const blockOnly = (seg: string, pool: Template[], ctx: Ctx): Candidate | null => {
    const text = seg.trim();
    // 一个字也算：变量 a 塞进「a 加 1」的槽里就是一个字。别的积木一个字凑不成整块
    //（matchAt 里「只对上一个字不算数」那条会拦），所以放开也不会满屏乱认。
    if (ctx.depth >= 2 || !text.length || !pool.length) {
        return null;
    }
    const at = Math.max(0, seg.indexOf(text[0]));
    const inner: Ctx = {...ctx, depth: ctx.depth + 1, input: text, anchorCache: new Map()};
    let best: Candidate | null = null;
    for (const tpl of pool) {
        const c = matchAt(tpl, text, 0, inner);
        if (c && c.full && c.end >= text.length && (!best || c.score > best.score)) {
            best = c;
        }
    }
    return best ? {...best, start: at, end: at + text.length} : null;
};

interface Fill {
    /** 填上了几个槽。 */
    filled: number;
    /** 这一截里有多少字真派上了用场。 */
    used: number;
    /** 真正吃到了这一截的第几个字 —— 后面的还给别人。 */
    end: number;
}

/** 两段字之间夹的那截，分给中间的几个槽。 */
const assign = (
    seg: string, slots: Array<{index: number; slot: Slot}>,
    values: Map<number, string>, blocks: Map<number, Candidate>, ctx: Ctx
): Fill => {
    let rest = seg;
    let filled = 0;
    let used = 0;
    let end = 0;
    // 条件槽只认布尔积木：整段吃得下就塞进去。
    for (const {index, slot} of slots) {
        if (slot.kind === 'boolean') {
            const inner = wholeBlock(rest, ctx.booleans, ctx);
            if (inner) {
                blocks.set(index, inner);
                used += inner.end - inner.start;
                end = Math.max(end, inner.end);
                rest = '';
                filled++;
            }
        }
    }
    // 菜单和变量先认，它们的字是固定的；认出来就从这截里抠掉。
    for (const {index, slot} of slots) {
        if ((slot.kind === 'menu' || slot.kind === 'variable') && slot.options?.length && !values.has(index)) {
            const hit = findOption(rest, slot.options);
            if (hit) {
                values.set(index, hit.value);
                used += hit.end - hit.start;
                end = Math.max(end, hit.end);
                rest = cut(rest, hit.start, hit.end);
                filled++;
            }
        }
    }
    // 只剩一个值槽、剩下的整截是个算式（「将大小设为大小*2」）：先于取数，不然只取走一个 2。
    const valueSlots = slots.filter(s => !values.has(s.index) && !blocks.has(s.index) &&
        (s.slot.kind === 'number' || s.slot.kind === 'text'));
    if (valueSlots.length === 1) {
        const expr = expressionAt(rest, ctx);
        if (expr) {
            blocks.set(valueSlots[0].index, expr);
            used += expr.end - expr.start;
            end = Math.max(end, expr.end);
            rest = '';
            filled++;
        }
    }
    // 数从后往前取：「你好一」里最后那个数是秒数，前面的是要说的话。
    const numberSlots = slots.filter(s => s.slot.kind === 'number' && !values.has(s.index));
    for (let i = numberSlots.length - 1; i >= 0; i--) {
        const found = findNumbers(rest);
        const last = found[found.length - 1];
        if (!last) {
            break;
        }
        values.set(numberSlots[i].index, numberText(last.value));
        used += last.end - last.start;
        end = Math.max(end, last.end);
        rest = cut(rest, last.start, last.end);
        filled++;
    }
    // 剩下的那截如果整个是一块报告积木，就塞进第一个还空着的值槽。
    const open = slots.filter(s => !values.has(s.index) && !blocks.has(s.index) &&
        (s.slot.kind === 'number' || s.slot.kind === 'text'));
    if (open.length) {
        const inner = wholeBlock(rest, ctx.reporters, ctx);
        if (inner) {
            blocks.set(open[0].index, inner);
            used += inner.end - inner.start;
            end = Math.max(end, inner.end);
            rest = '';
            filled++;
        }
    }
    // 最后剩下的是文字（多个文字槽就按空格分）。
    const textSlots = slots.filter(s => (s.slot.kind === 'text' || s.slot.kind === 'colour') &&
        !values.has(s.index) && !blocks.has(s.index));
    const words = rest.replace(SEPARATORS, '').trim().split(/\s+/).filter(Boolean);
    textSlots.forEach((s, i) => {
        const word = textSlots.length === 1 ? words.join(' ') : words[i];
        if (word) {
            let value = word.replace(/[，,。；;！!？?]+$/, '');
            // 整个词就是个中文数（自制积木的参数是文字槽，「跳三下」的三也该是 3）。
            if (/^[零〇一二两三四五六七八九十百千万点负半]+$/.test(value)) {
                const n = toNumber(value);
                value = n === null ? value : numberText(n);
            }
            values.set(s.index, value);
            used += word.length;
            end = seg.trimEnd().length;
            filled++;
        }
    });
    return {filled, used, end};
};

/** 这个位置上有没有积木能整整齐齐地起头 —— 用来判断文字槽该在哪儿收住。 */
const anchorsAt = (p: number, ctx: Ctx): boolean => {
    const known = ctx.anchorCache.get(p);
    if (known !== undefined) {
        return known;
    }
    let hit = false;
    /*
     * 先按「没有」记上再算。匹配一块积木要问 gapTo / tailEnd 值收在哪儿，那两个又要
     * 回头问这儿有没有积木起头 —— 转回自己身上就死循环了。位置只会往后走，先占个
     * 位子，转回来的那一次当「没有」处理，算完再填真答案。
     */
    ctx.anchorCache.set(p, false);
    for (const tpl of narrowPool(ctx.stacks, ctx.input, p)) {
        if (tpl.literalLength < 2) {
            continue;
        }
        // eslint-disable-next-line @typescript-eslint/no-use-before-define
        const c = matchAt(tpl, ctx.input, p, ctx);
        if (c && c.full) {
            hit = true;
            break;
        }
    }
    ctx.anchorCache.set(p, hit);
    return hit;
};

/** 这儿是不是一块积木的值该收住的地方：句读、连接词、或者外面那块积木的下一段字。 */
interface Breaks {
    /** 句读、硬连接词：这儿一定断。 */
    hard: Uint8Array;
    /** 软连接词的长度（0 = 没有）：后面真起一块积木才断。 */
    soft: Uint8Array;
    /** 控制词：这儿真起一块积木才断。 */
    control: Uint8Array;
}

/**
 * 一句话里每个位置上有没有句读、连接词、控制词。只看字，跟正在试哪块积木无关，
 * 一句话扫一遍就够了 —— 原来每块积木的每个值都从头逐词比一遍，清单几百块时这一项
 * 占了解析的一半以上。
 */
const breakScans = new Map<string, Breaks>();
const breaksOf = (input: string): Breaks => {
    let b = breakScans.get(input);
    if (!b) {
        if (breakScans.size > 200) {
            breakScans.clear();
        }
        const n = input.length;
        b = {hard: new Uint8Array(n), soft: new Uint8Array(n), control: new Uint8Array(n)};
        for (let q = 0; q < n; q++) {
            if (/[，,、。；;！!？?]/.test(input[q]) || HARD_CONNECTORS.some(c => input.startsWith(c, q))) {
                b.hard[q] = 1;
            }
            const soft = SOFT_CONNECTORS.find(c => input.startsWith(c, q));
            b.soft[q] = soft ? soft.length : 0;
            b.control[q] = CONTROL_MARKERS.some(c => input.startsWith(c, q)) ? 1 : 0;
        }
        breakScans.set(input, b);
    }
    return b;
};

const breaksHere = (input: string, q: number, ctx: Ctx): boolean => {
    const b = breaksOf(input);
    if (b.hard[q]) {
        return true;
    }
    if (ctx.stop && input.startsWith(ctx.stop, q)) {
        return true;
    }
    if (b.soft[q]) {
        return anchorsAt(q + b.soft[q], ctx);
    }
    // 控制词：那儿真能起一块积木才算另起一句（见 CONTROL_MARKERS）。
    return b.control[q] === 1 && anchorsAt(q, ctx);
};

/** 条件槽前面的虚词吃掉之后是第几个字（「等待直到…」的「直到」）。 */
const skipFiller = (input: string, pos: number): number => {
    let q = pos;
    while (input[q] === ' ') {
        q++;
    }
    const word = CONDITION_FILLERS.find(c => input.startsWith(c, q));
    return word ? q + word.length : pos;
};

/** 末尾那几个槽吃到哪儿为止：标点、连接词，或者下一块积木明显起头的地方。 */
const tailEnd = (input: string, pos: number, ctx: Ctx): number => {
    let q = pos;
    while (input[q] === ' ') {
        q++;
    }
    for (; q < input.length; q++) {
        if (breaksHere(input, q, ctx)) {
            return q;
        }
        // 空格后面接着一块认得出的积木：文字到此为止（「说你好 移动十步」）。
        if (/\s/.test(input[q]) && anchorsAt(q + 1, ctx)) {
            return q;
        }
    }
    return input.length;
};

/** 这块积木从 p 处起能对上多少；对不上返回 null。 */
const matchAt = (tpl: Template, input: string, p: number, ctx: Ctx): Candidate | null => {
    const values = new Map<number, string>();
    const blocks = new Map<number, Candidate>();
    let pos = p;
    /** 对上的「字」的分量，算覆盖率用。 */
    let hit = 0;
    let missing = 0;
    /** 对上的字在原文里有多长。 */
    let literalChars = 0;
    /** 当值用掉的那些截：一共多长、其中有多少真派上用场。 */
    let valueSpan = 0;
    let valueUsed = 0;
    /** 两段字之间跳过去的字（用户多写的词）。 */
    let gapSkipped = 0;
    let anchored = false;
    let pending: Array<{index: number; slot: Slot}> = [];
    for (let i = 0; i < tpl.head; i++) {
        const part = tpl.parts[i];
        if ('slot' in part) {
            pending.push({index: i, slot: part.slot});
            continue;
        }
        if ('stmt' in part) {
            // head 之前不会有肚子，这一步只是让类型收窄。
            continue;
        }
        // 标记字（问号、x: y:）可以不打；全是标记的积木除外，那时它们就是全部线索。
        const optional = part.soft && tpl.softOptional;
        const found = findLiteral(input, pos, part.core,
            pending.length ? gapTo(input, pos, 24, ctx) : 2);
        if (!found) {
            if (!anchored && !optional) {
                // 还没落脚：开头这段字用户没打（「滑行到x0y0」少了「在 (1) 秒内」）。
                // 只要还没吃掉任何东西，就允许跳过它去够下一段字，按漏字扣分。
                if (pos !== p) {
                    return null;
                }
                missing++;
                continue;
            }
            if (!optional) {
                // 后面的字没打（「等待一」少了「秒」）：允许，扣分。
                missing++;
            }
            continue;
        }
        // 落脚点得就在开头 —— 但前面挂着槽的除外（「◇ = ◇」这种，等号本来就在值后面）。
        if (!anchored && !pending.length && found.start > p + 1) {
            return null;
        }
        anchored = true;
        const region = input.slice(pos, found.start).replace(/\s/g, '');
        if (pending.length) {
            valueSpan += region.length;
            valueUsed += assign(input.slice(pos, found.start), pending, values, blocks, ctx).used;
            pending = [];
        } else {
            // 两段字中间用户多写了点什么（「当**绿旗**被点击」），跳过去，小扣一点。
            gapSkipped += region.length;
        }
        if (!optional) {
            hit += found.hit;
        }
        literalChars += found.len;
        pos = found.start + found.len;
    }
    if (!anchored) {
        return null;
    }
    if (pending.length) {
        if (pending.some(s => s.slot.kind === 'boolean')) {
            // 条件前面的虚词不是积木上的字，吃掉（「等待**直到**碰到边缘」）。
            pos = skipFiller(input, pos);
        }
        const end = tailEnd(input, pos, ctx);
        const fill = assign(input.slice(pos, end), pending, values, blocks, ctx);
        if (fill.filled) {
            const eaten = Math.min(end, pos + fill.end);
            valueSpan += input.slice(pos, eaten).replace(/\s/g, '').length;
            valueUsed += fill.used;
            pos = eaten;
        } else {
            /*
             * 一个值也没填上，就让最后那个槽自己去咬后面的字，咬到哪儿算哪儿 ——
             * 「重复执行直到碰到边缘移动十步」里的条件只该吃掉「碰到边缘」，
             * 剩下的是肚子里的事，整段吞下去肚子就空了。
             */
            const solo = pending.length === 1 ? pending[0] : null;
            const kind = solo?.slot.kind;
            const pool = kind === 'boolean' ? ctx.booleans
                : (kind === 'number' || kind === 'text' ? ctx.reporters : null);
            let start = pos;
            while (input[start] === ' ') {
                start++;
            }
            const inner = solo && pool ? bestBlockAt(input, start, pool, ctx) : null;
            if (solo && inner && inner.end > start) {
                blocks.set(solo.index, inner);
                valueSpan += inner.end - start;
                valueUsed += inner.end - start;
                pos = inner.end;
            }
        }
    }
    // 肚子后面还有字（「否则」）：找得到就加点分，位置留给后面走肚子的那段代码。
    let tailBonus = 0;
    for (let i = tpl.head; i < tpl.parts.length; i++) {
        const part = tpl.parts[i];
        if ('lit' in part && !part.soft && findLiteral(input, pos, part.core, 80)) {
            tailBonus += 6;
        }
    }
    const coverage = Math.min(1, hit / Math.max(1, tpl.literalLength));
    if (coverage < 0.5) {
        return null;
    }
    /*
     * 证据太少的不算数：只对上一个字、而且一个槽也没填上。
     *
     * 「… 的 …」（sensing_of）身上就一个「的」字，打「我的」它就整块跳出来，两个下拉
     * 全是空的，莫名其妙。要么多对上一个字，要么至少有个值真填进去了。
     *
     * 整块就是一个名字的（变量 a、列表 x）除外：那一个字就是它的全部，对上就是整块。
     */
    if (hit < 2 && values.size === 0 && blocks.size === 0 && !tpl.named) {
        return null;
    }
    // 白吃的字：塞给槽、结果没派上用场的那些。这是最常见的错法，扣得最狠。
    const wasted = Math.max(0, valueSpan - valueUsed);
    const full = missing === 0 && coverage >= 1;
    // 覆盖率按字数折价：只有一个字的积木（扩展里的「(60) 秒 转 分钟」）就算
    // 那个字对上了也说明不了什么，不能和对上四个字的平起平坐。
    const weight = 60 + Math.min(tpl.literalLength, 8) * 5;
    /*
     * 槽里塞进一整块积木，是很强的证据：那一截字从头到尾都对上了另一块积木。
     * 给得少了就压不过「只认前半截、后面不管」的那种 —— 「我的变量大于50」会被读成
     * 光秃秃一个变量，后面三个字丢掉。
     */
    const score = coverage * weight + Math.min(hit, 12) * 2 +
        Math.min(literalChars + valueUsed, 14) * 2 - missing * 18 +
        values.size * 4 + blocks.size * 16 + tailBonus - gapSkipped * 3 - wasted * 8;
    return {
        template: tpl, values, blocks, start: p, end: pos, score, full,
        detail: {coverage, weight, hit, missing, literalChars, valueUsed, gapSkipped, wasted,
            values: values.size, blocks: blocks.size, tailBonus}
    };
};

const skipSeparators = (input: string, p: number, depth: number): {p: number; stop: boolean} => {
    let q = p;
    for (;;) {
        const m = input.slice(q).match(SEPARATORS);
        if (m) {
            q += m[0].length;
        }
        const word = CONNECTORS.find(c => input.startsWith(c, q));
        if (!word) {
            return {p: q, stop: false};
        }
        if (depth > 0 && BREAKERS.includes(word)) {
            // 肚子里碰到「然后」：肚子结束，这个词留给外面那层消化。
            return {p: q, stop: true};
        }
        q += word.length;
    }
};

/** 报告块 / 停止全部这种：后面接不上东西了。 */
const takesNext = (tpl: Template): boolean =>
    tpl.shape === 'hat' || tpl.shape === 'stack' || tpl.shape === 'c';

/**
 * 这一段话开头的几个候选。
 *
 * 除了从 p 起，还试着往后跳几个字 —— 「如果碰到边缘就反弹」跳过「如果」才是那块真正
 * 的积木。跳一个字扣一点分，所以只有整块字都对上的才跳得赢原地匹配的。
 */
const candidatesAt = (input: string, p: number, ctx: Ctx, top: boolean, strict: boolean): Candidate[] => {
    const best = new Map<string, Candidate>();
    const pool = top ? ctx.allTemplates : ctx.stacks;
    if (top) {
        // 整句就是一个算式：直接给出拆好的那棵运算积木（「按键d被按下-按键a被按下*5」）。
        const end = tailEnd(input, p, ctx);
        const expr = expressionAt(input.slice(p, end), ctx);
        if (expr) {
            best.set(expr.template.key, {...expr, start: p + expr.start, end: p + expr.end});
        }
    }
    for (let skip = 0; skip <= MAX_SKIP && p + skip < input.length; skip++) {
        if (skip > 0 && /[\s，,、。；;]/.test(input[p + skip - 1])) {
            continue;
        }
        for (const tpl of narrowPool(pool, input, p + skip)) {
            const c = matchAt(tpl, input, p + skip, ctx);
            if (!c || ((skip > 0 || strict) && !c.full)) {
                continue;
            }
            let score = c.score - skip * 14;
            if (!takesNext(tpl)) {
                // 报告块能当一段，但同样对得上时先给能接着往下写的。
                score -= 8;
            }
            const scored = {...c, score};
            const had = best.get(tpl.key);
            if (!had || had.score < score) {
                best.set(tpl.key, scored);
            }
        }
    }
    return [...best.values()].sort((a, b) =>
        b.score - a.score || a.template.literalLength - b.template.literalLength);
};

const parseSequence = (
    input: string, p: number, depth: number, ctx: Ctx, pins: Map<number, string>,
    counter: {n: number}, stopWord?: string
): {nodes: Node[]; end: number} => {
    const nodes: Node[] = [];
    // 前面有认不出的字被跳过了：接下来这块必须对得严丝合缝，不然什么都能凑上来。
    let drifted = false;
    while (p < input.length) {
        if (Date.now() > ctx.deadline) {
            break;
        }
        const skipped = skipSeparators(input, p, depth);
        p = skipped.p;
        if (skipped.stop || p >= input.length) {
            break;
        }
        if (stopWord && literalAt(input, p, stopWord)) {
            break;
        }
        const all = candidatesAt(input, p, ctx, nodes.length === 0 && depth === 0, drifted);
        if (!all.length) {
            // 认不出的字跳过去，别卡死；后面也许还有认得的。
            p += 1;
            drifted = true;
            continue;
        }
        drifted = false;
        const clause = counter.n++;
        const pinned = pins.get(clause);
        const best = (pinned && all.find(c => c.template.key === pinned)) || all[0];
        const node: Node = {...best, all: all.slice(0, MAX_CANDIDATES), bodies: []};
        p = best.end;
        // 肚子、和夹在肚子中间的字（「否则」），按 parts 的顺序接着走。
        for (let i = best.template.head; i < best.template.parts.length; i++) {
            const part = best.template.parts[i];
            if ('stmt' in part) {
                const next = best.template.parts.slice(i + 1)
                    .find(x => 'lit' in x && !x.soft) as Literal | undefined;
                const inner = next?.core ? {...ctx, stop: next.core} : ctx;
                const body = parseSequence(input, p, depth + 1, inner, pins, counter, next?.core);
                node.bodies.push(body.nodes);
                p = body.end;
            } else if ('lit' in part && !part.soft) {
                const from = skipSeparators(input, p, 0).p;
                const found = literalAt(input, from, part.core);
                if (found) {
                    p = from + found.len;
                }
            }
        }
        nodes.push(node);
        if (!takesNext(best.template)) {
            // 后面接不上了，剩下的话不再拆 —— 拆了也放不进这一串。
            break;
        }
    }
    return {nodes, end: p};
};

/**
 * 整句 → 积木树。pins 是用户手动换过候选的：第几段 → 积木的 key。
 */
export const parseSentence = (
    text: string, templates: Template[], pins: Map<number, string> = new Map()
): Node[] => {
    const input = lower(text);
    if (!input.trim()) {
        return [];
    }
    const stacks = templates.filter(t => t.shape !== 'reporter' && t.shape !== 'boolean');
    const reporters = templates.filter(t => t.shape === 'reporter');
    const booleans = templates.filter(t => t.shape === 'boolean');
    const ctx: Ctx = {
        stacks,
        reporters,
        booleans,
        allTemplates: templates,
        depth: 0,
        anchorCache: new Map(),
        wholeCache: new Map(),
        input,
        deadline: Date.now() + 120
    };
    const nodes = parseSequence(input, 0, 0, ctx, pins, {n: 0}).nodes;
    // 一句话都拆不出来：多半不是在「说」一句话，而是在搜词（#222：打「帧」找「以每秒 30 帧运行」）。
    if (!nodes.length) {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define
        return searchNodes(input, templates, pins);
    }
    // 单个纯关键词（没有填槽、没有肚子）：把包含该关键词的子串候选也补进「也可以是」，
    // 避免搜「文字」「如果」时只显示少数短积木而漏掉更长或含前缀的扩展积木（#735）。
    if (nodes.length === 1 && nodes[0].bodies.length === 0 &&
        nodes[0].values.size === 0 && nodes[0].blocks.size === 0) {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define
        const extra = searchCandidates(input, templates);
        if (extra.length) {
            const seen = new Set(nodes[0].all.map(c => c.template.key));
            const merged = [...nodes[0].all];
            for (const c of extra) {
                if (!seen.has(c.template.key)) {
                    seen.add(c.template.key);
                    merged.push(c);
                    if (merged.length >= MAX_CANDIDATES) {
                        break;
                    }
                }
            }
            const pinned = pins.get(0);
            const best = (pinned && merged.find(c => c.template.key === pinned)) || nodes[0];
            return [{...best, all: merged, bodies: []}];
        }
    }
    return nodes;
};

/**
 * 关键词搜索：积木上（含变量 / 自制积木的名字）任何位置含有这几个字就算。
 *
 * 句子解析要求从积木的**头一个字**起对，而且只对上一个字不算数（免得「的」冒出满屏候选），
 * 所以打一个出现在积木中间的字（「帧」「运行」）永远是「没认出来」。这里放宽成子串：
 * 原文、全拼、首字母都行，开头对上的、占得多的排前面。整句解析零结果时直接用它；
 * 单个纯关键词查询时也会把它的结果补在句子解析候选后面（#735）。
 */
const searchCandidates = (input: string, templates: Template[]): Candidate[] => {
    const query = input.replace(/\s+/g, '');
    if (!query) {
        return [];
    }
    const latin = /^[a-z0-9]+$/.test(query);
    const found: Candidate[] = [];
    for (const tpl of templates) {
        const text = lower(tpl.parts.map(p => ('lit' in p ? p.core : '')).join(''));
        if (!text) {
            continue;
        }
        let at = text.indexOf(query);
        let bonus = 0;
        if (at < 0 && latin && hasHan(text)) {
            const sp = spell(text);
            at = sp.full.indexOf(query);
            if (at < 0) {
                at = sp.initials.indexOf(query);
            }
            bonus = -10;
        }
        if (at < 0) {
            continue;
        }
        const score = 40 + bonus + (at === 0 ? 20 : 0) + (query.length / text.length) * 30 + (tpl.named ? 8 : 0);
        found.push({
            template: tpl, values: new Map(), blocks: new Map(), start: 0, end: input.length,
            score, full: false
        });
    }
    found.sort((a, b) => b.score - a.score || a.template.literalLength - b.template.literalLength);
    return found.slice(0, MAX_CANDIDATES);
};

const searchNodes = (input: string, templates: Template[], pins: Map<number, string>): Node[] => {
    const all = searchCandidates(input, templates);
    if (!all.length) {
        return [];
    }
    const pinned = pins.get(0);
    const best = (pinned && all.find(c => c.template.key === pinned)) || all[0];
    return [{...best, all, bodies: []}];
};

/** 调匹配用：某句话在开头能对上哪些积木，各是怎么算出来的分。 */
export const explain = (text: string, templates: Template[]): Candidate[] => {
    const input = lower(text);
    const stacks = templates.filter(t => t.shape !== 'reporter' && t.shape !== 'boolean');
    const reporters = templates.filter(t => t.shape === 'reporter');
    const booleans = templates.filter(t => t.shape === 'boolean');
    const ctx: Ctx = {
        stacks,
        reporters,
        booleans,
        allTemplates: templates,
        depth: 0,
        anchorCache: new Map(),
        wholeCache: new Map(),
        input,
        deadline: Date.now() + 120
    };
    return candidatesAt(input, 0, ctx, true, false);
};

/** 树摊平成段的顺序（和 pins 的编号一致）。 */
export const flatten = (nodes: Node[]): Node[] => {
    const out: Node[] = [];
    const walk = (list: Node[]): void => {
        for (const n of list) {
            out.push(n);
            n.bodies.forEach(walk);
        }
    };
    walk(nodes);
    return out;
};
