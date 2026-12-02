# 译名对照

翻译这个编辑器时，先查这张表。它不长，但每一条都是**改了就会让人认不出来**的词。

## 铁律

0. **拼写跟 Scratch 走：美式英语**（color / center / gray / favorites）。源码里的
   `colour` 只是变量名，别跟着它。
1. **Scratch 里有的词，一律用 Scratch 官方的写法。** 用这个编辑器的人多半从
   Scratch 来，看到 `Sprite` 才知道是角色；我们自己起一个 `Role` 或 `Actor`，等于
   把这个编辑器从那个生态里摘出去。官方译法可以用
   `node scripts/i18n-scratch-terms.mjs <语言>` 从 `scratch-l10n` 里直接借。
2. **短。** 界面文案的第一要求是短，不是准确。中文四个字的按钮，英文写成
   `Import from the asset library` 就放不下了 —— 按钮上写 `Import`，剩下的话交给
   悬停提示。
3. **句末不加句号**，除非那是一段完整的说明文字。按钮、标签、菜单项都不加。
4. **大小写**：按钮和菜单项用 Title Case（`Save to Computer`），
   说明和提示用 sentence case（`Costumes are saved with the project`）。
   这是 Scratch 自己的做法，跟着它。

## Scratch 的词（不许自创）

| 中文 | English | 说明 |
|:--|:--|:--|
| 角色 | Sprite | 不是 Role / Character |
| 舞台 | Stage | |
| 背景 | Backdrop | 舞台的「造型」叫 Backdrop，不是 Background |
| 造型 | Costume | 不是 Skin / Look |
| 声音 | Sound | |
| 积木 | Block | |
| 积木栏 | Block Palette | 也可以简称 Palette |
| 工作区 | Code Area | Scratch 自己叫 Code；面板名用 Code |
| 脚本 | Script | 连在一起的一串积木 |
| 自制积木 | My Blocks | Scratch 的分类名就是这个 |
| 变量 | Variable | |
| 列表 | List | |
| 克隆体 | Clone | |
| 广播 | Broadcast | |
| 旋转方式 | Rotation Style | |
| 绿旗 | Green Flag | |
| 书包 | Backpack | |
| 画笔 | Pen | |
| 矢量图 / 位图 | Vector / Bitmap | 造型的两种格式 |
| 普通积木 / 返回值 / 布尔 | Stack / Reporter / Boolean | 积木的三种形状 |
| 常用（置顶分类） | Favorites | |

## Gandi 自己的词

这些 Scratch 里没有，定下来就别再改。

| 中文 | English | 说明 |
|:--|:--|:--|
| 场景 | Scene | 一个作品里可以有好几个，各自有角色和脚本 |
| 资源库 | Assets | 作品级的素材库；面板名用 Assets |
| 素材库 | Library | Scratch 官方素材那个库 |
| 面板 | Panel | |
| 停靠 / 布局 | Dock / Layout | 面板的排布 |
| 浮窗 | Floating panel | |
| 主题工作室 | Theme Studio | |
| 装配 | Rig | 引擎层那个编辑器 |
| 物体 | Object | 引擎层的概念（造型文件夹） |
| 调试 | Debugger | 面板名 |
| 快速造句 | Quick Add | 打一句话出一串积木 |
| 编曲台 | Arranger | 音乐编辑器里的多轨 |
| 卷帘 | Piano Roll | |
| 演奏曲线 | Automation | 音符下面那条曲线 |
| 片段 | Region | 编曲台上的一段 |
| 音色 | Instrument | |
| 音色库 | Soundfont | |
| 积木页 | Code Page | 一个角色的脚本分成几页 |
| 积木堆（C 口） | Block Stack | |
| 作用域三档 | Global / This Scene / This Sprite | 变量和自制积木共用 |
| 选框（位图选区） | Marquee | 和矢量的「选择」Select 分开 |
| 节点（工具） | Node | 比 Scratch 的 Reshape 能做的多，用通用叫法 |
| 补间 / 缓动 | Tween / Easing | |
| 洋葱皮 | Onion skin | |
| 编组 / 蒙版组 / 复合路径 | Group / Clip Group / Compound Path | |
| 布尔运算 | Union / Subtract / Intersect / Exclude | 按 Illustrator |
| 路径查找器 | Divide / Trim / Crop / Minus Back | 按 Illustrator |

## 容易翻错的

| 中文 | 对 | 错 | 为什么 |
|:--|:--|:--|:--|
| 关闭（对话框） | Close | Off | 两个意思要用 `t('关闭', {_: '…'})` 分开 |
| 关闭（开关） | Off | Close | 同上 |
| 打开（文件） | Open | On | 同上 |
| 打开（开关） | On | Open | 同上 |
| 导出 | Export | Output | |
| 导入 | Import | Load | |
| 撤销 / 重做 | Undo / Redo | | |
| 吸附 | Snap | Adhere | |
| 描边 | Stroke | Outline | Outline 是「轮廓化」那个操作 |
| 填充 | Fill | | |
| 补间 | Tween | Interpolation | 动画术语 |
| 洋葱皮 | Onion Skin | | 动画术语 |
| 量化 | Quantize | | 音乐术语 |
| 吸顶 / 贴边 | Snap to edge | | |

## 一词多义怎么办

同一句中文在不同地方是两个意思时，用语境参数把它们分开：

```ts
t('关闭')                    // 对话框上的按钮 → Close
t('关闭', {_: '开关'})        // 开关的状态 → Off
```

语言包里的键是 `关闭` + `` + `开关`。`node scripts/i18n-extract.mjs` 会把
出现次数多的词列出来，那就是要留神的地方。
