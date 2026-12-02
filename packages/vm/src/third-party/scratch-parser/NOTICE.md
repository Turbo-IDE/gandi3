# scratch-parser（随仓库带的拷贝）

来源：Scratch 基金会的 scratch-parser（BSD-3-Clause，版权见同目录 LICENSE），经由
Gandi-IDE/scratch-parser 的 `gandi` 分支。只取了运行要用的 `index.js` 和 `lib/`，没有改动。

以前是 `github:Gandi-IDE/scratch-parser#gandi` 这样一条 git 依赖；带进仓库后，
装依赖不再需要访问那个仓库。它自己的依赖（ajv、jszip、pify）由 packages/vm 声明。
