# 编辑器插件 SDK

本文是编辑器插件的接口手册，适用于 `ctx.editor.apiVersion === '1.0.0'`。
安装、普通脚本格式和最小插件见[插件开发](plugin-dev.md)；引擎组件、装配工具和扩展编辑器见
[引擎接口](engine-api.md)。本手册列出的接口由编辑器实际提供，不需要访问 React 私有树或 monkey patch。

## 1. 入口、版本和兼容性

```js
window.MyEditorPlugin = {
    id: 'author.editor-tools',
    name: '编辑器工具',
    setup(ctx) {
        const api = ctx.editor;
        if (!api || api.apiVersion.split('.')[0] !== '1') {
            throw new Error('需要 Editor SDK 1.x');
        }
        console.log(api.capabilities);
    }
};
```

三个层次：

| 入口 | 用途 | 稳定性 |
|:--|:--|:--|
| `ctx.editor` | 按领域组织的编辑器 SDK | 本文定义的 1.x 公共契约 |
| `ctx.engine` | 物体、装配、光照/物理/粒子编辑贡献、React 和组件库 | 见引擎接口，各贡献具有自己的约束 |
| `ctx.vm`、`ctx.blockly`、`getRaw*`、工作区对象 | 高级互操作、底层能力未封装时的逃生口 | 内部对象，不保证跨版本字段兼容 |

旧的 `registerEntry/registerSettings/registerPanel/openPanel/settings` 继续可用。
引擎接口原先在上下文顶层的字段也保留。新代码推荐使用明确的命名空间。

`capabilities` 是已接入领域的只读字符串数组，不表示该领域的每一个内部方法都已标准化。
例如有 `tilemaps` 不代表存在稳定的地图笔刷编辑 API；底层能力通过 `getRaw*` 明确区分。
粒子、物理等扩展没有安装时，命名空间仍存在，但相应能力可以不可用。

TypeScript 工程可引用源码类型：

```ts
import type {PluginModule, PluginContext} from './src/plugins/types';
import type {EditorPluginApi} from './src/plugins/editorContext';
```

外部脚本运行时不能直接使用这些源码 `import`；需要先打包成普通脚本。
当前没有独立发布的 npm SDK 包。类型是源码的一部分，不要把 `/src/` 当成生产服务器公共模块地址。

## 2. 通用约定

### 2.1 ID、快照和返回值

- 对角色、积木页、文件、素材按稳定 ID 操作，不缓存数组下标。
- 以 `getSnapshot/list/get/current` 返回的普通记录通常是副本。修改副本不会修改编辑器。
- `getRaw*`、`workspaces.list().workspace` 和 `stage.getCanvas()` 明确返回内部活对象。
- `files.readBytes()` 返回字节副本。二进制必须使用字节 API，不能先转为 UTF-8 再写回。
- 底层已有动作部分返回 `boolean/null/void`，SDK 保留其含义。`void` 不保证操作成功，特别是原动作会显示通知时。
- 不存在跨所有子系统的数据库事务。多步操作中前几步可以已完成，后续失败不自动回滚。

### 2.2 生命周期和取消

所有 `ctx.editor` 订阅、计时器、命令、菜单和舞台覆盖层由当前安装管理，卸载或 setup 失败时清理。
注册方法返回 `{dispose()}`，可以提前释放。`dispose()` 可重复调用。
引擎的 `objects.on/onChange` 仍返回退订函数，并自动纳入安装清理。

同步 `setup()` 返回可选收尾函数。不要把 setup 写成 async；把异步任务放在内部，并用
`api.lifecycle.signal` 取消网络请求。清理函数即使有一项抛错，其余资源仍会清理。
卸载后的 SDK 读写、注册会抛 `PLUGIN_DISPOSED`；托管事件回调不再执行。

```js
setup(ctx) {
    const api = ctx.editor;
    api.lifecycle.listen(window, 'resize', () => console.log(api.layout.getBounds()));
    api.lifecycle.interval(() => console.log(api.stage.modes()), 1000);
    fetch('https://example.org/data.json', {signal: api.lifecycle.signal})
        .then(r => r.json())
        .then(data => {
            if (api.lifecycle.disposed) return;
            // 此处再使用 API；不要复用卸载前的裸 VM 对象。
        })
        .catch(error => { if (error.name !== 'AbortError') console.error(error); });
}
```

卸载不是时间倒流：已经提交到 VM 的改动不会自动还原。
引擎/VM 内部已经开始的异步解码、复制和加载，不一定可中止。SDK 对扩展安装、资源导入、角色/场景删除等
路径在延迟提交处增加守卫；其余旧内部动作仍可能完成已发出的工作，不应宣称统一强取消。

### 2.3 权限与安全

插件是与编辑器同一页面执行的受信任 JavaScript，**不是安全沙箱**。
SDK 的权限检查用于提前拒绝误操作，不能阻止一个恶意插件直接访问 `ctx.vm` 或 DOM。
只安装可信来源。不要把本机凭据、账号 token 或服务商密钥写进作品、通知和日志。

协作中的主要权限：

| 数据 | 权限 |
|:--|:--|
| 积木、积木页、变量/列表 | `edit.blocks` |
| 造型/背景 | `edit.costumes` |
| 声音 | `edit.sounds` |
| 角色结构 | `edit.sprites` |
| 场景结构 | `edit.scenes` |
| 资源库真实条目 | `edit.library` |
| 代码资源文件、片段投影文件 | `edit.code` |
| 引擎数据、粒子效果 | `edit.engine` |
| 作品运行设置、扩展 | `edit.project` |

进入协作尚未完成时，SDK 写入口会拒绝。退出协作后，本地作品不需要房间权限。
主题、快捷键、本机偏好和插件设置是本机数据，不要求协作作品写权限。

### 2.4 常见错误码

错误是 `Error`，公共守卫错误附有 `code`；底层原生错误不一定有 code。

| code | 含义 | 建议 |
|:--|:--|:--|
| `PLUGIN_DISPOSED` | 这次安装已卸载 | 停止任务，不重试旧 ctx |
| `HOST_UNAVAILABLE` | Dock 宿主尚未挂载或已卸载 | 等编辑器可用 |
| `PERMISSION_DENIED` | 缺少当前协作权限 | 提示用户，不绕过 SDK |
| `EDITOR_BUSY` | 进入协作、拖动面板/积木中 | 操作结束后由用户重试 |
| `LAYOUT_LOCKED` | 本机布局锁或协作跟随锁 | 不偷偷解锁 |
| `LAYOUT_CONFLICT` | expectedRevision 已过期 | 重读布局并重新计算 |
| `LAYOUT_PENDING` | 上次整体布局写入还未发布 | 等一次布局订阅，再发下一次写入 |
| `INVALID_LAYOUT` | 布局结构不合法或通过布局偷偷关闭面板 | 修正输入 |
| `INVALID_ARGUMENT` | 非法数字/参数 | 修正输入 |
| `NOT_FOUND` | 对象已不存在 | 重新枚举，不复用旧 ID |
| `DUPLICATE_ID` | 同安装重复注册命令等 | 使用不同局部 ID |
| `COLLAB_ACTIVE` | 房间中尝试整项目替换 | 使用编辑器协作导入流程 |
| `PROJECT_CHANGED` | 异步操作期间作品被替换 | 丢弃旧结果，不写新作品 |
| `COMMAND_DISABLED` | 命令 enabled 为 false | 更新 UI 禁用状态 |
| `UNAVAILABLE` | 可选扩展未安装 | 提示安装或隐藏入口 |
| `READ_ONLY` | 尝试写只读传感值 | 使用可写变量 |

## 3. 生命周期和事件

以下表中 `Disposable` 表示 `{dispose(): void}`。

| 方法 | 参数/返回 | 说明 |
|:--|:--|:--|
| `lifecycle.signal` | `AbortSignal` | 安装卸载时 abort |
| `lifecycle.disposed` | `boolean` | 当前是否已卸载 |
| `lifecycle.add(cleanup)` | `()=>void → Disposable` | 托管任意清理函数 |
| `lifecycle.listen(target,name,listener,options?)` | DOM EventTarget → Disposable | 自动 removeEventListener |
| `lifecycle.timeout(fn,ms)` | ms≥0 → Disposable | 一次性计时器 |
| `lifecycle.interval(fn,ms)` | ms≥16 → Disposable | 循环计时器，卸载时停止 |
| `lifecycle.animationFrame(fn)` | `(time:number)=>void → Disposable` | 只请求一帧，不是永久循环 |
| `events.onVm(name,fn)` | `(...args)=>void → Disposable` | VM EventEmitter 事件 |
| `events.onRuntime(name,fn)` | 同上 | runtime EventEmitter 事件 |
| `events.onProjectChanged(fn)` | `()=>void → Disposable` | VM 的 `PROJECT_CHANGED` |

事件名和原始 payload 来自 VM，不是 SDK 重新定义的数据协议。`targetsUpdate` 和监视器事件可能每帧发生；
不要每次遍历整个作品或重画全部 UI。根据内容签名去重，必要时合并到下一帧。

## 4. 面板和布局

### 4.1 面板标识与清单

```js
const blocks = api.panels.id('blocks', targetId, pageId);
api.panels.open(blocks);
const own = api.panels.ownId('main'); // plugin:<插件id>/main
```

| 方法 | 返回/行为 |
|:--|:--|
| `panels.id(kind,targetId?,pageId?)` | 构造内置面板 ID |
| `panels.parseId(id)` | `{kind,targetId,fileId}` 或 null；插件面板不是内置 ref |
| `panels.ownId(localId)` | 当前插件面板的完整 ID |
| `panels.kinds()` | `{singleton,perTarget}` 两类内置种类清单 |
| `panels.list()` | 已注册/打开/隐藏面板清单，含 id/title/open/hidden/floatingWindowId/ref |
| `panels.measure(id)` | 可见正文的 viewport `{x,y,width,height,coordinateSpace}`，不在 DOM/不可见则 null |
| `panels.open(id)` | 打开任意已知面板，优先恢复旧位置 |
| `panels.close(id)` | 按编辑器关闭保护关闭；未保存媒体可以拒绝 |
| `panels.activate(id)` | 切到该标签 |
| `panels.openBeside(id,beside,options?)` | 放在另一个面板同组；options 为 activate/adjacent/fresh |
| `panels.float(id,rect)` | 浮出；rect 含 x/y/width/height |
| `panels.moveFloating(windowId,partialRect)` | 改浮窗矩形，不是面板 ID |
| `panels.dock(id,groupId,zone)` | zone 为 center/left/right/top/bottom |
| `panels.dockBack(id)` | 回停靠树，不使用关闭再打开模拟 |
| `panels.maximise(id)` | 切换最大化 |
| `panels.raise(windowId)` | 提升浮窗层级 |
| `panels.setWeights(splitId,weights)` | 每个 child 一个有限正数，自动归一化；不存在/数量不符则拒绝 |

面板 ID 的角色部分可能含 `@/#`，不得自行 split。文件独立窗口使用 `file#<fileId>`，
积木页与文件资源不是同一种 fileId。
`panels.float()` 的 x/y 是视口 client 坐标（内部会转为 dock 坐标）；
`moveFloating()` 和布局存档中的矩形是 dock 相对坐标。`measure()` 是视口坐标，不能不换算就写回存档。

### 4.2 布局模型

`layout.getSnapshot()` 返回 `{layout,revision}`。布局有：

```ts
interface DockLayout {
    root: DockNode;
    floating: FloatingWindow[];
    hidden: string[];
    maximised: string | null;
    places?: Record<string, Placement>;
    locked?: boolean;
    floatScale?: number;
}
type DockNode =
    | {kind:'group'; id:string; panels:string[]; active:string}
    | {kind:'split'; id:string; direction:'row'|'column'; children:DockNode[]; weights:number[]};
```

停靠面板由树和权重决定尺寸，不能逐面板写 x/y。一个组里的多个标签共用一块区域。
浮窗有 id/panels/active/x/y/width/height/z，也可能包含贴边 restore/snap、
跟随标签上下文 contextGroupId/byContext。`places` 保存隐藏面板的恢复位置。
通常应保留未理解的已有字段，不手工创建复杂的恢复状态。

所有节点/浮窗 ID 必须非空且全局唯一。每个面板只能出现一次。分栏至少两个 children、权重为有限正数且和为 1。
校验限制树深 64、节点 4096，检查隐藏面板、最大化、恢复位置及浮窗上下文矩形。

### 4.3 读写、订阅、冲突和平铺

| 方法 | 契约 |
|:--|:--|
| `layout.getSnapshot()` | 立即读取已发布布局和不透明 revision 字符串 |
| `layout.getBounds()` | Dock 在视口里的 x/y/width/height |
| `layout.apply(layout,{expectedRevision?}?)` | 校验后一次提交整套布局 |
| `layout.update(fn,{expectedRevision?}?)` | fn 接收布局副本并同步返回新布局 |
| `layout.subscribe(fn)` | 布局/面板表/跟随状态发布后通知，返回 Disposable |
| `layout.tile(options?)` | 一键重排全部或指定已打开面板 |
| `layout.getLocked()` | `{locked,following}` |
| `layout.setLocked(boolean)` | 显式改变本机锁，跟随中拒绝 |

`apply/update` 不能删除已打开面板，避免绕过关闭保护。需要先走 `panels.close()`，等布局发布后再提交。
新增打开的 ID 也必须是已知面板。布局写入保留当前锁，不接受通过新 layout 偷改 locked。

一次整体布局写入尚未经过 React 发布前，第二次整体布局写入报 `LAYOUT_PENDING`；包括 update 回调内重入。
不要在 update 回调里调用其他编辑器动作。fn 必须是纯同步变换。多次面板动作后读取布局也应等一次发布。
`expectedRevision` 用于检测发布后已变化的布局，不是数据库锁；不要解析其内部格式。

```js
const before = api.layout.getSnapshot();
api.layout.update(layout => {
    // 只改副本里的树/浮窗数据，保留全部已打开的面板。
    for (const win of layout.floating) win.width = Math.max(win.width, 400);
    return layout;
}, {expectedRevision: before.revision});
```

平铺选项：

```ts
{mode?:'dock'|'float'; panels?:string[]; columns?:number; gap?:number}
```

- 默认 dock，包含全部已打开标签，每个标签成为独立格子；隐藏面板保持隐藏。
- 默认列数为 `ceil(sqrt(面板数))`。columns 必须是 1 到所选面板数之间的整数。
- 指定 panels 仅排这些已打开且互不重复的面板，未选择的面板保留。
- float 在 dock 内计算网格，gap 默认 8；单格不足 160×120 时拒绝，不制造无法使用的微型窗口。
- dock 采用分栏树，末行不足一整行时该行的格子均分整行；不是绝对坐标的固定 CSS 网格。
- 平铺会退出最大化。自动平铺仍受布局锁、跟随锁和正在拖动面板的限制。

## 5. 命令、快捷键和菜单

### 5.1 命令

```js
const command = api.commands.register({
    id: 'tile', label: '平铺面板', group: '我的工具', shortcut: 'ctrl+alt+shift+t',
    enabled: () => !api.layout.getLocked().locked,
    run: () => api.layout.tile()
});
ctx.registerEntry({id:'tile',label:'平铺',onClick:()=>api.commands.execute(command.id)});
```

`register()` 返回 `{id,dispose}`。完整 ID 为 `plugin:<插件id>/<局部id>`。
快捷键使用小写 key，修饰键顺序 ctrl/alt/shift/meta，例如 `ctrl+shift+k`。
命令加入编辑器键位设置；可由使用者重新绑定。输入框、Monaco、终端内不会被全局命令抢键。

`commands.list()` 返回内置和动态命令描述及当前 shortcut。
`commands.execute(fullId)` 返回 Promise，只执行注册在插件命令表里的命令；不是所有内置动作的万能 dispatch。
`commands.setShortcut(fullId,combo)` 只能修改自己的命令；空字符串解除绑定，冲突处理沿用编辑器键位规则。
`commands.onChanged(fn)` 返回 Disposable。
异步命令应自己呈现进度，执行失败通过 execute 的 Promise 拒绝；快捷键触发失败会记录控制台错误。

### 5.2 共享右键菜单贡献

```js
api.menus.register({
    id: 'inspect', scope: 'generic', order: 100,
    provide(context) {
        return [{label:'插件操作',onClick:()=>api.notifications.info('已执行')}];
    }
});
```

`scope` 匹配菜单调用点明确提供的 scope；`*` 匹配所有共享 React 菜单。
未标语义的现有调用点是 `generic`，subject 为 undefined。
已接入的语义 scope 为 `sprite.explorer`（两种角色树）、`costume.timeline`（造型条，subject 为 targetId）、
`sound.list`（声音列表，subject 为 targetId）、`library`（资源库）、`scene.manager`（场景管理）、
`data.entry`（变量/列表项，subject 为该 Entry 副本）。这是菜单区域上下文，角色树/资源库菜单可能操作多选项，
不伪造“当前鼠标下对象 ID”。Blockly 自己的菜单不属于该共享 React 入口。
需要积木库特殊操作时使用已有引擎贡献或明确版本适配，不猜测菜单 scope。

provide 接收 `{scope,subject,x,y}`，返回 `ContextMenuItem[]`：
label、onClick、children、dangerous、border、icon、disabled、hint。
支持多层 children。提供者异常隔离；各层回调均在执行时检查安装存活。
打开中的菜单不会实时重新收集注册表，卸载后缓存的旧插件项不会再执行。

## 6. 通知、确认和设置入口

`notifications.info/success/warn/error(text,options?)` 返回通知数字 ID。
options 沿用编辑器 ToastOptions，可用 `{id}` 替换原通知。
`loading(text)` 创建由本次安装托管的常驻进度通知；卸载自动移除。
`dismiss(id)` 移除通知。

```js
const id = api.notifications.loading('正在处理…');
try {
    await task();
    if (!api.lifecycle.disposed) api.notifications.success('完成', {id});
} catch (error) {
    if (!api.lifecycle.disposed) api.notifications.error(error.message, {id});
}
```

`notifications.confirm({title,body?,okLabel?,danger?}) → Promise<boolean>` 使用编辑器确认队列，
卸载会取消当前插件的请求并返回 false，不会取消其他插件的确认。
`notifications.openSettings(section?,sub?)` 打开编辑器设置相应页；section 可为 general/project/keymap/debug/plugins/cli/about 或 `plugin:<id>`，sub 是页内锚点。

## 7. 项目和作品设置

| 方法 | 返回/行为 |
|:--|:--|
| `project.snapshot()` | `Promise<Blob>`，sb3；先刷新编辑器防抖写入 |
| `project.export(name)` | `Promise<void>`，触发浏览器下载 sb3 |
| `project.load(ArrayBuffer|string)` | 确认替换当前作品后载入 |
| `project.create()` | 确认替换后新建作品 |
| `project.settings.get()` | 当前 ProjectSettings |
| `project.settings.set(key,value)` | `edit.project`；作品设置持久化 |
| `project.settings.subscribe(fn)` | 作品设置变化通知 Disposable |

load/create 在协作中拒绝，不直接覆盖房间文档。取消确认时返回而不加载。
快照不是服务端发布，不会替使用者上传作品。
防抖刷新不能保证所有第三方扩展自己的异步保存已经结束。

ProjectSettings 包括 framerate、maxClones、turbo、compiled、hq、fencing、interpolation、enhancedBlocks。
maxClones 可为 Infinity，读取时保留该值。帧率 0 表示跟随显示刷新率，非零按底层设置规则限制。
不要通过修改配置注释来代替此 API。

## 8. 角色、场景和工作区

### 8.1 targets

| 方法 | 说明 |
|:--|:--|
| `list()` | 所有场景的原始角色（包括舞台/休眠角色），不包含克隆；id/name/isStage/x/y/direction/size/visible |
| `currentId()` | 当前编辑角色 id 或 null |
| `select(id)` | 改编辑目标，不等于在作品里切换前台场景 |
| `getRaw(id)` | 跨休眠场景查内部 target，不保证字段稳定 |
| `create()` | 新建角色 Promise；`edit.sprites` |
| `rename(id,name)` | `edit.sprites` |
| `duplicate(id)` | 复制角色 Promise；`edit.sprites` |
| `delete(id)` | 先收进回收站再延迟删除；`edit.sprites`；返回 void 不是已完成回执 |
| `reorder(id,beforeId|null)` | 调整当前编辑场景角色顺序；`edit.sprites` |
| `setScenes(id,spec)` | spec 为 `'*'`、场景 ID 数组或 null；`edit.scenes` |
| `onChanged(fn)` | targetsUpdate，可能每帧通知，需去重 |

### 8.2 scenes

`list()` 返回场景摘要。`switch(id)` 同时改变前台和编辑场景；`edit(id)` 仅切编辑场景；
`show(id)` 仅改变前台显示。不要把三个操作混为一谈。

结构编辑（`edit.scenes`）：`create()`、`rename(id,name)`、`duplicate(id)`、`delete(id)`、
`reorder(id,index)`、`setEntry(id)`。删除沿用场景的确认与限制，至少保留一场。

运行/加载：`load(id)`、`unload(id)`、`start(id)`、`pause(id)`、`resume(id)`、`stop(id)`。
这些调用沿用场景管理器限制，返回 boolean/Promise<boolean> 或原动作返回值。
编辑场景可以休眠，前台与后台同时运行的场景也可能都在 runtime.targets；查询时不要只凭该数组判断身份。

### 8.3 workspaces

`list()` 返回 `{workspace,targetId}[]`，来自编辑器登记的工作区，不包括积木栏。
workspace 是真实 Blockly 对象，视图切换/关闭后可以失效，不应永久缓存。

`revealBlock(targetId,blockId) → Promise<boolean>` 会重新解析当前页并定位，支持代码模式导航。
`onChanged(workspace,fn)` 托管 Blockly change listener。
`undo(workspace,redo=false)` 在 `edit.blocks` 检查后执行该工作区自己的撤销/重做。
编辑积木时必须遵守拖动保护；不要在事件回调里清空或重建正在拖动的工作区。

## 9. 积木页和代码资源文件

### 9.1 pages：角色里的积木页

`list(targetId)`、`pageOfBlock(targetId,blockId)` 是查询。
写操作都要求 `edit.blocks`：

```ts
create(targetId, path): string
rename(targetId, pageId, name): void
move(targetId, pageId, folder): void
delete(targetId, pageId): void
reorder(targetId, pageId, toIndex): void
moveBlock(targetId, blockId, pageId): void
```

`subscribe(fn)` 托管积木页结构订阅。根页与删除页的限制沿用编辑器。
页面组织变更不等于替换一份代码文件内容。

### 9.2 files：作品里的资源文件

`list()` 返回 GandiFile：id/name/fileName/path/kind/dataFormat/size/owner/folder。
owner 为空表示根位置；同名只在同位置内冲突。

| 方法 | 契约 |
|:--|:--|
| `readText(id)` | UTF-8 文本，不适合二进制 |
| `readBytes(id)` | Uint8Array 副本或 null |
| `writeText(id,text)` | `edit.code` |
| `writeBytes(id,bytes)` | 原样字节写入，`edit.code` |
| `create(name,kind,body?,place?,ext?)` | GandiFile；kind 为 JavaScript/Python/Json/GLSL/Extension/File |
| `rename(id,name,extension?)` | id 不变，`edit.code` |
| `move(id,{owner,folder})` | id 不变，`edit.code` |
| `delete(id)` | `edit.code` |
| `open(id)` | 打开按 id 钉住的文件窗口 |
| `currentId()` | 当前文件或 null |
| `onOpened(fn)` | 文件选择变化，Disposable |

通用 File 必须给实际 ext，例如 `create('notes','File','hello',{owner:'',folder:''},'md')`。
二进制不能因为恰好可以 UTF-8 解码就当文本编辑，编辑器是否打开文本按后缀白名单判断。

## 10. 素材和资源库

### 10.1 assets：角色使用的造型/声音

kind 为 `costume` 或 `sound`；舞台的 costume 就是背景。
`list(targetId,kind)` 返回去掉原始 asset 对象的条目，含 id/index/name/rawName/folder 等。
所有修改按稳定素材 id 现查下标：

```ts
rename(targetId, kind, assetId, name): void
move(targetId, kind, assetId, folder): void
delete(targetId, kind, assetId): void
copy(targetId, kind, assetId, toTargetId, folder?): Promise<void>
reorder(targetId, kind, assetId, toIndex): void
import(targetId, kind, file: File): Promise<string>
writeSvg(targetId, costumeId, svg, centerX, centerY, {propagate?}?): void
subscribe(fn): Disposable
```

costume 写入需要 `edit.costumes`，sound 需要 `edit.sounds`。
import 在文件解析后再次检查安装、权限、作品代际和目标身份，返回实际名字。
writeSvg 先刷新画板再按 id 写入；propagate 默认 false（只改此用法，必要时分叉），true 表示更新共享素材。
copy 沿用编辑器异步分享动作，不是强事务；目标中途删除/工程替换时应重新查询状态。

### 10.2 library：作品级资源库

`list()` 返回 `{available,version,folders,entries}`，无 Map/函数形式的内部索引。
entries 类型包括 image/sound/file/script/particle；后三种是投影，不能假定都是真实媒体库记录。

- `rename(id,name)`：先要求 edit.library；file/script 另要求 edit.code，particle 另要求 edit.engine。
- `move(id,folder)`：edit.library，具体投影是否支持由原动作决定。
- `importFiles(files,folder)`：edit.library；图片/声音解析后复查有效操作，原动作对失败显示通知。
- `useInTarget(id,targetId)`：edit.library，加上 script 的 edit.blocks、sound 的 edit.sounds 或图片的 edit.costumes。
- `open(id)`：查条目后调用对应编辑器。

资源库的素材复用和角色里的使用记录不同；不要把 libraryId 与 costumeId/soundId 互换。

## 11. 舞台、数据和可选引擎域

### 11.1 stage

| 方法 | 说明 |
|:--|:--|
| `greenFlag({fromEntry?}?)` | 运行当前作品 |
| `stop()` | 停止所有脚本 |
| `pause(true|false)`、`isPaused()` | 暂停/继续，不销毁舞台 |
| `capture(width=480,height=360,format='png')` | data URL 或 null；边长 1–8192；format png/jpeg |
| `setSize(width,height)` | 作品设置 edit.project；边长 16–4096 |
| `modes()` | compiled/turbo/paused |
| `setTurbo(bool)`、`setCompiled(bool)` | edit.project |
| `onModes(fn)` | Disposable |
| `getCanvas()` | 共享画布或 null，不得搬走/销毁 |
| `addOverlay({scale?,interactive?,name?}?)` | `{element,dispose}`，自动随安装移除 |

截图只有渲染器舞台，不等于完整编辑器 DOM、对话框和所有 HTML 覆盖层。
覆盖层默认穿透鼠标；interactive=true 才接收事件。scale=true 使用舞台原生坐标。
不要调用引擎 mountStage/dispose 来抢占全局 canvas。

### 11.2 data

`list()` 返回当前编辑场景的变量/列表/传感组。
`read(key)` 返回值的结构化副本，找不到 key 抛 NOT_FOUND。
`write(key,value)` 要求 edit.blocks，传感值只读，返回 boolean。
它用于运行时查看/调整值，不是统一变量定义管理接口。列表/对象值可能很大，应按需读取。

### 11.3 particles

粒子扩展可选。`available()` 返回是否有新版效果控制器；未安装时其他方法抛 UNAVAILABLE。
查询：`list()`（作品效果）、`templates()`（内置模板）、`get(id)`、`usage(id)`。
写入（edit.engine）：`create({from?,name?}) → string`、`update(id,Effect) → revision`、
`rename(id,name)`、`delete(id)`。`open(id)` 打开编辑器。
Effect 数据契约来自粒子模型，不要直接修改 list/get 返回副本后假定生效。

### 11.4 tilemaps

稳定外层：`targets()` 返回当前在场的地图角色 id/name；`open(targetId)` 打开地图编辑器；
`cell.make(index,slot?,flip?)`、`cell.index(cell)`、`cell.slot(cell)`、`cell.flip(cell)` 编解码格子值。

高级互操作：`getRawStore(targetId)`、`getRawMap(targetId)`、`getRawManager()`。
它们不是稳定的任意地图写协议。内部对象可能有方法、缓存和渲染器关联，不能 JSON 克隆后原样替换。
通过裸 manager 修改需要自行遵守 edit.engine、地图撤销、版本、协作通知和对象存活边界。
目前没有把每种地图笔刷、图形编辑或音轨工具都机械透传为稳定接口。

## 12. 本机偏好、主题和插件设置

三类设置不能混淆：

| 入口 | 保存位置 | 随作品 |
|:--|:--|:--|
| `ctx.settings.get/set` | 当前插件的 localStorage 命名空间 | 否 |
| `api.preferences.get/set` | 本机编辑器偏好 | 否 |
| `api.project.settings.get/set` | 作品运行设置 | 是 |

`preferences.get()` 返回 Settings 副本，`set(key,value)` 使用底层设置系统，`subscribe(fn)` 自动退订。
`scale()` 返回 ui/blocks 倍数，`px(number)` 将 JS 几何换成界面像素，`onScale(fn)` 订阅倍数变化。
不要用整页 CSS zoom 实现插件缩放。

主题：`themes.list()`、`current()`、`select(id,options?)`、`import(doc,select?)`、
`fork(fromId,name?,select?)`、`update(id,change,label?)`、`rename(id,name)`、`delete(id)`、`subscribe(fn)`。
update 的 change 是 `(doc)=>ThemeDoc`，修改内置主题时原系统会先复制，返回实际 id。
主题是本机数据；导入主题仍经过编辑器已有净化规则。不要把主题提供的 SVG 直接 innerHTML 注入。

## 13. 搜索、诊断、历史、扩展和协作

### 13.1 搜索与诊断

`search.query(text,options?) → Match[]`，Match 含 hit/score/ranges。
`search.reveal(match.hit) → Promise<boolean>` 定位命中项，不要把整个 Match 当 Hit。
查询索引跨场景，命中随后可能失效，定位会重新检查目标和页。

`diagnostics.lint()` 执行现有静态检查，返回 LintReport。
`diagnostics.traceSnapshot()` 返回当前调试会话的 level/overheadMs/frames/threads/events 副本。
`diagnostics.subscribe(fn)` 订阅调试会话更新。
读取 trace 不会自动打开 level2 探针，也不启动后台采样循环；空记录是正常状态。

### 13.2 历史与撤销

`history.list() → Promise<RestorePointInfo[]>`，`history.save(label) → Promise<RestorePointInfo>`，
`history.subscribe(fn) → Disposable`。保存的是本机手动版本，不是云端发布。
整项目还原仍使用编辑器历史 UI；SDK 不提供绕过确认的 restore-all。

`workspaces.undo(ws,redo?)` 只作用于那块工作区。
`undo.collaboration()`、`undo.collaborationRedo()` 调用当前协作撤销/重做，返回 boolean，要求 edit.blocks。
造型、音轨、主题、引擎、角色树有各自的历史。没有一个声称能撤销所有操作的统一 API。

### 13.3 扩展

`extensions.list() → Promise<{entries,loaded:string[]}>` 使用编辑器真实扩展目录，可能需要联网。
`install(id,url?) → Promise<void>` 要求 edit.project，id 必须来自目录；url 可指定代码来源。
安装期间携带 signal/guard，在异步阶段检查当前安装、权限和作品代际。
`uninstall(id) → boolean` 沿用场景/插值等卸载保护，要求 edit.project。
`uninstallReason(id,sceneCount?) → string|null` 用于显示禁用原因。

安装扩展是在页面执行第三方代码，不是安全预览，不要默认批量安装未知代码。
插件和作品扩展是两个不同生命周期：卸载插件不会自动卸载它曾安装到作品中的扩展。

### 13.4 协作

`collaboration.status()` 只返回 `{active,status,permissions}`，不包含 token、provider 或网络连接对象。
`canEdit(permission)` 查询当前权限。`subscribe(fn)` 托管状态订阅。
`flush() → Promise<{written,online}|null>` 将本地变更收进当前协作文档；online=false 不等于丢数据。
SDK 不提供用插件身份伪造其他成员、读取凭据或跳过权限的接口。

## 14. 引擎贡献与没有标准化的能力

`ctx.engine` 包含：

- `objects`、`runtime`：物体和运行时数据；
- `react`、`reactDom`、`ui`：宿主组件运行环境；
- `registerObjectSection/registerSceneSection`：属性分节；
- `registerRigTool/registerRigPage`：装配工具和页；
- `registerStageLayer/registerCostumeLayer`：舞台/造型图层；
- `registerBlockCategory/registerAssetKind/registerDebugRow`：积木类别、资源类型、调试行；
- `registerEditor/registerPanelWith/openEditor`：编辑器和增强面板；
- `contribute/slots.list`：已定义的贡献槽位。

完整参数、生命周期与组件契约见[引擎接口](engine-api.md)。旧引擎 objects/runtime 返回活对象，
写入没有统一接入本手册的权限守卫；调用方仍需自行检查 edit.engine，不能套用 ctx.editor 写入口的保证。
部分旧 SlotName 在类型中存在不代表
当前每一个 UI 都已经渲染该槽位；写插件前应核对该槽位的消费点，不以名字猜测支持范围。

“全面接入”表示主要编辑器域有明确入口与边界，不意味着将所有内部模块导出为稳定函数。
以下仍属于高级/专用契约：造型工具内部图形对象、音乐编曲全部工具、地图笔刷、任意运行时探针控制、
协作房间管理与发布、账号登录、云背包/成就等未完成业务、任意内置命令程序化执行。
这些能力不能靠访问私有字段被文档描述为“完全稳定支持”。

## 15. 可运行示例、测试和排错

随编辑器提供普通脚本 `examples/gandi-editor-toolkit.js`，支持面板清单、停靠/浮窗平铺、还原布局、
搜索、静态检查和舞台标记。本地开发地址：

```text
http://127.0.0.1:5173/examples/gandi-editor-toolkit.js
```

生产地址应使用实际编辑器根路径加 `examples/gandi-editor-toolkit.js`；本文新增能力需部署对应版本后才可在线使用。
设置 → 插件 → 从网址安装，点击工具箱入口即可。快捷键默认为 Ctrl+Alt+Shift+T，可在键位设置修改。

常见问题：

1. 平铺后不能立即还原：上次提交尚未发布，等 layout.subscribe；不要同步连发两个整体写入。
2. 还原报 INVALID_LAYOUT：保存后新开了面板。先显式关闭新面板并等发布，或合并新面板到目标布局。
3. getRaw 对象失效：作品、场景或工作区已更换，按 id 重查，不缓存旧对象。
4. 页面正常但 trace 为空：调试未录制，读取 API 不替用户开启高开销探针。
5. 安装插件后不出现语义菜单：共享菜单调用点可能仍是 generic；Blockly 菜单是另一套实现。
6. 在编辑器下载到旧素材：检查第三方保存是否仍在异步进行；刷新防抖不等于等待所有扩展内部任务。

维护者测试：

```sh
node src/plugins/__tests__/run.mjs
npm run typecheck
```

测试覆盖布局结构、平铺、浮窗最小尺寸、锁、宿主更新、卸载幂等、失败隔离和快照分离。
真实浏览器验证还应覆盖安装/卸载、快捷键、可见面板测量、布局发布、跟随锁、协作权限变化和跨场景素材。
类型检查通过不等于所有第三方扩展、协作权限组合与浏览器已端到端验证。
