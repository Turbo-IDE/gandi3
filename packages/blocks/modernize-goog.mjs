/**
 * 把 core 里那些被新版闭包库删掉的 goog 老 API 换成原生写法。
 *
 * 2023 版闭包库删了 goog.isString / goog.isFunction 这一批(它们本来就只是
 * typeof 的包装)。core 是 2019 年的代码,还在用,于是新编译出来的包一跑就
 * "goog.isString is not a function"。这里按原实现逐一换掉:
 *
 *   goog.isString(x)        typeof x == 'string'
 *   goog.isNumber(x)        typeof x == 'number'
 *   goog.isBoolean(x)       typeof x == 'boolean'
 *   goog.isFunction(x)      typeof x == 'function'
 *   goog.isArray(x)         Array.isArray(x)
 *   goog.isDef(x)           x !== undefined
 *   goog.isDefAndNotNull(x) x != null
 *   goog.isNull(x)          x === null
 *   goog.isObject(x)        原版是「typeof 为 object 且非 null,或为 function」
 *
 * 参数可能是任意表达式(带括号、函数调用),所以是按括号配对切出来的,不是正则
 * 硬啃。
 *
 * 用法: node modernize-goog.mjs [--dry]
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dry = process.argv.includes('--dry');

/** 从 `goog.isX(` 的左括号处出发,配对出参数文本和右括号位置。 */
const argOf = (src, open) => {
    let depth = 0;
    for (let i = open; i < src.length; i++) {
        const ch = src[i];
        if (ch === '(') {
            depth++;
        } else if (ch === ')') {
            depth--;
            if (depth === 0) {
                return {arg: src.slice(open + 1, i).trim(), end: i};
            }
        } else if (ch === '"' || ch === "'") {
            // 跳过字符串,别把里面的括号算进去。
            const quote = ch;
            i++;
            while (i < src.length && src[i] !== quote) {
                if (src[i] === '\\') {
                    i++;
                }
                i++;
            }
        }
    }
    return null;
};

/** 需要加括号吗:参数不是简单标识符/属性访问/调用时,包一层更安全。 */
const wrap = (arg) => (/^[\w$.[\]'"]+$/.test(arg) || /^[\w$.]+\([^()]*\)$/.test(arg)
    ? arg : `(${arg})`);

/*
 * 换出来的整个表达式都要用括号包住。
 *
 * 这些调用常出现在 `!goog.isBoolean(x)` 这种位置。裸着换成
 * `!typeof x == 'boolean'`,`!` 的优先级比 `==` 高,会被读成
 * `(!typeof x) == 'boolean'` —— 恒假,而且不报错,是最难查的那种坏法。
 */
const RULES = {
    'goog.isString': (a) => `(typeof ${wrap(a)} == 'string')`,
    'goog.isNumber': (a) => `(typeof ${wrap(a)} == 'number')`,
    'goog.isBoolean': (a) => `(typeof ${wrap(a)} == 'boolean')`,
    'goog.isFunction': (a) => `(typeof ${wrap(a)} == 'function')`,
    'goog.isArray': (a) => `Array.isArray(${a})`,
    /*
     * goog.mixin(target, source) 就是把 source 自己的属性拷到 target 上。
     * Object.assign 的行为一致(都只拷可枚举的自有属性)。
     */
    'goog.mixin': (a) => `Object.assign(${a})`,
    'goog.isDef': (a) => `(${wrap(a)} !== undefined)`,
    'goog.isDefAndNotNull': (a) => `(${wrap(a)} != null)`,
    'goog.isNull': (a) => `(${wrap(a)} === null)`,
    // 原版:goog.isObject 对 function 也返回 true。
    'goog.isObject': (a) => {
        const v = wrap(a);
        return `(typeof ${v} == 'object' && ${v} !== null || typeof ${v} == 'function')`;
    }
};

const names = Object.keys(RULES).sort((a, b) => b.length - a.length);
const files = fs.readdirSync(path.join(here, 'core'))
    .filter(f => f.endsWith('.js'))
    .map(f => path.join(here, 'core', f));

let touched = 0;
let total = 0;
for (const file of files) {
    let src = fs.readFileSync(file, 'utf8');
    const before = src;
    let n = 0;
    // 一直换到没有为止(嵌套的情况:isObject(x) && isFunction(x.f))。
    for (;;) {
        let hit = false;
        for (const name of names) {
            const at = src.indexOf(`${name}(`);
            if (at < 0) {
                continue;
            }
            const parsed = argOf(src, at + name.length);
            if (!parsed) {
                continue;
            }
            src = src.slice(0, at) + RULES[name](parsed.arg) + src.slice(parsed.end + 1);
            hit = true;
            n++;
            break;
        }
        if (!hit) {
            break;
        }
    }
    if (src !== before) {
        touched++;
        total += n;
        console.log(`${path.basename(file)}: ${n} 处`);
        if (!dry) {
            fs.writeFileSync(file, src, 'utf8');
        }
    }
}
console.log(`\n${dry ? '(试跑) ' : ''}共 ${touched} 个文件, ${total} 处`);
