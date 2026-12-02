const Cast = require('../util/cast.js');
const MathUtil = require('../util/math-util.js');
const CoreMath = require('../util/core-math.js');
const {
    joinInputCount,
    joinInputName,
    variadicCount,
    variadicInputName,
    operatorFieldName,
    ARITH_OPCODE,
    COMPARE_OPCODE,
    LOGIC_OPCODE,
    ARITH_DEFAULT_OP,
    COMPARE_DEFAULT_OP,
    LOGIC_DEFAULT_OP,
    readCount
} = require('../util/extensible-blocks.js');

/**
 * 比较下拉里每个运算符怎么判。
 *
 * ≥ / ≤ 原版没有对应的积木，存档降级时写成「不成立(a<b)」「不成立(a>b)」
 * （见 util/extensible-blocks），跑起来这里直接判，不必绕那一层。
 */
const COMPARE_TEST = {
    '>': order => order > 0,
    '<': order => order < 0,
    '=': order => order === 0,
    '≥': order => order >= 0,
    '≤': order => order <= 0,
    '≠': order => order !== 0
};

/**
 * 三元积木有几条带条件的分支。没有 mutation 的就是一条。
 * @param {object|undefined} mutation 积木的 mutation。
 * @returns {number} 分支数。
 */
const ternaryBranchCount = mutation => readCount(mutation, 'items', 1, 1);

class Scratch3OperatorsBlocks {
    constructor (runtime) {
        /**
         * The runtime instantiating this block package.
         * @type {Runtime}
         */
        this.runtime = runtime;
    }

    /**
     * Retrieve the block primitives implemented by this package.
     * @return {object.<string, Function>} Mapping of opcode to Function.
     */
    getPrimitives () {
        return {
            operator_add: this.add,
            operator_subtract: this.subtract,
            operator_multiply: this.multiply,
            operator_divide: this.divide,
            operator_lt: this.lt,
            operator_equals: this.equals,
            operator_gt: this.gt,
            operator_and: this.and,
            operator_or: this.or,
            operator_not: this.not,
            operator_random: this.random,
            operator_join: this.join,
            operator_letter_of: this.letterOf,
            operator_length: this.length,
            operator_contains: this.contains,
            operator_mod: this.mod,
            operator_round: this.round,
            operator_mathop: this.mathop,
            operator_arithmetic: this.arithmetic,
            operator_compare: this.compare,
            operator_logic: this.logic,
            operator_power: this.power,
            operator_strictequals: this.strictEquals,
            operator_roundto: this.roundTo,
            operator_ternary: this.ternary,
            // 原版增强第二批（反馈 #597），算法在 util/core-math.js，编译器调同一份
            operator_sign: args => CoreMath.sign(Cast.toNumber(args.NUM)),
            operator_clamp: args => CoreMath.clamp(Cast.toNumber(args.NUM), Cast.toNumber(args.MIN), Cast.toNumber(args.MAX)),
            operator_maprange: args => CoreMath.mapRange(Cast.toNumber(args.NUM), Cast.toNumber(args.FROM_LOW),
                Cast.toNumber(args.FROM_HIGH), Cast.toNumber(args.TO_LOW), Cast.toNumber(args.TO_HIGH)),
            operator_log: args => CoreMath.logBase(Cast.toNumber(args.NUM), Cast.toNumber(args.BASE)),
            operator_nthroot: args => CoreMath.nthRoot(Cast.toNumber(args.N), Cast.toNumber(args.NUM)),
            operator_pi: () => Math.PI,
            operator_e: () => Math.E
        };
    }

    /**
     * 可变元数积木的操作数，按序号一个个取。
     *
     * 不按 `Object.keys(args)` 遍历：args 的键序来自 fields 和 inputs 的枚举顺序，
     * 实际大概率是对的，但没有任何东西保证它。
     *
     * @param {object} args 积木的输入，外加白送的 mutation。
     * @param {string} opcode 积木的 opcode。
     * @returns {!Array} 操作数，长度就是槽数。
     */
    _operands (args, opcode) {
        const count = variadicCount(opcode, args.mutation);
        const out = [];
        for (let i = 1; i <= count; i++) {
            out.push(args[variadicInputName(opcode, i)]);
        }
        return out;
    }

    /**
     * 带下拉的算术，**从左往右**算，没有优先级。
     *
     * 2 + 3 × 4 是 20 不是 14 —— 所见即所得，而且和降级出来的嵌套结构完全一致，
     * 拿原版打开算出来的是同一个数。
     *
     * @param {object} args 积木的输入，外加白送的 mutation。
     * @returns {number} 结果。
     */
    arithmetic (args) {
        const values = this._operands(args, ARITH_OPCODE);
        let result = Cast.toNumber(values[0]);
        for (let i = 1; i < values.length; i++) {
            const right = Cast.toNumber(values[i]);
            // 读不到字段就按默认值，四处（这里、编译器、降级、编辑器）用的是同一个。
            switch (args[operatorFieldName(i)] || ARITH_DEFAULT_OP) {
            case '-': result -= right; break;
            case '*': result *= right; break;
            case '/': result /= right; break;
            case '^': result = Math.pow(result, right); break;
            default: result += right; break;
            }
        }
        return result;
    }

    /**
     * 带下拉的比较，三个以上操作数是**链式**的。
     *
     * `a > b > c` 就是 `(a > b) 且 (b > c)`，相邻的每一对都得成立。另一种读法
     * （左到右嵌套成 `(a>b) > c`）是拿布尔值和数字比大小，在 Scratch 里没意义。
     *
     * @param {object} args 积木的输入，外加白送的 mutation。
     * @returns {boolean} 每一对都成立才是真。
     */
    compare (args) {
        const values = this._operands(args, COMPARE_OPCODE);
        for (let i = 1; i < values.length; i++) {
            const op = args[operatorFieldName(i)] || COMPARE_DEFAULT_OP;
            let ok;
            if (op === '≡') {
                // 区分大小写的等于要看原值，不是看 compare 给的先后
                ok = Cast.strictEquals(values[i - 1], values[i]);
            } else {
                const order = Cast.compare(values[i - 1], values[i]);
                ok = COMPARE_TEST[op] ? COMPARE_TEST[op](order) : order > 0;
            }
            if (!ok) {
                return false;
            }
        }
        return true;
    }

    /**
     * 乘方。带下拉的算术积木里的 `^` 存档时落到这块隐藏积木上（原版没有乘方），
     * 读回来又收成下拉的一格，所以平时见不到它。
     * @param {object} args 积木的输入。
     * @returns {number} NUM1 的 NUM2 次方。
     */
    power (args) {
        return Math.pow(Cast.toNumber(args.NUM1), Cast.toNumber(args.NUM2));
    }

    /**
     * 区分大小写的等于。比较下拉里的 `≡` 存档时落到这块隐藏积木上。
     * @param {object} args 积木的输入。
     * @returns {boolean} 相等。
     */
    strictEquals (args) {
        return Cast.strictEquals(args.OPERAND1, args.OPERAND2);
    }

    /**
     * 将 () 四舍五入到 () 位小数。
     * @param {object} args 积木的输入。
     * @returns {number} 结果。
     */
    roundTo (args) {
        return Cast.roundTo(Cast.toNumber(args.NUM), Cast.toNumber(args.DIGITS));
    }

    /**
     * 如果 <> 那么 () 否则 ()。
     *
     * 解释器这条路上两边都已经算过了（Scratch 先求所有 input 再调积木），编译器只在
     * 两边都没有副作用时才只算一边，见 irgen 的 operator_ternary。
     * @param {object} args 积木的输入。
     * @returns {*} 选中的那一边。
     */
    ternary (args) {
        // 「否则如果」的条数在 mutation 的 items 上（带条件的分支数，含第一条），见
        // gandi-gui src/blocks/ternaryBlock.ts。第 i 条是 CONDITIONi / THENi。
        const count = ternaryBranchCount(args.mutation);
        let value = args.ELSE;
        for (let i = 1; i <= count; i++) {
            if (Cast.toBoolean(args[i === 1 ? 'CONDITION' : `CONDITION${i}`])) {
                value = args[i === 1 ? 'THEN' : `THEN${i}`];
                break;
            }
        }
        // 缺了的 input 在这里是 undefined，编译器 irgen 把它当常量 0，对齐成 0
        return (typeof value === 'undefined' || value === null) ? 0 : value;
    }

    add (args) {
        return Cast.toNumber(args.NUM1) + Cast.toNumber(args.NUM2);
    }

    subtract (args) {
        return Cast.toNumber(args.NUM1) - Cast.toNumber(args.NUM2);
    }

    multiply (args) {
        return Cast.toNumber(args.NUM1) * Cast.toNumber(args.NUM2);
    }

    divide (args) {
        return Cast.toNumber(args.NUM1) / Cast.toNumber(args.NUM2);
    }

    lt (args) {
        return Cast.compare(args.OPERAND1, args.OPERAND2) < 0;
    }

    equals (args) {
        return Cast.compare(args.OPERAND1, args.OPERAND2) === 0;
    }

    gt (args) {
        return Cast.compare(args.OPERAND1, args.OPERAND2) > 0;
    }

    and (args) {
        return Cast.toBoolean(args.OPERAND1) && Cast.toBoolean(args.OPERAND2);
    }

    or (args) {
        return Cast.toBoolean(args.OPERAND1) || Cast.toBoolean(args.OPERAND2);
    }

    /**
     * 带下拉的与/或，**从左往右**算，没有优先级。
     *
     * `a 与 b 或 c` 是 `(a 与 b) 或 c`，和算术那块一致。
     *
     * 解释器这条路上所有操作数都已经算完了 —— Scratch 把 input 全求值之后才调到
     * 这里，没法像编译出来的代码那样短路。原版的两操作数「与」本来也是这样。
     *
     * @param {object} args 积木的输入，外加白送的 mutation。
     * @returns {boolean} 结果。
     */
    logic (args) {
        const values = this._operands(args, LOGIC_OPCODE);
        let result = Cast.toBoolean(values[0]);
        for (let i = 1; i < values.length; i++) {
            const right = Cast.toBoolean(values[i]);
            // 读不到字段就按默认值，四处（这里、编译器、降级、编辑器）用的是同一个。
            if ((args[operatorFieldName(i)] || LOGIC_DEFAULT_OP) === '|') {
                result = result || right;
            } else {
                result = result && right;
            }
        }
        return result;
    }

    not (args) {
        return !Cast.toBoolean(args.OPERAND);
    }

    random (args) {
        return this._random(args.FROM, args.TO);
    }
    _random (from, to) { // used by compiler
        const nFrom = Cast.toNumber(from);
        const nTo = Cast.toNumber(to);
        const low = nFrom <= nTo ? nFrom : nTo;
        const high = nFrom <= nTo ? nTo : nFrom;
        if (low === high) return low;
        // If both arguments are ints, truncate the result to an int.
        if (Cast.isInt(from) && Cast.isInt(to)) {
            return low + Math.floor(Math.random() * ((high + 1) - low));
        }
        return (Math.random() * (high - low)) + low;
    }

    /**
     * 连接。格子数可变，见 util/extensible-blocks。
     *
     * 不按 `Object.keys(args)` 遍历：args 的键序来自 fields 和 inputs 的枚举顺
     * 序，实际大概率是对的，但没有任何东西保证它。按序号一个个取才是确定的。
     *
     * 缺的格子按空串算 —— `Cast.toString(undefined)` 是字符串 `"undefined"`，
     * 直接丢进去会凭空多出一段字。
     *
     * @param {object} args 积木的输入，外加白送的 mutation。
     * @returns {string} 各格子首尾相接。
     */
    join (args) {
        const count = joinInputCount(args.mutation);
        let result = '';
        for (let i = 1; i <= count; i++) {
            const value = args[joinInputName(i)];
            result += (typeof value === 'undefined' || value === null) ? '' : Cast.toString(value);
        }
        return result;
    }

    letterOf (args) {
        const index = Cast.toNumber(args.LETTER) - 1;
        const str = Cast.toString(args.STRING);
        // Out of bounds?
        if (index < 0 || index >= str.length) {
            return '';
        }
        return str.charAt(index);
    }

    length (args) {
        return Cast.toString(args.STRING).length;
    }

    contains (args) {
        const format = function (string) {
            return Cast.toString(string).toLowerCase();
        };
        return format(args.STRING1).includes(format(args.STRING2));
    }

    mod (args) {
        const n = Cast.toNumber(args.NUM1);
        const modulus = Cast.toNumber(args.NUM2);
        let result = n % modulus;
        // Scratch mod uses floored division instead of truncated division.
        if (result / modulus < 0) result += modulus;
        return result;
    }

    round (args) {
        return Math.round(Cast.toNumber(args.NUM));
    }

    mathop (args) {
        const operator = Cast.toString(args.OPERATOR).toLowerCase();
        const n = Cast.toNumber(args.NUM);
        switch (operator) {
        case 'abs': return Math.abs(n);
        case 'floor': return Math.floor(n);
        case 'ceiling': return Math.ceil(n);
        case 'sqrt': return Math.sqrt(n);
        case 'sin': return Math.round(Math.sin((Math.PI * n) / 180) * 1e10) / 1e10;
        case 'cos': return Math.round(Math.cos((Math.PI * n) / 180) * 1e10) / 1e10;
        case 'tan': return MathUtil.tan(n);
        case 'asin': return (Math.asin(n) * 180) / Math.PI;
        case 'acos': return (Math.acos(n) * 180) / Math.PI;
        case 'atan': return (Math.atan(n) * 180) / Math.PI;
        case 'ln': return Math.log(n);
        case 'log': return Math.log(n) / Math.LN10;
        case 'e ^': return Math.exp(n);
        case '10 ^': return Math.pow(10, n);
        }
        return 0;
    }
}

module.exports = Scratch3OperatorsBlocks;
