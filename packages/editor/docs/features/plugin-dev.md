# 插件开发

这一篇讲怎么给 Gandi 3.0 写插件：一个插件文件长什么样、能往编辑器里加什么、怎么装上调试、
卸载时要收拾什么。装插件、开关插件的操作见[插件](plugins.md)。

插件和扩展是两回事。**扩展**给作品加积木，跟着作品保存，打开作品的人都会装上；**插件**改的是
编辑器本身，比如加一个面板、一个顶栏按钮、一种积木操作手势。插件装在这台浏览器里，不写进作品。
要给作品加积木，看[扩展接口](extension-api.md)。

![示例插件「积木统计」：顶栏最右边多了一格，点开是一个浮窗面板](images/plugin-dev-2-panel.png)

## 先装上示例

编辑器自带一个能跑的示例插件「积木统计」，统计作品里每个角色有多少积木、多少段脚本。它把插件
能注册的三样东西（顶栏入口、面板、设置项）都用上了，适合照着改。

1. 顶栏右边的齿轮「设置」→ 左边选「插件」。
2. 在「安装插件」的输入框里填地址，点「安装」：

   ```text
   https://gandi.kuke.ink/examples/gandi-plugin-example.js
   ```

   本地跑开发服务器时地址是 `http://localhost:5173/examples/gandi-plugin-example.js`。
   源码在仓库的 `packages/editor/public/examples/gandi-plugin-example.js`。

3. 装上后「我的插件」下面多出一行，顶栏那排面板开关的最后多出一格图标，点它打开「积木统计」面板。

![装上之后，「我的插件」里列出它的名字、说明和地址](images/plugin-dev-1-installed.png)

## 一个插件文件长什么样

插件是一个普通的 `.js` 文件。编辑器用 `<script>` 标签加载它，加载完找 `window` 上新出现的、
带 `id` 和 `setup` 的那个对象，然后调一次 `setup`。所以插件文件要做的只有一件事：往 `window`
上挂一个这样的对象。

```js
(function () {
    window.MyGandiPlugin = {
        id: 'me.hello',            // 唯一 id，也是存设置用的前缀
        name: '你好',              // 显示在「我的插件」和设置里它那一页的导航上
        description: '一个最小的插件',
        setup(ctx) {
            const entry = ctx.registerEntry({
                id: 'hi',
                label: '打个招呼',
                onClick: () => alert(`作品里有 ${ctx.vm.runtime.targets.length} 个角色`)
            });
            return () => {
                // 卸载时调用。上面注册的入口编辑器会自己收掉，这里只收拾插件自己做的事。
            };
        }
    };
})();
```

几条规则：

- **全局变量叫什么都可以。** 编辑器按「这次加载新多出来的全局」去找，不需要事先声明名字。
  名字要起得独特一些：和页面上已有的全局重名时，这次加载不算「新出现」，编辑器只能退回到逐个
  查看所有全局，可能先找到别的插件。
- **对象上也可以是 `default`。** `window.X = {default: {id, setup}}` 也认，所以打包工具输出的
  ES 模块形状可以直接用。
- **`id` 要唯一。** 同一个 `id` 再装一次是「先卸掉旧的再装新的」，开发时改了代码重装不会装出两份。
- **用 `<script>` 而不是 `import()`。** 插件地址多半和编辑器不同源，`<script>` 不要求对方发
  CORS 头。代价是文件必须是普通脚本，不能是 ES 模块（顶层不能有 `import` / `export`）。

## setup 拿到的东西

`setup(ctx)` 的参数里有这些：

| 字段 | 是什么 |
|:--|:--|
| `editor` | 版本化编辑器 SDK：布局、面板、命令、项目、文件、素材、场景、舞台、主题、诊断等，见[完整手册](plugin-editor-api.md) |
| `engine` | 引擎编辑贡献、物体、装配、组件库，见[引擎接口](engine-api.md) |
| `vm` | 编辑器的虚拟机（scratch-vm），属于底层互操作对象；普通操作优先使用 editor SDK |
| `blockly` | 积木库，就是 `window.Blockly` |
| `workspace` | 兼容旧接口：当前已挂载工作区中首个匹配项，不保证是焦点工作区；多目标操作用 `editor.workspaces.list()`，不要长期缓存 |
| `registerEntry(entry)` | 往顶栏加一个入口，见下文 |
| `registerPanel(id, title, render)` | 注册一个面板，见下文 |
| `openPanel(id, floating?)` | 打开注册过的面板；`floating` 为 `true` 时浮成一个窗口，不然停靠进布局 |
| `registerSettings(title, settings)` | 往设置里加一组选项（插件在「插件」下面有自己的一页），见下文 |
| `settings.get(key, fallback)` / `settings.set(key, value)` | 读写这个插件自己的设置，存在这台浏览器里 |
| `msg(key)` | 目前原样返回 `key`，没有翻译 |

每个 `register…` 都返回 `{dispose}`，想提前撤掉某一项时调它；不调也没关系，插件卸载时编辑器
会把它注册过的东西全部收掉。

光照、物理、粒子这类引擎扩展也是借插件的这套装载方式进来的，它们的上下文里还有物体、装配页、
舞台叠加层等接口，写在[引擎接口](engine-api.md)里。普通插件一般用不到。

## 顶栏入口

```js
ctx.registerEntry({
    id: 'open',                 // 同一个插件可以注册好几个入口，用它区分
    label: '积木统计',          // 鼠标悬停时的提示
    icon: '<svg viewBox="0 0 24 24" …>…</svg>',  // 一段 SVG；不给就画 label 的第一个字
    onClick: () => ctx.openPanel('main', true)
});
```

入口画在顶栏那排面板开关的最后，和内置的面板开关之间隔开一段。图标用 `stroke="currentColor"`
或 `fill="currentColor"`，就能跟着主题和悬停状态变色。

## 面板

```js
ctx.registerPanel('main', '积木统计', host => {
    host.textContent = '这里画什么都行';
    const refresh = () => { /* 重画 */ };
    ctx.vm.on('PROJECT_CHANGED', refresh);
    return () => ctx.vm.off('PROJECT_CHANGED', refresh);   // 面板关掉时调用
});
```

`render` 拿到的是一个空的 `<div>`，往里放什么由插件决定，不需要 React。注册过的面板和内置面板
一样，能停靠、能浮起来、能存进布局。

- `render` 在**面板每次打开时**调用，返回的函数在**面板关掉时**调用。自己在 `render` 里挂的事件
  监听，要在这个返回的函数里摘掉。
- 面板里用编辑器的主题颜色，写 CSS 变量就会跟着换主题：`var(--g-text)` 正文、`var(--g-text-dim)`
  次要文字、`var(--g-line)` 分隔线、`var(--g-panel)` 面板底色、`var(--g-accent)` 强调色。
- `render` 抛错时，那一格会显示「插件面板出错：…」，不影响别的面板。

### 跟着作品变化重画

常用的两个 VM 事件：

| 事件 | 什么时候来 |
|:--|:--|
| `PROJECT_CHANGED` | 作品内容变了：积木、造型、声音、变量等增删改 |
| `targetsUpdate` | 角色列表或角色状态变了。**作品运行时每一帧都会来一次** |

监听 `targetsUpdate` 时，先算出要显示的内容，和上一次比较，没变就不重画。否则作品一运行，
面板就每帧重画一遍，会拖慢整个编辑器。示例插件里的 `draw` 就是这么做的。

## 设置项

```js
ctx.registerSettings('积木统计', [{
    key: 'onlyCurrent',
    label: '只统计当前角色',
    hint: '关掉时列出作品里所有角色',
    type: 'switch',
    value: false,                         // 没存过时的默认值
    onChange: value => { /* 当场生效 */ }
}]);

const onlyCurrent = ctx.settings.get('onlyCurrent', false);
```

设置项列在 设置 › 插件 下面这个插件自己的那一页上（导航里显示插件名）。用户改动后编辑器会把值存起来，并调 `onChange`；
插件之后任何时候用 `ctx.settings.get(key, 默认值)` 都能读到最新的值。

![示例插件「积木统计」在设置里的那一页](images/plugin-dev-3-options.png)

| `type` | 控件 | 其它字段 |
|:--|:--|:--|
| `switch` | 开关 | |
| `number` | 数字输入框 | |
| `text` | 单行文本框 | |
| `select` | 下拉框 | `options: [{label, value}]` |

## 收尾

`setup` 返回的函数在插件被卸载时调用（用户点了「卸载」，或者同一个 `id` 重装）。规则只有一条：
**编辑器知道的，编辑器收；插件自己做的，插件收。**

- 编辑器收：用 `register…` 注册的入口、面板、设置项，以及这个插件开着的面板；新 SDK 的订阅、计时器、命令、菜单、舞台覆盖层同样自动收回。
- 插件收：直接挂在 `vm` 或 `blockly` 上的事件监听、自己插进页面的 DOM、定时器、对积木库方法的
  修改。

`setup` 里中途抛错时，编辑器会把已经注册的东西收回去，这个插件算没装上，错误原因用红字写在设置页上；
其它插件不受影响。

## 用打包工具写

插件多起来以后，可以用 ES 模块写，再打包成一个挂全局的普通脚本。以 esbuild 为例：

```js
// src/index.js
export default {
    id: 'me.hello',
    name: '你好',
    setup(ctx) { /* … */ }
};
```

```sh
esbuild src/index.js --bundle --format=iife --global-name=MyGandiPlugin --outfile=dist/plugin.js
```

输出的 `dist/plugin.js` 会定义 `var MyGandiPlugin = {default: {...}}`，编辑器认得 `default`，
直接装这个文件就行。用 webpack（`output.library.type: 'window'`）或 Rollup（`format: 'iife'`
加 `name`）也可以，只要输出是普通脚本、最后在 `window` 上挂出这个对象。

## 调试

- **改了就重装。** 本机文件装的插件，编辑器存的是当时选中那一刻的内容，改了文件要在「安装插件」里
  再选一次；用地址装的，再点一次「安装」。同一个 `id` 会替换掉旧的那份。
- **本地起一个静态服务器装地址**，比反复选文件方便，例如在插件目录里跑 `npx serve`，然后填
  `http://localhost:3000/plugin.js`。
- 出错信息在浏览器开发者工具的控制台里。`setup` 里抛的错，设置页也会写出来。

## 和 Gandi 2.0 插件的区别

Gandi 2.0 的插件是一个 React 组件，挂载即生效；Gandi 3.0 的插件是一个普通的 `setup` 函数，
返回一个收尾函数。上下文也不同：没有 redux、埋点和 2.0 的协作管理器，多了 `registerPanel`。
所以 2.0 的插件不能直接装进 3.0，要按这一篇的格式改写；宿主交给编辑器的插件里如果有 2.0 格式的，
会被跳过。

## 相关

- [编辑器插件 SDK](plugin-editor-api.md)：全部命名空间、方法、参数、权限、生命周期、布局平铺和可运行工具箱示例
- [插件](plugins.md)：装、卸载、开关插件，内置插件一览
- [扩展接口](extension-api.md)：给作品加积木
- [引擎接口](engine-api.md)：引擎扩展用的那部分上下文
