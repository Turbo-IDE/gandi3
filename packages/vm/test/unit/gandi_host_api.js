const test = require('tap').test;
const {makeGandiAPI} = require('../../src/extension-support/gandi-host');

/*
 * `Scratch.gandi` —— 扩展问「我跑在哪个编辑器里」和「舞台在哪」。
 *
 * 这一份只管 VM 那一半：怎么从 `runtime.ccwAPI.getGandiHost()` 认出宿主、认不出
 * 的时候怎么办。**一条都不许抛异常** —— 一个探测环境的调用把项目搞崩，比探测
 * 不到还糟。
 *
 * 特别要盯住那个 Proxy：Gandi 的 ccwAPI 对不认识的名字会回一个「返回 Promise 的
 * 函数」（为了不让老扩展 TypeError），所以「有 getGandiHost 这个方法」并不代表
 * 「宿主实现了它」。分辨不出来的话，别家编辑器里 `isGandi3` 就会是 true。
 */

/** 一个只认识 getGandiHost 的假宿主；其余名字学 Gandi 那个 Proxy 的样子。 */
const fakeCcwAPI = impl => new Proxy(impl || {}, {
    get: (target, prop) => {
        if (prop in target) {
            return target[prop];
        }
        return () => Promise.resolve(undefined);
    }
});

const fakeRuntime = ccwAPI => ({ccwAPI});

test('没有宿主时：isGandi3 是 false，舞台那几个方法给 null，且都不抛', t => {
    const gandi = makeGandiAPI(fakeRuntime({}));
    t.equal(gandi.isGandi3, false);
    t.equal(gandi.stage.getCanvas(), null);
    t.equal(gandi.stage.getContainer(), null);
    t.equal(gandi.stage.addOverlay(), null);
    t.equal(gandi.stage.removeOverlay(null), false);
    t.end();
});

test('runtime 上压根没有 ccwAPI 也不炸', t => {
    const gandi = makeGandiAPI({});
    t.equal(gandi.isGandi3, false);
    t.equal(gandi.stage.addOverlay({scale: true}), null);
    t.end();
});

test('ccwAPI 的 Proxy 兜底返回 Promise —— 那等于「这个宿主没有」', t => {
    // 没有实现 getGandiHost 的宿主：Proxy 照样给出一个函数，但它返回 thenable。
    const gandi = makeGandiAPI(fakeRuntime({}));
    t.equal(typeof fakeCcwAPI({}).getGandiHost, 'function', '前提：Proxy 确实给了个函数');
    t.equal(typeof fakeCcwAPI({}).getGandiHost().then, 'function', '前提：它返回的是 thenable');
    t.equal(makeGandiAPI(fakeRuntime(fakeCcwAPI({}))).isGandi3, false,
        'thenable 不能被当成宿主');
    t.equal(gandi.isGandi3, false);
    t.end();
});

test('宿主接上之后：isGandi3 为真，调用如数转给宿主', t => {
    const calls = [];
    const canvas = {tag: 'canvas'};
    const container = {tag: 'stack'};
    const layer = {tag: 'layer'};
    const gandi = makeGandiAPI(fakeRuntime(fakeCcwAPI({
        getGandiHost: () => ({
            isGandi3: true,
            stage: {
                getCanvas: () => canvas,
                getContainer: () => container,
                addOverlay: opts => {
                    calls.push(opts);
                    return layer;
                },
                removeOverlay: el => el === layer
            }
        })
    })));

    t.equal(gandi.isGandi3, true);
    t.equal(gandi.stage.getCanvas(), canvas);
    t.equal(gandi.stage.getContainer(), container);
    t.equal(gandi.stage.addOverlay({scale: true, name: 'html'}), layer);
    t.same(calls, [{scale: true, name: 'html'}], '选项原样传过去');
    t.equal(gandi.stage.addOverlay(), layer, '不给选项也行');
    t.same(calls[1], {}, '不给选项时转成空对象，宿主不用自己判空');
    t.equal(gandi.stage.removeOverlay(layer), true);
    t.equal(gandi.stage.removeOverlay({}), false);
    t.end();
});

test('宿主自己抛异常时，扩展这边只拿到兜底值', t => {
    const gandi = makeGandiAPI(fakeRuntime(fakeCcwAPI({
        getGandiHost: () => ({
            isGandi3: true,
            stage: {
                addOverlay: () => {
                    throw new Error('舞台没挂载');
                }
            }
        })
    })));
    t.equal(gandi.stage.addOverlay(), null, '不往扩展里扔异常');
    t.equal(gandi.stage.getCanvas(), null, '宿主没实现的方法同样给兜底值');
    t.end();
});

test('getGandiHost 自己抛异常，也只是「没有宿主」', t => {
    const gandi = makeGandiAPI(fakeRuntime({
        getGandiHost: () => {
            throw new Error('宿主还没准备好');
        }
    }));
    t.equal(gandi.isGandi3, false);
    t.equal(gandi.stage.addOverlay(), null);
    t.end();
});

test('每次都重新问宿主，不缓存 —— 舞台会被搬家', t => {
    let mounted = false;
    const canvas = {tag: 'canvas'};
    const gandi = makeGandiAPI(fakeRuntime({
        getGandiHost: () => ({
            isGandi3: true,
            stage: {getCanvas: () => (mounted ? canvas : null)}
        })
    }));
    t.equal(gandi.stage.getCanvas(), null, '舞台面板还没挂载');
    mounted = true;
    t.equal(gandi.stage.getCanvas(), canvas, '挂载之后同一个扩展再问就拿得到');
    t.end();
});

test('数据面板：没有宿主时 registerProvider 什么都不做，返回能调的 dispose', t => {
    const gandi = makeGandiAPI(fakeRuntime(fakeCcwAPI({})));
    const reg = gandi.data.registerProvider({id: 'x', name: 'x'});
    t.equal(typeof reg.dispose, 'function');
    t.doesNotThrow(() => reg.dispose());
    t.end();
});

test('数据面板：宿主有的话原样转过去，宿主抛错也只拿到兜底的 dispose', t => {
    const got = [];
    const handle = {dispose: () => got.push('disposed')};
    const gandi = makeGandiAPI(fakeRuntime(fakeCcwAPI({
        getGandiHost: () => ({
            isGandi3: true,
            data: {
                registerProvider: p => {
                    if (!p.id) {
                        throw new TypeError('provider 需要一个非空的 id');
                    }
                    got.push(p.id);
                    return handle;
                }
            }
        })
    })));
    const provider = {id: 'myExt', name: '我的扩展', fields: []};
    t.equal(gandi.data.registerProvider(provider), handle, '宿主的返回值原样交回');
    t.same(got, ['myExt']);
    handle.dispose();
    t.same(got, ['myExt', 'disposed']);
    const fallback = gandi.data.registerProvider({});
    t.equal(typeof fallback.dispose, 'function', '宿主抛错时扩展拿到兜底的 dispose，不往扩展里扔');
    t.end();
});
