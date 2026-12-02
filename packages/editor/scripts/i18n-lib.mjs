/**
 * i18n 工具的公用部分：找文件、认中文、用 TypeScript 的 AST 找出该翻译的地方。
 *
 * 三个脚本共用它：
 * - `i18n-extract.mjs` 收集语料，出 `messages.json` 给翻译用；
 * - `i18n-check.mjs` 挡住新写进来的硬编码中文；
 * - `i18n-migrate.mjs` 把已有的硬编码中文改写成 `t()`。
 *
 * 为什么用 AST 而不是正则：要区分「界面上显示的一句话」和「拿来比较的一个值」
 * （`if (name === '舞台')` 翻译了就是逻辑错），还要认出注释、模板串里的洞。这些
 * 正则都分不清，而分不清的代价是悄悄改坏运行时行为。
 */

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export const HAN = /[一-鿿]/;

/** 源码根目录。 */
export const SRC = 'src';

/**
 * 不扫的地方。
 *
 * - `i18n/` 自己：它的文档和示例里当然有中文；
 * - `__cases__.ts`：解析器的测试语料，那些中文是**输入数据**不是界面文案；
 * - `dev/`：只在开发服务器里跑，不进构建。
 */
const SKIP = [
    /^src[\\/]i18n[\\/]/,
    /__cases__\.ts$/,
    /^src[\\/]dev[\\/]/
];

export const listFiles = (root = SRC) => {
    const out = [];
    // 给单个文件也能用：调试和逐文件迁移时省事。
    if (fs.statSync(root).isFile()) {
        return [root.replace(/\\/g, '/')];
    }
    const walk = dir => {
        for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) {
                walk(p);
            } else if (/\.tsx?$/.test(p) && !SKIP.some(re => re.test(p))) {
                out.push(p.replace(/\\/g, '/'));
            }
        }
    };
    walk(root);
    return out;
};

/**
 * 整个文件都不管。
 *
 * 写给「这个文件里的中文是数据，不是话」的地方：快速造句的解析词表（「然后」「接着」、
 * 中文数字）就是这样 —— 它们是**拿来和用户输入比对**的词汇表，翻译成英文这个功能当场
 * 就不认字了。文件顶上写一句 `@i18n-ignore-file` 并说明原因。
 */
export const ignoresFile = text => text.slice(0, 4000).includes('@i18n-ignore-file');

export const parse = (file, text) => ts.createSourceFile(
    file, text, ts.ScriptTarget.Latest, true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
);

/* ---------------- 哪些中文不是界面文案 ---------------- */

/** 调试用的出口：这些函数的参数是给开发者看的，不翻译。 */
const DEBUG_CALLS = new Set(['trace', 'warn', 'error', 'log', 'info', 'debug', 'assert', 'group', 'time', 'timeEnd']);

/** 这些函数的参数是键 / 路径 / 选择器，不是话。 */
const NOT_TEXT_CALLS = new Set([
    'getItem', 'setItem', 'removeItem', 'querySelector', 'querySelectorAll',
    'getAttribute', 'setAttribute', 'matchMedia', 'createElement', 'getElementById',
    'require', 'import'
]);

/**
 * 这个文件里，哪些名字是翻译函数。
 *
 * 不能只认 `t` 和 `tm`：文件里本来就有叫 `t` 的东西时，迁移脚本会改名导入
 * （`import {t as i18nT}`）。直接读 import 语句，谁从 `@/i18n` 来的就算谁。
 */
export const translatorNames = sf => {
    const names = new Set();
    for (const st of sf.statements) {
        if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) {
            continue;
        }
        if (!/(^|\/)i18n$/.test(st.moduleSpecifier.text.replace(/^@\//, ''))) {
            continue;
        }
        const bindings = st.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) {
            for (const el of bindings.elements) {
                const original = (el.propertyName ?? el.name).text;
                if (original === 't' || original === 'tm') {
                    names.add(el.name.text);
                }
            }
        }
    }
    return names;
};

const callName = node => {
    const call = node.expression;
    if (ts.isIdentifier(call)) {
        return call.text;
    }
    if (ts.isPropertyAccessExpression(call)) {
        return call.name.text;
    }
    return '';
};

/**
 * 这个字符串是「显示给人看的一句话」吗。
 *
 * 判否的几条，每一条都对应一种真会出错的写法：
 *
 * - **比较**（`=== '舞台'`、`case '造型':`）：翻了就永远不相等，逻辑当场坏掉。
 * - **对象的键**（`{'造型': 1}`、`x['造型']`）：键是数据结构的一部分，不是话。
 * - **import / require 的路径**。
 * - **调试出口**（`trace('面板建立工作区', …)`）：给开发者看的，翻了反而难查。
 * - **存取键、选择器**（`localStorage.getItem('…')`、`querySelector('…')`）。
 * - **带 `@i18n-ignore` 注释的那一行**：留给判断不了的个例。
 */
export const isDisplayText = (node, sourceFile, translators) => {
    const parent = node.parent;
    if (!parent) {
        return false;
    }
    // 明说不管的
    const text = sourceFile.getFullText();
    const lineStart = sourceFile.getLineStarts()[sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line];
    const lineEnd = text.indexOf('\n', lineStart);
    const line = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd);
    if (line.includes('@i18n-ignore')) {
        return false;
    }

    if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) ||
        ts.isImportTypeNode(parent) || ts.isModuleDeclaration(parent)) {
        return false;
    }
    // 比较
    if (ts.isBinaryExpression(parent)) {
        const op = parent.operatorToken.kind;
        if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
            op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken) {
            return false;
        }
    }
    if (ts.isCaseClause(parent)) {
        return false;
    }
    /*
     * 语境参数本身不是文案：`t('关闭', {_: '开关'})` 里的「开关」是**给译者看的提示**，
     * 它进不了界面。不放过它的话，每加一处语境就多报一条假的硬编码。
     */
    if (ts.isPropertyAssignment(parent) && parent.name.getText(sourceFile) === '_' &&
        parent.parent && ts.isObjectLiteralExpression(parent.parent) &&
        parent.parent.parent && ts.isCallExpression(parent.parent.parent)) {
        return false;
    }
    // 对象的键 / 下标
    if ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) ||
        ts.isEnumMember(parent) || ts.isMethodDeclaration(parent)) && parent.name === node) {
        return false;
    }
    if (ts.isComputedPropertyName(parent) || ts.isElementAccessExpression(parent)) {
        return false;
    }
    if (ts.isLiteralTypeNode(parent)) {
        return false;
    }
    // 调用
    if (ts.isCallExpression(parent)) {
        const name = callName(parent);
        if (DEBUG_CALLS.has(name) || NOT_TEXT_CALLS.has(name)) {
            return false;
        }
        // 已经包在 t() / tm() 里（可能是改过名的，见 translatorNames）
        if (name === 't' || name === 'tm' || translators?.has(name)) {
            return false;
        }
        // includes/startsWith 这些是在找子串，不是在显示
        if (['includes', 'startsWith', 'endsWith', 'indexOf', 'split', 'replace', 'replaceAll', 'match', 'test', 'has', 'get', 'set', 'delete', 'add'].includes(name)) {
            return false;
        }
    }
    // Set/Map 的字面量成员：`new Set(['造型', '声音'])` 是一组值，不是话
    if (ts.isArrayLiteralExpression(parent) && parent.parent && ts.isNewExpression(parent.parent)) {
        return false;
    }
    /*
     * 成段的东西不是一句话。
     *
     * 「新建扩展」那个功能里有一整份 JavaScript 模板（里面的 `'你好 [WHO]'` 是**生成出来的
     * 代码**），整段包进 t() 就成了一条几百字、还带引号和反斜杠的键，既没法翻也没人会翻。
     * 这种成段的文本（换行两次以上）留给人处理：真要翻的话，该翻的是里面那几个词，
     * 不是整块代码。
     */
    const body = ts.isTemplateExpression(node)
        ? node.head.text + node.templateSpans.map(s => s.literal.text).join('')
        : node.text;
    if ((body.match(/\n/g) ?? []).length >= 2) {
        return false;
    }
    return true;
};

/** 在模块顶层（不在任何函数体里）吗 —— 这些在 import 时就定死，切语言不会变。 */
export const isModuleLevel = node => {
    let p = node.parent;
    while (p) {
        if (ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isArrowFunction(p) ||
            ts.isMethodDeclaration(p) || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p) ||
            ts.isConstructorDeclaration(p) || ts.isClassDeclaration(p)) {
            return false;
        }
        p = p.parent;
    }
    return true;
};

/* ---------------- 类型上的约束 ---------------- */

/**
 * 整个工程的类型信息。建一次要十几秒，所以是惰性的、只建一次。
 */
let program = null;
export const typeChecker = () => {
    if (!program) {
        const configPath = ts.findConfigFile('.', ts.sys.fileExists, 'tsconfig.json');
        const config = ts.readConfigFile(configPath, ts.sys.readFile);
        const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(configPath));
        program = ts.createProgram(parsed.fileNames, parsed.options);
    }
    return {program, checker: program.getTypeChecker()};
};

/**
 * 这个字符串的类型是「固定几选一」吗。
 *
 * `group: '编辑器' | '应用' | '其它'` 里的 `'编辑器'` 既是显示出来的字，**又是这个
 * 联合类型的一个值**。包进 `t()` 之后类型就只是 `string`，编译不过；就算硬转过去，
 * 按它分组的代码也会在换语言之后全部对不上。
 *
 * 这种地方**原样留着**，翻译要在显示它的那一处做。这里认出来，迁移脚本好把它们
 * 单独列成一张待办。
 */
export const isLiteralTyped = (node, sourceFile) => {
    let checker;
    try {
        ({checker} = typeChecker());
    } catch {
        return false;
    }
    const file = program.getSourceFile(path.resolve(sourceFile.fileName).replace(/\\/g, '/')) ??
        program.getSourceFile(sourceFile.fileName);
    if (!file) {
        return false;
    }
    // 位置一样的那个节点（两棵树是分别 parse 的，不能直接拿 node 去问）
    const at = findAt(file, node.getStart(sourceFile));
    if (!at) {
        return false;
    }
    const type = checker.getContextualType(at);
    if (!type) {
        return false;
    }
    const parts = type.isUnion() ? type.types : [type];
    return parts.some(p => p.isStringLiteral());
};

/** 在另一棵语法树里，按位置找同一个字符串字面量。 */
const findAt = (file, pos) => {
    let hit = null;
    const visit = node => {
        if (node.getStart(file) > pos || node.getEnd() < pos) {
            return;
        }
        if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
            node.getStart(file) === pos) {
            hit = node;
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return hit;
};

/**
 * 这个表达式求出来是「能当字」的东西吗（字符串、数字）。
 *
 * `<button>{icons.import}导入</button>` 里的 `icons.import` 是一个 **React 元素**。
 * 把它当参数塞进 `t('{import}导入')` 是错的：`t()` 出的是字符串，元素进去只会变成
 * `[object Object]`，而且类型也过不了。拿类型检查器问一句就分得清。
 *
 * 问不到类型（没建起 program、位置对不上）时返回 false —— 宁可不合并，也不要合错。
 */
export const isTextual = (expr, sourceFile) => {
    let checker;
    try {
        ({checker} = typeChecker());
    } catch {
        return false;
    }
    const file = program.getSourceFile(path.resolve(sourceFile.fileName).replace(/\\/g, '/')) ??
        program.getSourceFile(sourceFile.fileName);
    if (!file) {
        return false;
    }
    const at = findExprAt(file, expr.getStart(sourceFile), expr.getEnd());
    if (!at) {
        return false;
    }
    const type = checker.getTypeAtLocation(at);
    const parts = type.isUnion() ? type.types : [type];
    const ok = ts.TypeFlags.String | ts.TypeFlags.Number | ts.TypeFlags.StringLiteral |
        ts.TypeFlags.NumberLiteral | ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike |
        ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Any;
    return parts.every(p => (p.flags & ok) !== 0);
};

/** 在另一棵语法树里，按起止位置找同一个表达式。 */
const findExprAt = (file, start, end) => {
    let hit = null;
    const visit = node => {
        if (node.getStart(file) > start || node.getEnd() < end) {
            return;
        }
        if (node.getStart(file) === start && node.getEnd() === end) {
            hit = node;
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return hit;
};

/* ---------------- 扫一个文件 ---------------- */

/**
 * 找出一个文件里所有该翻译的地方。
 *
 * 返回的每一项都带原文、在文件里的起止位置和种类，改写和统计都用它。
 * `kind`：
 * - `string` 普通字符串字面量
 * - `template` 带 `${}` 的模板串
 * - `jsx` JSX 里的文本
 * - `attr` JSX 属性上的字符串
 */
export const findText = (file, text) => {
    if (ignoresFile(text)) {
        return {sf: null, found: []};
    }
    const sf = parse(file, text);
    const translators = translatorNames(sf);
    const found = [];

    const visit = node => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
            if (HAN.test(node.text) && isDisplayText(node, sf, translators)) {
                const inAttr = node.parent && ts.isJsxAttribute(node.parent);
                found.push({
                    kind: inAttr ? 'attr' : 'string',
                    message: node.text,
                    start: node.getStart(sf),
                    end: node.getEnd(),
                    moduleLevel: isModuleLevel(node),
                    line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
                });
            }
        } else if (ts.isTemplateExpression(node)) {
            const whole = node.head.text + node.templateSpans.map(s => s.literal.text).join('');
            if (HAN.test(whole) && isDisplayText(node, sf, translators)) {
                found.push({
                    kind: 'template',
                    node,
                    message: whole,
                    start: node.getStart(sf),
                    end: node.getEnd(),
                    moduleLevel: isModuleLevel(node),
                    line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
                });
            }
        } else if (ts.isJsxText(node)) {
            if (HAN.test(node.text)) {
                found.push({
                    kind: 'jsx',
                    message: node.text.trim(),
                    raw: node.text,
                    start: node.getStart(sf),
                    end: node.getEnd(),
                    moduleLevel: false,
                    line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
                });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return {sf, found};
};

/** 已经翻译过的调用：`t('…')` / `tm('…')`，提取语料要靠它。 */
export const findCalls = (file, text) => {
    const sf = parse(file, text);
    // 改过名的也要认（`import {t as i18nT}`）：文件里本来有叫 t 的东西时迁移脚本会改名，
    // 只认字面的 t / tm 会把一百多个文件的文案整个漏掉。
    const translators = translatorNames(sf);
    const out = [];
    const visit = node => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
            (node.expression.text === 't' || node.expression.text === 'tm' ||
                translators.has(node.expression.text))) {
            const first = node.arguments[0];
            if (first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) {
                let context;
                const second = node.arguments[1];
                // tm('音色', '旋钮')：第二个参数直接就是语境
                if (second && (ts.isStringLiteral(second) || ts.isNoSubstitutionTemplateLiteral(second))) {
                    context = second.text;
                }
                if (second && ts.isObjectLiteralExpression(second)) {
                    for (const p of second.properties) {
                        if (ts.isPropertyAssignment(p) && p.name.getText(sf) === '_' &&
                            (ts.isStringLiteral(p.initializer) || ts.isNoSubstitutionTemplateLiteral(p.initializer))) {
                            context = p.initializer.text;
                        }
                    }
                }
                out.push({
                    message: first.text,
                    context,
                    line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
                });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
};

/** 单引号字符串字面量的写法（项目里单双引号都允许，统一出单引号）。 */
export const quote = s => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
