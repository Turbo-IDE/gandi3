const test = require('tap').test;
const Operators = require('../../src/blocks/scratch3_operators');
const {downgradeBlocks, restoreBlocks} = require('../../src/util/extensible-blocks');

const blocks = new Operators(null);

const GE = '≥';
const LE = '≤';

/**
 * 一块带下拉的比较积木，序列化后的样子。
 *
 * 每个操作数垫一块 text 影子，好在往返之后认得出它们有没有串位。
 *
 * @param {!Array.<string>} ops 中间那几个运算符，一个空隙一个。
 * @returns {object} 积木字典，根的 id 是 'root'。
 */
const buildCompare = function (ops) {
    const count = ops.length + 1;
    const out = {};
    const inputs = {};
    for (let i = 1; i <= count; i++) {
        const id = `sh${i}`;
        out[id] = {
            opcode: 'text',
            next: null,
            parent: 'root',
            inputs: {},
            fields: {TEXT: [`v${i}`, null]},
            shadow: true,
            topLevel: false
        };
        inputs[`OPERAND${i}`] = [1, id];
    }
    const fields = {};
    ops.forEach((op, i) => {
        fields[`OP${i + 1}`] = [op, null];
    });
    out.root = {
        opcode: 'operator_compare',
        next: null,
        parent: null,
        inputs: inputs,
        fields: fields,
        mutation: {tagName: 'mutation', children: [], items: String(count)},
        shadow: false,
        topLevel: true
    };
    return out;
};

/** 这一块比较积木上的运算符，按 OP1、OP2… 的顺序。 */
const opsOf = function (block) {
    return Object.keys(block.fields)
        .filter(name => (/^OP\d+$/).test(name))
        .sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)))
        .map(name => block.fields[name][0]);
};

const one = (args, op) => blocks.compare(
    Object.assign({mutation: {items: '2'}, OP1: op}, args));

test('compare: 五个运算符各判各的', t => {
    t.strictEqual(one({OPERAND1: 4, OPERAND2: 3}, '>'), true);
    t.strictEqual(one({OPERAND1: 3, OPERAND2: 3}, '>'), false);
    t.strictEqual(one({OPERAND1: 2, OPERAND2: 3}, '<'), true);
    t.strictEqual(one({OPERAND1: 3, OPERAND2: 3}, '='), true);

    // ≥ 和 ≤ 原版没有，边界那一下（相等）正是它们和 > < 的全部差别
    t.strictEqual(one({OPERAND1: 3, OPERAND2: 3}, GE), true);
    t.strictEqual(one({OPERAND1: 4, OPERAND2: 3}, GE), true);
    t.strictEqual(one({OPERAND1: 2, OPERAND2: 3}, GE), false);
    t.strictEqual(one({OPERAND1: 3, OPERAND2: 3}, LE), true);
    t.strictEqual(one({OPERAND1: 2, OPERAND2: 3}, LE), true);
    t.strictEqual(one({OPERAND1: 4, OPERAND2: 3}, LE), false);
    t.end();
});

test('compare: 链式比较相邻每一对都要成立', t => {
    const chain = (a, b, c, op1, op2) => blocks.compare({
        mutation: {items: '3'},
        OPERAND1: a, OPERAND2: b, OPERAND3: c,
        OP1: op1, OP2: op2
    });
    t.strictEqual(chain(3, 2, 1, '>', '>'), true);
    t.strictEqual(chain(3, 3, 1, '>', '>'), false);
    t.strictEqual(chain(3, 3, 1, GE, '>'), true);
    t.strictEqual(chain(1, 2, 2, '<', LE), true);
    t.strictEqual(chain(1, 2, 1, '<', LE), false);
    t.end();
});

/*
 * 存出去要拆成原版结构，读回来要收得回原样 —— ≥ / ≤ 在原版里没有对应的积木，降级时
 * 写成「不成立 (a < b)」，所以这一条尤其要往返验一遍：拆得出、拆出来全是原版 opcode、
 * 收回来运算符和块数一个不差。
 */
test('operator_compare: 降级 / 还原往返', t => {
    for (const ops of [['>'], ['<'], ['='], [GE], [LE], ['>', GE], [GE, LE, '<']]) {
        const label = ops.join('');
        const before = buildCompare(ops);
        const want = Object.keys(before).length;

        let n = 0;
        const down = JSON.parse(JSON.stringify(before));
        downgradeBlocks(down, () => `gen${++n}`);

        for (const block of Object.values(down)) {
            t.notMatch(block.opcode, /^operator_(compare|arithmetic|logic)$/,
                `${label}: 降级之后不该剩下非原版的 opcode`);
        }

        const up = JSON.parse(JSON.stringify(down));
        restoreBlocks(up);
        const root = Object.values(up).find(b => b.opcode === 'operator_compare');
        t.ok(root, `${label}: 收得回一块比较积木`);
        t.same(opsOf(root), ops, `${label}: 运算符原样回来`);
        t.strictEqual(Object.keys(up).length, want, `${label}: 块数和出发时一致`);
    }
    t.end();
});
