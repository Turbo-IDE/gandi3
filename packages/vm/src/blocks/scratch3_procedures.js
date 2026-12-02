const {branchLayoutOf} = require('../util/procedure-branches');

/**
 * 调用处那一层的参数作用域。
 *
 * 身体是写在调用处的，所以它里面的参数椭圆指的是**调用处**的参数，不是这块 C 型积木
 * 自己的。调用的那一刻，调用处看得见的作用域就是「调用块所在那一帧再往下、第一个存了
 * 参数的帧」—— 栈顶那一帧是调用块自己的（参数刚被 initParams 建出来，是给被调用者
 * 用的），所以从它下面一帧开始找。
 *
 * 找到的这份表之后原样挂到 `执行 (身体)` 那一帧上，`thread.getParam` 一个字都不用改。
 * @param {!Thread} thread 当前线程。
 * @return {!object} 调用处看得见的参数表；调用处不在任何自制积木里时是一张空表。
 */
const callerScopeParams = function (thread) {
    const frames = thread.stackFrames;
    /*
     * 调用块自己就是一个正在重新计算的参数（调用处把一块带返回值的自制积木放进了「每次读取时重新计算」
     * 的参数里）：它是写在**那一次**调用处的，看得见的是那里的参数表（_StackFrame.lazyScope）。
     */
    const top = frames[frames.length - 1];
    if (top && top.lazyScope !== null) {
        return top.lazyScope;
    }
    for (let i = frames.length - 2; i >= 0; i--) {
        if (frames[i].params !== null) {
            return frames[i].params;
        }
        if (frames[i].lazyScope !== null) {
            return frames[i].lazyScope;
        }
    }
    // 异步自制积木的线程：栈底没有调用块那一帧，调用时的参数挂在线程上（它里面再调 C 型积木时用得到）
    return thread.procedureParams || EMPTY_SCOPE;
};

/** 调用处不在任何自制积木里时共用的空作用域，省一次分配。 */
const EMPTY_SCOPE = {};

/** 分支标记：`执行 (身体)` 认它。 */
const BRANCH_MARKER = '__gandiBranch';

/**
 * 「每次读取时重新计算」的参数（原型 argumentoptions 里 `{"type": "lazy"}`，见 engine/blocks 的 lazyArgumentsOf）。
 *
 * 调用块上这一格放的是一块积木（不是直接写的字）时，execute.js 不先求值它，而是把 LAZY_INPUT
 * 这个描述（只有积木 id）放进参数表；_callProcedure 把它换成带着调用处上下文的 LAZY_MARKER 压进去。
 * 定义里的参数积木读到 LAZY_MARKER 就在调用处重新算一遍（_readLazy）。字面量、空格子照旧按值传。
 */
const LAZY_INPUT = '__gandiLazyInput';
const LAZY_MARKER = '__gandiLazy';

/**
 * @param {*} value 一个参数值。
 * @returns {boolean} 是不是 execute.js 交过来的「还没求值的积木」。
 */
const isLazyInput = value => value !== null && typeof value === 'object' && value[LAZY_INPUT] === true;

/**
 * 积木堆参数在调用块上那个 statement input 的名字前缀。
 *
 * 必须以 SUBSTACK 开头 —— `Blocks.getInputs` 按这个前缀把分支排除在「要先算出来的
 * 输入」之外，不然身体里的第一块积木会在 C 型积木自己执行之前先被当成表达式跑一遍。
 * 和 gandi-blocks 的 `Blockly.PROCEDURES_BRANCH_INPUT_PREFIX` 是同一个约定。
 */
const BRANCH_INPUT_PREFIX = 'SUBSTACK';

class Scratch3ProcedureBlocks {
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
            procedures_definition: this.definition,
            procedures_call: this.call,
            procedures_call_with_return: this.callWithReturn,
            procedures_return: this.return,
            procedures_run_branch: this.runBranch,
            argument_reporter_string_number: this.argumentReporterStringNumber,
            argument_reporter_boolean: this.argumentReporterBoolean,
            argument_reporter_branch: this.argumentReporterBranch,
            ccw_hat_parameter: this.ccwHatParameter
        };
    }

    return (args, util) {
        util.stopThisScript();
        // If used outside of a custom block, there may be no stack frame.
        if (util.thread.peekStackFrame()) {
            util.stackFrame.returnValue = args.RETURN;
        }
    }

    definition () {
        // No-op: execute the blocks.
    }

    _callProcedure (args, util, isReporter = false) {
        const procedureCode = args.mutation.proccode;
        const isGlobal = args.mutation.isglobal === 'true';
        let paramNamesIdsAndDefaults;
        let globalTarget;
        if (util.stackFrame.globalTarget && !isGlobal) {
            // CCW: if we are in the process of a global procedure call,
            //      1. we are now calling a non-global procedure, find ParamNamesIds in global target
            [paramNamesIdsAndDefaults] = util.stackFrame.globalTarget.blocks.getProcedureParamNamesIdsAndDefaults(procedureCode, isGlobal);
            //      2. put it in to results as global procedure call, cuz this local procedure is defined in the global target.
            globalTarget = util.stackFrame.globalTarget;
        } else {
            [paramNamesIdsAndDefaults, globalTarget] = util.getProcedureParamNamesIdsAndDefaults(procedureCode, isGlobal);
        }
        // If null, procedure could not be found, which can happen if custom
        // block is dragged between sprites without the definition.
        // Match Scratch 2.0 behavior and noop.
        if (paramNamesIdsAndDefaults === null) {
            if (isReporter) {
                return '';
            }
            return;
        }

        if (!isReporter && paramNamesIdsAndDefaults[3] === true) {
            // 异步运行：另起一条线程跑定义，调用处不等，直接走下一块
            this._startAsync(args, util, procedureCode, paramNamesIdsAndDefaults, globalTarget || null);
            return;
        }

        const [paramNames, paramIds, paramDefaults] = paramNamesIdsAndDefaults;

        /*
         * 积木堆参数：把「这一次调用塞进 C 口的那段积木」当成一个参数值压进去。
         *
         * 这样定义里那块 `执行 (身体)` 只要按名字 getParam 就拿得到它，作用域、嵌套、
         * 递归全部由已有的参数机制负责 —— 线程那边一行都不用改。
         *
         * 只有 proccode 里真有 %c 时才走这一段；普通自制积木连一次字符串比较都不多花。
         *
         * 积木堆参数（%p）不是传进去的值：调用块上那一格只是一颗给人拖的椭圆，它的值由定义里
         * 「执行 (身体)」每一次现给（见 runBranch）。所以这里不压它，只把「这个口有哪几个参数」
         * 记在分支标记上。
         */
        const layout = branchLayoutOf(procedureCode);
        let branchScope = null;
        let branchBlocks = null;
        let branchTarget = null;
        if (layout !== null) {
            branchScope = callerScopeParams(util.thread);
            // 身体的积木住在调用处那个角色的容器里；被调用的定义可能在别的角色身上
            // （全局自制积木），那时两者不是同一个容器。
            branchTarget = util.thread.getCurrentGlobalTarget() || util.target;
            branchBlocks = branchTarget.blocks;
        }

        /*
         * 每次读取时重新计算的参数要记住调用处的上下文。只有 execute.js 真交来了还没求值的积木时才记
         * （绝大多数调用一个都没有）；必须在 initParams 之前找 —— 之后栈顶这一帧就有被调用者的参数表了。
         * 不看原型现在是不是这么设的：定义刚改过、调用块的执行缓存还是旧的时，交来的仍是积木，照样按
         * 重新计算处理，值总是对的。
         */
        let lazyScope = null;
        let lazyTarget = null;
        const lazyFrame = util.thread.stackFrames.length - 1;
        for (let i = 0; i < paramIds.length; i++) {
            if (isLazyInput(args[paramIds[i]])) {
                lazyScope = callerScopeParams(util.thread);
                lazyTarget = util.thread.getCurrentGlobalTarget() || util.target;
                break;
            }
        }

        // Initialize params for the current stackFrame to {}, even if the procedure does
        // not take any arguments. This is so that `getParam` down the line does not look
        // at earlier stack frames for the values of a given parameter (#1729)
        util.initParams();
        const callBlockId = layout === null ? null : util.thread.peekStack();
        const callBlock = callBlockId === null ? null : branchBlocks.getBlock(callBlockId);
        // 调用块自己那一帧的序号：身体里往下找参数时从「执行」那一帧跳回这里（Thread.bodyCaller）
        const callFrame = layout === null ? -1 : util.thread.stackFrames.length - 1;
        for (let i = 0; i < paramIds.length; i++) {
            const type = layout === null ? '' : layout.types[i];
            if (type === 'p') {
                continue;
            } else if (type === 'c') {
                const input = callBlock && callBlock.inputs[BRANCH_INPUT_PREFIX + paramIds[i]];
                const owned = layout.owned[i];
                util.pushParam(paramNames[i], {
                    [BRANCH_MARKER]: true,
                    blockId: (input && input.block) || null,
                    target: branchTarget,
                    scope: branchScope,
                    callFrame,
                    // 这个口的积木堆参数的 id，「执行」按它们取自己输入格里的值
                    params: owned.length ? owned.map(at => paramIds[at]) : null
                });
            } else if (Object.prototype.hasOwnProperty.call(args, paramIds[i])) {
                const value = args[paramIds[i]];
                if (isLazyInput(value)) {
                    util.pushParam(paramNames[i], {
                        [LAZY_MARKER]: true,
                        blockId: value.blockId,
                        target: lazyTarget,
                        scope: lazyScope,
                        callFrame: lazyFrame
                    });
                } else {
                    util.pushParam(paramNames[i], value);
                }
            } else {
                util.pushParam(paramNames[i], paramDefaults[i]);
            }
        }
        const addonBlock = util.runtime.getAddonBlock(procedureCode);
        if (addonBlock) {
            const result = addonBlock.callback(util.thread.getAllparams(), util);
            if (util.thread.status === 1 /* STATUS_PROMISE_WAIT */) {
                // If the addon block is using STATUS_PROMISE_WAIT to force us to sleep,
                // make sure to not re-run this block when we resume.
                util.stackFrame.executed = true;
            }
            return result;
        }
        util.stackFrame.executed = true;
        if (isReporter) {
            util.thread.peekStackFrame().waitingReporter = true;
            util.stackFrame.returnValue = ''; // default return value
        }
        // CCW: pass global target to procedure if isGlobal === true
        util.startProcedure(procedureCode, globalTarget);
    }

    /**
     * 异步运行的自制积木：参数按调用这一刻的值收好，交给 runtime 另起线程（engine/async-procedure.js）。
     * C 型积木不会走到这里（isAsyncMutation 不认它），所以没有积木堆参数要处理。
     * @param {object} args 积木上的参数。
     * @param {!BlockUtility} util 执行上下文。
     * @param {string} procedureCode proccode。
     * @param {Array} namesIdsDefaults 参数名、id、默认值。
     * @param {?Target} globalTarget 全局积木所在的角色。
     */
    _startAsync (args, util, procedureCode, namesIdsDefaults, globalTarget) {
        const paramIds = namesIdsDefaults[1];
        const paramDefaults = namesIdsDefaults[2];
        const values = new Array(paramIds.length);
        for (let i = 0; i < paramIds.length; i++) {
            values[i] = Object.prototype.hasOwnProperty.call(args, paramIds[i]) ? args[paramIds[i]] : paramDefaults[i];
            // 异步运行的积木参数按调用那一刻的值（execute.js 对它不推迟求值）；执行缓存还是旧的那一瞬间才会碰到积木
            if (isLazyInput(values[i])) values[i] = '';
        }
        util.runtime.startAsyncProcedure(util.thread, procedureCode, globalTarget, values, null);
    }

    callWithReturn (args, util) {
        if (util.stackFrame.executed) {
            const stackFrame = util.stackFrame;
            const returnValue = stackFrame.returnValue;
            // This stackframe will be reused for other reporters in this block, so clean it up for them.
            // Can't use reset() because that will reset too much.
            // when call [procedures_call_with_return] in a [procedure] which has input params.
            // after call [procedures_call_with_return], it will init its own params (params are {} now) in stackframe.
            // when in [procedure] follow-up block try to find params like [argumentReporterStringNumber].
            // thread.getParams() will return value when any stackframe's params !== null.
            // so when call [procedures_call_with_return] is done,
            // set its stackframe params to null to make sure [procedure]'s params can be find
            // stackFrame.params = null;
            const threadStackFrame = util.thread.peekStackFrame();
            threadStackFrame.params = null;
            delete stackFrame.returnValue;
            delete stackFrame.executed;
            return returnValue;
        }
        return this._callProcedure(args, util, true);
    }

    call (args, util) {
        if (!util.stackFrame.executed) {
            return this._callProcedure(args, util, false);
        }
    }

    /**
     * 「执行 (身体)」：把这一次调用塞进 C 口的那段积木跑一遍。
     *
     * 做法和一块内置 C 型积木进入自己的分支是一回事（见 sequencer.stepToBranch），
     * 只有两点不同，都是因为身体写在调用处、却在定义里被执行：
     *
     *   - 身体的积木要从**调用处**那个容器里取，而不是定义所在的容器；
     *   - 身体里的参数椭圆指的是**调用处**的参数。
     *
     * 两件事都由调用时压进来的那个分支标记带着。参数表挂在这一块自己的栈帧上 ——
     * 它在整个身体执行期间都留在栈上（身体压在它上面），而身体自己的帧每走一块积木
     * 就会被重建，挂在那儿会丢。走完这一块时栈帧被 reuse，参数表自动作废。
     * @param {object} args 积木上的参数。
     * @param {!BlockUtility} util 执行上下文。
     */
    runBranch (args, util) {
        const marker = util.getParam(args.VALUE);
        if (!marker || marker[BRANCH_MARKER] !== true) {
            // 不在自制积木里，或者名字对不上一个积木堆参数：什么也不做。
            return;
        }
        // 挂在这一块自己的栈帧上（thread.getParam 读的是帧，不是 util.stackFrame 那个执行上下文）
        const frame = util.thread.peekStackFrame();
        frame.params = marker.scope;
        frame.bodyCaller = marker.callFrame;
        /*
         * 积木堆参数：这一次交给身体的值，就是这块「执行」上同 id 的那几格。格子空着、或者是
         * 没有这功能时做的老积木（一格都没有），身体里读到空字符串。
         */
        const ids = marker.params;
        if (ids !== null) {
            const values = {};
            for (let i = 0; i < ids.length; i++) {
                const value = args[ids[i]];
                values[ids[i]] = (value === undefined || value === null) ? '' : value;
            }
            frame.bodyParams = values;
        }
        util.startBranchAt(marker.blockId, marker.target);
    }

    argumentReporterStringNumber (args, util) {
        const value = util.getParam(args.VALUE);
        if (value === null) {
            // tw: support legacy block
            if (String(args.VALUE).toLowerCase() === 'last key pressed') {
                return util.ioQuery('keyboard', 'getLastKeyPressed');
            }
            // When the parameter is not found in the most recent procedure
            // call, the default is always 0.
            return 0;
        }
        if (value !== null && typeof value === 'object' && value[LAZY_MARKER] === true) {
            return this._readLazy(value, util);
        }
        return value;
    }

    argumentReporterBoolean (args, util) {
        const value = util.getParam(args.VALUE);
        if (value === null) {
            // tw: implement is compiled? and is turbowarp?
            const lowercaseValue = String(args.VALUE).toLowerCase();
            if (util.target.runtime.compilerOptions.enabled && lowercaseValue === 'is compiled?') {
                return true;
            }
            if (lowercaseValue === 'is turbowarp?') {
                return true;
            }
            // When the parameter is not found in the most recent procedure
            // call, the default is always 0.
            return 0;
        }
        if (value !== null && typeof value === 'object' && value[LAZY_MARKER] === true) {
            return this._readLazy(value, util);
        }
        return value;
    }

    /**
     * 读一个「每次读取时重新计算」的参数：在调用处重新算一遍调用处放进来的那块积木。
     *
     * 做法和带返回值的自制积木一样（callWithReturn）：这一帧标成在等一个值，把那块积木压到栈顶
     * 当一段只有一块的脚本跑。它算完报的值落在 thread.justReported 上，回到这一帧时 execute.js
     * 照「等到的值」接上（lazyReported 让值为空时也接得上），这块参数积木不再执行一遍。
     *
     * 压上去的那一帧带着调用处的东西：积木所在的容器（全局积木的定义和调用处不在一个角色上）、
     * 调用处的参数表（lazyScope，积木里的参数椭圆读它）、调用块那一帧的序号（lazyCaller，积木堆参数
     * 往下找时跳回去）。会让出的积木（返回 Promise 的扩展积木、带返回值的自制积木）照它们平时的路走。
     * @param {object} marker _callProcedure 压进去的 LAZY_MARKER。
     * @param {!BlockUtility} util 执行上下文。
     * @private
     */
    _readLazy (marker, util) {
        const thread = util.thread;
        // 运行中把调用处那块积木删了：读成空的，别让 execute 找不到积木把整条线程停掉
        if (!marker.target.blocks.getBlock(marker.blockId)) return '';
        const frame = thread.peekStackFrame();
        frame.waitingReporter = true;
        frame.lazyReported = true;
        thread.pushStack(marker.blockId, marker.target);
        const top = thread.peekStackFrame();
        top.lazyScope = marker.scope;
        top.lazyCaller = marker.callFrame;
    }

    /**
     * 积木堆参数椭圆：包着它的最近一层 C 型自制积木这一次交的值（thread.getBodyParam）。
     * 按 mutation 上的参数 id 认，同名的别的参数碰不到它。
     * @param {object} args 积木上的参数。
     * @param {!BlockUtility} util 执行上下文。
     * @return {*} 值；不在那块积木的身体里是空字符串。
     */
    argumentReporterBranch (args, util) {
        const id = args.mutation && args.mutation.paramid;
        return id ? util.thread.getBodyParam(id) : '';
    }

    ccwHatParameter (args, util) {
        // 包着它的 C 型积木交的分支参数优先，其次是 hat 参数（thread.getBranchParam）。
        // 都没有是空字符串，和编译出来的一样（以前这里是 null，加进列表会变成 "null"）
        const value = util.thread.getBranchParam(args.VALUE);
        return (value === null || typeof value === 'undefined') ? '' : value;
    }
}

module.exports = Scratch3ProcedureBlocks;
