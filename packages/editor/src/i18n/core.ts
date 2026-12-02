/**
 * 界面文案的多语言。
 *
 * ## 为什么中文原文就是键
 *
 * 这个编辑器是中文写起来的，界面上五千多条文案散在四百个文件里。给它们一条条起
 * `panel.sprites.upload` 这样的键，要先编五千个名字，而且代码读起来不再知道界面上
 * 写的是什么 —— 「这里显示 `t('panel.sprites.upload')`」得跳到语言包里才看得懂。
 *
 * 所以**中文原文就是键**：`t('上传造型')`。好处是三条：
 *
 * - 代码照旧读得懂，中文开发者不用改变习惯；
 * - 翻译缺了就退回中文，永远是一句通顺的话，不会露出 `panel.sprites.upload`；
 * - 五千条文案是机器搬的，不用人编名字。
 *
 * 代价是中文原文改了、翻译就对不上（退回中文，不会出错，但得重翻那一条）。提取脚本
 * 会把「语言包里有、源码里已经没有」的条目列出来，就是提醒这件事。
 *
 * ## 同形不同义
 *
 * 「关闭」在对话框上是 Close、在开关上是 Off。这种撞车的给第二个参数一个 `_`：
 *
 * ```ts
 * t('关闭')                 // 对话框：Close
 * t('关闭', {_: '开关'})     // 开关：Off
 * ```
 *
 * 语言包里的键是 `关闭开关`（gettext 的写法），查不到就退回没有语境的那条。
 *
 * ## 模块顶层的常量表
 *
 * `const TOOLS = [{name: '选择'}]` 这种表在 import 的那一刻就定死了，`t()` 写在里面，
 * 切语言不会跟着变。这些地方**保持中文原样**，只在拿出来显示的地方套一层 `t(tool.name)`
 * —— 中文原文就是键，所以对变量调用一样查得到。为了让提取脚本知道这些字要翻译，
 * 在表里用 {@link tm} 标一下（它在运行时就是原样返回）。
 *
 * ## 切换语言
 *
 * `t()` 返回的是普通字符串，不是响应式对象，所以切语言时整棵 React 树会重挂一次
 * （见 `I18nBoundary`）。布局、设置、作品本身都不在 React 状态里（分别在 localStorage
 * 和 VM 里），重挂丢不掉东西。切语言是低频操作，为它给五千个调用点各挂一个订阅不划算。
 */

/** 语言代码。和 Scratch 的一致（积木和扩展的语言包按这个查）。 */
export type LocaleCode = string;

/** 一份语言包：中文原文 → 译文。 */
export type Messages = Record<string, string>;

/** 语境分隔符，和 gettext 一样用 EOT。 */
const CTX = '\u0004';

/** 当前语言。默认中文 —— 源码里的原文就是中文，不用加载任何东西。 */
let locale: LocaleCode = 'zh-cn';

/** 当前语言包。中文时是空的：查不到就用键本身，而键就是中文原文。 */
let messages: Messages = {};

/**
 * 外加的词条：语言代码 → 译文表。
 *
 * 引擎扩展（光照 / 粒子 / 物理）界面上的字是扩展自己报上来的，宿主的提取脚本扫不到它们，
 * 硬抄进语言包会被当成没人用的词条。所以扩展把自己那一半的译文交过来（{@link addMessages}），
 * 放在这张表里：语言包里查不到时再查它。碰撞页那几个命令式画的 js 文件也走这条路。
 */
const extras: Record<LocaleCode, Messages> = {};

const listeners = new Set<(locale: LocaleCode) => void>();

export const getLocale = (): LocaleCode => locale;

/** 语言变了就叫一声。返回取消订阅的函数。 */
export const onLocaleChanged = (fn: (locale: LocaleCode) => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/**
 * 换一份语言包。
 *
 * 装载（按语言代码找到 JSON）是 {@link ./locales} 的事，这里只管换和广播 —— 核心这一层
 * 不碰网络也不碰文件，测试里直接喂一个对象就能跑。
 */
export const applyMessages = (next: LocaleCode, table: Messages): void => {
    if (locale === next && messages === table) {
        return;
    }
    locale = next;
    messages = table;
    listeners.forEach(fn => fn(next));
};

/**
 * 交一批外加的词条（中文原文 → 这门语言的译文）。同一个键后交的盖先交的。
 *
 * 不广播：交词条的时候（扩展刚装上）用到这些字的界面还没画出来。
 */
export const addMessages = (code: LocaleCode, table: Messages): void => {
    const key = code.toLowerCase();
    extras[key] = {...extras[key], ...table};
};

/** 当前语言的外加词条：先按整个代码找，再按语言找（en-gb → en）。中文没有，原文就是键。 */
const extrasNow = (): Messages | undefined =>
    extras[locale.toLowerCase()] ?? extras[locale.toLowerCase().split('-')[0]];

/* ---------------- 取值 ---------------- */

/**
 * 参数。`_` 是语境（见上面「同形不同义」），别的都是要填进 `{名字}` 的值。
 */
export interface Params {
    _?: string;
    /**
     * `null` 当成空字符串填进去。
     *
     * 界面上「这一项现在没有值」写成 null 的地方很多（`heldName()`、选中的东西）。
     * 不收 null 的话，几百个调用点都得自己写一次 `?? ''`，那是把框架的麻烦推给调用方。
     */
    [name: string]: string | number | null | undefined;
}

const lookup = (key: string, context?: string): string => {
    if (context) {
        const withCtx = messages[`${key}${CTX}${context}`];
        if (withCtx !== undefined) {
            return withCtx;
        }
    }
    const had = messages[key];
    if (had !== undefined) {
        return had;
    }
    const extra = extrasNow()?.[key];
    if (extra !== undefined) {
        return extra;
    }
    /*
     * 键里自带语境的（`tm('音色', '旋钮')` 出来的那种，见 {@link tm}）：查不到就把语境
     * 削掉，退回原文。不然界面上会露出一个不可见的分隔符和「旋钮」两个字。
     */
    const cut = key.indexOf(CTX);
    if (cut !== -1) {
        const plain = key.slice(0, cut);
        return messages[plain] ?? plain;
    }
    return key;
};

/**
 * 一句话，翻译过的。
 *
 * ```ts
 * t('新建作品')
 * t('已打开 {name}', {name: file.name})
 * t('{n} 块积木', {n: 12})
 * ```
 */
export const t = (key: string, params?: Params): string =>
    format(lookup(key, params?._), params);

/**
 * 扩展报上来的一句话，翻译过的：**先查外加的词条**，没有再照 {@link t} 的路走。
 *
 * 同一个中文词在扩展的面板上和在宿主别处可以不是一个意思（物理的身体类型「角色」是 Character，
 * 宿主的「角色」是 Sprite），所以扩展的字以扩展自己交的译文为准。查不到原样退回，
 * 但**别把用户起的名字送进来**：碰巧和哪条词条同名会被翻掉。
 */
export const te = (key: string, params?: Params): string => {
    const table = extrasNow();
    const hit = table && ((params?._ ? table[`${key}${CTX}${params._}`] : undefined) ?? table[key]);
    return hit === undefined ? t(key, params) : format(hit, params);
};

/**
 * 标记一句要翻译的话。
 *
 * 给模块顶层的常量表用：表里存的还是中文（切语言时它不会重新求值），显示的地方再
 * 调 `t()`。有了这个标记，提取脚本才知道这句话要收进语言包。
 *
 * **第二个参数是语境**，给同形不同义的：
 *
 * ```ts
 * const EFFECTS = [{label: tm('音色')}];              // 乐器 → Instrument
 * const KNOBS = [{label: tm('音色', '旋钮')}];        // 效果器上那个旋钮 → Tone
 * ```
 *
 * 带语境时返回的**就是键**（原文 + 分隔符 + 语境），显示的地方照常 `t(x)`：查得到
 * 用带语境那条，查不到削掉语境退回原文，界面上永远看不见分隔符。`t()` 那一头的
 * 语境写法是 `t('音色', {_: '旋钮'})` —— 两条路最后落在同一个键上。
 */
export const tm = (text: string, context?: string): string =>
    (context ? `${text}${CTX}${context}` : text);

/* ---------------- 格式化（ICU 的一个子集） ---------------- */

/**
 * 认四样东西：
 *
 * - `{名字}` —— 填值；
 * - `{n, plural, one {一块} other {# 块}}` —— 复数，`#` 是那个数；
 * - `{性别, select, 男 {他} other {他们}}` —— 按值选一句；
 * - `{n, number}` —— 按当前语言的写法排数字（1,234.5 / 1.234,5 / ١٢٣٤）。
 *
 * 中文没有复数，所以中文原文里几乎不会出现 plural；它是给别的语言的译文用的
 * （`{n} 块` → 英文 `{n, plural, one {# block} other {# blocks}}`）。**分几档由语言自己说了算**：
 * 英文两档、俄语三档（one/few/many）、阿拉伯语六档（zero/one/two/few/many/other），
 * 这里不写死任何一门语言的规矩，问 `Intl.PluralRules` 要 —— 所以加一门新语言时，
 * 译者写几档就有几档，代码一行都不用改。
 *
 * 没写全套 ICU：日期、货币、嵌套的 offset 这些界面上一处都没用到，写了就是四百行
 * 没人走的代码。真需要时再加，别提前造。
 */
export const format = (template: string, params?: Params): string => {
    if (!params || template.indexOf('{') === -1) {
        return template;
    }
    return render(template, params);
};

/** 从 `at` 起读一段 `{...}`，返回里面的内容和收尾的下标。 */
const readBrace = (s: string, at: number): {body: string; end: number} | null => {
    let depth = 0;
    for (let i = at; i < s.length; i++) {
        if (s[i] === '{') {
            depth++;
        } else if (s[i] === '}') {
            depth--;
            if (depth === 0) {
                return {body: s.slice(at + 1, i), end: i + 1};
            }
        }
    }
    return null;
};

/** `one {…} other {…}` 拆成一张表。 */
const readArms = (body: string): Record<string, string> => {
    const arms: Record<string, string> = {};
    let i = 0;
    while (i < body.length) {
        while (i < body.length && /\s/.test(body[i])) {
            i++;
        }
        let name = '';
        while (i < body.length && !/[\s{]/.test(body[i])) {
            name += body[i++];
        }
        while (i < body.length && /\s/.test(body[i])) {
            i++;
        }
        if (body[i] !== '{' || !name) {
            break;
        }
        const arm = readBrace(body, i);
        if (!arm) {
            break;
        }
        arms[name] = arm.body;
        i = arm.end;
    }
    return arms;
};

/** 复数分类。用 Intl，各语言的规则它自己知道，不用我们背。 */
const pluralOf = (n: number): string => {
    try {
        return new Intl.PluralRules(locale).select(n);
    } catch {
        return n === 1 ? 'one' : 'other';
    }
};

const render = (template: string, params: Params): string => {
    let out = '';
    let i = 0;
    while (i < template.length) {
        const ch = template[i];
        if (ch !== '{') {
            out += ch;
            i++;
            continue;
        }
        const block = readBrace(template, i);
        if (!block) {
            // 落单的 `{`：原样留着，别把整句话吃掉。
            out += ch;
            i++;
            continue;
        }
        i = block.end;
        const comma = block.body.indexOf(',');
        if (comma === -1) {
            const value = params[block.body.trim()];
            // 压根没给这个参数：原样留着 `{名字}`，一眼看得出是漏了；
            // 明写了 null 是「此刻没有」，填空。
            out += value === undefined ? `{${block.body}}` : (value === null ? '' : String(value));
            continue;
        }
        const name = block.body.slice(0, comma).trim();
        const rest = block.body.slice(comma + 1);
        const comma2 = rest.indexOf(',');
        const kind = (comma2 === -1 ? rest : rest.slice(0, comma2)).trim();
        const arms = readArms(comma2 === -1 ? '' : rest.slice(comma2 + 1));
        const value = params[name];
        if (kind === 'plural') {
            const n = Number(value ?? 0);
            const arm = arms[`=${n}`] ?? arms[pluralOf(n)] ?? arms.other ?? '';
            out += render(arm.split('#').join(String(n)), params);
        } else if (kind === 'select') {
            const arm = arms[String(value)] ?? arms.other ?? '';
            out += render(arm, params);
        } else if (kind === 'number') {
            // 千分位、小数点在各语言里不一样，交给 Intl。
            const n = Number(value ?? 0);
            try {
                out += new Intl.NumberFormat(locale).format(n);
            } catch {
                out += String(n);
            }
        } else {
            out += String(value ?? '');
        }
    }
    return out;
};
