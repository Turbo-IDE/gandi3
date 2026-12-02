// 克隆体频繁建删（粒子特效）那一轮的改动：stopForTarget 走角色自己的线程表、
// 有序数组的两头找和靠前删、disposeTarget 换新数组。每条都和原来的做法逐项对照。
const Runtime = require('../../src/engine/runtime');
const Sprite = require('../../src/sprites/sprite');
const Thread = require('../../src/engine/thread');
const {indexOfFromEnds, removeAt} = require('../../src/util/ordered-array');

const {test} = require('tap');

// 按对象身份逐项比（t.same 会顺着 target 把整个 runtime 深比一遍，慢到分钟级）
const sameItems = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// 固定种子的随机数，失败了能原样复现
const makeRandom = seed => {
    let s = seed;
    return () => {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        return (s >>> 0) / 4294967296;
    };
};

const makeRuntime = () => {
    const rt = new Runtime();
    rt.setCompilerOptions({enabled: false});
    const sprite = new Sprite(null, rt);
    for (const id of ['a', 'b', 'c']) {
        sprite.blocks.createBlock({id, opcode: 'motion_movesteps', topLevel: true, inputs: {}, fields: {}, next: null, parent: null});
    }
    const original = sprite.createClone();
    rt.addTarget(original);
    return {rt, sprite, original};
};

// 原来的 stopForTarget：逐条扫 runtime.threads，返回会被停掉的线程
const expectedStops = (rt, target, exception) => rt.threads.filter(th => th !== exception && th.target === target);

const checkBookkeeping = (t, rt) => {
    if (rt._listedCount !== rt.threads.length) {
        t.fail(`登记数 ${rt._listedCount} 与线程表 ${rt.threads.length} 对不上`);
        return false;
    }
    for (const th of rt.threads) {
        if (!th.listed || !th.target._threads || th.target._threads.indexOf(th) === -1) {
            t.fail('线程表里有一条没登记到它的角色上');
            return false;
        }
    }
    return true;
};

test('stopForTarget 只走角色自己的线程表，停掉的和逐条扫完全一样', t => {
    const random = makeRandom(20261109);
    const {rt, original} = makeRuntime();
    const targets = [original];
    for (let i = 0; i < 12; i++) {
        const clone = original.makeClone();
        rt.addTarget(clone);
        targets.push(clone);
    }
    const pick = arr => arr[Math.floor(random() * arr.length)];
    let checks = 0;
    for (let step = 0; step < 4000; step++) {
        const r = random();
        if (r < 0.35) {
            rt._pushThread(pick(['a', 'b', 'c']), pick(targets));
        } else if (r < 0.45 && rt.threads.length > 0) {
            rt._restartThread(pick(rt.threads));
        } else if (r < 0.55 && rt.threads.length > 0) {
            rt._stopThread(pick(rt.threads));
        } else if (r < 0.62) {
            rt.removeKilledThreads();
        } else if (r < 0.7 && rt.threads.length > 0) {
            // 跑完的线程由 sequencer 收走：照它的做法从表里摘掉
            const done = pick(rt.threads);
            done.status = Thread.STATUS_DONE;
            rt.threads = rt.threads.filter(th => {
                if (th.status !== Thread.STATUS_DONE) return true;
                rt._unlistThread(th);
                return false;
            });
        } else if (r < 0.71) {
            rt.stopAll();
            targets.length = 1;
            for (let i = 0; i < 12; i++) {
                const clone = original.makeClone();
                rt.addTarget(clone);
                targets.push(clone);
            }
        } else {
            const target = pick(targets);
            const exception = random() < 0.3 && rt.threads.length > 0 ? pick(rt.threads) : null;
            const before = new Map(rt.threads.map(th => [th, th.isKilled]));
            const want = new Set(expectedStops(rt, target, exception));
            rt.stopForTarget(target, exception);
            for (const [th, wasKilled] of before) {
                const shouldBeKilled = wasKilled || want.has(th);
                if (th.isKilled !== shouldBeKilled) {
                    t.fail(`第 ${step} 步：线程的停止状态不对（应为 ${shouldBeKilled}）`);
                    t.end();
                    return;
                }
            }
            checks++;
        }
        if (!checkBookkeeping(t, rt)) {
            t.end();
            return;
        }
    }
    t.ok(checks > 500, `对照了 ${checks} 次`);
    t.end();
});

test('有人绕过 _pushThread 往线程表里塞线程时，退回逐条扫', t => {
    const {rt, original} = makeRuntime();
    const clone = original.makeClone();
    rt.addTarget(clone);
    rt._pushThread('a', clone);
    const foreign = new Thread('b');
    foreign.target = clone;
    rt.threads.push(foreign);
    rt.stopForTarget(clone);
    t.ok(foreign.isKilled, '没登记的线程也停掉了');
    t.ok(rt.threads.every(th => th.isKilled), '登记过的也停掉了');
    t.end();
});

test('角色的线程表不会无限长：反复起线程、跑完，表长保持在活着的线程的两倍以内', t => {
    const {rt, original} = makeRuntime();
    for (let i = 0; i < 5000; i++) {
        rt._pushThread('a', original);
        rt._stopThread(rt.threads[rt.threads.length - 1]);
        rt.removeKilledThreads();
    }
    t.ok(original._threads.length <= 16, `表长 ${original._threads.length}`);
    t.equal(rt._listedCount, rt.threads.length);
    t.end();
});

test('indexOfFromEnds / removeAt 与 indexOf / splice 逐项一致', t => {
    const random = makeRandom(7);
    for (let round = 0; round < 300; round++) {
        const n = Math.floor(random() * 60);
        const objects = Array.from({length: n}, (_, i) => ({i}));
        const a = objects.slice();
        const b = objects.slice();
        for (let k = 0; k < n; k++) {
            const value = random() < 0.1 ? {} : a[Math.floor(random() * a.length)];
            const i = indexOfFromEnds(a, value);
            if (i !== b.indexOf(value)) {
                t.fail(`第 ${round} 轮：下标不对`);
                t.end();
                return;
            }
            if (i !== -1) {
                removeAt(a, i);
                b.splice(i, 1);
            }
            if (a.length !== b.length || a.some((x, j) => x !== b[j])) {
                t.fail(`第 ${round} 轮：删完之后次序不对`);
                t.end();
                return;
            }
        }
    }
    t.pass();
    t.end();
});

test('边遍历 runtime.targets 边删克隆体，一个都不会跳过', t => {
    const {rt, original} = makeRuntime();
    for (let i = 0; i < 20; i++) rt.addTarget(original.makeClone());
    // 社区扩展的「删除全部克隆体」常这么写：拿着 runtime.targets 边走边删
    rt.targets.forEach(target => {
        if (!target.isOriginal) rt.disposeTarget(target);
    });
    t.ok(sameItems(rt.targets, [original]), 'targets 只剩本体');
    t.ok(sameItems(rt.executableTargets, [original]), '执行序只剩本体');
    t.ok(sameItems(original.sprite.clones, [original]), '克隆表只剩本体');
    t.end();
});

test('删克隆体以后，执行序和克隆表保持原来的次序', t => {
    const {rt, original} = makeRuntime();
    const clones = [];
    for (let i = 0; i < 30; i++) {
        const clone = original.makeClone();
        rt.addTarget(clone);
        clone.goBehindOther(original);
        clones.push(clone);
    }
    const order = rt.executableTargets.slice();
    const spriteOrder = original.sprite.clones.slice();
    // 先删最早的几个（粒子的样子），再删中间和最后的
    for (const clone of [clones[0], clones[1], clones[15], clones[29], clones[2]]) {
        rt.disposeTarget(clone);
        order.splice(order.indexOf(clone), 1);
        spriteOrder.splice(spriteOrder.indexOf(clone), 1);
    }
    t.ok(sameItems(rt.executableTargets, order), '执行序的次序不变');
    t.ok(sameItems(original.sprite.clones, spriteOrder), '克隆表的次序不变');
    t.end();
});
