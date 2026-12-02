# 用 CLI 做作品

[Gandi CLI](cli.md) 连上编辑器之后，AI 怎么读写和验证作品。下面的命令都是 AI 自己在终端里执行的，人一般不用记；
这一页用来了解它在做什么、出了问题从哪里查。

## 作品就是一个文件夹

```sh
gandi pull game     # 把整个作品导出到 game/
# ……用普通的编辑工具改 game/ 里的文件……
gandi push game     # 把改动写回编辑器
```

`pull` 一个虚拟文件对应一个本地文件，路径短，形如 `主场景/Hero/main.js`。只有同一层有重名时才在名字后面带 `~id`。

| 内容 | 本地文件 |
|:--|:--|
| 积木页 | `*.js`，[积木文本语法](dsl-syntax.md) |
| 角色 | 角色目录里的 `sprite.json` |
| 造型 | `*.pixels.txt`（像素画写成文本）、`*.svg`、`*.png` |
| 声音 | `*.score.json`（乐谱）、`*.wav`、`*.mp3` |
| 代码文件 | `代码/` 下 |

- 再次 `pull` 只更新本地没改过的文件，改过的保留；`--force` 覆盖。
- `push` 分几批写回：先建新角色（连同它的造型），再写变量、造型和声音、设置，最后写积木页。积木页先编译，
  出错时报本地文件名和行号。失败的那一批什么都不写，之前的批次保留，修好文件再推一次即可。`--dry-run` 只检查不写。
- 编辑器里有人在上次 `pull` / `push` 之后改过同一个文件，`push` 报冲突、什么都不推；`--force` 才覆盖。
  只是版本号变了而内容没变（比如共享的变量改了）不算冲突。
- 本地删掉的文件默认不删作品里的，要加 `--delete`。
- 文件夹记着自己属于哪份作品，推到别的作品会被拒绝。

## 逐个文件改

不导出整个作品时，也可以一次改一个文件：

```sh
gandi files --kind blocks                     # 列出积木页
gandi read '/主场景/Hero/main.js'             # 读内容和版本号
gandi check '/主场景/Hero/main.js' --file new.js
gandi write '/主场景/Hero/main.js' --file new.js --base-rev 版本号
```

写入带着读到的版本号，期间有人改过就报 `E_CONFLICT`，需要重新读一遍再改。`gandi grep` 搜内容，
`gandi blocks 关键词` 查某块积木在当前作品里的准确写法，`gandi extensions 关键词` 搜扩展、`gandi install ID` 安装。
没写位置的新脚本写入时自动排布；`gandi arrange` 重排已有的积木页，整次排布是一步撤销。

## 运行和检查

```sh
gandi run --frames 120          # 在后台舞台上跑 120 帧
gandi view --output shot.png    # 舞台截图；看不了图片时 --text 输出字符画
gandi state                     # 变量、角色状态；--engine 读物理和光照
gandi assert "score >= 3" "Hero.x > 0"
```

- 运行默认在一个看不见的后台舞台上，不占编辑器里的舞台。时间按帧推进，计时器、等待、滑行、物理、粒子都跟着帧走，
  结果可以复现。
- 可以模拟键盘和鼠标输入，按住的键可以跨多次 `run` 保持按住。
- 测试用例存成作品里的文件（`/自动化/tests/名字.json`），`gandi test` 逐条在干净的后台舞台上跑。
- 截图只包含舞台渲染出的画面，不包含变量监视器和编辑器界面。

## 撤销和找回

- **一轮改动**：AI 开始一轮工作时，编辑器先存一个版本，然后记下这一轮改过的文件。`gandi turn undo` 或顶栏
  「CLI 活动」里的「撤销这一轮」撤回这一轮的文件改动；之后被人改过的文件跳过并说明。
- **删除**：`gandi rm 路径 --confirm` 删角色、造型、声音、积木页，不带 `--confirm` 只预览。删除前自动存一个版本，
  删掉的东西只能用 `gandi history restore 版本ID --confirm` 整份还原，撤销一轮找不回。
- **版本历史**：`gandi history list` 列出编辑器 [版本历史](version-history.md) 里存在本机浏览器的那部分。
  版本存在浏览器里，不在作品文件里，清除网站数据会丢失。协作房间里不能用 CLI 整份还原。
- **导出**：`gandi export --output game.sb3` 把整个作品存成本地 sb3 文件，已有的同名文件要加 `--force` 才覆盖。

## 作品设置

`gandi settings` 查看作品设置，`gandi settings --set framerate=60 maxClones=unlimited` 修改，`--dry-run` 只列出会变的项。
设置的修改不进「撤销这一轮」。

## 指南

CLI 自带一批离线指南，都是从实际做作品时踩过的坑里写出来的。`gandi guide index` 列出全部，常用的几篇：

| 指南 | 讲什么 |
|:--|:--|
| `game` | 从零做一个完整游戏：文件夹、美术、地图、角色物理、镜头、光照、声音、测试 |
| `development` | 规划一个作品或大功能，什么样算做得好 |
| `syntax` | 积木文本的写法和诊断 |
| `physics` / `lighting` / `particles` / `tilemap` | 引擎的四块 |
| `camera-hud` | 滚动的世界、跟随镜头、固定在屏幕上的界面 |
| `scenes` | 菜单、关卡、多场景 |
| `testing` | 模拟输入、逐帧采样、截图、测试用例 |

## 出错时

- 错误输出是 JSON，带 `code` 和说明；带 `hint` 的会指出该读哪篇指南。
- `check` 校验不通过时退出码是 2；`run`、`assert`、`test` 加 `--strict-exit` 后，结果不符合预期也返回 2。
- 连接类的问题先跑 `gandi doctor`，见 [连接 CLI](local-mcp.md#连不上时)。

## 在协作房间里

[多人协作](collaboration.md) 的房间里，AI 的改动按授权者本人的权限检查，并实时同步给房间里的其他人。

## 相关

- [Gandi CLI](cli.md)
- [连接 CLI](local-mcp.md)
- [积木文本语法](dsl-syntax.md)
- [高级数据结构的文本写法](more-data-types-dsl.md)
- [版本历史](version-history.md)
