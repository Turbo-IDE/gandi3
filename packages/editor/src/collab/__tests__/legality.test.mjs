/*
 * 派生（记录 → VM 积木表）的合法性性质测试。随机生成各种不合法的积木记录，拼一遍，检查
 * docs/collaboration/block-legality-design.md §7.1 的几条性质：
 *
 *   I1 合法：每一处连接都符合形状；结构自洽（父子双向指针一致、没有环）
 *   I2 不丢：输入里的每一块非影子积木，输出里都在
 *   I3 确定：打乱记录顺序，结果完全相同
 *   I4 幂等：把结果当记录再拼一遍，结果不变
 *   I5 不误伤：本来合法的积木森林，一处连接都不动
 *   I6 有据可查：被挪成顶层的积木都记了原因（界面据此提示）
 *
 * 形状表是模拟的（真积木库的那张要在浏览器里验，见 probes）。跑法：node src/collab/__tests__/run.mjs
 */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {deriveBlocks, recordsFromVm, setShapeOracle, detachedByLastDerive, stableJson} = require(process.env.COLLAB_ENGINE_BUNDLE);

const S = (previous, next, output, inputs = {}) => ({previous, next, output, inputs});
const val = (check = null) => ({statement: false, check});
const stmt = {statement: true, check: null};
const SHAPES = {
    hat: S(false, true, null, {V: val()}),
    cmd: S(true, true, null, {V: val(), B: val(['Boolean'])}),
    c: S(true, true, null, {COND: val(['Boolean']), SUBSTACK: stmt}),
    ifelse: S(true, true, null, {COND: val(['Boolean']), SUBSTACK: stmt, SUBSTACK2: stmt}),
    forever: S(true, false, null, {SUBSTACK: stmt}),
    stop: S(true, false, null),
    rep: S(false, false, {check: ['String']}, {V: val()}),
    num: S(false, false, {check: ['Number']}),
    bool: S(false, false, {check: ['Boolean']}, {A: val(['Boolean'])}),
    any: S(false, false, {check: null}),
    // 带口的影子（扩展菜单、可拖参数那种）：影子底下还能挂影子
    menu: S(false, false, {check: ['String']}, {M: val()})
};
const OPS = [...Object.keys(SHAPES), 'join', 'mystery'];
const oracle = (op, m) => {
    if (op === 'join') {
        // 可变口数：STRING1..n，n 在 mutation 里
        const n = Number(m?.items ?? 2);
        const inputs = {};
        for (let i = 1; i <= n; i++) inputs[`STRING${i}`] = val();
        return S(false, false, {check: ['String']}, inputs);
    }
    return SHAPES[op] ?? null;
};
setShapeOracle(oracle);

let seed = Number(process.env.LEGALITY_SEED || 20260928);
const rnd = n => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
};
const pick = a => a[rnd(a.length)];
const SLOTS = ['next', 'V', 'B', 'A', 'COND', 'SUBSTACK', 'SUBSTACK2', 'STRING1', 'STRING2', 'STRING3', 'STRING4', 'ZZZ'];

/** 一堆乱七八糟的记录：父积木随便挑，口随便挑，有影子、有环、有不存在的父积木。 */
const randomRecords = n => {
    const ids = Array.from({length: n}, (_, i) => `b${String(i).padStart(3, '0')}`);
    const records = {};
    for (const id of ids) {
        const op = pick(OPS);
        const rec = {op, p: null, s: null};
        if (op === 'join') rec.m = {tagName: 'mutation', children: [], items: String(2 + rnd(3))};
        if ((op === 'num' || op === 'menu') && rnd(2)) rec.sh = 1;
        if (op === 'num') rec.f = {NUM: [String(rnd(100))]};
        if (rnd(5)) {
            rec.p = rnd(20) ? pick(ids) : 'gone';
            rec.s = pick(SLOTS);
            if (rnd(4) === 0) rec.o = String.fromCharCode(97 + rnd(5));
        } else {
            rec.x = rnd(500);
            rec.y = rnd(500);
        }
        records[id] = rec;
    }
    return records;
};

/** 一片本来就合法的森林（按形状表搭出来的）。 */
const legalForest = n => {
    const records = {};
    let k = 0;
    const id = () => `L${String(k++).padStart(3, '0')}`;
    const stack = (depth) => {
        const ids = [];
        const len = 1 + rnd(3);
        for (let i = 0; i < len; i++) {
            const op = pick(['cmd', 'c', 'ifelse']);
            const me = id();
            records[me] = {op, p: ids.length ? ids[ids.length - 1] : null, s: ids.length ? 'next' : null};
            if (depth < 3 && (op === 'c' || op === 'ifelse')) {
                const inner = stack(depth + 1);
                records[inner[0]].p = me;
                records[inner[0]].s = 'SUBSTACK';
                const cond = id();
                records[cond] = {op: 'bool', p: me, s: 'COND'};
            }
            if (op === 'cmd') {
                const sh = id();
                records[sh] = {op: 'num', p: me, s: 'V', sh: 1, f: {NUM: ['1']}};
                if (rnd(2)) {
                    const r = id();
                    records[r] = {op: pick(['rep', 'join', 'any']), p: me, s: 'V'};
                    if (records[r].op === 'join') records[r].m = {tagName: 'mutation', children: [], items: '3'};
                }
            }
            ids.push(me);
        }
        return ids;
    };
    while (k < n) {
        const hat = id();
        records[hat] = {op: 'hat', p: null, s: null, x: rnd(900), y: rnd(900)};
        const body = stack(0);
        records[body[0]].p = hat;
        records[body[0]].s = 'next';
    }
    return records;
};

/** 结构自洽 + 每处连接合法（I1）。返回问题列表。 */
const problems = out => {
    const bad = [];
    const refs = new Map();
    const shape = id => oracle(out[id].opcode, out[id].mutation);
    const ref = (child, from, slot) => {
        if (!child) return;
        if (!out[child]) {
            bad.push(`${from}.${slot} -> missing ${child}`);
            return;
        }
        if (refs.has(child)) bad.push(`${child} referenced twice`);
        refs.set(child, from);
    };
    for (const id in out) {
        const b = out[id];
        ref(b.next, id, 'next');
        if (b.next && out[b.next]) {
            const ps = shape(id);
            const cs = shape(b.next);
            if (ps && !ps.next) bad.push(`${id}(${b.opcode}) has next but cannot`);
            if (cs && !cs.previous) bad.push(`${b.next}(${out[b.next].opcode}) under next but has no previous`);
            if (out[b.next].parent !== id) bad.push(`${b.next}.parent != ${id}`);
        }
        for (const name in b.inputs) {
            const input = b.inputs[name];
            ref(input.block, id, name);
            if (input.shadow && input.shadow !== input.block) ref(input.shadow, id, `${name}(shadow)`);
            const child = input.block && out[input.block];
            if (!child) continue;
            const ps = shape(id);
            const cs = shape(input.block);
            if (b.shadow && !child.shadow) bad.push(`real ${input.block} under shadow ${id}`);
            if (ps) {
                const slot = ps.inputs[name];
                if (!slot) bad.push(`${id}(${b.opcode}) has no input ${name}`);
                else if (cs) {
                    if (slot.statement && (!cs.previous || cs.output)) bad.push(`${input.block} wrong kind in statement ${id}.${name}`);
                    if (!slot.statement && !cs.output) bad.push(`${input.block} wrong kind in value ${id}.${name}`);
                    if (!slot.statement && cs.output && slot.check && cs.output.check &&
                        !slot.check.some(c => cs.output.check.includes(c))) bad.push(`${input.block} type in ${id}.${name}`);
                }
            }
            if (child.parent !== id) bad.push(`${input.block}.parent != ${id}`);
        }
    }
    for (const id in out) {
        const b = out[id];
        if (b.topLevel && b.parent) bad.push(`${id} topLevel with parent`);
        if (!b.topLevel && !b.parent && !(b.shadow)) bad.push(`${id} orphan`);
        const seen = new Set();
        for (let cur = id; cur; cur = out[cur]?.parent) {
            if (seen.has(cur)) {
                bad.push(`cycle at ${id}`);
                break;
            }
            seen.add(cur);
        }
    }
    return bad;
};

const shuffle = records => {
    const keys = Object.keys(records);
    for (let i = keys.length - 1; i > 0; i--) {
        const j = rnd(i + 1);
        [keys[i], keys[j]] = [keys[j], keys[i]];
    }
    return Object.fromEntries(keys.map(k => [k, records[k]]));
};

const ROUNDS = Number(process.env.LEGALITY_ROUNDS || 3000);
let detachedTotal = 0;
for (let round = 0; round < ROUNDS; round++) {
    const records = randomRecords(8 + rnd(40));
    const out = deriveBlocks(records);
    const bad = problems(out);
    assert.deepEqual(bad, [], `I1 round ${round}: ${bad.slice(0, 5).join('; ')}\n${JSON.stringify(records)}`);
    for (const id in records) {
        if (!records[id].sh) assert.ok(out[id], `I2 round ${round}: lost ${id}`);
    }
    const again = deriveBlocks(shuffle(records));
    assert.equal(stableJson(again), stableJson(out), `I3 round ${round}`);
    const detached = detachedByLastDerive();
    for (const id in out) {
        const r = records[id];
        if (!r.sh && r.p && out[id].topLevel) {
            assert.ok(detached.has(id), `I6 round ${round}: ${id} became top-level without a reason`);
        }
    }
    detachedTotal += detached.size;
    const twice = deriveBlocks(recordsFromVm(out));
    assert.equal(stableJson(twice), stableJson(out), `I4 round ${round}`);
}
console.log(`ok   ${ROUNDS} random record sets: legal, nothing lost, deterministic, idempotent (${detachedTotal} detachments)`);

for (let round = 0; round < 500; round++) {
    const records = legalForest(20 + rnd(60));
    const out = deriveBlocks(records);
    assert.deepEqual(problems(out), [], `legal forest round ${round}`);
    for (const id in records) {
        const r = records[id];
        if (!r.p) continue;
        if (r.sh && Object.values(records).some(o => o !== r && o.p === r.p && o.s === r.s && !o.sh)) {
            // 被真积木盖住的影子：VM 里它不在树上（parent 为空），只记在输入口上
            assert.equal(out[r.p].inputs[r.s].shadow, id, `I5 round ${round}: covered shadow ${id} lost`);
            continue;
        }
        assert.equal(out[id].parent, r.p, `I5 round ${round}: ${id} moved`);
    }
    assert.equal(detachedByLastDerive().size, 0, `I5 round ${round}: detached something`);
}
console.log('ok   500 legal forests: no connection touched');

// 几个具体场景
{
    // 六个人同时往一个空 C 口里塞积木：都留在 C 里，依次串起来
    const records = {h: {op: 'hat', p: null, s: null, x: 0, y: 0}, c: {op: 'c', p: 'h', s: 'next'}};
    for (let i = 0; i < 6; i++) records[`u${i}`] = {op: 'cmd', p: 'c', s: 'SUBSTACK'};
    const out = deriveBlocks(records);
    const chain = [];
    for (let cur = out.c.inputs.SUBSTACK.block; cur; cur = out[cur].next) chain.push(cur);
    assert.deepEqual(chain, ['u0', 'u1', 'u2', 'u3', 'u4', 'u5']);
    console.log('ok   six people drop into one empty C at once: all six stay inside, chained');
}
{
    // 连接字符串少了一个口（别人点了 ➖），同时有人往第 4 个口里放了积木：放的那块带着下面整串挪到旁边
    const records = {
        h: {op: 'hat', p: null, s: null, x: 100, y: 100},
        a: {op: 'cmd', p: 'h', s: 'next'},
        j: {op: 'join', p: 'a', s: 'V', m: {tagName: 'mutation', children: [], items: '3'}},
        r: {op: 'rep', p: 'j', s: 'STRING4'},
        rr: {op: 'join', p: 'r', s: 'V', m: {tagName: 'mutation', children: [], items: '2'}}
    };
    const out = deriveBlocks(records);
    assert.equal(out.r.topLevel, true);
    assert.equal(out.rr.parent, 'r', 'the subtree moves with it');
    assert.equal(detachedByLastDerive().get('r'), 'no-input');
    console.log('ok   input removed while someone filled it: the block moves out with its subtree');
}
{
    // 圆形积木被放进六边形口（别人同时把参数改成了布尔）：挪出来；形状未知的积木原样保留
    const records = {
        h: {op: 'hat', p: null, s: null, x: 0, y: 0},
        a: {op: 'cmd', p: 'h', s: 'next'},
        r: {op: 'rep', p: 'a', s: 'B'},
        m: {op: 'mystery', p: 'a', s: 'V'},
        q: {op: 'cmd', p: 'm', s: 'WHATEVER'}
    };
    const out = deriveBlocks(records);
    assert.equal(detachedByLastDerive().get('r'), 'type');
    assert.equal(out.m.parent, 'a');
    assert.equal(out.q.parent, 'm', 'unknown shape keeps its connections');
    console.log('ok   wrong type moves out; unknown shapes keep their connections');
}
{
    // 帽子积木挂在别的积木下面、积木接在「重复执行」下面
    const records = {
        h: {op: 'hat', p: null, s: null, x: 0, y: 0},
        f: {op: 'forever', p: 'h', s: 'next'},
        x: {op: 'cmd', p: 'f', s: 'next'},
        h2: {op: 'hat', p: 'x', s: 'next'}
    };
    const out = deriveBlocks(records);
    assert.equal(out.x.topLevel, true);
    assert.equal(out.h2.topLevel, true);
    assert.notDeepEqual([out.x.x, out.x.y], [out.h2.x, out.h2.y], 'moved-out stacks do not pile up');
    console.log('ok   nothing under a cap, hats never nested, moved-out stacks spread out');
}
setShapeOracle(() => null);
