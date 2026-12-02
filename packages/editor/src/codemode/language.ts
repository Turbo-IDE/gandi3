/**
 * 代码模式的语言 `gandi-dsl`：词法着色、语言配置和 PageDoc 语言服务。
 *
 * 不借 JavaScript 那一套：TS 语言服务会把 `when`、`motion` 这些全标成「未定义」，还要为它起一个 6 MB 的 worker。
 * DSL 的诊断只认 DSL 编译器；languageServices 注册补全、签名、文字悬停、安全修复、格式化、大纲与折叠。
 */

import {DSL_CATEGORY_TOKENS} from '@/themes/editors';
import {registerDslServices} from './languageServices';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export const DSL_LANGUAGE = 'gandi-dsl';

const KEYWORDS = ['const', 'let', 'if', 'else', 'while', 'for', 'of', 'in', 'return', 'break', 'continue', 'true', 'false',
    'null', 'undefined', 'new', 'function', 'typeof'];

/** 顶层的构造：自制积木定义、代码框、游离注释、声明用的作用域 */
const BUILTINS = ['define', 'frame', 'comment', 'broadcast', 'stage', 'sprite', 'repeat', 'repeatUntil', 'wait', 'waitUntil', 'stop',
    'random', 'raw', 'Boolean', 'Math'];

export const registerDsl = (monaco: Any): void => {
    registerDslServices(monaco, DSL_LANGUAGE);
    if (monaco.languages.getLanguages().some((item: {id: string}) => item.id === DSL_LANGUAGE)) {
        return;
    }
    monaco.languages.register({id: DSL_LANGUAGE, aliases: ['Gandi DSL']});
    monaco.languages.setLanguageConfiguration(DSL_LANGUAGE, {
        comments: {lineComment: '//', blockComment: ['/*', '*/']},
        brackets: [['{', '}'], ['[', ']'], ['(', ')']],
        autoClosingPairs: [
            {open: '{', close: '}'},
            {open: '[', close: ']'},
            {open: '(', close: ')'},
            {open: '"', close: '"', notIn: ['string', 'comment']},
            {open: '\'', close: '\'', notIn: ['string', 'comment']},
            {open: '`', close: '`', notIn: ['string', 'comment']},
            {open: '/**', close: ' */', notIn: ['string']}
        ],
        surroundingPairs: [{open: '{', close: '}'}, {open: '[', close: ']'}, {open: '(', close: ')'},
            {open: '"', close: '"'}, {open: '\'', close: '\''}, {open: '`', close: '`'}],
        // 中文标识符算一个词：双击选中、Ctrl+←→ 按词走
        wordPattern: /(-?\d*\.\d\w*)|([^\s`~!@#%^&*()\-=+[{\]}\\|;:'",.<>/?]+)/g,
        indentationRules: {
            increaseIndentPattern: /^.*(\{[^}"'`]*|\([^)"'`]*|\[[^\]"'`]*)$/,
            decreaseIndentPattern: /^\s*[})\]].*$/
        },
        onEnterRules: [{
            // 积木注释里换行接着写 ` * `
            beforeText: /^\s*\/\*\*(?!\/)([^*]|\*(?!\/))*$/,
            action: {indentAction: monaco.languages.IndentAction.None, appendText: ' * '}
        }],
        // 折叠按缩进算：一段脚本（帽子的回调、define、frame）正好是一个折叠区
        folding: {offSide: false}
    });
    monaco.languages.setMonarchTokensProvider(DSL_LANGUAGE, {
        defaultToken: '',
        tokenPostfix: '.gandi-dsl',
        unicode: true,
        keywords: KEYWORDS,
        builtins: BUILTINS,
        brackets: [
            {open: '{', close: '}', token: 'delimiter.curly'},
            {open: '[', close: ']', token: 'delimiter.square'},
            {open: '(', close: ')', token: 'delimiter.parenthesis'}
        ],
        escapes: /\\(?:[abfnrtv\\"'`$]|x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|u\{[0-9A-Fa-f]+\})/,
        ident: /[\p{L}_$][\p{L}\p{N}_$]*/u,
        tokenizer: {
            root: [
                // 脚本前的标记：@id("…") @warp @collapsed @at(…)
                [/@[A-Za-z_]\w*/, 'annotation'],
                // call["跳 %n"](…)：自制积木的调用
                [/(call)(?=\s*\[)/, 'gcat-call'],
                // 分类.名字：前缀按类别着色，名字是函数名。一类一条规则：分组动作里的记号名不能用 $1 现拼。
                // 只有内置分类着色：扩展的前缀（扩展 id）和变量长得一样（`L.push(…)`），词法上分不出来，不着色比着错色好
                ...Object.keys(DSL_CATEGORY_TOKENS).map(category => [
                    `(${category})(\\.)(@ident)(?=\\s*\\()`, [`gcat-${category}`, 'delimiter', 'entity.name.function']
                ]),
                [/(@ident)(\.)(@ident)(?=\s*\()/, ['identifier', 'delimiter', 'entity.name.function']],
                [/@ident(?=\s*\()/, {
                    cases: {
                        '@keywords': 'keyword',
                        '@builtins': 'keyword.builtin',
                        '@default': 'entity.name.function'
                    }
                }],
                [/@ident/, {
                    cases: {
                        '@keywords': 'keyword',
                        '@builtins': 'keyword.builtin',
                        '@default': 'identifier'
                    }
                }],
                {include: '@whitespace'},
                [/[{}()[\]]/, '@brackets'],
                [/=>/, 'keyword.operator'],
                [/0[xX][0-9a-fA-F]+/, 'number.hex'],
                [/\d+(\.\d+)?([eE][-+]?\d+)?/, 'number'],
                [/\.\d+([eE][-+]?\d+)?/, 'number'],
                [/[;,.]/, 'delimiter'],
                [/[<>=!+\-*/%&|^~?:]+/, 'operator'],
                [/"([^"\\]|\\.)*$/, 'string.invalid'],
                [/'([^'\\]|\\.)*$/, 'string.invalid'],
                [/"/, 'string', '@stringDouble'],
                [/'/, 'string', '@stringSingle'],
                [/`/, 'string', '@stringTemplate']
            ],
            whitespace: [
                [/[ \t\r\n]+/, ''],
                // /** … */ 是积木注释（会存进作品），和普通注释分开着色
                [/\/\*\*(?!\/)/, 'comment.doc', '@docComment'],
                [/\/\*/, 'comment', '@comment'],
                [/\/\/.*$/, 'comment']
            ],
            comment: [
                [/[^/*]+/, 'comment'],
                [/\*\//, 'comment', '@pop'],
                [/[/*]/, 'comment']
            ],
            docComment: [
                [/[^/*]+/, 'comment.doc'],
                [/\*\//, 'comment.doc', '@pop'],
                [/[/*]/, 'comment.doc']
            ],
            stringDouble: [
                [/[^\\"]+/, 'string'],
                [/@escapes/, 'string.escape'],
                [/\\./, 'string.escape.invalid'],
                [/"/, 'string', '@pop']
            ],
            stringSingle: [
                [/[^\\']+/, 'string'],
                [/@escapes/, 'string.escape'],
                [/\\./, 'string.escape.invalid'],
                [/'/, 'string', '@pop']
            ],
            stringTemplate: [
                [/\$\{/, {token: 'delimiter.bracket', next: '@templateExpression'}],
                [/[^\\`$]+/, 'string'],
                [/@escapes/, 'string.escape'],
                [/\\./, 'string.escape.invalid'],
                [/\$/, 'string'],
                [/`/, 'string', '@pop']
            ],
            templateExpression: [
                [/\}/, {token: 'delimiter.bracket', next: '@pop'}],
                {include: 'root'}
            ]
        }
    });
};
