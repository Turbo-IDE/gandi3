/**
 * 扩展问「我现在跑在哪个编辑器里」和「舞台在哪」的地方。
 *
 * 两件事，都是扩展作者今天只能靠猜的：
 *
 * 1. **这是不是 Gandi 3.0。** 一个扩展想给 3.0 做适配（多开一个积木、换一套
 *    菜单、少画一层壳），今天只能去嗅 `window` 上有没有某个私有变量，嗅错了
 *    就在别的编辑器里炸掉。`Scratch.gandi` 这个命名空间存在本身就是答案。
 *
 * 2. **舞台的 DOM 在哪。** 想在舞台上盖 HTML 的扩展（`<iframe>` 那一类）现在
 *    的做法是**满页面遍历**去认哪个 `<canvas>` 是舞台、再猜它的父节点，然后把
 *    自己插进去。这件事每换一次编辑器布局就断一次，而且插错位置就会把变量
 *    监视器压在底下 —— 监视器是用户的东西，不该被一个扩展盖掉。
 *
 * 所以这里给的不是「拿到舞台那个 div 随便你改」，而是**要一层自己的**：
 * `addOverlay()` 返回一个已经贴好、已经排好层级的空 `<div>`，扩展往里面塞东西
 * 就行。画布不动、监视器不动，扩展也不用知道编辑器的 DOM 长什么样。
 *
 * ## 宿主怎么接上
 *
 * 走 `runtime.ccwAPI` —— 那本来就是「扩展向宿主编辑器要 VM 给不了的东西」的
 * 通道。宿主实现一个同步的 `getGandiHost()`：
 *
 *     runtime.ccwAPI.getGandiHost = () => ({
 *         isGandi3: true,
 *         stage: {getCanvas, getContainer, addOverlay, removeOverlay}
 *     });
 *
 * 没有这个方法的宿主（无头播放器、单测、别家编辑器）一样能跑：`isGandi3` 是
 * false，舞台那几个方法返回 null 并且只抱怨一次。**它们不抛异常** —— 一个探测
 * 环境的调用把项目搞崩，比探测不到还糟。
 *
 * 只有非沙箱扩展拿得到这个命名空间。沙箱扩展跑在 worker 里，那里根本没有
 * document，给它一个操作 DOM 的接口只会让人以为能用。
 */

const log = require('../util/log');

/** 同一件事只抱怨一次，免得每帧刷屏。 */
const complained = new Set();

const warnOnce = message => {
    if (complained.has(message)) {
        return;
    }
    complained.add(message);
    log.warn(message);
};

/**
 * 宿主自报的那份东西，拿不到就是 null。
 *
 * `ccwAPI` 在 Gandi 那边是个 Proxy：**问它一个不认识的名字，它会回一个函数，
 * 而那个函数返回 Promise**（见宿主实现里的注释 —— 为的是别让老扩展 TypeError）。
 * 所以「有这个方法」不等于「宿主实现了它」，必须再看返回值：不是普通对象、或者
 * 是个 thenable，都当作没有。
 * @param {Runtime} runtime 运行时。
 * @returns {?object} 宿主给的服务，没有则 null。
 */
const readHost = runtime => {
    const getter = runtime && runtime.ccwAPI && runtime.ccwAPI.getGandiHost;
    if (typeof getter !== 'function') {
        return null;
    }
    let host;
    try {
        host = getter();
    } catch (e) {
        warnOnce(`gandi-host: 宿主的 getGandiHost() 抛了异常，当作没有宿主 (${e})`);
        return null;
    }
    if (!host || typeof host !== 'object' || typeof host.then === 'function') {
        return null;
    }
    return host;
};

/**
 * 每次都重新问宿主要舞台服务。
 *
 * 不缓存是有意的：舞台面板可以被关掉、可以换布局、可以进出全屏，画布会被搬来
 * 搬去（见宿主的 mountStage）。缓存住一个早就不在文档里的元素，比问一次贵不了
 * 多少却错得很难查。
 * @param {Runtime} runtime 运行时。
 * @param {string} name 要调的方法名。
 * @returns {?Function} 宿主的实现，没有则 null。
 */
/**
 * 宿主的数据面板服务里叫 name 的那个方法，没有就是 null。
 * @param {Runtime} runtime 运行时。
 * @param {string} name 方法名。
 * @returns {?function} 绑好 this 的方法。
 */
const dataFn = (runtime, name) => {
    const host = readHost(runtime);
    const fn = host && host.data && host.data[name];
    return typeof fn === 'function' ? fn.bind(host.data) : null;
};

const stageFn = (runtime, name) => {
    const host = readHost(runtime);
    const fn = host && host.stage && host.stage[name];
    return typeof fn === 'function' ? fn.bind(host.stage) : null;
};

/**
 * 给一个扩展造一份 `Scratch.gandi`。
 * @param {Runtime} runtime 运行时。
 * @returns {object} 扔到 Scratch 对象上的 `gandi` 命名空间。
 */
const makeGandiAPI = runtime => {
    const call = (name, fallback, ...args) => {
        const fn = stageFn(runtime, name);
        if (!fn) {
            warnOnce(`Scratch.gandi.stage.${name}()：当前编辑器没有提供舞台服务，返回 ${fallback}`);
            return fallback;
        }
        try {
            return fn(...args);
        } catch (e) {
            warnOnce(`Scratch.gandi.stage.${name}() 出错：${e}`);
            return fallback;
        }
    };

    return {
        /**
         * 现在是不是跑在 Gandi 3.0 里。
         *
         * 想按功能分支的话别只看它 —— 看那个功能在不在
         * （`typeof Scratch.gandi?.stage?.addOverlay === 'function'`）。
         * 能力探测不会随版本失效，这个布尔值只回答「是谁」。
         * @type {boolean}
         */
        get isGandi3 () {
            const host = readHost(runtime);
            return !!(host && host.isGandi3);
        },

        stage: {
            /**
             * 舞台画布本身。
             *
             * 拿去量尺寸、读像素可以；**别改它的样式、别把它搬走** —— 它是渲染器
             * 的，编辑器还会按布局把它挪来挪去。要往舞台上画东西请用 addOverlay。
             * @returns {?HTMLCanvasElement} 画布，舞台没挂载时是 null。
             */
            getCanvas: () => call('getCanvas', null),

            /**
             * 画布和监视器共处的那个盒子。
             *
             * 给需要自己算坐标的扩展用（它的尺寸就是舞台此刻的显示尺寸）。
             * 同样：读可以，别往里塞东西 —— 塞进去的层级归你自己管，而
             * addOverlay 已经替你排好了。
             * @returns {?HTMLElement} 容器，舞台没挂载时是 null。
             */
            getContainer: () => call('getContainer', null),

            /**
             * 在舞台画布之上、变量监视器之下，要一层属于自己的 `<div>`。
             *
             * 返回的元素已经贴满舞台、跟着舞台一起改尺寸、进出全屏也跟着走；
             * 舞台面板此刻没挂载（用户把它关了）也照样给你元素，等舞台回来会自己
             * 接上去。默认**不接收鼠标事件**，免得挡住舞台本身的点击。
             *
             *     const layer = Scratch.gandi.stage.addOverlay({scale: true, interactive: true});
             *     layer.appendChild(myIframe);
             *
             * @param {object} [options] 选项。
             * @param {boolean} [options.scale=false] 真：这一层的内部坐标系固定成
             *   舞台的原生尺寸（480×360，16:9 的舞台则是那个尺寸），编辑器负责缩放。
             *   这样按舞台坐标摆元素就行，不必自己监听尺寸变化。
             * @param {boolean} [options.interactive=false] 真：这一层接收鼠标事件。
             *   注意这会挡住它盖住的那块舞台。
             * @param {string} [options.name] 可选的名字，写到 `data-overlay` 上，
             *   排查「这层是谁加的」时有用。
             * @returns {?HTMLElement} 那一层，宿主没有提供舞台服务时是 null。
             */
            addOverlay: options => call('addOverlay', null, options || {}),

            /**
             * 把 addOverlay 要来的那一层收掉。
             * @param {HTMLElement} element addOverlay 返回过的元素。
             * @returns {boolean} 真表示确实收掉了一层。
             */
            removeOverlay: element => call('removeOverlay', false, element)
        },

        data: {
            /**
             * 往编辑器的「数据」面板里加数据：每个角色 / 克隆体多几个字段、扩展自己的一组只读数据、
             * 以及怎么显示扩展自己的值类型。
             *
             *     const reg = Scratch.gandi.data.registerProvider({
             *         id: 'myExt', name: '我的扩展',
             *         fields: [{id: 'hp', label: '生命', get: target => hpOf(target)}],
             *         values: () => [{id: 'count', label: '实体数', value: world.size}],
             *         describeValue: v => (v instanceof Vec ? {type: '向量', summary: `(${v.x}, ${v.y})`} : null)
             *     });
             *     // 扩展卸下时
             *     reg.dispose();
             *
             * 字段说明见编辑器文档「扩展接口」的「数据面板」一节。没有数据面板的宿主（播放器、
             * 无头运行）上调用也不出错，返回一个什么都不做的 dispose。
             * @param {object} provider 提供方，`id` 必填。
             * @returns {{dispose: function}} 用来撤销这次注册。
             */
            registerProvider: provider => {
                const fn = dataFn(runtime, 'registerProvider');
                if (!fn) {
                    warnOnce('Scratch.gandi.data.registerProvider()：当前编辑器没有数据面板，忽略');
                    return {dispose: () => {}};
                }
                try {
                    return fn(provider);
                } catch (e) {
                    warnOnce(`Scratch.gandi.data.registerProvider() 出错：${e}`);
                    return {dispose: () => {}};
                }
            }
        }
    };
};

module.exports = {makeGandiAPI};
