# gandi-engine

Gandi 3.0 的引擎层：四个扩展 —— **光照**、**粒子**、**物理**、**相机** —— 加上它们共用的一层
`fx-core`。每个扩展构建成一个文件，VM 和编辑器两边都从这一个文件装：VM 捡
`globalThis.tempExt` 里的积木，编辑器那一半交给 `window.__gandi3Engine.install`。

```
packages/
  fx-core/     引擎扩展共用：注册表、GL 状态、造型来源、克隆体引用、
               host.js（物体数据怎么读）、rig-sync.js（物体 → 运行时每帧同步）、
               scene-sync.js（场景设置 → 运行时）、script/（粒子脚本）
  lighting/    光照：画光的是渲染器（scratch-render 的 src/lighting/），这里只有
               runtime.js（每步把灯、材质、场景设置交给 renderer.lighting）、
               occluders.js（碰撞体 → 挡光多边形）、rig.js、styles.js（画面风格）、
               blocks.js、editor.js
  particles/   粒子：同样的四件套
  physics/     物理：同样的四件套（planck）
  kamera/      相机：本地兼容版 G-Kamera v0.2，不需要官方 extension service
tools/
  build.mjs    pnpm --filter @gandi3/fx build [--watch] [--only lighting,physics,kamera]
  restore.mjs  把 webpack 单文件产物还原成多文件（当初就是这么来的）
  lighting-demo.mjs         生成光照演示作品 examples/lighting-demo.sb3（横版夜景）
  lighting-demo-indoor.mjs  生成 examples/lighting-demo-indoor.sb3（室内：月光光柱、炉火投影）
  lighting-demo-kit.mjs     两个演示共用的造型、积木、打包
docs/
  blocks-*.md  每个扩展的积木表（旧 → 新）
examples/      演示作品
dist/          构建产物 gandi-<ext>.js，拷到 packages/editor/public/engine/
```

## 一个扩展长什么样

```
src/
  index.js      globalThis.tempExt = {Extension, info, l10n}；installXxxEditor()
  extension.js  VM 那一半：建控制器、挂 rig、把积木接上
  blocks.js     积木：getInfo 的 blocks/menus + 每个 opcode 的实现
  rig.js        物体上那一节的默认值，以及 createRigSync 的 apply/remove
  editor.js     编辑器那一半：registerObjectSection / registerRigTool /
                registerStageLayer / registerSceneSection / registerDebugRow …
  controller.js 引擎本体（粒子、物理；光照的引擎在渲染器里）
```

## 物体、挂件、场景

- **物体** = 标了记号的造型文件夹。角色的 `extensionStorage['gandi3.engine']` 里存
  `{marks, objects: {[folder]: {anchors, data: {[ns]: …}}}}`；哪个造型属于哪个物体
  按最长的文件夹前缀算，没标记的造型归默认物体 `''`。克隆体读本体的那份。
- **挂件** = 物体上的一节数据（灯、发射器、碰撞体、材质），`rig-sync.js` 每一步扫一遍
  舞台上的角色和克隆体，该有就 `apply`、不该有就 `remove`；积木改的是那一只的临时
  覆盖，换物体时作废。
- **场景设置** = 舞台的那份 `extensionStorage['gandi3.engine'].scene[ns]`（重力、环境光），
  `scene-sync.js` 变了才应用，切场景跟着换。

编辑器那边的接口（`ctx.registerObjectSection` 这些）由 packages/editor 的 `src/engine/`
提供，说明见那边 `docs/features/engine.md` 和 `extension-api.md`。

## 构建与调试

```sh
npm install
pnpm --filter @gandi3/fx build                    # 四个都建
pnpm --filter @gandi3/fx build --watch --only physics
cp dist/gandi-*.js packages/editor/public/engine/
```

编辑器的扩展库把这四个列在「引擎」一组，装上就从 `public/engine/` 加载。
在页面里 `vm.extensionManager.loadExtensionURL(location.origin + '/engine/gandi-physics.js')`
也行。
