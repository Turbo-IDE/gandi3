/**
 * 把硬编码的中文改写成 `t()`。
 *
 * ```sh
 * node scripts/i18n-migrate.mjs src/files          # 改一个目录
 * node scripts/i18n-migrate.mjs src/files --dry    # 只看会改成什么样
 * ```
 *
 * 改的是**字节**不是 AST：按位置从后往前替换，别的地方一个字符都不动。用打印器重新
 * 输出整个文件会把四百个文件的格式和注释排布全搅一遍，那种 diff 没法审。
 *
 * ## 四种写法
 *
 * | 原来 | 改成 |
 * |:--|:--|
 * | `'新建作品'` | `t('新建作品')` |
 * | `title="上传"` | `title={t('上传')}` |
 * | `<div>确定</div>` | `<div>{t('确定')}</div>` |
 * | `` `已打开 ${f.name}` `` | `t('已打开 {name}', {name: f.name})` |
 *
 * ## JSX 里文字和变量混排
 *
 * ```jsx
 * <span>共 {n} 项</span>
 * ```
 *
 * 拆成「共」和「项」两条去翻是错的 —— 英文是 `{n} items`，语序反过来，两条各自翻完
 * 拼不出一句话。所以**整段合成一条**：`t('共 {n} 项', {n})`。只有孩子里夹着别的标签
 * （`<b>粗</b>`）时才退回逐段翻，那种情况少。
 *
 * ## 模块顶层的表
 *
 * `const TOOLS = [{name: '选择'}]` 在 import 时就定死，`t()` 写进去切语言也不会变。
 * 这些地方改成 `tm()`（运行时原样返回，只是标记要翻译），并在报告里单独列出来 ——
 * 还得有人去它**显示的地方**补一个 `t(tool.name)`，那一步机器判断不了。
 */

import fs from 'node:fs';
import ts from 'typescript';
import {
    HAN, listFiles, parse, quote, isDisplayText, isModuleLevel, ignoresFile, translatorNames,
    isLiteralTyped, isTextual
} from './i18n-lib.mjs';

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const roots = args.filter(a => !a.startsWith('--'));
if (!roots.length) {
    console.error('要改哪儿？ node scripts/i18n-migrate.mjs src/files [--dry]');
    process.exit(1);
}

/* ---------------- 模板串的洞怎么起名 ---------------- */

/**
 * `${file.name}` → `name`，`${x}` → `x`，复杂的 → `p1`。
 *
 * 名字要能看懂：译者看到 `已打开 {name}` 知道那里会填一个名字，看到 `{p1}` 就只能猜。
 */
const nameFor = (expr, used) => {
    let base = '';
    if (ts.isIdentifier(expr)) {
        base = expr.text;
    } else if (ts.isPropertyAccessExpression(expr)) {
        base = expr.name.text;
    }
    base = base.replace(/[^A-Za-z0-9_]/g, '');
    if (!base || /^[0-9]/.test(base) || base === '_') {
        base = 'p';
    }
    let name = base;
    let n = 1;
    while (used.has(name)) {
        name = `${base}${++n}`;
    }
    used.add(name);
    return name;
};

/** 模板串 → [消息, 参数对象的源码]。 */
const fromTemplate = (node, src) => {
    const used = new Set();
    let message = node.head.text;
    const params = [];
    for (const span of node.templateSpans) {
        const expr = span.expression;
        const text = src.slice(expr.getStart(), expr.getEnd());
        const name = nameFor(expr, used);
        message += `{${name}}`;
        // `{name}` 和 `name` 一样时写短的（对象的简写）
        params.push(name === text ? name : `${name}: ${text}`);
        message += span.literal.text;
    }
    return [message, params.length ? `, {${params.join(', ')}}` : ''];
};

/* ---------------- JSX 的孩子 ---------------- */

/**
 * 这一段孩子能不能合成一条消息。
 *
 * 不能合的两种：里面夹着别的标签（`<b>粗</b>`），或者夹着一个**求出来不是字**的
 * 表达式（图标元素）。后者要问类型才知道，见 isTextual。
 */
const flattenable = (children, sf) => {
    let hasHan = false;
    for (const c of children) {
        if (ts.isJsxText(c)) {
            if (HAN.test(c.text)) {
                hasHan = true;
            }
        } else if (ts.isJsxExpression(c)) {
            // `{/* 注释 */}` 和空的 `{}` 不算内容
            if (!c.expression) {
                continue;
            }
            if (ts.isStringLiteral(c.expression) || ts.isNoSubstitutionTemplateLiteral(c.expression)) {
                continue;
            }
            if (!isTextual(c.expression, sf)) {
                return false;
            }
        } else {
            return false;
        }
    }
    return hasHan;
};

/**
 * `共 {n} 项` 这样一整段孩子 → 一次 `t()` 调用。
 *
 * 返回 null 表示这段不该合（没有中文、或者夹着标签）。
 */
const fromChildren = (children, src, sf) => {
    if (!flattenable(children, sf)) {
        return null;
    }
    const used = new Set();
    let message = '';
    const params = [];
    for (const c of children) {
        if (ts.isJsxText(c)) {
            // JSX 里的换行和缩进在页面上只算一个空格，按这个规则压平
            message += c.text.replace(/\s*\n\s*/g, ' ');
        } else if (ts.isJsxExpression(c) && c.expression) {
            const expr = c.expression;
            // 纯字符串的那种 {'确定'} 直接并进正文
            if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
                message += expr.text;
                continue;
            }
            const text = src.slice(expr.getStart(), expr.getEnd());
            const name = nameFor(expr, used);
            message += `{${name}}`;
            params.push(name === text ? name : `${name}: ${text}`);
        }
    }
    const trimmed = message.trim();
    if (!trimmed || !HAN.test(trimmed)) {
        return null;
    }
    return [trimmed, params.length ? `, {${params.join(', ')}}` : ''];
};

/* ---------------- 重名 ---------------- */

/**
 * 这个文件里已经有叫 `t` 的东西了吗。
 *
 * 这个代码库里 `t` 常用来指「一个角色（target）」—— 105 个文件里有。直接
 * `import {t}` 会被局部的那个遮住，生成的 `t('舞台')` 就变成了去调那个对象，
 * **运行时当场崩**，而 tsc 只会说一句「导入没用到」，很容易放过去。撞了就改个名导入。
 */
const declaredNames = sf => {
    const names = new Set();
    const visit = node => {
        if ((ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node) ||
            ts.isImportSpecifier(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
            node.name && ts.isIdentifier(node.name)) {
            names.add(node.name.text);
        }
        if (ts.isImportClause(node) && node.name) {
            names.add(node.name.text);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return names;
};

/** 没被占用的那个名字。 */
const freeName = (taken, wanted) => {
    const upper = wanted[0].toUpperCase() + wanted.slice(1);
    for (const name of [wanted, 'i18n' + upper, wanted + '18n']) {
        if (!taken.has(name)) {
            return name;
        }
    }
    return wanted + '_';
};

/* ---------------- 改一个文件 ---------------- */

const migrate = (file) => {
    const src = fs.readFileSync(file, 'utf8');
    if (ignoresFile(src)) {
        return null;
    }
    const sf = parse(file, src);
    // 已经翻过的不再包一层：这个脚本要能重复跑。
    const translators = translatorNames(sf);
    const taken = declaredNames(sf);
    const T = freeName(taken, 't');
    const TM = freeName(taken, 'tm');
    /** 要改的地方：{start, end, text}，最后从后往前贴回去。 */
    const edits = [];
    /** 顶层的那些（改成了 tm），要人接着处理。 */
    const marks = [];
    /** 类型上是「几选一」的，原样留着，也要人接着处理。 */
    const typed = [];
    let usesT = false;
    let usesTm = false;

    /** 这一段是不是已经被外层的 JSX 合并处理掉了。 */
    const covered = [];
    const isCovered = node =>
        covered.some(([s, e]) => node.getStart(sf) >= s && node.getEnd() <= e);

    const call = (node, message, tail = '') => {
        const top = isModuleLevel(node);
        if (top) {
            usesTm = true;
            marks.push({line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, message});
            return `${TM}(${quote(message)})`;
        }
        usesT = true;
        return `${T}(${quote(message)}${tail})`;
    };

    const visit = node => {
        // 先看 JSX 元素：整段孩子合成一条，比逐个文本节点翻更对
        if (ts.isJsxElement(node) && !isCovered(node)) {
            const children = node.children;
            const made = fromChildren(children, src, sf);
            if (made) {
                const first = children[0];
                const last = children[children.length - 1];
                const start = first.getStart(sf);
                const end = last.getEnd();
                const [message, tail] = made;
                // 原样留住两头的空白：JSX 里 `<b>字</b> 后面` 的那个空格是有意义的
                const lead = src.slice(start).match(/^\s*/)[0];
                const trail = src.slice(0, end).match(/\s*$/)[0];
                edits.push({
                    start, end,
                    text: `${lead}{${call(node.openingElement, message, tail)}}${trail}`
                });
                covered.push([start, end]);
                ts.forEachChild(node.openingElement, visit);
                return;
            }
        }

        if (isCovered(node)) {
            ts.forEachChild(node, visit);
            return;
        }

        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
            if (HAN.test(node.text) && isDisplayText(node, sf, translators)) {
                if (isLiteralTyped(node, sf)) {
                    // 它同时是某个联合类型的值，动了就编译不过（见 isLiteralTyped）
                    typed.push({
                        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
                        message: node.text
                    });
                    ts.forEachChild(node, visit);
                    return;
                }
                const inAttr = node.parent && ts.isJsxAttribute(node.parent);
                const made = call(node, node.text);
                edits.push({
                    start: node.getStart(sf),
                    end: node.getEnd(),
                    text: inAttr ? `{${made}}` : made
                });
            }
        } else if (ts.isTemplateExpression(node)) {
            const whole = node.head.text + node.templateSpans.map(s => s.literal.text).join('');
            if (HAN.test(whole) && isDisplayText(node, sf, translators)) {
                // 洞里塞的不是字（元素、对象）时，包成 t() 只会得到 [object Object]
                if (!node.templateSpans.every(s => isTextual(s.expression, sf))) {
                    typed.push({
                        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
                        message: whole.slice(0, 40)
                    });
                    ts.forEachChild(node, visit);
                    return;
                }
                const [message, tail] = fromTemplate(node, src);
                const inAttr = node.parent && ts.isJsxAttribute(node.parent);
                const made = call(node, message, tail);
                edits.push({
                    start: node.getStart(sf),
                    end: node.getEnd(),
                    text: inAttr ? `{${made}}` : made
                });
                // 洞里的表达式本身可能还有中文，照常往下走
                node.templateSpans.forEach(s => ts.forEachChild(s.expression, visit));
                return;
            }
        } else if (ts.isJsxText(node)) {
            if (HAN.test(node.text)) {
                // 空白按**源码里的原样**算：JsxText 的 getStart() 会跳过开头的空白，
                // 拿 node.text 去算等于把那段空白又插一遍，页面上多出一个空行。
                const start = node.getStart(sf);
                const end = node.getEnd();
                const raw = src.slice(start, end);
                const lead = raw.match(/^\s*/)[0];
                const trail = raw.match(/\s*$/)[0];
                // 一句话写成好几行是为了源码好看，页面上它们之间只是一个空格。
                const message = raw.trim().replace(/\s*\n\s*/g, ' ');
                edits.push({start, end, text: `${lead}{${call(node, message)}}${trail}`});
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);

    if (!edits.length) {
        return null;
    }

    // 从后往前贴，前面的位置才不会被挪动
    edits.sort((a, b) => b.start - a.start);
    let out = src;
    let last = Infinity;
    for (const e of edits) {
        // 嵌套时外层已经改过了，里层跳过
        if (e.end > last) {
            continue;
        }
        out = out.slice(0, e.start) + e.text + out.slice(e.end);
        last = e.start;
    }

    // 补 import
    const want = [
        usesT && (T === 't' ? 't' : 't as ' + T),
        usesTm && (TM === 'tm' ? 'tm' : 'tm as ' + TM)
    ].filter(Boolean);
    if (want.length && !/from '@\/i18n'/.test(out)) {
        const imports = sf.statements.filter(ts.isImportDeclaration);
        const line = `import {${want.join(', ')}} from '@/i18n';\n`;
        if (imports.length) {
            const at = imports[imports.length - 1].getEnd();
            // 位置是在原文里算的，但 import 都在文件开头，前面没有改动，偏移仍然有效
            out = out.slice(0, at) + '\n' + line.trimEnd() + out.slice(at);
        } else {
            out = line + out;
        }
    } else if (want.length) {
        // 已经有 i18n 的 import：把缺的名字加进去
        out = out.replace(/import \{([^}]*)\} from '@\/i18n';/, (m, names) => {
            const have = new Set(names.split(',').map(s => s.trim()).filter(Boolean));
            want.forEach(w => have.add(w));
            return `import {${[...have].join(', ')}} from '@/i18n';`;
        });
    }

    return {out, count: edits.length, marks, typed};
};

/* ---------------- 跑 ---------------- */

let files = 0;
let total = 0;
const allMarks = [];
const allTyped = [];

for (const root of roots) {
    for (const file of listFiles(root)) {
        const result = migrate(file);
        if (!result) {
            continue;
        }
        files++;
        total += result.count;
        if (result.marks.length) {
            allMarks.push([file, result.marks]);
        }
        if (result.typed.length) {
            allTyped.push([file, result.typed]);
        }
        if (dry) {
            console.log(`--- ${file}  ${result.count} 处`);
        } else {
            fs.writeFileSync(file, result.out);
        }
    }
}

console.log(`${dry ? '（只看不改）' : ''}改了 ${total} 处，${files} 个文件`);
if (allTyped.length) {
    const n = allTyped.reduce((s, [, m]) => s + m.length, 0);
    console.log(`\n${n} 处没动：它们同时是某个联合类型的值（比如 \`group: '编辑器' | '应用'\`），`);
    console.log('包进 t() 会编译不过，而且按它分组的代码换语言后会对不上。翻译要在显示它的地方做：');
    for (const [file, marks] of allTyped) {
        console.log(`  ${file}`);
        marks.slice(0, 5).forEach(m => console.log(`    :${m.line} ${m.message.slice(0, 40)}`));
        if (marks.length > 5) {
            console.log(`    … 还有 ${marks.length - 5} 处`);
        }
    }
}
if (allMarks.length) {
    const n = allMarks.reduce((s, [, m]) => s + m.length, 0);
    console.log(`\n其中 ${n} 处在模块顶层，已改成 tm()（运行时原样返回）。`);
    console.log('这些要有人去它显示的地方补一个 t(…)，不然切语言时它们还是中文：');
    for (const [file, marks] of allMarks) {
        console.log(`  ${file}`);
        marks.slice(0, 6).forEach(m => console.log(`    :${m.line} ${m.message.slice(0, 40)}`));
        if (marks.length > 6) {
            console.log(`    … 还有 ${marks.length - 6} 处`);
        }
    }
}
