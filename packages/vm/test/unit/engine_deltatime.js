const test = require('tap').test;
const Runtime = require('../../src/engine/runtime');
const Sensing = require('../../src/blocks/scratch3_sensing');

/*
 * dt 读的是 performance.now()。这里把它换成一只手拨的钟，每个用例开头拨回 0，
 * 结束时还回去。
 */
const clock = {now: 0};
const realNow = performance.now;
const useFakeClock = t => {
    clock.now = 0;
    performance.now = () => clock.now;
    t.teardown(() => {
        performance.now = realNow;
    });
};

const near = (t, actual, expected, message) => {
    t.ok(Math.abs(actual - expected) < 1e-9, `${message}（得到 ${actual}，应为 ${expected}）`);
};

test('第一轮按标称帧长算', t => {
    useFakeClock(t);
    const rt = new Runtime();
    rt.setFramerate(60);
    clock.now = 5000;
    rt.tickDeltaTime();
    near(t, rt.deltaTime, 1 / 60, '重置后第一轮 = 1/60 秒');
    t.end();
});

test('之后每轮 = 距上一轮的真实时间', t => {
    useFakeClock(t);
    const rt = new Runtime();
    rt.tickDeltaTime();
    clock.now += 16.5;
    rt.tickDeltaTime();
    near(t, rt.deltaTime, 0.0165, '16.5 毫秒');
    clock.now += 41;
    rt.tickDeltaTime();
    near(t, rt.deltaTime, 0.041, '掉帧那一轮是 41 毫秒');
    t.end();
});

test('一帧跑好几轮：dt 加起来等于真实流逝的时间', t => {
    useFakeClock(t);
    const rt = new Runtime();
    rt.tickDeltaTime();
    const start = clock.now;
    let sum = 0;
    // 一帧里连跑 7 轮（间隔不等），然后空闲到下一帧，如此 50 帧
    for (let frame = 0; frame < 50; frame++) {
        for (let tick = 0; tick < 7; tick++) {
            clock.now += 0.3 + (tick * 0.11);
            rt.tickDeltaTime();
            sum += rt.deltaTime;
        }
        clock.now += 9.7;
    }
    clock.now -= 9.7;
    near(t, sum, (clock.now - start) / 1000, '总和 = 真实时间');
    t.end();
});

test('超过上限按上限算，时钟倒退算 0', t => {
    useFakeClock(t);
    const rt = new Runtime();
    rt.tickDeltaTime();
    clock.now += 1000;
    rt.tickDeltaTime();
    t.equal(rt.deltaTime, Runtime.MAX_DELTA_TIME, '切回标签页那一轮不会是 1 秒');
    clock.now -= 5;
    rt.tickDeltaTime();
    t.equal(rt.deltaTime, 0, '不会是负数');
    t.end();
});

test('停止、暂停、改帧率之后重新按标称帧长算', t => {
    useFakeClock(t);
    const rt = new Runtime();
    rt.setFramerate(30);
    rt.tickDeltaTime();

    clock.now += 80;
    rt.stopAll();
    rt.tickDeltaTime();
    near(t, rt.deltaTime, 1 / 30, '停止');

    rt.setPaused(true);
    clock.now += 5000;
    rt.setPaused(false);
    rt.tickDeltaTime();
    near(t, rt.deltaTime, 1 / 30, '暂停 5 秒回来，第一轮不是 5 秒');

    clock.now += 50;
    rt.setFramerate(120);
    rt.tickDeltaTime();
    near(t, rt.deltaTime, 1 / 120, '改成 120 帧');
    t.end();
});

test('实际帧率', t => {
    useFakeClock(t);
    const rt = new Runtime();
    for (let i = 0; i < 200; i++) {
        clock.now += 1000 / 60;
        rt._measureFrame();
    }
    t.ok(Math.abs(rt.measuredFramerate - 60) < 0.01, `稳定 60 帧读数是 60（得到 ${rt.measuredFramerate}）`);
    clock.now += 3000;
    rt._measureFrame();
    t.ok(Math.abs(rt.measuredFramerate - 60) < 0.01, '切走标签页那一下不算');
    t.end();
});

test('积木：每秒 () = 值 × dt', t => {
    useFakeClock(t);
    const rt = new Runtime();
    const sensing = new Sensing(rt);
    const prims = sensing.getPrimitives();
    for (const op in prims) prims[op] = prims[op].bind(sensing);
    rt.tickDeltaTime();
    clock.now += 20;
    rt.tickDeltaTime();
    near(t, prims.sensing_deltatime({}), 0.02, '帧间隔');
    near(t, prims.sensing_persecond({VALUE: '300'}), 6, '每秒 300 在 20 毫秒的一轮里是 6');
    t.equal(prims.sensing_persecond({VALUE: 'abc'}), 0, '不是数字按 0');
    t.end();
});

test('resuming a paused project also emits PROJECT_RUN_RESUME (engine extensions unfreeze on it)', t => {
    const rt = new Runtime();
    const events = [];
    rt.on('PROJECT_RUN_PAUSE', paused => events.push(`pause:${paused}`));
    rt.on('PROJECT_RUN_RESUME', () => events.push('resume'));
    rt.setPaused(true);
    rt.setPaused(false);
    t.same(events, ['pause:true', 'pause:false', 'resume']);
    t.end();
});
