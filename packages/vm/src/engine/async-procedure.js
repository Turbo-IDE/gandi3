/**
 * 自制积木的「异步运行」。
 *
 * 勾了这一项的命令积木被调用时，不在调用者的线程里跑定义，而是在**调用者所在的那个角色**
 * （克隆体就是那个克隆体）上另起一条线程跑定义体，参数是调用这一刻求出来的值；调用者
 * 不等，直接走下一块。像「广播」，但只启动这一个定义、带参数。
 *
 * 只适用于普通命令积木：返回值积木调用处要等值，C 型积木的身体是调用处的代码，都按同步跑。
 *
 * 存法：原型块（procedures_prototype）mutation 上的 `async="true"`，Blockly 也照抄到调用块上。
 * 运行时只认**原型**上那一份（定义说了算，调用块上的是副本，老调用块可能没有）。原版 Scratch
 * 和老版本不认这个属性，按同步跑。返回值 / 布尔积木不适用：调用处要等它的值。
 *
 * 新线程走的就是普通线程的生命周期：绿旗、停止、删克隆体都会停它，调试器、线程计数照常看得到。
 * 它的栈底就是定义帽子，所以里面的「停止这个脚本」只停它自己，「返回」退到栈底什么都不交。
 */

const {branchLayoutOf} = require('../util/procedure-branches');

/**
 * 一份原型 mutation 是不是要异步运行。
 * @param {?object} mutation 原型块（或调用块）的 mutation。
 * @returns {boolean} 是不是。
 */
const isAsyncMutation = function (mutation) {
    if (!mutation) return false;
    const flag = mutation.async;
    if (flag !== true && flag !== 'true') return false;
    // 返回值积木调用处要等值，异步没有意义；对话框里也不让勾，这里再挡一次手改的存档。
    const returnType = mutation.returntype;
    if (returnType === 'string' || returnType === 'boolean') return false;
    if (typeof returnType === 'undefined' && (mutation.isreporter === true || mutation.isreporter === 'true')) return false;
    // C 型（带积木堆）的不行：身体是写在调用处的代码，编译模式下是调用处的闭包，绑着调用者的线程，
    // 放到另一条线程里跑不对。对话框不让勾，存档里写了也按同步。
    if (typeof mutation.proccode === 'string' && branchLayoutOf(mutation.proccode) !== null) return false;
    return true;
};

/**
 * 定义在哪个角色的积木里。
 * @param {Target} target 调用者的角色。
 * @param {string} procedureCode proccode。
 * @param {?Target} globalTarget 已知的全局积木所在角色。
 * @returns {?Array} [定义帽子 id, 它所在的角色（不是调用者时）]，找不到是 null。
 */
const findDefinition = function (target, procedureCode, globalTarget) {
    if (globalTarget) {
        const id = globalTarget.blocks.getProcedureDefinition(procedureCode);
        return id ? [id, globalTarget] : null;
    }
    const local = target.blocks.getProcedureDefinition(procedureCode);
    if (local) return [local, null];
    const [id, owner] = target.blocks.getGlobalProcedureAndTarget(procedureCode);
    return id && owner ? [id, owner] : null;
};

/**
 * 定义上开没开「运行时不刷新屏幕」。
 * @param {Blocks} blocks 定义所在的积木容器。
 * @param {string} definitionId 定义帽子 id。
 * @returns {boolean} 开了没有。
 */
const definitionIsWarp = function (blocks, definitionId) {
    const definition = blocks.getBlock(definitionId);
    const inner = definition && definition.inputs.custom_block && blocks.getBlock(definition.inputs.custom_block.block);
    if (!inner || !inner.mutation) return false;
    const warp = inner.mutation.warp;
    if (typeof warp === 'boolean') return warp;
    if (typeof warp === 'string') {
        try {
            return JSON.parse(warp) === true;
        } catch (e) {
            return false;
        }
    }
    return false;
};

/**
 * 在调用者的角色上另起一条线程跑这块自制积木。
 *
 * 解释器和编译产物都走这里：编译产物传 `variant`（被调用者编出来的那一版的键），新线程直接
 * 用调用者那份编译结果里的过程函数开跑，一行都不重编；解释器传 null，新线程从定义帽子往下
 * 解释执行，参数挂在线程上（`thread.procedureParams`，见 Thread.getParam）。
 * @param {Runtime} runtime 运行时。
 * @param {Thread} caller 调用者的线程。
 * @param {string} procedureCode proccode。
 * @param {?Target} globalTarget 全局积木所在的角色（解释器已经查过时传进来）。
 * @param {Array<*>} values 按参数序号排好的参数值。
 * @param {?string} variant 编译产物：被调用者那一版的键；解释器是 null。
 * @returns {?Thread} 新线程；定义找不到时什么都不做，返回 null（和同步调用一样是空操作）。
 */
const startAsyncProcedure = function (runtime, caller, procedureCode, globalTarget, values, variant) {
    const target = caller.target;
    if (!target) return null;
    const found = findDefinition(target, procedureCode, globalTarget);
    if (found === null) return null;
    const [definitionId, owner] = found;
    const thread = runtime._pushThread(definitionId, target, {noCompile: true});

    const result = variant === null ? null : caller.compileResult;
    if (result && result.procedures[variant]) {
        thread.startCompiledProcedure(result, variant, values);
        return thread;
    }

    // 解释器：参数按名字挂在线程上，栈底一帧带上 warp 和全局积木所在的角色。
    const ownerBlocks = owner ? owner.blocks : target.blocks;
    const namesIdsDefaults = ownerBlocks._getProcedureParamNamesIdsAndDefaults(procedureCode);
    const params = {};
    if (namesIdsDefaults) {
        const names = namesIdsDefaults[0];
        for (let i = 0; i < names.length; i++) {
            params[names[i]] = i < values.length ? values[i] : namesIdsDefaults[2][i];
        }
    }
    thread.procedureParams = params;
    const frame = thread.peekStackFrame();
    frame.warpMode = definitionIsWarp(ownerBlocks, definitionId);
    if (owner) {
        frame.executionContext = {globalTarget: owner};
    }
    return thread;
};

module.exports = {
    isAsyncMutation,
    startAsyncProcedure
};
