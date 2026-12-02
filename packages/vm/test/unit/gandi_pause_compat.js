const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');

/*
 * 「Arkos 高级控制」（官方扩展服务里的 ccw_arkos_advanceControl）装上之后会把
 * runtime.setPaused 包一层，不带参数时按 Gandi 2 的 `runtime.paused` 取反。
 * 下面这层包装照它压缩后的代码原样写的。
 */
const hackSetPausedLikeArkos = runtime => {
    const original = runtime.setPaused;
    runtime.setPaused = function (...args) {
        const next = args.length > 0 && typeof args[0] !== 'undefined' ? args[0] : !runtime.paused;
        return original.call(this, next);
    };
};

test('runtime.paused 跟着暂停状态走', t => {
    const vm = makeTestVM();
    const runtime = vm.runtime;
    t.equal(runtime.paused, false);
    vm.setPaused(true);
    t.equal(runtime.paused, true);
    vm.setPaused(false);
    t.equal(runtime.paused, false);
    // 写它不抛错、也不改状态
    runtime.paused = true;
    t.equal(runtime.isPaused(), false);
    t.end();
});

test('扩展包过 setPaused 之后，暂停键仍然能切回来', t => {
    const vm = makeTestVM();
    const runtime = vm.runtime;
    hackSetPausedLikeArkos(runtime);
    const seen = [];
    runtime.on('PROJECT_RUN_PAUSE', paused => seen.push(paused));

    // 编辑器的暂停键调的就是不带参数的切换
    vm.setPaused();
    t.equal(vm.isPaused(), true);
    vm.setPaused();
    t.equal(vm.isPaused(), false, '第二下是继续');
    vm.setPaused();
    t.equal(vm.isPaused(), true);
    vm.setPaused();
    t.equal(vm.isPaused(), false);
    t.same(seen, [true, false, true, false]);
    t.end();
});
