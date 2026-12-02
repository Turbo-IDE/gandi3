// 往返测试不算进来的作品，每条写明原因。只收两类：
//  - TurboWarp 故意做坏的测试作品（变量 / 广播 id 和名字对不上、调用不存在的自制积木、原型数据自相矛盾），
//    用来测运行时容错，不是正常能编辑出来的积木；
//  - 从 sb2 转来的老作品留下的元数据（原型 warp 存成布尔、停止积木没有 hasnext）：DSL 不兼容 sb2。
// 另外 .sb2 文件整体不测。
const SKIP = {
    'tw-broadcast-id-and-name-desync.sb3': '广播 id 和名字故意对不上',
    'tw-forkphorus-515-variable-id-name-desync-name-fallback.sb3': '变量 id 和名字故意对不上',
    'tw-custom-report-repeat.sb3': '原型上挂着一个没有积木的参数输入（数据自相矛盾）',
    'tw-procedure-return-warp.sb3': '原型的 argumentdefaults 比参数多一个（数据自相矛盾）',
    'tw-procedure-prototype-exists-but-not-definition-549160843.sb3': '调用的自制积木没有定义',
    'tw-procedure-return-non-existent.sb3': '调用的自制积木没有定义',
    'tw-procedure-return-non-existant.sb3': '调用的自制积木没有定义',
    'tw-block-stop-thread.sb3': '调用的自制积木没有定义',
    'tw-last-block-in-loop-returns-promise.sb3': '调用的自制积木没有定义',
    'pen-dolphin-3d.sb3': 'sb2 转来：原型 warp 是布尔、调用上没有 warp',
    'comments.sb3': 'sb2 转来：停止积木没有 hasnext',
    'lighting-demo.sb3': '生成脚本在布尔输入下塞了数字影子（Blockly 不会这样建）',
    'tw-beyond-branchCount.sb3': '积木上有第 15 个 C 口，扩展只声明了 3 个（故意越界）'
};

const path = require('path');
/** 这个文件要不要测：sb2 不测，SKIP 里的不测 */
const testable = file => !/\.sb2$/i.test(file) && !SKIP[path.basename(file)];

module.exports = {SKIP, testable};
