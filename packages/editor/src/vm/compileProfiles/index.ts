/**
 * 编译配置：替扩展库里没人维护的扩展写的 `compile` 字段。
 *
 * 扩展积木在编译模式里本来是「调一下扩展的函数」；`compile` 字段能让编译器把积木本体
 * 直接写进生成的代码（见 scratch-vm 的 compiler/extension-compile.js）。这个字段本该由
 * 扩展作者写在 getInfo() 里，但库里不少扩展早就停更了，所以编辑器自己带一份：按扩展 id
 * 对上，装扩展时合并到它的积木上。扩展自己写了 `compile` 的以扩展为准。
 *
 * 写配置的规矩：模板要和原函数逐字等价（连 Number(x) / String(x) 的写法都照抄，配
 * `raw: true` 让参数原样进来），只做纯函数积木；不确定的不写，宁可让它走普通快路径。
 */

import nonameawacomparisons from './nonameawacomparisons.json';
import strmani from './strmani.json';
import biter from './Biter.json';
import lmscomments from './lmscomments.json';
import dollyPro from './witCat.dollyPro';
import moreDataTypes, {marketProfile as moreDataTypesMarket} from './moreDataTypes';
import shikiScopeVar from './shikiScopeVar.json';
import arkosExtensions from './arkosExtensions.json';
import stretch from './stretch.json';
import layerManager from './layerManager.json';
import gandiKamera from './GandiKamera';
import gandiTerminal from './GandiTerminal.json';
import witCatInput from './WitCatInput';

interface CompileProfile {
    id: string;
    blocks: Record<string, unknown>;
}

/*
 * 后九份只声明 sync（外加注释扩展的三个模板）：这些积木都是同步的，调用方式不变，只是不再让
 * 用到它们的自制积木变成 generator —— 那样自制积木才能内联、调用不必走 yield*。每一块都对着
 * 扩展源码核过：不返回 Promise、不调 util.yield / startBranch、不改线程状态。文本扩展的
 * setText 返回 Promise.resolve()，所以一块都没写。
 */
const PROFILES: CompileProfile[] = [
    nonameawacomparisons, strmani, biter,
    lmscomments, dollyPro, moreDataTypes, moreDataTypesMarket, shikiScopeVar, arkosExtensions, stretch, layerManager,
    gandiKamera, gandiTerminal, witCatInput
];

/**
 * 这里只用到 `extensionManager` 一处，所以只要求这一个字段。
 *
 * 不写 `vm: VM`：`scratch-vm` 在 `vite-env.d.ts` 里是 `declare module`，没有类型，
 * 拿它当类型用是「不能把命名空间当类型」的编译错误（构建整个过不去）。
 */
interface HasExtensionManager {
    extensionManager: unknown;
}

/** 在装任何扩展之前调用一次。 */
export const installCompileProfiles = (vm: HasExtensionManager): void => {
    const manager = vm.extensionManager as unknown as {addCompileProfile?: (p: CompileProfile) => void};
    if (typeof manager.addCompileProfile !== 'function') {
        return;
    }
    for (const profile of PROFILES) {
        manager.addCompileProfile(profile);
    }
};
