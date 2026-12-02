# 粒子 · 积木

扩展 id `gandiParticles`，共 21 块。用户文档在 `packages/editor/docs/features/particles.md`。

## 规矩

- **效果是资源**：在粒子编辑器里做，存在作品里，按 id 引用，改名不断。内置的叫模板。
- **发射器把效果放出来**：挂在角色身上，或者摆在场景里，在装配的「光与粒子」页里配。发射器上能单独改的只有五项
  （数量、大小、颜色、方向、不透明度）和效果自己声明的参数，其余跟着效果走。
- **积木只管运行起来以后的事**：什么时候发、改这一个发射器的五项和参数、放一次、问粒子碰没碰到我。
  积木不写进作品：停止、绿旗、场景从头开始时全部还原。
- **按名字找**：同名的一起响应，读数读第一个（粒子数相加）。先找我身上的，再找场景里的。
- **参数按名字认**：同名就是同一个旋钮，换了效果、新效果里有同名参数，改过的值照样管用。
- 上线后不能动：opcode、参数名和它们的先后、菜单名和菜单项的键。只加不改。

## 积木

记号：`[ ▾]` 下拉，`( )` 能放积木的输入。分组就是积木栏里的分节；后两节默认收起。

### 最常用

| opcode | 积木 | 说明 |
|:--|:--|:--|
| `play` | 在 `[AT ▾]` 播放 `[EFFECT ▾]` | 在那一点放一个没名字的发射器，放完自己消失。位置取执行那一刻的，之后不跟着我 |
| `playAt` | 在 x `(X)` y `(Y)` 播放 `[EFFECT ▾]` | 同上，舞台坐标 |
| `playWait` | 在 `[AT ▾]` 播放 `[EFFECT ▾]` 并等待 | 等这一次放完再往下；一直发的效果不等 |
| `controlEmitter` | 让 `[NAME ▾]` `[ACTION ▾]` | 开始 / 停止 / 清空 |
| `burstEmitter` | 让 `[NAME ▾]` 喷出 `(COUNT)` 颗 | 定位层喷正好这么多颗，其余层各按自己的「爆发」喷 |
| `setEmitter` | 把 `[NAME ▾]` 的 `[PROP ▾]` 设为 `(VALUE)` | 数量、大小、方向、不透明度，以及数 / 开关类型的参数 |
| `setEmitterColor` | 把 `[NAME ▾]` 的 `[PROP ▾]` 设为 `(COLOR)` | 颜色，以及颜色类型的参数 |
| `isTouching` | 碰到 `[EFFECT ▾]` 的粒子？ | 我的碰撞体（没有就按造型轮廓）里有没有这种效果的粒子。只在角色的积木栏里出现 |

### 调整

| opcode | 积木 | 说明 |
|:--|:--|:--|
| `changeEmitter` | 把 `[NAME ▾]` 的 `[PROP ▾]` 增加 `(VALUE)` | |
| `fadeEmitter` | 在 `(SECONDS)` 秒内把 `[NAME ▾]` 的 `[PROP ▾]` 变为 `(VALUE)` | 匀速变过去，等到变完。停止、发射器没了、同一项被新的设为 / 增加 / 变为顶掉时立刻放行 |
| `emitterValue` | `[NAME ▾]` 的 `[PROP ▾]` | 五项、粒子数、全部参数。找不到返回空（粒子数返回 0） |
| `setEmitterEffect` | 把 `[NAME ▾]` 换成 `[EFFECT ▾]` | 飞出去的粒子放完；改过的五项和参数留着 |
| `resetEmitter` | 把 `[NAME ▾]` 恢复原样 | 清掉积木对它的改动：五项、参数、换过的效果、开始 / 停止、正在走的渐变 |

### 碰到与通知

| opcode | 积木 | 说明 |
|:--|:--|:--|
| `removeTouching` | 清掉碰到我的 `[EFFECT ▾]` 粒子 | 被清掉的粒子照常触发效果里「消失时」的子粒子和通知。只在角色的积木栏里出现 |
| `whenNotify` | 当粒子通知 `[EVENT ▾]` | 帽子。效果里某个时机填了「通知积木」、名字是它时触发 |
| `notifyValue` | 这颗粒子的 `[PROP ▾]` | x、y、方向、速度、效果、碰到的角色。只在 `whenNotify` 起的脚本里有值 |

### 场景里的发射器

| opcode | 积木 | 说明 |
|:--|:--|:--|
| `placeEmitter` | 在 x `(X)` y `(Y)` 放一个 `[EFFECT ▾]` 叫 `(NAME)` | 放一个有名字的发射器，立刻开始。同名再放：效果一样只挪位置，效果不一样才换成新的 |
| `moveEmitter` | 把发射器 `[NAME ▾]` 移到 x `(X)` y `(Y)` | 只对场景里的起作用 |
| `removeEmitter` | 删除发射器 `[NAME ▾]` | 不再发，飞出去的放完后消失。编辑器里摆的，停止后回来 |

### 所有粒子

| opcode | 积木 | 说明 |
|:--|:--|:--|
| `clearAll` | 清空所有粒子 | 清掉执行它的那个场景里飞着的粒子，播放出来的一并删掉 |
| `setTimeScale` | 把粒子的时间倍率设为 `(VALUE)` | 0–8，0 是定住。对全部场景生效；停止或绿旗回到 1 |

积木栏顶上两颗按钮：「粒子编辑器」「光与粒子」。

## 菜单

| 菜单 | 能放积木 | 项 |
|:--|:--|:--|
| `places` | 是 | 我 `_myself_`、鼠标指针 `_mouse_`、我的各个挂点 |
| `effects` | 是 | 作品里的效果（键是 id）在前，内置模板（键如 `fire` `explosion`）在后。运行时 id 和名字都认 |
| `touchEffects` | 是 | 任意效果 `_any_`，其余同 `effects` |
| `emitters` | 是 | 我的发射器 `_mine_`、刚播放的 `_last_`、我身上的名字、场景里的名字、各 `placeEmitter` 积木里写过的名字 |
| `sceneEmitters` | 是 | 场景里发射器的名字、各 `placeEmitter` 积木里写过的名字 |
| `removable` | 是 | 同 `sceneEmitters`，加全部放的 `_all_` |
| `actions` | 否 | 开始 `start`、停止 `stop`、清空 `clear` |
| `props` | 否 | 数量 `amount`、大小 `size`、方向 `direction`、不透明度 `opacity`、各效果的数 / 开关参数（键是参数的名字） |
| `colorProps` | 否 | 颜色 `color`、各效果的颜色参数 |
| `values` | 否 | `props` 的四项、颜色 `color`、粒子数 `count`、全部参数 |
| `notifies` | 否 | 作品里各效果用过的通知名 |
| `particleValues` | 否 | `x` `y`、方向 `direction`、速度 `speed`、效果 `effect`、碰到的角色 `other` |

五项的单位：数量 0–1000 %，大小 1–1000 %，不透明度 0–100 %，都是 100 = 原样；方向是度，角色身上的相对角色
面朝的方向（0 = 正前方），场景里的是舞台方向（0 上、90 右）；颜色 `#rrggbb`。

## 运行时规则

- **不存档**：作品里只存效果、角色身上的发射器、场景里摆的发射器。积木放的、播放的、改过的值都不存。
- **绿旗 / 停止**：积木放的和播放的全删，改过的值清掉，时间倍率回 1，等着的脚本放行。
- **克隆体**：每只克隆体身上的发射器各自一份，出生时带上本体此刻被积木改过的值。
- **场景**：每个发射器归一个场景。场景暂停时粒子定住，离场时发射器连粒子一起拿掉，从头开始时积木放的和改过的清掉。
  按名字找、「清空所有粒子」、「删除发射器 [全部放的]」只管执行那块积木的线程所在的场景。
- **名额**：全场粒子默认 1 万颗（场景设置里能改）；发射器合计 2048 层；积木放的加播放的合计 256 个，满了最早的那个退场。
- **时间**：读按场景的引擎时钟，一步最长按 0.1 秒算。`fadeEmitter` 的秒数不乘粒子的时间倍率。
- **通知**：同一步里同一个场景、同一个名字只记头一条。「碰到时」碰到的是一个角色时，帽子只在那个角色（那一只克隆体）
  身上起；接了物理的层由物理接触触发。作品停着时不起。

## 旧积木去向

旧积木不迁移：旧作品里的旧粒子积木显示成占位块，要照新积木重搭。效果和发射器的数据读档时自动换成新的。

| 旧 opcode | 旧积木 | 去向 |
|:--|:--|:--|
| `rigControl` | 让我的发射器 [ ] [ ] | `controlEmitter`。暂停、继续去掉，用时间倍率 0 / 1 |
| `rigBurst` | 我的发射器 [ ] 立即发射 [ ] 个 | `burstEmitter` |
| `rigSet` | 把我的发射器 [ ] 的 [ ] 设为 [ ] | `setEmitter` / `setEmitterColor`。属性收成五项加参数，别的数在粒子编辑器里做成参数 |
| `rigChange` | 把我的发射器 [ ] 的 [ ] 增加 [ ] | `changeEmitter` |
| `rigValue` | 我的发射器 [ ] 的 [ ] | `emitterValue` |
| `rigAsset` | 我的发射器 [ ] 换成 [ ] | `setEmitterEffect` |
| `rigEffectParam` | 把我的发射器 [ ] 的效果参数 [ ] 设为 [ ] | `setEmitter` / `setEmitterColor` |
| `rigReset` | 我的粒子恢复成物体的设置 | `resetEmitter` |
| `rigCount` | 我的发射器 [ ] 的活粒子数 | `emitterValue` 的「粒子数」 |
| `create` | 创建发射器 [ ] 用 [ ] 在 x [ ] y [ ] | 一次性的用 `play` / `playAt`，要留着的用 `placeEmitter` |
| `control` | 发射器 [ ] [ ] | `controlEmitter`；删除用 `removeEmitter`；重播就是开始 |
| `burst` | 发射器 [ ] 立即发射 [ ] 个 | `burstEmitter` |
| `move` | 把发射器 [ ] 移到 x [ ] y [ ] 角度 [ ] | `moveEmitter`；角度用 `setEmitter` 的「方向」 |
| `follow` | 让发射器 [ ] [ ] 偏移 x [ ] y [ ] [ ] | 删。要跟着角色就挂在角色身上 |
| `set` | 把发射器 [ ] 的 [ ] 设为 [ ] | `setEmitter` / `setEmitterColor` |
| `change` | 把发射器 [ ] 的 [ ] 增加 [ ] | `changeEmitter` |
| `setEffectParam` | 把发射器 [ ] 的效果参数 [ ] 设为 [ ] | `setEmitter` / `setEmitterColor` |
| `value` | 发射器 [ ] 的 [ ] | `emitterValue` |
| `prewarm` | 发射器 [ ] 预热 [ ] 秒并等待 | 删。预热是效果里的设置 |
| `count` | 发射器 [ ] 的活粒子数 | `emitterValue` 的「粒子数」 |
| `eventInfo` | 粒子事件的 [ ] | `notifyValue`，配 `whenNotify` |
| `collider` | 几何碰撞体 [ ] [ ] x [ ] y [ ] 宽 [ ] 高 [ ] | 删。判断打没打中用 `isTouching` |
| `removeCollider` | 删除几何碰撞体 [ ] | 删 |
| `hits` | 取出发射器 [ ] 的命中事件 最多 [ ] 条 | `isTouching` 加 `removeTouching`；或效果里「碰到时」填通知，配 `whenNotify` |
| `inRegion` | x [ ] y [ ] 在我的粒子区域内？ | 删。发射器的「只在身上」代替它 |
| `defineModule` | 定义脚本模块 [ ] 代码 [ ] | 删。代码在粒子编辑器里写 |
| `rigModule` | 我的发射器 [ ] [ ] 脚本模块 [ ] | 删 |
| `rigParam` | 把我的发射器 [ ] 的脚本参数 [ ] 设为 [ ] | `setEmitter`。代码读效果的参数，没有另一套脚本参数 |
| `rigScript` | 我的粒子的脚本 [ ] | 删。错误在粒子编辑器和调试面板里看 |
| `systemOn` | 粒子 [ ] | 删。定住用时间倍率 0，清掉用 `clearAll` |
| `timeScale` | 粒子时间倍率 [ ] | `setTimeScale` |
| `total` | 屏上粒子数 | 这一版没有对应的积木 |
| `configJSON` | 粒子配置 JSON | 删 |
| `loadConfig` | 加载粒子配置 [ ] | 删 |
| `lastErrorText` | 粒子最近错误 | 删 |
