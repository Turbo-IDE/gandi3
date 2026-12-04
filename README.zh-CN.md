<div align="center">

<img src=".github/assets/banner-zh.jpg" alt="Gandi 3 — 把 Scratch 做成可视化的 2D 游戏引擎" width="100%">

[English](README.md) · **简体中文**

[![License: MIT](https://img.shields.io/badge/license-MIT-12E8E0?style=flat-square)](LICENSE) [![PRs welcome](https://img.shields.io/badge/PRs-welcome-FFE600?style=flat-square)](CONTRIBUTING.zh-CN.md) ![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white) ![React](https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black) ![Vite](https://img.shields.io/badge/Vite-5-646CFF?style=flat-square&logo=vite&logoColor=white) ![WebGL](https://img.shields.io/badge/WebGL-2D_渲染-990000?style=flat-square&logo=webgl&logoColor=white) ![pnpm](https://img.shields.io/badge/pnpm-workspace-F69220?style=flat-square&logo=pnpm&logoColor=white)

**[在线体验](https://gandi.kuke.ink/editor/)** · **[功能文档](https://gandi.kuke.ink/docs/)** · [官网](https://gandi.kuke.ink) · [参与贡献](CONTRIBUTING.zh-CN.md) · [更新日志](packages/editor/docs/CHANGELOG.md)

<sub>[设计语言与多窗口](#现代设计语言与多窗口布局) · [2D 引擎](#开箱即用的-2d-游戏引擎) · [主题与插件](#自定义主题与开放插件生态) · [创作工具](#内置美术与音频创作工具) · [调试器](#深度调试工作台) · [底层性能](#编译器克隆体与底层性能优化) · [文本与 AI](#积木文本语法与-ai-协作) · [快速开始](#快速开始)</sub>

</div>

---

**Gandi 3** 将广受欢迎的 Scratch 积木语言重构为一款**可视化 2D 游戏引擎**。你依然用熟悉的积木搭建逻辑，而围绕它展开的是一套完整的现代引擎体验：克制统一的现代设计语言、自由停靠的多窗口工作台、开箱即用的 2D 引擎管线（物理、光照、粒子、瓦片地图、动画状态机、输入系统与深度调试器），以及极高自由度的自定义主题、插件 SDK 与开放扩展生态。即便是包含数万块积木的大型作品，编辑与运行也依然流畅。

原生兼容标准 Scratch `.sb3` 文件与 Gandi 2 作品，打开即可继续创作。

<div align="center">
<img src=".github/assets/zh/editor.png" alt="Gandi 3 编辑器：左侧为角色与积木栏，中间为工作区，舞台浮动于右上角" width="96%">
</div>

## 核心特性

### 现代设计语言与多窗口布局

Gandi 3 围绕长时间复杂开发重新打磨了整套**现代游戏引擎设计语言**——清晰克制的信息层级、低视觉噪音的深浅表面、可选毛玻璃与微动效、全编辑器统一的右键菜单与可自定义快捷键。

- **多窗口与多编辑目标**：彻底打破 Scratch「一次只能编辑一个角色」的限制。可以同时打开多个角色的工作区、造型区或声音区，并**跨窗口直接把积木、造型或音频拖入另一个角色**；单个角色支持划分为多页脚本，长脚本可用命名代码框分组与折叠。
- **一切皆可停靠，布局随心定制**：舞台、角色树、独立积木栏、工作区、造型、声音、资源与调试工作台均为独立面板——自由分栏、合并标签页、拖出悬浮、吸附屏幕边缘或收起为小窗。支持保存多套自定义布局（如「写代码」「画造型」「调关卡」）、锁定布局防误触、一键切换与导入导出。
- **多场景架构**：将主菜单、关卡与 Boss 战拆分为独立场景，各自拥有舞台、角色与变量；支持场景后台并行运行，以及画中画式的场景嵌套渲染。
- **全局检索与高效编辑**：跨所有角色和场景实时搜索真实积木（支持拼音匹配）、按值或整块积木批量查找替换，以及中键呼出的「快捷添加」——输入一句话即可生成整串积木。

| 多窗口跨角色直接拖拽积木 | 自由分栏与面板停靠布局 |
|:--|:--|
| <img src="packages/editor/docs/features/images/multi-workspace-2-drag.png" alt="同时打开两个角色的工作区，直接跨窗口拖拽积木"> | <img src="packages/editor/docs/features/images/dock-layout-5-drop-split.png" alt="拖动面板时的实时分栏停靠落点"> |

<div align="center">
<img src=".github/assets/zh/search.png" alt="全局搜索：跨所有角色实时渲染匹配的积木结果" width="76%">
</div>

### 开箱即用的 2D 游戏引擎

核心游戏引擎能力全部可视化配置，无需繁琐胶水代码，按下绿旗即刻生效：

| | |
|:--|:--|
| **2D 光照**<br>点光、聚光与日月光，支持角色实时阴影投射、法线贴图、自发光与泛光后处理。选择画面风格并布置光源，即可快速营造夜景、室内或城镇光影。 | **粒子系统**<br>完整的实时特效编辑器，涵盖火焰、烟雾、雨雪、爆炸与魔法等效果，支持多图层、子粒子发射器与实时预览；特效可挂载至角色，也可直接置于场景中。 |
| <img src=".github/assets/zh/lighting.png" alt="2D 光照编辑器：直接在真实舞台上调节光源与阴影"> | <img src=".github/assets/zh/particles.png" alt="粒子编辑器：篝火特效实时预览"> |
| **动画系统**<br>按造型名自动识别动画片段，配备含事件与属性轨道的时间轴，以及支持状态转移、混合空间、动画层与参数的动画状态机；支持导入精灵图、Aseprite 与 GIF。 | **瓦片地图**<br>支持方格、等距与六边形三种网格，提供地形笔刷、规则层以及逐瓦片碰撞与标签配置；可直接导入 Tiled、LDtk 与 RPG Maker 地图。 |
| <img src=".github/assets/zh/animation.png" alt="动画状态机编辑器"> | <img src=".github/assets/zh/tilemap.png" alt="瓦片地图编辑器"> |
| **物理引擎**<br>支持刚体、碰撞体、关节、液体、软体、绳索与力场。在装配编辑器中可视化配置角色物理属性，运行即生效。 | **输入系统**<br>基于「动作（Action）」的输入抽象，支持自定义改键、按键组、游戏手柄、移动端触屏控件，以及开箱即用的游戏内键位设置页。 |

### 自定义主题与开放插件生态

从界面质感、积木几何形态，到编辑器功能与引擎底层能力，Gandi 3 在每一层都预留了极高的定制自由度。

- **深度主题系统与主题工作室**：远不止深浅色切换——内置 **11 套风格迥异的预设主题**（深色、浅色、深海、松林、紫晶毛玻璃、余烬、暖砂纸感、晨雾、高对比、黑绿像素终端、粉白糖果）。**主题工作室**开放核心色板、圆角、阴影、毛玻璃模糊度、动效强度、字体、自定义背景图与音效，更支持精细定制**积木本身的几何形态**（尺寸、凸起高度/宽度、四角圆角、帽子弧度、输入槽圆度与分类配色），并支持一键导出分享。

| 糖果主题：粉白圆角与微透浮窗 | 像素主题：终端等宽字与 90° 直角积木 |
|:--|:--|
| <img src="packages/editor/docs/features/images/theme-8-preset-candy.png" alt="糖果主题：粉白配色、柔和圆角与微透舞台浮窗"> | <img src="packages/editor/docs/features/images/theme-9-preset-pixel.png" alt="像素主题：黑底绿字终端风格与纯直角积木"> |

- **高自由度编辑器插件系统（Plugin SDK）**：插件用于直接改造和扩展**编辑器本身**，内置插件与外部插件共享同一套版本化 [`ctx.editor` SDK](packages/editor/docs/features/plugin-editor-api.md)，支持通过 URL 或本地 `.js` 文件一键安装，卸载时自动回收资源。插件可注册**原生级可停靠/悬浮面板、顶栏快捷入口、专属设置页、命令与快捷键**，并可编程操控布局、主题、场景与积木画布（内置的「批量框选积木」「下拉菜单搜索」「跳转自制积木定义」「多行积木输入框」均基于同一机制）。

```js
window.MyGandiPlugin = {
    id: 'me.hello-panel',
    name: '示例面板',
    setup(ctx) {
        ctx.registerPanel('main', '示例面板', host => {
            host.textContent = `当前角色数：${ctx.vm.runtime.targets.length}`;
        });
        ctx.registerEntry({
            id: 'open',
            label: '示例面板',
            onClick: () => ctx.openPanel('main', true)
        });
    }
};
```

- **开放扩展库与引擎级扩展接口（Extensions & Engine API）**：兼容 Scratch、Gandi 及社区扩展，内置扩展库支持按分类与关键词一键检索安装，也支持加载自定义扩展 URL 或本地文件。更进一步，第三方扩展可通过 **[引擎扩展接口](packages/editor/docs/features/engine-api.md)**（`window.__gandi3Engine`）将**装配属性分节、可视化工具、舞台叠加层与场景设置**原生融入编辑器——内置的物理、2D 光照与粒子系统正是基于同一套接口构建的。

<div align="center">
<img src="packages/editor/docs/features/images/extensions-1-library.png" alt="内置 Gandi 扩展库：支持搜索与多分类筛选" width="92%">
</div>

### 内置美术与音频创作工具

- **造型编辑器**：无限画布的矢量与位图一体化编辑器，支持图层、路径布尔运算、蒙版、混合模式、路径文字、洋葱皮、补间动画与 WebM 导出；GIF 动图和视频可直接作为造型使用。
- **音乐工作台**：集成多轨编曲台、钢琴卷帘、支持单轨效果链的混音台、SoundFont 乐器库与波形编辑器。

<div align="center">
<img src=".github/assets/zh/paint.png" alt="造型编辑器" width="88%">
</div>

### 深度调试工作台

调试工作台内置 11 个专业页签，帮助你精准定位逻辑缺陷与帧率瓶颈：

- **断点与单步调试**：支持单步进入、跳过、跳出与条件断点，并提供变量、广播与克隆体断点。
- **性能与状态剖析**：支持帧级性能录制、变量监视、渲染统计与内存检视。
- **自动化诊断与实时辅助**：内置 13 条性能诊断规则，自动定位常见卡顿成因并给出可执行建议；配套舞台 F3 风格实时信息叠加层与编辑期静态「问题」检查面板。

<div align="center">
<img src=".github/assets/zh/debug.png" alt="调试工作台：概览与性能诊断结论" width="66%">
</div>

### 编译器、克隆体与底层性能优化

Gandi 3 对 VM 编译器、线程调度、克隆体生命周期、广播分发、WebGL 渲染器与积木工作区进行了全链路底层优化，让大型复杂作品和高密度同屏对象也能稳定流畅运行。以下数据均来自同机优化前后的实测对比，完整方法与数据见 [编辑器性能报告](packages/editor/docs/features/performance-editor.md) 与 [运行时性能报告](packages/editor/docs/features/performance-runtime.md)：

- **VM 编译器深度优化**：全工程数值变量拆箱槽、常量折叠、自制积木内联与常量参数特化；无让出（non-yielding）脚本与 `重复执行` 循环体直接编译为普通 JS 函数（免去生成器恢复开销）；扩展积木支持同步直调、固定参数形状与 `compile` 内联模板，扩展密集循环提速 **2–7×**。
- **万级克隆体与高频建删**：按角色维护线程表与头尾双端索引移除，彻底消除克隆体创建/销毁随数量线性退化的问题——**10,000–11,450 个独立运行脚本的克隆体稳跑 60 fps**，5,000 克隆体粒子高频建删（每帧建删各 100 个）仍保持 **57–60 fps**。
- **广播索引与高效调度**：按广播名直接缓存接收脚本、增量维护线程表、跨线程复用编译产物并大幅压低短命线程 GC 抖动，使单帧新建 2,700 条线程、调用 3.4 万次扩展积木的广播驱动动作引擎从 **25 fps 跃升至 60–76 fps**。
- **WebGL 合批渲染与位图碰撞**：多纹理槽 `drawArraysInstanced` 实例化合批（单批最多复用 8 张贴图）、视口外剔除、统一显存预算与上下文丢失原地恢复；碰撞检测改用 1-bit 压缩轮廓与层级占用位图，满屏未命中从 **24.4 ms 降至 93 µs**。
- **超大规模工作区视口裁剪**：三级 SVG 积木裁剪（整串摘除 / 尾部裁剪 / 上半段清绘）配合增量差分，单角色近两万块积木依然丝滑缩放与平移。

| 测试场景 | 优化前 | Gandi 3 |
|:--|--:|--:|
| 缩放含 **19,899 块积木**的单角色工作区 | 1,679 ms / 帧 | **17 ms / 帧**（97×） |
| 该工作区的 DOM 节点数 | 106,690 | **3,345**（32×） |
| **10,000 个克隆体**各跑独立脚本（60 / 120 上限） | 38 fps | **60 / 97 fps** |
| **11,450 个反弹克隆体**压力测试 | ~5 fps | **60 fps**（满帧） |
| **5,000 个克隆体**每帧新建/删除各 100 个 | 30–38 fps | **57–60 fps** |
| 广播驱动动作引擎（单帧 2,700 线程 / 3.4 万次扩展调用） | 25 fps | **60–76 fps** |
| 积木编写的软件光线追踪器 | 2.3 fps | **7.9 fps**（3.4×） |
| 画布扩展作品（120 fps 上限） | 30 fps | **118 fps**（3.9×） |

### 积木文本语法与 AI 协作

- **积木文本语法**：每段积木脚本均可无损转换为类 JavaScript 文本，并编译还原为完全一致的积木；控制流、运算、变量与列表均贴近现代脚本语言习惯。
- **代码模式（实验性）**：直接以文本形式编辑整页积木脚本，提供代码补全并与调试器联动。
- **[Gandi CLI](packages/cli)**：将 Claude Code、Codex 等 AI 编程助手接入浏览器中打开的作品。AI 可以创建角色、编写积木、绘制造型、配置物理与光照，并在后台运行游戏、截图验证与核对变量后再交还给你——通过自然语言即可驱动完整的游戏构建流程。

```js
const score = stage.variable("score", 0);

when.flagclicked(() => {
    score = 0;
    repeat(10, () => {
        motion.movesteps(10);
        if (sensing.touchingobject("_edge_")) {
            score += 1;
            looks.say(`碰到边缘 ${score} 次`);
        }
    });
});
```

```sh
npm install -g @kukemc/gandi-cli
gandi up          # 连接浏览器中打开的编辑器
```

### 更多能力

- **协作与版本管理**：支持实时多人协作（实时同步协作者光标、独立撤销栈）、自动版本历史与作品级资源库。
- **作品内代码文件**：支持在 `.sb3` 作品内直接创建和编辑 JS、Python、JSON、GLSL 等代码文件（内置 Monaco 编辑器）。
- **增强的积木表达力**：支持 `➕` / `➖` 可扩展参数积木；自制积木支持 C 型结构、返回值、自定义颜色与异步执行。
- **双语与平板适配**：原生中英文界面，完整适配平板触控手势。

**[浏览完整功能文档 →](https://gandi.kuke.ink/docs/)**

## 快速开始

需要 [Node.js](https://nodejs.org) 20+ 与 [pnpm](https://pnpm.io) 9（运行 `corepack enable` 即可自动启用对应版本的 pnpm）。

```sh
git clone https://github.com/kukemc/gandi3.git
cd gandi3
pnpm install
pnpm dev          # 启动编辑器：http://localhost:5173
```

其他常用命令：

```sh
pnpm typecheck       # 编辑器类型检查
pnpm test            # 运行时与 CLI 单元测试
pnpm build           # 生产构建（引擎扩展 + 编辑器）
pnpm build:blocks    # 使用 Closure Compiler 重新编译积木库（见 packages/blocks）
```

## 仓库结构

Gandi 3 采用 pnpm Monorepo 架构，按引擎子系统分层组织，跨模块改动可在同一个 PR 中完成：

```
packages/
  editor/    编辑器界面：Vite + React + TypeScript
  vm/        运行时：线程、调度、编译器、场景、瓦片地图、动画、输入
  render/    WebGL 渲染器：造型皮肤、合成、瓦片地图绘制
  blocks/    积木编辑器，fork 自 scratch-blocks（Blockly）
  fx/        光照、粒子、物理三个引擎扩展
  cli/       面向 AI Agent 的 Gandi CLI（npm 包名 @kukemc/gandi-cli）
tests/e2e/   浏览器验收测试
examples/    示例作品
```

功能文档位于 [`packages/editor/docs/features`](packages/editor/docs/features/README.md)。线上站点服务（协作服务端、创意工坊、反馈中心与官网）另行维护，不包含在本仓库中。

## 为什么做 Gandi 3

我是一名热爱 Scratch 的独立开发者。积木编程直观、友好、所见即所得，能够让想法很快变成可玩的作品。但每当想用它认真完成一款真正的游戏，瓶颈就会很快浮现：缺少物理、光照、多场景与瓦片地图等基础引擎能力，缺乏真正的调试与性能分析工具，单个角色堆叠上万块积木后编辑器也会迅速陷入卡顿。

**Gandi 3 的目标，是让 Scratch 拥有接近 Godot 与 Unity 的 2D 游戏开发体验**——让创作者几分钟即可上手，用早已熟悉的积木做出真正完整、富有表现力的游戏。目前项目已经搭建起扎实的基础，但距离理想形态仍有很长的路要走；因此我将整个引擎与编辑器以 **MIT 协议** 完整开源，期待与 Scratch 社区一起持续演进。

> **说明**：Gandi 3 是由个人发起的独立开源项目，由 **[CCW（共创世界）](https://www.ccw.site)** 提供官方商业合作与赞助支持。本项目不隶属于 Scratch 基金会，亦未获得其官方背书。

## 商业合作伙伴与赞助方

本项目由 **[CCW（共创世界）](https://www.ccw.site)** 提供官方商业合作与赞助支持，并作为核心创作工具接入 CCW 平台。

## 参与贡献

无论规模大小，每一份贡献都弥足珍贵——修正错别字、完善翻译、补充文档、编写插件或示例作品、反馈 Bug，或是实现新的引擎模块，我们都热烈欢迎。

- 阅读 **[贡献指南](CONTRIBUTING.zh-CN.md)**，了解环境搭建、代码规范与 PR 提交流程。
- 可以从带有 `good first issue` 标签的 Issue 开始上手。
- 请遵守我们的 **[行为准则](CODE_OF_CONDUCT.md)**。
- 如发现安全漏洞，请通过 **[SECURITY.md](SECURITY.md)** 私下报告，切勿直接提交公开 Issue。

## 特别鸣谢

Gandi 3 的诞生离不开 Scratch 开源生态长期以来的积累与贡献。在此向以下项目及团队致以诚挚的感谢：

- **[Scratch 基金会（Scratch Foundation）](https://scratch.mit.edu)** · [GitHub](https://github.com/scratchfoundation)<br>
  创造了 Scratch 并开源了核心运行时、渲染器与积木架构，让无数人爱上编程。Gandi 3 的底层直接构建于 [`scratch-vm`](https://github.com/scratchfoundation/scratch-vm)、[`scratch-render`](https://github.com/scratchfoundation/scratch-render)、[`scratch-blocks`](https://github.com/scratchfoundation/scratch-blocks) 与 [`scratch-parser`](https://github.com/scratchfoundation/scratch-parser) 之上。
- **[TurboWarp](https://turbowarp.org)** · [GitHub](https://github.com/TurboWarp)<br>
  在 Scratch 编译器与运行时性能优化领域作出了开创性贡献，极大拓宽了 Scratch 作品的性能上限。Gandi 3 的运行时直接受益于 [`TurboWarp/scratch-vm`](https://github.com/TurboWarp/scratch-vm) 及 `@turbowarp/*` 等开源组件。
- **[Gandi-IDE](https://github.com/Gandi-IDE)**<br>
  开源了面向复杂作品的运行时与渲染器增强实现，并推动了 Scratch 创作社区的发展。Gandi 3 承接并参考了 [`Gandi-IDE/scratch-vm`](https://github.com/Gandi-IDE/scratch-vm) 与 [`Gandi-IDE/scratch-render`](https://github.com/Gandi-IDE/scratch-render) 的诸多基础工作。
- **[Google Blockly](https://developers.google.com/blockly)** · [GitHub](https://github.com/google/blockly)<br>
  构建了强大且可扩展的可视化积木编辑框架，为 `scratch-blocks` 及 Gandi 3 的积木工作区提供了坚实基石。

同时感谢更广泛的开源社区，以及每一位提出反馈、分享建议与提交代码的贡献者。

## 许可证

Gandi 3 整体采用 **[MIT 协议](LICENSE)** 开源。

衍生自上述上游项目的子目录保留其原始开源协议：

- **运行时**（`packages/vm`）：**[MPL-2.0](packages/vm/LICENSE)**（其中 `scratch-parser` 为 BSD-3-Clause）
- **渲染器**（`packages/render`）：**[BSD-3-Clause](packages/render/LICENSE)**
- **积木编辑器**（`packages/blocks`）：**[Apache-2.0](packages/blocks/LICENSE)**

完整的目录级版权归属与内置资源许可请查阅 **[COPYRIGHT.md](COPYRIGHT.md)**。

「Scratch」是 Scratch 基金会的注册商标。Gandi 3 未获得 Scratch 基金会的官方认可，亦与其无隶属关系。

MIT 许可证仅适用于源代码，**不授予任何商标或品牌使用权**。**「Gandi」名称、Gandi Logo 及相关视觉标识的版权与商标权益均归 [CCW（共创世界）](https://www.ccw.site) 所有。** 未经书面许可，任何基于本项目的二次分发、衍生版本或商业产品均不得使用上述名称及 Logo，亦不得暗示与 CCW（共创世界）或本项目存在官方关联或背书。

<div align="center">
<br>
<sub>如果 Gandi 3 对你的创作有所帮助，欢迎点一颗 ⭐，让更多人发现它。</sub>
</div>
