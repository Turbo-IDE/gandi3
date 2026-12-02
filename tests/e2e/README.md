# 浏览器验收

单元测试测不到的东西（积木区真的画出来了、拖动、舞台像素、跨面板交互）在这里用真浏览器验。
每个脚本连一台正在跑的编辑器开发服务器，自己开一个浏览器，跑完打印 `ok` / `FAIL`，有失败时退出码非 0。

```sh
pnpm install
pnpm dev                        # 另开一个终端，编辑器在 http://127.0.0.1:5173/
node tests/e2e/smoke.mjs        # 起得来、装得上作品、能跑、能存
node tests/e2e/scene-view.mjs   # 场景画面（画中画）
```

| 环境变量 | 作用 |
|:--|:--|
| `GANDI_URL` | 编辑器地址，默认 `http://127.0.0.1:5173/` |
| `CHROME` | 浏览器可执行文件。不给就找本机的 Chrome / Edge / Chromium |
| `GANDI_E2E_OUT` | 截图和结果放哪，默认 `tests/e2e/out/`（不进 git） |
| `HEADFUL=1` | 有界面地跑。毛玻璃、过渡、性能这类无头模式下不准的东西要这样看 |
| `CLEAR=1` | 先清浏览器缓存。改了 `packages/vm` / `packages/render` 后开发服务器会重新预打包，不清的话浏览器跑的还是旧文件 |

## 现有的

| 脚本 | 验什么 | 夹具 |
|:--|:--|:--|
| `smoke.mjs` | 编辑器启动、积木库、舞台、装入光照示例作品、绿旗、存成 sb3 再装回、没有未捕获错误 | `examples/engine/lighting-demo-indoor.sb3` |
| `scene-view.mjs` | 场景画面：显示、镜头、按造型裁切、两种输入模式、停止后还原 | `fixtures/two-scenes.sb3`（`fixtures/make-two-scenes.cjs` 生成） |

## 还没搬进来的

这些验收脚本以前放在仓库外的临时目录，文档里点过名，但依赖本机才有的大作品或拼接了内部模块路径，
要改写后才能放进来：版本历史（`e2e/version-history`）、会动的造型（GIF / 视频）、动画编辑器、
输入设置页、瓦片地图协作、画板位图界面、积木凹槽形状、全屏崩溃复现、监视器性能。

## 写新的

- 用 `lib.mjs` 的 `launch` / `boot` / `loadSb3` / `checker`，别写死本机路径和端口。
- 夹具放 `fixtures/`，尽量小；能生成的放生成脚本，不放大二进制。
- 找东西别依赖界面文字（会翻译），用 `aria-label`、`data-*` 或 `window.__engine`。

## 已知的

`scene-view.mjs` 有 4 条断言在当前代码上不过（和搬家前的 main 一模一样，不是回归）：
后台运行的场景现在一启动就建好角色的 drawable、停止后离屏组保留，鼠标换算有小数误差。
这几条是写探针时的旧预期，要按现在的行为改断言，或者确认是不是该修代码。
