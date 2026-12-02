# 参与贡献 Gandi 3

[English](CONTRIBUTING.md) · **简体中文**

谢谢你愿意帮忙！Gandi 3 是一个社区项目，只有热爱 Scratch 的人一起来建设，它才能真正成为一个游戏引擎。
改一个错别字、翻译一句话、报一个 bug、写一篇文档，或者做一整个引擎功能，每一份贡献都有分量。

## 可以怎么参与

- **报 bug**：用「Bug 报告」模板开 Issue。附上一个能复现问题的小 `.sb3`，会帮上大忙。
- **提功能建议**：用「功能建议」模板开 Issue，讲清楚你当时想做什么游戏。问题本身比你设想的解法更重要。
- **完善文档**：功能文档在 [`packages/editor/docs/features`](packages/editor/docs/features)。每篇写的都是功能
  **现在**的样子，配真实截图。
- **翻译**：界面文案以中文原文作为键，译文放在 `packages/editor/src/i18n/locales/<语言>.json`。
  翻译前请先看 [`GLOSSARY.md`](packages/editor/src/i18n/GLOSSARY.md)。
- **写代码**：可以从带 `good first issue` 或 `help wanted` 标签的 Issue 开始。修 bug 以外的改动，请先开个 Issue
  把思路对齐，免得白费功夫。

## 搭环境

需要 **Node.js 20+** 和 **pnpm 9**。运行一次 `corepack enable`，就会按 `package.json` 自动用上对的 pnpm 版本。

```sh
git clone https://github.com/kukemc/gandi3.git
cd gandi3
pnpm install
pnpm dev                 # 编辑器在 http://localhost:5173
```

编辑器直接从源码加载运行时（`packages/vm`）、渲染器（`packages/render`）和积木库（`packages/blocks`），
改了这些包不用发布就能看到效果。例外有三个：

- **运行时和渲染器会被 Vite 预打包**。改了 `packages/vm` 或 `packages/render` 之后，要用
  `pnpm --filter @gandi3/editor exec vite --force` 重启开发服务器。
- **积木库要编译**。改了 `packages/blocks/core` 或 `packages/blocks/blocks_vertical` 之后，运行 `pnpm build:blocks`。
- **引擎扩展要打包**。改了 `packages/fx` 之后，运行 `pnpm --filter @gandi3/fx build`，产物会自动拷进编辑器。

## 提 PR 之前

```sh
pnpm typecheck           # 编辑器的类型检查要通过
pnpm test                # 运行时和 CLI 的单元测试
```

改了编辑器的行为，也请把相关模块的单元测试跑一遍。测试放在代码旁边的 `__tests__/` 目录里，
单个运行用 `node --test 路径/测试.mjs`。改了界面，请在真浏览器里看一眼。
[`tests/e2e`](tests/e2e) 里有基础的浏览器验收：

```sh
node tests/e2e/smoke.mjs
```

## 代码约定

- **缩进** 4 个空格；**引号** 用单引号；**行宽** 100 左右。
- 编辑器新写的代码用 **TypeScript**。运行时、渲染器、积木库是 JavaScript，除非整个模块一起改写，否则保持原样。
- **注释写「为什么」，不写「做了什么」**。中文、英文注释都可以，跟着所在文件的习惯走。
- **界面上的文字一律走 `t()`**（来自 `@/i18n`），不要在界面里写死字符串。运行
  `pnpm --filter @gandi3/editor i18n:check` 能列出漏掉的。
- **别为小事引新依赖**。zip 写入、Markdown 渲染、拼音对照表这些，项目都是自己写的。觉得某个依赖值得引入，
  先在 Issue 里说一声。
- **别破坏已保存的作品**。opcode、参数名、菜单值、作品文件里的键一旦发布就不能改：只能新增，不能重命名。

## 提交信息

第一行写清楚改了什么，需要的话空一行再写细节。前缀沿用 [Conventional Commits](https://www.conventionalcommits.org)，
方便浏览历史：

```
feat(physics): 加入绳索关节
fix(blocks): 从积木栏往外拖积木时积木栏不再收起
docs(tilemap): 补充规则层的说明
perf(render): 共用纹理的角色合批绘制
```

常用类型：`feat`、`fix`、`perf`、`refactor`、`docs`、`test`、`build`、`chore`。括号里写改动的范围，比如
`editor`、`vm`、`render`、`blocks`、`fx`、`physics`、`cli`。中文、英文都可以。

## Pull Request

- 一个 PR 只做一件事。几个小 PR 比一个大 PR 好审得多。
- 按模板填：改了什么、为什么改、怎么测的。改了界面的，附上改动前后的截图。
- 新增或改了用户能看到的功能，请同步更新 `packages/editor/docs/features` 里对应的那篇文档。
- CI 要通过。维护者会来审，这是业余时间维护的项目，请多一点耐心。

## 贡献的许可

提交贡献，即表示你同意以项目的 [MIT 协议](LICENSE) 授权你的贡献。`packages/vm` 下的文件是 MPL-2.0，
`packages/render` 是 BSD-3-Clause，`packages/blocks` 是 Apache-2.0：对这几个目录的贡献，按你所改文件的许可证授权。
详见 [COPYRIGHT.md](COPYRIGHT.md)。

## 行为准则

所有参与者都请遵守我们的[行为准则](CODE_OF_CONDUCT.md)。友善待人。Scratch 社区里有很多年纪还小、正在学习的人，
请把每一个问题都当成好问题。
