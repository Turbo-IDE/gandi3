const BlockType = require('../../extension-support/block-type');
const ArgumentType = require('../../extension-support/argument-type');
const TargetType = require('../../extension-support/target-type');
const Cast = require('../../util/cast');
const Timer = require('../../util/timer');
const {makeCell, FLIP_H, FLIP_V, TILE_BITS, TAG_SHIFT} = require('../../engine/tilemap/tile-layer');

const EXT_ID = 'gandiTilemap';

/** 积木栏那颗「打开地图编辑器」按下去发的事件，编辑器听 runtime 上这一条。 */
const OPEN_EDITOR_EVENT = 'GANDI_TILEMAP_OPEN';

/** 「向 [ ] 到 [ ] 的距离」最远量多远；量不到给的也是它（给 Infinity 的话没法拿去比大小、做加减）。 */
const RAY_LIMIT = 2000;

// 积木左侧的图标：和扩展库卡片的小标同一张。
// eslint-disable-next-line max-len
const blockIconURI = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNDAiIGhlaWdodD0iNDAiIHZpZXdCb3g9IjAgMCA0MCA0MCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU+dGlsZW1hcC1pY29uPC90aXRsZT48ZyBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiPjxwYXRoIGQ9Ik0yMC4wIDYuMEwzNy4wIDE1LjBMMzcuMCAyMy4wTDIwLjAgMzIuMEwzLjAgMjMuMEwzLjAgMTUuMFoiIGZpbGw9IiMwRjZCNEEiIHN0cm9rZT0iIzBGNkI0QSIgc3Ryb2tlLXdpZHRoPSIyIi8+PHBhdGggZD0iTTMuMCAxNS4wTDIwLjAgMjQuMEwyMC4wIDMyLjBMMy4wIDIzLjBaIiBmaWxsPSIjRDlBMzZCIi8+PHBhdGggZD0iTTIwLjAgMjQuMEwzNy4wIDE1LjBMMzcuMCAyMy4wTDIwLjAgMzIuMFoiIGZpbGw9IiNCOTg1NTMiLz48cGF0aCBkPSJNMjAuMCA2LjBMMjguNSAxMC41TDIwLjAgMTUuMEwxMS41IDEwLjVaIiBmaWxsPSIjQjlFRTdFIi8+PHBhdGggZD0iTTI4LjUgMTAuNUwzNy4wIDE1LjBMMjguNSAxOS41TDIwLjAgMTUuMFoiIGZpbGw9IiNGRkU3QjAiLz48cGF0aCBkPSJNMTEuNSAxMC41TDIwLjAgMTUuMEwxMS41IDE5LjVMMy4wIDE1LjBaIiBmaWxsPSIjQTVFMjY5Ii8+PHBhdGggZD0iTTIwLjAgMTUuMEwyOC41IDE5LjVMMjAuMCAyNC4wTDExLjUgMTkuNVoiIGZpbGw9IiM4Q0U0RkYiLz48L2c+PC9zdmc+';
const menuIconURI = blockIconURI;

/**
 * 文案表：[key, 中文, 英文]。写法守场景扩展那几条：积木上不出现实现词，tooltip 只说
 * 什么时候用它、它和旁边那块差在哪，没有实义就不写。
 *
 * 积木的 opcode、参数名、菜单里的键上线以后不能改（作品里存的、文本写法里写的都是它们）；
 * 这张表里的字可以改，**但 [参数] 在一句话里出现的先后不能动，英文和中文的先后必须完全一样**：
 * 代码模式里参数的顺序就是按文字里 [参数] 出现的先后排的（gandi-gui-3.0/src/dsl/schema.ts），文字又跟着
 * 界面语言走 —— 两种语言的先后不一样，同一行代码在中英文界面里就成了两个意思。getInfo 里 arguments 的
 * 键也按这个先后写。test/unit/gandi_tilemap_v2.js 逐块比对。
 * @type {Array.<Array.<string>>}
 */
const STRINGS = [
    ['name', '地图', 'Tilemap'],
    ['button.open', '打开地图编辑器', 'Open the map editor'],

    // ---- 最常用
    ['moveAlong', '沿地图移动 x [DX] y [DY]', 'move along the map x [DX] y [DY]'],
    ['moveAlong.tooltip', '被实心的瓦片挡住就停在它跟前；能上下斜坡，能从下面穿过「平台」再站上去。碰撞用的盒子是装配里画的碰撞体，没画就按造型',
        'Stops in front of solid tiles; walks up and down slopes, and can jump up through a "platform" and land on it. Uses the collider drawn in the rig editor, or the costume when there is none'],
    ['isAgainst', '[SIDE] 贴着 [TAG]？', 'my [SIDE] against [TAG]?'],
    ['isAgainst.tooltip', '这一侧 1 个单位以内有这种瓦片。站在地上就是「脚下贴着实心」',
        'There is such a tile within 1 unit of that side. Standing on the ground is "solid on my feet"'],
    ['isTouchingTile', '碰到 [TAG] 的瓦片？', 'touching a [TAG] tile?'],
    ['isTouchingTile.tooltip', '我的碰撞盒压着这种瓦片，或者紧挨着它（被墙挡在外面也算）',
        'My collider overlaps such a tile or sits right next to one (being stopped by a wall counts)'],
    ['whenTouchTile', '当我 [EVENT] [TAG] 的瓦片', 'when I [EVENT] a [TAG] tile'],
    ['setHitTile', '把碰到的瓦片设为 [TILE]', 'set the tile I touched to [TILE]'],
    ['setHitTile.tooltip', '这段脚本里最近一次碰到、贴着、量到的那一格。吃金币、顶砖块：接在「当我碰到 [ ] 的瓦片」下面',
        'The cell this script last found by a touch, contact or distance block. Collecting coins, breaking bricks: put it under "when I touch a [ ] tile"'],
    ['setTile', '把 [LAYER] 列 [COL] 行 [ROW] 设为 [TILE]', 'set [LAYER] column [COL] row [ROW] to [TILE]'],
    ['setTile.tooltip', '运行中改的格子在停止后恢复原样；想永久改，到地图编辑器里画',
        'Cells changed while running go back when the project stops; draw in the map editor to change them for good'],
    ['tileAt', '[LAYER] 列 [COL] 行 [ROW] 的瓦片', 'tile of [LAYER] at column [COL] row [ROW]'],
    ['tileAt.tooltip', '起过名字的瓦片报名字，没起名字的报它的号，空格子是空的。只想知道是不是某一块，用下面那块',
        'Reports the tile name if it has one, otherwise its number; empty for an empty cell. To test for one tile, use the block below'],
    ['isTile', '[LAYER] 列 [COL] 行 [ROW] 是 [TILE]？', '[LAYER] column [COL] row [ROW] is [TILE]?'],
    ['cellUnder', '[WHO] 所在的 [AXIS]', 'cell under [WHO]: [AXIS]'],
    ['cellUnder.tooltip', '列、行从 0 数起，地图左上角是列 0 行 0', 'Columns and rows count from 0; the top-left cell is column 0 row 0'],

    // ---- 走和找路
    ['group.walk', '走和找路', 'Walking & paths'],
    ['stepCell', '向 [DIR] 走一格，用 [SECONDS] 秒', 'step one cell [DIR] in [SECONDS] seconds'],
    ['stepCell.tooltip', '走完才接着往下。前面那一格是实心的就不走。方向也可以填角度',
        'Waits until the step is done. Does nothing when the next cell is solid. The direction can also be an angle'],
    ['goToCell', '移到 列 [COL] 行 [ROW]', 'go to column [COL] row [ROW]'],
    ['goToCell.tooltip', '这一格的正中间', 'The middle of that cell'],
    ['snapToCell', '对齐到格子的 [WHERE]', 'snap to the cell [WHERE]'],
    ['walkTo', '找路走向 [TARGET] [STEPS] 步', 'walk the path to [TARGET] by [STEPS] steps'],
    ['walkTo.tooltip', '绕开实心的瓦片走最短的路，放进「重复执行」里就是追。走不到就不动',
        'Takes the shortest way round solid tiles; inside "forever" it chases. Stays put when there is no way'],
    ['walkToXY', '找路走向 x [X] y [Y] [STEPS] 步', 'walk the path to x [X] y [Y] by [STEPS] steps'],
    ['nextDir', '去 x [X] y [Y] 的下一步方向', 'direction of the next step to x [X] y [Y]'],
    ['nextDir.tooltip', '0 上、90 右、180 下、-90 左；已经到了或者走不到时是空的。可以直接填进「向 [ ] 走一格」',
        '0 up, 90 right, 180 down, -90 left; empty when already there or unreachable. Fits straight into "step one cell [ ]"'],
    ['canReach', '能走到 x [X] y [Y]？', 'can reach x [X] y [Y]?'],
    ['pathToList', '把去 x [X] y [Y] 的路写进列表 [LIST]', 'write the path to x [X] y [Y] into list [LIST]'],
    ['pathToList.tooltip', '路上每一格的中心，x 和 y 交替着写：第 1、2 项是第一步的 x、y',
        'The centre of every cell on the way, x and y alternating: items 1 and 2 are the x and y of the first step'],
    ['group.side', '横版', 'Side view'],
    ['sideMoveDir', '横版去 x [X] y [Y] 该往哪边', 'side-view: which way to x [X] y [Y]'],
    ['sideMoveDir.tooltip', '带重力的地图上找路：会走、会从边上跳下去、会跳上台子。1 往右、-1 往左、0 不用动；走不到是空的',
        'Path finding with gravity: walks, drops off edges, jumps onto ledges. 1 right, -1 left, 0 stay; empty when unreachable'],
    ['sideShouldJump', '横版去 x [X] y [Y] 该跳了？', 'side-view: jump now to x [X] y [Y]?'],
    ['sideShouldJump.tooltip', '站在地上、路上的下一段要跳的时候成立', 'True while standing on the ground with a jump as the next move'],
    ['setSideReach', '横版找路：能跳 [UP] 格高 [ACROSS] 格远', 'side-view paths: can jump [UP] cells high, [ACROSS] cells far'],
    ['setSideReach.tooltip', '照着角色实际跳得到的填，填大了它会去跳够不着的台子。默认 3 格高 4 格远',
        'Fill in what the sprite can really reach, or it will try for ledges it cannot make. 3 high and 4 far by default'],

    // ---- 改格子
    ['group.edit', '改格子', 'Changing cells'],
    ['setTerrain', '把 [LAYER] 列 [COL] 行 [ROW] 的地形设为 [TERRAIN]', 'set the terrain of [LAYER] column [COL] row [ROW] to [TERRAIN]'],
    ['setTerrain.tooltip', '边角自动拼好，周围的格子跟着改', 'Edges and corners are fitted automatically and the cells around follow'],
    ['fillTiles', '把 [LAYER] 从列 [COL] 行 [ROW] 到列 [COL2] 行 [ROW2] 填成 [TILE]',
        'fill [LAYER] from column [COL] row [ROW] to column [COL2] row [ROW2] with [TILE]'],
    ['replaceTiles', '把 [LAYER] 里所有 [FROM] 换成 [TO]', 'in [LAYER] replace every [FROM] with [TO]'],
    ['clearLayer', '清空图层 [LAYER]', 'clear layer [LAYER]'],
    ['turnTile', '把 [LAYER] 列 [COL] 行 [ROW] [TURN]', 'at [LAYER] column [COL] row [ROW] [TURN]'],
    ['tintTile', '把 [LAYER] 列 [COL] 行 [ROW] 染成 [COLOR]', 'tint [LAYER] column [COL] row [ROW] [COLOR]'],
    ['tintTile.tooltip', '只改这一格的颜色，瓦片不变；染成白色就是不染', 'Changes the colour of this one cell and keeps its tile; white removes the tint'],
    ['tileCount', '[LAYER] 里 [TILE] 的个数', 'in [LAYER] the number of [TILE]'],

    // ---- 侦测
    ['group.sense', '侦测', 'Sensing'],
    ['isTagAt', 'x [X] y [Y] 处是 [TAG]？', 'is x [X] y [Y] [TAG]?'],
    ['isTagAt.tooltip', '「纯装饰」的图层不算', 'Decoration-only layers do not count'],
    ['tileValueAt', 'x [X] y [Y] 处瓦片的 [PROP]', 'tile at x [X] y [Y]: [PROP]'],
    ['rayDistance', '向 [DIR] 到 [TAG] 的距离', 'distance [DIR] to [TAG]'],
    ['rayDistance.tooltip', '从碰撞盒的那一边量起。2000 以内没有时是 2000', 'Measured from that side of the collider. 2000 when there is none within 2000'],
    ['isLineClear', '到 x [X] y [Y] 之间没有 [TAG]？', 'path to x [X] y [Y] free of [TAG]?'],
    ['hitTileValue', '碰到的瓦片的 [PROP]', '[PROP] of the tile I touched'],
    ['hitTileValue.tooltip', '这段脚本里最近一次碰到、贴着、量到的那一格', 'The cell this script last found by a touch, contact or distance block'],
    ['cellAt', 'x [X] y [Y] 所在的 [AXIS]', 'cell at x [X] y [Y]: [AXIS]'],
    ['cellPoint', '列 [COL] 行 [ROW] 的 [XY]', 'centre of column [COL] row [ROW]: [XY]'],
    ['cellPoint.tooltip', '这一格正中间', 'The middle of that cell'],

    // ---- 标记
    ['group.marker', '标记', 'Markers'],
    ['goToMarker', '移到第 [INDEX] 个 [TYPE] 标记', 'go to marker [INDEX] of type [TYPE]'],
    ['cloneAtMarkers', '在每个 [TYPE] 标记处克隆 [SPRITE]', 'at every [TYPE] marker clone [SPRITE]'],
    ['cloneAtMarkers.tooltip', '克隆体出生在标记上，用「我的标记的 [ ]」读自己那个标记',
        'Clones start at the marker, and read it with "[ ] of my marker"'],
    ['myMarkerValue', '我的标记的 [PROP]', '[PROP] of my marker'],
    ['myMarkerValue.tooltip', '从标记出生的克隆体读自己那一个标记', 'Clones born at a marker read their own marker'],
    ['markerCount', '[TYPE] 标记的个数', 'number of [TYPE] markers'],
    ['markerValue', '第 [INDEX] 个 [TYPE] 标记的 [PROP]', 'marker [INDEX] of type [TYPE]: [PROP]'],
    ['isInRegion', '在 [TYPE] 区域里？', 'inside a [TYPE] region?'],
    ['whenRegion', '当我 [EVENT] [TYPE] 区域', 'when I [EVENT] a [TYPE] region'],

    // ---- 地图与图层
    ['group.map', '地图与图层', 'Maps & layers'],
    ['switchMap', '换成地图 [MAP]', 'switch map to [MAP]'],
    ['whenMapSwitched', '当换成地图 [MAP]', 'when the map switches to [MAP]'],
    ['mapValue', '地图的 [PROP]', '[PROP] of the map'],
    ['setMapScale', '把地图缩放设为 宽 [X] % 高 [Y] %', 'set the map scale to width [X] % height [Y] %'],
    ['setMapScale.tooltip', '只把高调小（比如 70%），俯视的地图就像斜着看过去。碰撞、找路跟着变。和外观里的「拉伸」是同一个值',
        'Lower only the height (say 70%) and a top-down map looks seen at an angle. Collisions and paths follow. The same value as "stretch" in Looks'],
    ['resetMap', '把地图恢复原样', 'restore the map'],
    ['resetMap.tooltip', '丢掉运行中改过的格子和图层设置，回到编辑器里画的样子',
        'Drops the cells and layer settings changed while running and goes back to what was drawn in the editor'],
    ['useMap', '用 [SPRITE] 的地图', 'use the map of [SPRITE]'],
    ['useMap.tooltip', '场上只有一张地图时不需要；有几个地图角色时，说清我的地图积木指的是哪一个',
        'Not needed with a single map; with several map sprites, says which one my map blocks mean'],
    ['snapshot', '地图存档', 'map save data'],
    ['snapshot.tooltip', '这张地图此刻的样子，一串字。存进变量，下次用「读取地图存档」读回来',
        'The map as it is now, as text. Keep it in a variable and bring it back with "load map save data"'],
    ['restore', '读取地图存档 [DATA]', 'load map save data [DATA]'],
    ['group.layer', '图层', 'Layers'],
    ['setLayerVisible', '把图层 [LAYER] [VISIBLE]', 'make layer [LAYER] [VISIBLE]'],
    ['setLayer', '把图层 [LAYER] 的 [PROP] 设为 [VALUE]', 'set layer [LAYER] [PROP] to [VALUE]'],
    ['changeLayer', '把图层 [LAYER] 的 [PROP] 增加 [VALUE]', 'change layer [LAYER] [PROP] by [VALUE]'],
    ['fadeLayer', '在 [SECONDS] 秒内把图层 [LAYER] 的 [PROP] 变为 [VALUE]', 'in [SECONDS] seconds change layer [LAYER] [PROP] to [VALUE]'],
    ['fadeLayer.tooltip', '变完才接着往下。进屋子屋顶淡出：不透明度变为 0',
        'Waits until it is done. Fading a roof out when walking indoors: opacity to 0'],
    ['layerValue', '图层 [LAYER] 的 [PROP]', 'layer [LAYER] [PROP]'],
    ['tintLayer', '把图层 [LAYER] 染成 [COLOR]', 'tint layer [LAYER] [COLOR]'],
    ['tintLayer.tooltip', '白色是不染。入夜、褪色：整层换个色调', 'White removes the tint. Nightfall, fading: recolour the whole layer'],
    ['moveLayer', '把图层 [LAYER] 移到 [SPRITE] 的 [WHERE]', 'move layer [LAYER] relative to [SPRITE]: [WHERE]'],
    ['moveLayer.tooltip', '只挪这一层；地图角色自己用「移到最前面」时各层一起动',
        'Moves this layer alone; the map sprite\'s own "go to front" moves all its layers together'],

    // ---- 迷雾
    ['group.fog', '迷雾', 'Fog'],
    ['setFog', '[FOG] 迷雾', '[FOG] the fog'],
    ['revealFog', '揭开我周围 [RADIUS] 格的迷雾', 'clear the fog [RADIUS] cells around me'],
    ['revealFog.tooltip', '实心的瓦片挡视线。每帧都揭开，亮的那一块跟着走，走过的地方留着半暗',
        'Solid tiles block the view. Clear it every frame and the lit area follows along, leaving visited places half dark'],
    ['isSeen', '我在 [SEEN]？', 'am I [SEEN]?'],

    // ---- 下拉里的字
    ['tag.solid', '实心', 'solid'],
    ['tag.platform', '平台', 'platform'],
    ['menu.me', '我', 'me'],
    ['menu.mouse', '鼠标指针', 'mouse-pointer'],
    ['menu.anyMap', '任意一张', 'any map'],
    ['menu.nextMap', '下一张', 'next map'],
    ['menu.previousMap', '上一张', 'previous map'],
    ['menu.empty', '空', 'empty'],
    ['menu.sideDown', '脚下', 'feet'],
    ['menu.sideUp', '头顶', 'head'],
    ['menu.sideLeft', '左边', 'left'],
    ['menu.sideRight', '右边', 'right'],
    ['menu.touch', '碰到', 'touch'],
    ['menu.leave', '离开', 'leave'],
    ['menu.enter', '进入', 'enter'],
    ['menu.col', '列', 'column'],
    ['menu.row', '行', 'row'],
    ['menu.dirUp', '上', 'up'],
    ['menu.dirDown', '下', 'down'],
    ['menu.dirLeft', '左', 'left'],
    ['menu.dirRight', '右', 'right'],
    ['menu.center', '中心', 'centre'],
    ['menu.bottom', '底边', 'bottom'],
    ['menu.flipH', '水平翻转', 'flip horizontally'],
    ['menu.flipV', '垂直翻转', 'flip vertically'],
    ['menu.rotate', '转 90°', 'rotate 90°'],
    ['menu.name', '名字', 'name'],
    ['menu.index', '编号', 'number'],
    ['menu.cost', '寻路代价', 'path cost'],
    ['menu.type', '种类', 'type'],
    ['menu.width', '宽', 'width'],
    ['menu.height', '高', 'height'],
    ['menu.cols', '列数', 'columns'],
    ['menu.rows', '行数', 'rows'],
    ['menu.tileWidth', '格宽', 'cell width'],
    ['menu.tileHeight', '格高', 'cell height'],
    ['menu.left', '左边 x', 'left x'],
    ['menu.right', '右边 x', 'right x'],
    ['menu.top', '顶边 y', 'top y'],
    ['menu.bottomEdge', '底边 y', 'bottom y'],
    ['menu.scaleX', '宽的缩放', 'width scale'],
    ['menu.scaleY', '高的缩放', 'height scale'],
    ['menu.show', '显示', 'shown'],
    ['menu.hide', '隐藏', 'hidden'],
    ['menu.opacity', '不透明度', 'opacity'],
    ['menu.parallax', '视差', 'parallax'],
    ['menu.front', '前面', 'in front'],
    ['menu.behind', '后面', 'behind'],
    ['menu.fogOn', '盖上', 'cover with'],
    ['menu.fogOff', '撤掉', 'remove'],
    ['menu.visible', '视野里', 'in view'],
    ['menu.explored', '去过的地方', 'somewhere explored'],
    ['menu.noLayer', '（没有图层）', '(no layer)'],
    ['menu.noMap', '（没有地图）', '(no map)'],
    ['menu.noList', '（没有列表）', '(no list)'],
    ['menu.noSprite', '（没有角色）', '(no sprite)'],
    ['menu.noMarker', '（没有标记）', '(no marker)'],
    ['menu.noTerrain', '（没有地形）', '(no terrain)']
];

const MESSAGES = {'zh-cn': {}, 'en': {}};
for (const [key, zh, en] of STRINGS) {
    MESSAGES['zh-cn'][`${EXT_ID}.${key}`] = zh;
    MESSAGES.en[`${EXT_ID}.${key}`] = en;
}

/**
 * 定死的下拉（纯枚举，不能往里塞积木）：菜单名 → [[键, 文案的 key], …]。
 * 键是存进作品、写进文本写法的那个词，上线后不能改。文案 key 是 null 的项显示的就是键本身（x、y）。
 *
 * 这些存成积木上的字段。以后想把哪一张改成能塞积木，是换存档结构，不是加一个开关 —— 所以哪些定死是定了的。
 */
const FIXED_MENUS = {
    sides: [['down', 'menu.sideDown'], ['up', 'menu.sideUp'], ['left', 'menu.sideLeft'], ['right', 'menu.sideRight']],
    touchEvents: [['touch', 'menu.touch'], ['leave', 'menu.leave']],
    axes: [['col', 'menu.col'], ['row', 'menu.row']],
    aligns: [['center', 'menu.center'], ['bottom', 'menu.bottom']],
    turns: [['flipH', 'menu.flipH'], ['flipV', 'menu.flipV'], ['rotate', 'menu.rotate']],
    hitProps: [['col', 'menu.col'], ['row', 'menu.row'], ['name', 'menu.name'], ['x', null], ['y', null]],
    xys: [['x', null], ['y', null]],
    regionEvents: [['enter', 'menu.enter'], ['leave', 'menu.leave']],
    mapProps: [
        ['name', 'menu.name'], ['index', 'menu.index'], ['cols', 'menu.cols'], ['rows', 'menu.rows'],
        ['tileWidth', 'menu.tileWidth'], ['tileHeight', 'menu.tileHeight'],
        ['left', 'menu.left'], ['right', 'menu.right'], ['top', 'menu.top'], ['bottom', 'menu.bottomEdge'],
        ['scaleX', 'menu.scaleX'], ['scaleY', 'menu.scaleY']
    ],
    shows: [['show', 'menu.show'], ['hide', 'menu.hide']],
    layerProps: [['opacity', 'menu.opacity'], ['parallax', 'menu.parallax']],
    frontBehind: [['front', 'menu.front'], ['behind', 'menu.behind']],
    fogs: [['on', 'menu.fogOn'], ['off', 'menu.fogOff']],
    seens: [['visible', 'menu.visible'], ['explored', 'menu.explored']]
};

/**
 * 项是定死的、但能往里塞积木的下拉：方向除了上下左右还能填角度。
 * 能塞积木的下拉存成影子积木（opcode 是 gandiTilemap_menu_<菜单名>），所以这些菜单的**名字**上线后也不能改。
 */
const OPEN_MENUS = {
    dirs: [['up', 'menu.dirUp'], ['down', 'menu.dirDown'], ['left', 'menu.dirLeft'], ['right', 'menu.dirRight']]
};

/**
 * 动态下拉里那几个不是「作品里的名字」的项：组名 → [[键, 文案的 key], …]。一律排在名字前面。
 * 作品里的名字（图层、瓦片、标签、标记种类、地图、角色）原样当值。
 * 键两头带下划线：作者起的名字不会和它撞（内置的两枚标签、「空」都是）。
 */
const SPECIAL_ITEMS = {
    tags: [['_solid_', 'tag.solid'], ['_platform_', 'tag.platform']],
    whos: [['_myself_', 'menu.me'], ['_mouse_', 'menu.mouse']],
    sprites: [['_myself_', 'menu.me']],
    targets: [['_mouse_', 'menu.mouse']],
    maps: [['_next_', 'menu.nextMap'], ['_previous_', 'menu.previousMap']],
    mapsAny: [['_any_', 'menu.anyMap']],
    tiles: [['_empty_', 'menu.empty']],
    tileProps: [['name', 'menu.name'], ['index', 'menu.index'], ['cost', 'menu.cost']],
    markerProps: [
        ['x', null], ['y', null], ['name', 'menu.name'], ['type', 'menu.type'], ['width', 'menu.width'], ['height', 'menu.height']
    ]
};

/** 键的别的写法，照认：不带下划线的英文词、瓦片号 0。 */
const ALIASES = {
    tags: {solid: '_solid_', platform: '_platform_'},
    tiles: {0: '_empty_'}
};

/**
 * 下拉里的字 → 键。值可能是键，也可能是下拉上显示的字（把下拉拖进变量再填回来、别的界面语言存的），
 * 两种语言的字都认。
 * @type {Object.<string, Map<string, string>>}
 */
const LOOKUP = {};
for (const table of [FIXED_MENUS, OPEN_MENUS, SPECIAL_ITEMS]) {
    for (const name of Object.keys(table)) {
        const map = LOOKUP[name] = new Map();
        for (const [key, textKey] of table[name]) {
            map.set(key, key);
            map.set(key.toLowerCase(), key);
            if (!textKey) continue;
            for (const language of Object.keys(MESSAGES)) {
                const text = MESSAGES[language][`${EXT_ID}.${textKey}`];
                if (text && !map.has(text)) map.set(text, key);
            }
        }
        const aliases = ALIASES[name];
        if (aliases) {
            for (const alias of Object.keys(aliases)) map.set(alias, aliases[alias]);
        }
    }
}

/**
 * 下拉的值认成键。
 * @param {string} menu 菜单名（FIXED_MENUS / SPECIAL_ITEMS 里的）。
 * @param {*} value 积木上的值。
 * @returns {?string} 键；不是这张表里的是 null。
 */
const keyOf = (menu, value) => {
    const text = Cast.toString(value);
    const map = LOOKUP[menu];
    return map.get(text) || map.get(text.trim()) || map.get(text.trim().toLowerCase()) || null;
};

/**
 * 地图积木。实例自己不存状态：地图在角色上（sprite.tilemap），读写都走 runtime.tilemaps
 * （engine/tilemap/manager.js）。积木改的格子、图层属性都是运行时那一份，停止时恢复。
 *
 * 「我的地图积木指的是哪张地图」：自己有地图的角色说的是自己的；别的角色说的是用「用 [ ] 的地图」
 * 指定过的那个，否则是同一个场景里最靠前的地图角色（manager 的 targetFor）。所以玩家角色里直接写
 * 「碰到 [危险] 的瓦片？」就行。
 */
class GandiTilemapBlocks {
    constructor (runtime) {
        this.runtime = runtime;
        this.formatMessage = runtime.getFormatMessage(MESSAGES);
        this._point = [0, 0];
        this._gridCell = [0, 0];
        this._edges = [0, 0, 0, 0];
        /*
         * 「当我 [离开] …」记着「之前碰到过 / 在里面过」（target.tilemapSeen）。停止、绿旗时忘掉：
         * 不然上一次运行留下的记录，会让下一次一开始（还没碰到过）就平白触发一次。
         */
        const forget = () => {
            for (const target of runtime.targets) {
                if (target.tilemapSeen) target.tilemapSeen = null;
            }
        };
        runtime.on('PROJECT_STOP_ALL', forget);
        runtime.on('PROJECT_START', forget);
    }

    t (key) {
        const id = `${EXT_ID}.${key}`;
        return this.formatMessage({id, default: MESSAGES['zh-cn'][id]});
    }

    get tilemaps () {
        return this.runtime.tilemaps;
    }

    /**
     * 固定菜单的项。
     * @param {string} name FIXED_MENUS 里的菜单名。
     * @returns {object} 扩展菜单的声明。
     */
    _fixedMenu (name) {
        const open = Object.prototype.hasOwnProperty.call(OPEN_MENUS, name);
        return {
            acceptReporters: open,
            items: (open ? OPEN_MENUS : FIXED_MENUS)[name]
                .map(([value, textKey]) => ({text: textKey ? this.t(textKey) : value, value}))
        };
    }

    /**
     * 动态菜单打头的那几个特殊项。
     * @param {string} name SPECIAL_ITEMS 里的组名。
     * @returns {Array<{text: string, value: string}>} 项。
     */
    _specialItems (name) {
        return SPECIAL_ITEMS[name].map(([value, textKey]) => ({text: textKey ? this.t(textKey) : value, value}));
    }

    getInfo () {
        const number = defaultValue => ({type: ArgumentType.NUMBER, defaultValue});
        const menu = (name, defaultValue) => (typeof defaultValue === 'undefined' ?
            {type: ArgumentType.STRING, menu: name} : {type: ArgumentType.STRING, menu: name, defaultValue});
        const layer = () => menu('layers');
        const tile = defaultValue => menu('tiles', defaultValue);
        const tag = defaultValue => menu('tags', defaultValue || '_solid_');
        const editing = this._editing();
        // 「碰到 [ ] 的瓦片」默认问最后加的那枚自己的标签（新建时是「危险」），一枚都没有才是实心：
        // 实心的瓦片本来就把角色挡在外面，拿它当默认值拖出来多半不是想要的
        const ownTag = editing && editing.store.tags.length ? editing.store.tags[editing.store.tags.length - 1].name : '_solid_';
        // 特殊项排在前面，但「设为」「填成」「数个数」拖出来该是一块真的瓦片 / 一种真的地形，不是「空」
        const firstOf = items => {
            const found = items.find(item => typeof item === 'object' && item.value !== '_empty_' && item.value !== '');
            return found ? found.value : '_empty_';
        };
        const aTile = firstOf(this.tileMenu());
        const aTerrain = firstOf(this.terrainMenu());
        // 都是同步的：不返回 Promise、不让出，编译器可以把它们当普通函数调
        const sync = returns => (returns ? {sync: true, returns} : 'sync');
        const command = (opcode, args, extra) => Object.assign({
            opcode, blockType: BlockType.COMMAND, text: this.t(opcode), arguments: args || {}, compile: sync()
        }, extra);
        // 写了时长的：占着这条脚本直到做完（会让出），不能当同步函数调
        const waiting = (opcode, args, extra) => Object.assign(command(opcode, args, extra), {compile: null});
        const reporter = (opcode, args, returns, extra) => Object.assign({
            opcode, blockType: BlockType.REPORTER, text: this.t(opcode), arguments: args || {},
            disableMonitor: true, compile: sync(returns)
        }, extra);
        const boolean = (opcode, args, extra) => Object.assign({
            opcode, blockType: BlockType.BOOLEAN, text: this.t(opcode), arguments: args || {},
            disableMonitor: true, compile: sync('boolean')
        }, extra);
        const hat = (opcode, args, extra) => Object.assign({
            opcode, blockType: BlockType.HAT, text: this.t(opcode), arguments: args || {}
        }, extra);
        const tip = opcode => ({tooltip: this.t(`${opcode}.tooltip`)});
        const sprite = {filter: [TargetType.SPRITE]};
        const cell = () => ({LAYER: layer(), COL: number(0), ROW: number(0)});
        const xy = () => ({X: number(0), Y: number(0)});
        const color = defaultValue => ({type: ArgumentType.COLOR, defaultValue});

        return {
            id: EXT_ID,
            name: this.t('name'),
            // 引擎四件套各用一色，积木栏里分得开
            color1: '#2f9e6e',
            color2: '#278a5f',
            color3: '#1f7550',
            menuIconURI,
            blockIconURI,
            blocks: [
                {func: 'OPEN_EDITOR', blockType: BlockType.BUTTON, text: this.t('button.open')},

                // 最常用的九块不进任何一节：一进分类先看到积木，不是一排标题
                command('moveAlong', {DX: number(10), DY: number(0)}, Object.assign(tip('moveAlong'), sprite)),
                boolean('isAgainst', {SIDE: menu('sides', 'down'), TAG: tag()}, Object.assign(tip('isAgainst'), sprite)),
                boolean('isTouchingTile', {TAG: tag(ownTag)}, Object.assign(tip('isTouchingTile'), sprite)),
                hat('whenTouchTile', {EVENT: menu('touchEvents', 'touch'), TAG: tag(ownTag)},
                    Object.assign({isEdgeActivated: true}, sprite)),
                command('setHitTile', {TILE: tile('_empty_')}, Object.assign(tip('setHitTile'), sprite)),
                command('setTile', Object.assign(cell(), {TILE: tile(aTile)}), tip('setTile')),
                reporter('tileAt', cell(), 'string', tip('tileAt')),
                boolean('isTile', Object.assign(cell(), {TILE: tile('_empty_')})),
                reporter('cellUnder', {WHO: menu('whos', '_myself_'), AXIS: menu('axes', 'col')}, 'number', tip('cellUnder')),

                `---${this.t('group.walk')}|fold-closed`,
                waiting('stepCell', {DIR: menu('dirs', 'right'), SECONDS: number(0.2)}, Object.assign(tip('stepCell'), sprite)),
                command('goToCell', {COL: number(0), ROW: number(0)}, Object.assign(tip('goToCell'), sprite)),
                command('snapToCell', {WHERE: menu('aligns', 'center')}, sprite),
                command('walkTo', {TARGET: menu('targets', '_mouse_'), STEPS: number(2)}, Object.assign(tip('walkTo'), sprite)),
                command('walkToXY', Object.assign(xy(), {STEPS: number(2)}), sprite),
                reporter('nextDir', xy(), null, Object.assign(tip('nextDir'), sprite)),
                boolean('canReach', xy(), sprite),
                command('pathToList', Object.assign(xy(), {LIST: menu('lists')}), Object.assign(tip('pathToList'), sprite)),
                `---${this.t('group.side')}`,
                reporter('sideMoveDir', xy(), null, Object.assign(tip('sideMoveDir'), sprite)),
                boolean('sideShouldJump', xy(), Object.assign(tip('sideShouldJump'), sprite)),
                command('setSideReach', {UP: number(3), ACROSS: number(4)}, Object.assign(tip('setSideReach'), sprite)),

                `---${this.t('group.edit')}|fold-closed`,
                command('setTerrain', Object.assign(cell(), {TERRAIN: menu('terrains', aTerrain)}), tip('setTerrain')),
                command('fillTiles', {
                    LAYER: layer(), COL: number(0), ROW: number(0), COL2: number(9), ROW2: number(9), TILE: tile(aTile)
                }),
                command('replaceTiles', {LAYER: layer(), FROM: tile(aTile), TO: tile('_empty_')}),
                command('clearLayer', {LAYER: layer()}),
                command('turnTile', Object.assign(cell(), {TURN: menu('turns', 'rotate')})),
                command('tintTile', Object.assign(cell(), {COLOR: color('#ff6b6b')}), tip('tintTile')),
                reporter('tileCount', {LAYER: layer(), TILE: tile(aTile)}, 'number'),

                `---${this.t('group.sense')}|fold-closed`,
                boolean('isTagAt', Object.assign(xy(), {TAG: tag()}), tip('isTagAt')),
                reporter('tileValueAt', Object.assign(xy(), {PROP: menu('tileProps', 'name')}), null),
                reporter('rayDistance', {DIR: menu('dirs', 'down'), TAG: tag()}, 'number',
                    Object.assign(tip('rayDistance'), sprite)),
                boolean('isLineClear', Object.assign(xy(), {TAG: tag()}), sprite),
                reporter('hitTileValue', {PROP: menu('hitProps', 'name')}, null, Object.assign(tip('hitTileValue'), sprite)),
                reporter('cellAt', Object.assign(xy(), {AXIS: menu('axes', 'col')}), 'number'),
                reporter('cellPoint', {COL: number(0), ROW: number(0), XY: menu('xys', 'x')}, 'number', tip('cellPoint')),

                `---${this.t('group.marker')}|fold-closed`,
                command('goToMarker', {INDEX: number(1), TYPE: menu('markerTypes')}, sprite),
                command('cloneAtMarkers', {TYPE: menu('markerTypes'), SPRITE: menu('sprites', '_myself_')}, tip('cloneAtMarkers')),
                reporter('myMarkerValue', {PROP: menu('markerProps', 'name')}, null, Object.assign(tip('myMarkerValue'), sprite)),
                reporter('markerCount', {TYPE: menu('markerTypes')}, 'number'),
                reporter('markerValue', {INDEX: number(1), TYPE: menu('markerTypes'), PROP: menu('markerProps', 'x')}, null),
                boolean('isInRegion', {TYPE: menu('markerTypes')}, sprite),
                hat('whenRegion', {EVENT: menu('regionEvents', 'enter'), TYPE: menu('markerTypes')},
                    Object.assign({isEdgeActivated: true}, sprite)),

                `---${this.t('group.map')}|fold-closed`,
                command('switchMap', {MAP: menu('maps', '_next_')}),
                hat('whenMapSwitched', {MAP: menu('mapsAny', '_any_')},
                    {isEdgeActivated: false, shouldRestartExistingThreads: true}),
                reporter('mapValue', {PROP: menu('mapProps', 'name')}, null),
                command('setMapScale', {X: number(100), Y: number(70)}, tip('setMapScale')),
                command('resetMap', {}, tip('resetMap')),
                command('useMap', {SPRITE: menu('mapSprites')}, tip('useMap')),
                reporter('snapshot', {}, 'string', tip('snapshot')),
                command('restore', {DATA: {type: ArgumentType.STRING, defaultValue: ''}}),
                `---${this.t('group.layer')}`,
                command('setLayerVisible', {LAYER: layer(), VISIBLE: menu('shows', 'hide')}),
                command('setLayer', {LAYER: layer(), PROP: menu('layerProps', 'opacity'), VALUE: number(50)}),
                command('changeLayer', {LAYER: layer(), PROP: menu('layerProps', 'opacity'), VALUE: number(-10)}),
                waiting('fadeLayer', {
                    SECONDS: number(0.5), LAYER: layer(), PROP: menu('layerProps', 'opacity'), VALUE: number(0)
                }, tip('fadeLayer')),
                reporter('layerValue', {LAYER: layer(), PROP: menu('layerProps', 'opacity')}, 'number'),
                command('tintLayer', {LAYER: layer(), COLOR: color('#6f7fb8')}, tip('tintLayer')),
                command('moveLayer', {LAYER: layer(), SPRITE: menu('sprites', '_myself_'), WHERE: menu('frontBehind', 'front')},
                    tip('moveLayer')),

                `---${this.t('group.fog')}|fold-closed`,
                command('setFog', {FOG: menu('fogs', 'on')}),
                command('revealFog', {RADIUS: number(5)}, Object.assign(tip('revealFog'), sprite)),
                boolean('isSeen', {SEEN: menu('seens', 'visible')}, sprite)
            ],
            menus: Object.assign({
                // 这一组能塞积木：名字上线后不能改（见 OPEN_MENUS 上面的说明）
                layers: {acceptReporters: true, items: 'layerMenu'},
                tiles: {acceptReporters: true, items: 'tileMenu'},
                tags: {acceptReporters: true, items: 'tagMenu'},
                whos: {acceptReporters: true, items: 'whoMenu'},
                targets: {acceptReporters: true, items: 'targetMenu'},
                lists: {acceptReporters: true, items: 'listMenu'},
                terrains: {acceptReporters: true, items: 'terrainMenu'},
                tileProps: {acceptReporters: true, items: 'tilePropMenu'},
                markerTypes: {acceptReporters: true, items: 'markerTypeMenu'},
                markerProps: {acceptReporters: true, items: 'markerPropMenu'},
                sprites: {acceptReporters: true, items: 'spriteMenu'},
                maps: {acceptReporters: true, items: 'mapMenu'},
                mapsAny: {acceptReporters: true, items: 'mapAnyMenu'},
                mapSprites: {acceptReporters: true, items: 'mapSpriteMenu'}
            }, Object.keys(FIXED_MENUS).concat(Object.keys(OPEN_MENUS)).reduce((all, name) => {
                all[name] = this._fixedMenu(name);
                return all;
            }, {}))
        };
    }

    /** 积木栏的按钮。必须是类上的真方法，见场景扩展里同样那颗按钮的说明。 */
    OPEN_EDITOR () {
        this.runtime.emit(OPEN_EDITOR_EVENT);
    }

    // ------------------------------------------------------------------ 菜单

    /**
     * 菜单是在编辑器里弹的：看的是正在编辑的那个角色说的那张地图。
     * @returns {?{target: RenderedTarget, store: TilemapStore, map: Tilemap}} 没有地图是 null。
     */
    _editing () {
        const target = this.runtime.getEditingTarget();
        const mapTarget = target ? this.tilemaps.targetFor(target) : null;
        const map = mapTarget ? this.tilemaps.mapOf(mapTarget) : null;
        return map ? {target: mapTarget, store: this.tilemaps.storeOf(mapTarget), map} : null;
    }

    layerMenu () {
        const editing = this._editing();
        const names = editing ? editing.map.layers.map(layer => layer.name) : [];
        return names.length ? names : [{text: this.t('menu.noLayer'), value: ''}];
    }

    tileMenu () {
        const items = this._specialItems('tiles');
        const editing = this._editing();
        if (!editing) return items;
        const seen = new Set();
        for (const id of editing.map.tilesets) {
            const tileset = id ? editing.store.getTileset(id) : null;
            if (!tileset) continue;
            for (const {name} of tileset.namedTiles()) {
                if (seen.has(name)) continue;
                seen.add(name);
                items.push({text: name, value: name});
            }
        }
        // 一块都没起名字：给一个号，让积木拖出来就能用
        if (items.length === 1) items.push({text: '1', value: '1'});
        return items;
    }

    tagMenu () {
        const items = this._specialItems('tags');
        const editing = this._editing();
        if (editing) {
            // 值是名字（和图层、地图一样按名字找）；瓦片上存的才是 id
            for (const tag of editing.store.tags) items.push({text: tag.name, value: tag.name});
        }
        return items;
    }

    _otherSprites () {
        const editing = this.runtime.getEditingTarget();
        return this.runtime.targets
            .filter(t => t.isOriginal && !t.isStage && t !== editing)
            .map(t => t.getName());
    }

    whoMenu () {
        return this._specialItems('whos').concat(this._otherSprites().map(name => ({text: name, value: name})));
    }

    targetMenu () {
        return this._specialItems('targets').concat(this._otherSprites().map(name => ({text: name, value: name})));
    }

    spriteMenu () {
        const names = this._otherSprites().map(name => ({text: name, value: name}));
        const editing = this.runtime.getEditingTarget();
        // 「我」只对角色有意义
        return editing && !editing.isStage ? this._specialItems('sprites').concat(names) :
            (names.length ? names : [{text: this.t('menu.noSprite'), value: ''}]);
    }

    mapSpriteMenu () {
        const names = this.runtime.targets
            .filter(t => t.isOriginal && !t.isStage && this.tilemaps.mapOf(t))
            .map(t => t.getName());
        return names.length ? names : [{text: this.t('menu.noSprite'), value: ''}];
    }

    mapMenu () {
        const editing = this._editing();
        const items = this._specialItems('maps');
        if (!editing) return [{text: this.t('menu.noMap'), value: ''}];
        for (const map of editing.store.maps) items.push({text: map.name, value: map.name});
        return items;
    }

    mapAnyMenu () {
        const editing = this._editing();
        const items = this._specialItems('mapsAny');
        if (editing) {
            for (const map of editing.store.maps) items.push({text: map.name, value: map.name});
        }
        return items;
    }

    listMenu () {
        const target = this.runtime.getEditingTarget();
        const names = [];
        const collect = owner => {
            if (!owner) return;
            for (const id of Object.keys(owner.variables)) {
                const variable = owner.variables[id];
                if (variable.type === 'list' && !names.includes(variable.name)) names.push(variable.name);
            }
        };
        collect(target);
        collect(target ? this.runtime.getStageForTarget(target) : this.runtime.getTargetForStage());
        return names.length ? names : [{text: this.t('menu.noList'), value: ''}];
    }

    terrainMenu () {
        const items = [];
        const editing = this._editing();
        if (editing) {
            const seen = new Set();
            for (const tileset of editing.store.tilesets) {
                for (const terrain of tileset.terrains) {
                    if (seen.has(terrain.name)) continue;
                    seen.add(terrain.name);
                    items.push({text: terrain.name, value: terrain.name});
                }
            }
        }
        if (items.length === 0) items.push({text: this.t('menu.noTerrain'), value: ''});
        // 「空」和别的下拉一样排在前面；积木拖出来默认选的是第一种地形（见 getInfo）
        return this._specialItems('tiles').concat(items);
    }

    markerTypeMenu () {
        const editing = this._editing();
        const regions = [];
        const points = [];
        if (editing) {
            for (const map of editing.store.maps) {
                for (const marker of map.markers) {
                    if (regions.includes(marker.type) || points.includes(marker.type)) continue;
                    (marker.w > 0 && marker.h > 0 ? regions : points).push(marker.type);
                }
            }
        }
        const names = points.concat(regions);
        return names.length ? names : [{text: this.t('menu.noMarker'), value: ''}];
    }

    markerPropMenu () {
        const items = this._specialItems('markerProps');
        const editing = this._editing();
        if (!editing) return items;
        const seen = new Set(items.map(item => item.value));
        for (const map of editing.store.maps) {
            for (const marker of map.markers) {
                for (const key of Object.keys(marker.props)) {
                    if (seen.has(key)) continue;
                    seen.add(key);
                    items.push({text: key, value: key});
                }
            }
        }
        return items;
    }

    tilePropMenu () {
        const items = this._specialItems('tileProps');
        const editing = this._editing();
        if (!editing) return items;
        const seen = new Set(items.map(item => item.value));
        for (const tileset of editing.store.tilesets) {
            for (const key of Object.keys(tileset.tiles)) {
                const props = tileset.tiles[key].props;
                if (!props) continue;
                for (const name of Object.keys(props)) {
                    if (seen.has(name)) continue;
                    seen.add(name);
                    items.push({text: name, value: name});
                }
            }
        }
        return items;
    }

    // ------------------------------------------------------------------ 取东西

    /**
     * 这块积木说的地图。
     * @param {object} util 积木的执行上下文。
     * @returns {?{target: RenderedTarget, store: TilemapStore, map: Tilemap}} 没有地图是 null。
     */
    _context (util) {
        const tm = this.tilemaps;
        const target = tm.targetFor(util.target);
        if (!target) return null;
        const map = tm.mapOf(target);
        return map ? {target, store: tm.storeOf(target), map} : null;
    }

    /**
     * 按名字解析成格子的值。
     * @param {object} ctx _context 的结果。
     * @param {*} name 瓦片的名字或号；「空」是 0。
     * @returns {number} 格子的值；-1 是找不到这块瓦片。
     */
    _cell (ctx, name) {
        // 「空」：键、界面上的字、0，还有空字符串 —— 「… 的瓦片」读空格子读出来的就是它，抄一格要抄得出空
        if (Cast.toString(name).trim() === '' || keyOf('tiles', name) === '_empty_') return 0;
        const before = ctx.map.revision;
        const cell = ctx.store.cellFor(ctx.map, Cast.toString(name));
        // 第一次用到一套新的瓦片集，地图给它分了槽：让渲染那边把图集接上
        if (ctx.map.revision !== before) this.tilemaps.refreshSprite(ctx.target.sprite);
        return cell;
    }

    _layer (ctx, name) {
        return ctx ? ctx.map.getLayer(Cast.toString(name)) : null;
    }

    /**
     * 标签 → 位掩码。内置的两枚认键（_solid_ / _platform_），也认界面上的字和不带下划线的英文；别的按名字找。
     * @param {object} ctx _context 的结果。
     * @param {*} value 积木上的值。
     * @returns {number} 掩码；没有这枚标签是 0。
     */
    _tagMask (ctx, value) {
        const key = keyOf('tags', value);
        return ctx.store.tagMask(key || Cast.toString(value));
    }

    _tileName (ctx, cell) {
        const tile = ctx.store.tileOf(ctx.map, cell);
        return tile ? tile.tileset.nameOf(tile.index) : '';
    }

    /**
     * 「我 / 鼠标指针 / 某个角色」在舞台上的位置。
     * @param {object} util 积木的执行上下文。
     * @param {*} value 下拉的值。
     * @returns {?Array<number>} [x, y]（同一个数组，下次调用会改它）；找不到这个角色是 null。
     */
    /**
     * 屏幕上的一点（舞台自己的坐标）换成世界里的一点，就地改 `out`。
     *
     * 鼠标设备给的是屏幕上的位置。镜头扩展是换掉渲染器的投影来挪、缩、转画面的：顺着现在的投影换回去，
     * 才是「指着地图的哪儿」——不换的话镜头一动，「鼠标指针所在的格子」给的就是屏幕上的格子。
     * 没有镜头（投影就是舞台自己那个）时两者是同一个点。
     * @param {Array<number>} out [x, y]，舞台坐标
     * @private
     */
    _screenToWorld (out) {
        const renderer = this.runtime.renderer;
        const p = renderer && renderer._projection;
        const size = renderer && renderer._nativeSize;
        if (!p || !size || !(size[0] > 0) || !(size[1] > 0)) return;
        const det = (p[0] * p[5]) - (p[1] * p[4]);
        if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return;
        const nx = ((2 * out[0]) / size[0]) - p[12];
        const ny = ((2 * out[1]) / size[1]) - p[13];
        const x = ((p[5] * nx) - (p[4] * ny)) / det;
        const y = ((p[0] * ny) - (p[1] * nx)) / det;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        // 投影是单精度的，换回来会差一点点：收到万分位，不然正好在格子边上的点会被算进隔壁一格
        out[0] = Math.round(x * 1e4) / 1e4;
        out[1] = Math.round(y * 1e4) / 1e4;
    }

    _whoPoint (util, value) {
        const out = this._point;
        const text = Cast.toString(value);
        const key = keyOf('whos', text) || keyOf('sprites', text);
        if (key === '_myself_') {
            out[0] = util.target.x;
            out[1] = util.target.y;
            return out;
        }
        if (key === '_mouse_') {
            const mouse = this.runtime.ioDevices && this.runtime.ioDevices.mouse;
            out[0] = mouse ? mouse.getScratchX() : 0;
            out[1] = mouse ? mouse.getScratchY() : 0;
            this._screenToWorld(out);
            return out;
        }
        const other = util.target.getName() === text ? util.target : this.runtime.getSpriteTargetByName(text);
        if (!other) return null;
        out[0] = other.x;
        out[1] = other.y;
        return out;
    }

    /**
     * 下拉里选的角色。
     * @param {object} util 积木的执行上下文。
     * @param {*} value 下拉的值（角色名，或者「自己」）。
     * @returns {?RenderedTarget} 角色；没有是 null。
     */
    _sprite (util, value) {
        const text = Cast.toString(value);
        if (keyOf('sprites', text) === '_myself_' || util.target.getName() === text) {
            return util.target.isStage ? null : util.target;
        }
        const other = this.runtime.getSpriteTargetByName(text);
        return other && !other.isStage ? other : null;
    }

    /**
     * 记下「碰到的瓦片」是哪一格。记两份：
     *   这段脚本上一份 —— 「把碰到的瓦片设为」「碰到的瓦片的 [ ]」先读它。帽子「当我碰到 [ ] 的瓦片」
     *       起的脚本，读到的就是触发它的那一格，哪怕中间等过、别的脚本又碰到了别的；
     *   角色身上一份 —— 这段脚本自己没找过时读它（积木分在两段脚本里写的时候）。
     * @param {object} util 积木的执行上下文。
     * @param {number} c 列。
     * @param {number} r 行。
     * @param {number} mask 是按哪枚标签找到的（回头要知道它在哪一层）。
     */
    _setHit (util, c, r, mask) {
        const target = util.target;
        const shared = target.tilemapHit || (target.tilemapHit = {c: 0, r: 0, mask: 0});
        shared.c = c;
        shared.r = r;
        shared.mask = mask;
        const thread = util.thread;
        if (!thread) return;
        const own = thread.tilemapHit || (thread.tilemapHit = {c: 0, r: 0, mask: 0});
        own.c = c;
        own.r = r;
        own.mask = mask;
    }

    /**
     * 把 manager 刚认出来的那一格记成「碰到的瓦片」。
     * @param {object} util 积木的执行上下文。
     * @param {number} mask 是按哪枚标签找到的。
     */
    _rememberHit (util, mask) {
        const hit = this.tilemaps.lastHit;
        this._setHit(util, hit.c, hit.r, mask);
    }

    /**
     * @param {object} util 积木的执行上下文。
     * @returns {?{c: number, r: number, mask: number}} 「碰到的瓦片」；还没碰到过是 null。
     */
    _hitOf (util) {
        return (util.thread && util.thread.tilemapHit) || util.target.tilemapHit || null;
    }

    /**
     * 「碰到的瓦片」在哪一层：从上往下，参与碰撞的层里第一块带那枚标签的；没有就是第一块有东西的。
     * @param {object} ctx _context 的结果。
     * @param {{c: number, r: number, mask: number}} hit 碰到的那一格。
     * @returns {?TileLayer} 层。
     */
    _hitLayer (ctx, hit) {
        let fallback = null;
        for (let i = ctx.map.layers.length - 1; i >= 0; i--) {
            const layer = ctx.map.layers[i];
            if (!layer.collide) continue;
            const tile = ctx.store.tileOf(ctx.map, layer.data().get(hit.c, hit.r));
            if (!tile) continue;
            if ((tile.tileset.tagsOf(tile.index) & hit.mask) !== 0) return layer;
            if (!fallback) fallback = layer;
        }
        return fallback;
    }

    _list (util, name) {
        return util.target.lookupVariableByNameAndType(Cast.toString(name), 'list');
    }

    _col (value) {
        return Math.floor(Cast.toNumber(value));
    }

    // ------------------------------------------------------------------ 最常用

    moveAlong (args, util) {
        const tm = this.tilemaps;
        tm.moveAlong(util.target, tm.targetFor(util.target), Cast.toNumber(args.DX), Cast.toNumber(args.DY));
    }

    isAgainst (args, util) {
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return false;
        const side = keyOf('sides', args.SIDE);
        const mask = this._tagMask(ctx, args.TAG);
        if (!side || mask === 0) return false;
        // 问的时候现算：用运动积木、物理、「沿地图移动」哪种办法走过来的都对
        if (!this.tilemaps.againstTag(util.target, ctx.target, side, mask)) return false;
        this._rememberHit(util, mask);
        return true;
    }

    isTouchingTile (args, util) {
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return false;
        const mask = this._tagMask(ctx, args.TAG);
        if (mask === 0 || !this.tilemaps.touchingTag(util.target, ctx.target, mask)) return false;
        this._rememberHit(util, mask);
        return true;
    }

    whenTouchTile (args, util) {
        const touching = this.isTouchingTile(args, util);
        if (keyOf('touchEvents', args.EVENT) !== 'leave') return touching;
        /*
         * 「离开」：现在没碰到、而且之前碰到过。边沿触发的帽子在值从假变真时起；「没碰到」从一开始就是
         * 真的，不记「之前碰到过」的话作品一开始就会平白触发一次。
         * 离开的那一刻「碰到的瓦片」是刚才碰着的那一格。
         */
        const seen = util.target.tilemapSeen || (util.target.tilemapSeen = {});
        const key = `tag:${Cast.toString(args.TAG)}`;
        if (touching) {
            const hit = this.tilemaps.lastHit;
            const last = seen[key] || (seen[key] = {c: 0, r: 0, mask: 0});
            last.c = hit.c;
            last.r = hit.r;
            last.mask = this._tagMask(this._context(util), args.TAG);
            return false;
        }
        const last = seen[key];
        if (!last) return false;
        this._setHit(util, last.c, last.r, last.mask);
        return true;
    }

    setHitTile (args, util) {
        const hit = this._hitOf(util);
        const ctx = this._context(util);
        if (!hit || !ctx) return;
        const layer = this._hitLayer(ctx, hit);
        if (!layer) return;
        const cell = this._cell(ctx, args.TILE);
        if (cell < 0) return;
        if (this.tilemaps.writable(layer).set(hit.c, hit.r, cell)) this.tilemaps.layerChanged(ctx.target.sprite, layer);
    }

    setTile (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return;
        const cell = this._cell(ctx, args.TILE);
        if (cell < 0) return;
        if (this.tilemaps.writable(layer).set(this._col(args.COL), this._col(args.ROW), cell)) {
            this.tilemaps.layerChanged(ctx.target.sprite, layer);
        }
    }

    tileAt (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return '';
        return this._tileName(ctx, layer.data().get(this._col(args.COL), this._col(args.ROW)));
    }

    isTile (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return false;
        const want = this._cell(ctx, args.TILE);
        if (want < 0) return false;
        // 只比是哪块瓦片：翻转、染色不同也算同一块
        const have = layer.data().get(this._col(args.COL), this._col(args.ROW));
        return (have & TILE_BITS) === (want & TILE_BITS);
    }

    cellUnder (args, util) {
        const ctx = this._context(util);
        if (!ctx) return 0;
        const at = this._whoPoint(util, args.WHO);
        if (!at) return 0;
        const p = this.tilemaps.cellAtStage(ctx.target, ctx.map, at[0], at[1], this._point);
        return keyOf('axes', args.AXIS) === 'row' ? p[1] : p[0];
    }

    // ------------------------------------------------------------------ 走和找路

    /**
     * 菜单里的方向（或者一个角度）→ 舞台上的方向向量。
     * @param {*} value 'up' / 'down' / 'left' / 'right'、菜单上的字，或者 Scratch 的方向（度）。
     * @returns {Array<number>} [x, y]，y 向上。
     */
    _direction (value) {
        const out = this._point;
        const key = keyOf('dirs', value);
        if (Cast.toString(value).trim() === '') {
            // 「去 x y 的下一步方向」到了、走不到时给的是空：哪儿也不去
            out[0] = 0;
            out[1] = 0;
        } else if (key === 'up') {
            out[0] = 0;
            out[1] = 1;
        } else if (key === 'down') {
            out[0] = 0;
            out[1] = -1;
        } else if (key === 'left') {
            out[0] = -1;
            out[1] = 0;
        } else if (key === 'right') {
            out[0] = 1;
            out[1] = 0;
        } else {
            const radians = Cast.toNumber(value) * Math.PI / 180;
            out[0] = Math.round(Math.sin(radians) * 1e6) / 1e6;
            out[1] = Math.round(Math.cos(radians) * 1e6) / 1e6;
        }
        return out;
    }

    stepCell (args, util) {
        const frame = util.stackFrame;
        if (frame.timer) {
            const elapsed = frame.timer.timeElapsed();
            if (elapsed < frame.duration * 1000) {
                const k = elapsed / (frame.duration * 1000);
                util.target.setXY(frame.startX + ((frame.endX - frame.startX) * k), frame.startY + ((frame.endY - frame.startY) * k));
                util.yield();
            } else {
                util.target.setXY(frame.endX, frame.endY);
            }
            return;
        }
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return;
        const tm = this.tilemaps;
        const direction = this._direction(args.DIR);
        const dirX = direction[0];
        const dirY = direction[1];
        const target = util.target;
        const flat = tm.constructor.grid.flat(ctx.map);
        const here = tm.toMap(ctx.target, ctx.map, target.x, target.y, this._point);
        const mx = here[0];
        const my = here[1];
        const cell = tm.constructor.grid.cellAt(ctx.map, mx, my, this._gridCell);
        const c0 = cell[0];
        const r0 = cell[1];
        // 只按格走：往这个方向最近的那一格（方格、等距上斜着的方向是斜对角那一格）
        const next = tm.cellToward(ctx.target, ctx.map, c0, r0, dirX, dirY, this._gridCell);
        if (!next) return;
        const c = next[0];
        const r = next[1];
        if ((tm.tagsAtCell(ctx.target, c, r) & 1) !== 0) return;
        if (flat && c !== c0 && r !== r0) {
            // 斜着走：地图得说了「能斜着走」，而且不许擦着墙角过（旁边两格有一格是实心就不走）
            if (!ctx.map.diagonal) return;
            if (((tm.tagsAtCell(ctx.target, c, r0) | tm.tagsAtCell(ctx.target, c0, r)) & 1) !== 0) return;
        }
        // 方格、等距：保持在格子里原来的位置平移过去；别的摆法：走到那一格的中心
        const end = flat ?
            tm.toStage(ctx.target, ctx.map,
                mx + ((c - c0) * ctx.map.tileWidth), my + ((r - r0) * ctx.map.tileHeight), this._point) :
            tm.cellToStage(ctx.target, ctx.map, c, r, this._point);
        const endX = end[0];
        const endY = end[1];
        // 重做前这个参数叫 SECS：旧作品里的这块照样认，不然读不到秒数、走一格瞬间完成
        const duration = Cast.toNumber(args.SECONDS === undefined ? args.SECS : args.SECONDS);
        if (!(duration > 0)) {
            target.setXY(endX, endY);
            return;
        }
        // 这条脚本所在场景的钟：作品暂停、场景暂停的那段时间不算，恢复后接着走完剩下的
        frame.timer = util.nowObj ? new Timer(util.nowObj) : new Timer();
        frame.timer.start();
        frame.duration = duration;
        frame.startX = target.x;
        frame.startY = target.y;
        frame.endX = endX;
        frame.endY = endY;
        util.yield();
    }

    goToCell (args, util) {
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return;
        const p = this.tilemaps.cellToStage(ctx.target, ctx.map, this._col(args.COL), this._col(args.ROW), this._point);
        util.target.setXY(p[0], p[1]);
    }

    snapToCell (args, util) {
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return;
        const tm = this.tilemaps;
        const target = util.target;
        const p = tm.cellAtStage(ctx.target, ctx.map, target.x, target.y, this._point);
        const bottom = keyOf('aligns', args.WHERE) === 'bottom';
        const end = tm.cellToStage(ctx.target, ctx.map, p[0], p[1], this._point, 0.5, bottom ? 1 : 0.5);
        target.setXY(end[0], end[1]);
    }

    walkTo (args, util) {
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return;
        const at = this._whoPoint(util, args.TARGET);
        if (!at) return;
        this.tilemaps.walkToward(util.target, ctx.target, at[0], at[1], Cast.toNumber(args.STEPS));
    }

    walkToXY (args, util) {
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return;
        this.tilemaps.walkToward(util.target, ctx.target, Cast.toNumber(args.X), Cast.toNumber(args.Y),
            Cast.toNumber(args.STEPS));
    }

    nextDir (args, util) {
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return '';
        const direction = this.tilemaps.nextStep(util.target, ctx.target, Cast.toNumber(args.X), Cast.toNumber(args.Y));
        return direction === null ? '' : direction;
    }

    canReach (args, util) {
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return false;
        const tm = this.tilemaps;
        const x = Cast.toNumber(args.X);
        const y = Cast.toNumber(args.Y);
        const here = tm.cellAtStage(ctx.target, ctx.map, util.target.x, util.target.y, this._point);
        const c = here[0];
        const r = here[1];
        const goal = tm.cellAtStage(ctx.target, ctx.map, x, y, this._point);
        // 已经站在那一格上
        if (goal[0] === c && goal[1] === r) return true;
        return tm.nextStep(util.target, ctx.target, x, y) !== null;
    }

    pathToList (args, util) {
        const ctx = this._context(util);
        const list = this._list(util, args.LIST);
        if (!ctx || !list) return;
        const values = [];
        if (ctx.target !== util.target) {
            for (const point of this.tilemaps.pathTo(util.target, ctx.target, Cast.toNumber(args.X), Cast.toNumber(args.Y))) {
                values.push(Math.round(point[0] * 100) / 100, Math.round(point[1] * 100) / 100);
            }
        }
        list.value = values;
        list._monitorUpToDate = false;
    }

    sideMoveDir (args, util) {
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return '';
        const step = this.tilemaps.sideStep(util.target, ctx.target, Cast.toNumber(args.X), Cast.toNumber(args.Y));
        return step ? step.dir : '';
    }

    sideShouldJump (args, util) {
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return false;
        const step = this.tilemaps.sideStep(util.target, ctx.target, Cast.toNumber(args.X), Cast.toNumber(args.Y));
        return Boolean(step && step.jump);
    }

    setSideReach (args, util) {
        util.target.tilemapJump = {
            up: Math.max(0, Math.min(16, Math.floor(Cast.toNumber(args.UP)))),
            across: Math.max(0, Math.min(24, Math.floor(Cast.toNumber(args.ACROSS))))
        };
    }

    // ------------------------------------------------------------------ 改格子

    setTerrain (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return;
        const tm = this.tilemaps;
        // 重做前列、行叫 C、R：旧作品里的这块照样认，不然恒改列 0 行 0
        const c = this._col(args.COL === undefined ? args.C : args.COL);
        const r = this._col(args.ROW === undefined ? args.R : args.ROW);
        const name = Cast.toString(args.TERRAIN).trim();
        let found;
        let on = true;
        if (name === '' || keyOf('tiles', name) === '_empty_') {
            // 设成空：擦掉这一格现在的那种地形
            found = tm.terrainOfCell(ctx.store, ctx.map, layer.data().get(c, r));
            on = false;
        } else {
            found = tm.findTerrain(ctx.store, ctx.map, name);
        }
        if (!found) return;
        const edits = tm.terrainEdits(ctx.target, ctx.map, layer, found.tileset, found.terrain, [[c, r]], on);
        if (edits.length === 0) return;
        const data = tm.writable(layer);
        for (let i = 0; i < edits.length; i++) data.set(edits[i][0], edits[i][1], edits[i][2]);
        tm.layerChanged(ctx.target.sprite, layer);
    }

    fillTiles (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return;
        const cell = this._cell(ctx, args.TILE);
        if (cell < 0) return;
        const c0 = this._col(args.COL);
        const r0 = this._col(args.ROW);
        const c1 = this._col(args.COL2);
        const r1 = this._col(args.ROW2);
        // 一次别填出天文数字来：手滑填了 1e9 会把页面卡死
        if (!((Math.abs(c1 - c0) + 1) * (Math.abs(r1 - r0) + 1) <= 4000000)) return;
        if (this.tilemaps.writable(layer).fill(c0, r0, c1, r1, cell)) {
            this.tilemaps.layerChanged(ctx.target.sprite, layer);
        }
    }

    replaceTiles (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return;
        const from = this._cell(ctx, args.FROM);
        const to = this._cell(ctx, args.TO);
        if (from <= 0 || to < 0) return;
        if (this.tilemaps.writable(layer).replace(from, to)) this.tilemaps.layerChanged(ctx.target.sprite, layer);
    }

    clearLayer (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return;
        this.tilemaps.writable(layer).clear();
        this.tilemaps.layerChanged(ctx.target.sprite, layer);
    }

    turnTile (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return;
        const c = this._col(args.COL);
        const r = this._col(args.ROW);
        const cell = layer.data().get(c, r);
        if (cell === 0) return;
        const how = keyOf('turns', args.TURN);
        let next;
        if (how === 'flipH') {
            next = cell ^ FLIP_H;
        } else if (how === 'flipV') {
            next = cell ^ FLIP_V;
        } else if (how === 'rotate') {
            // 顺时针转 90°：转置和两个翻转的四种组合轮着来（和地图编辑器里按 Z 一样）
            const order = [0, 5, 3, 6];
            const flip = (cell >>> 22) & 7;
            const at = order.indexOf(flip);
            next = ((cell & ~(7 << 22)) | (order[(at < 0 ? 0 : at + 1) % 4] << 22));
        } else {
            return;
        }
        if (this.tilemaps.writable(layer).set(c, r, next >>> 0)) this.tilemaps.layerChanged(ctx.target.sprite, layer);
    }

    tintTile (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return;
        const c = this._col(args.COL);
        const r = this._col(args.ROW);
        const cell = layer.data().get(c, r);
        if (cell === 0) return;
        const rgb = Cast.toRgbColorObject(args.COLOR);
        const index = this.tilemaps.tintIndex(ctx.target, [rgb.r / 255, rgb.g / 255, rgb.b / 255, 1], true);
        const next = ((cell & ((2 ** TAG_SHIFT) - 1)) | (index << TAG_SHIFT)) >>> 0;
        if (this.tilemaps.writable(layer).set(c, r, next)) this.tilemaps.layerChanged(ctx.target.sprite, layer);
    }

    tileCount (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return 0;
        const cell = this._cell(ctx, args.TILE);
        return cell > 0 ? layer.data().countOf(cell) : 0;
    }

    // ------------------------------------------------------------------ 侦测

    isTagAt (args, util) {
        const ctx = this._context(util);
        if (!ctx) return false;
        const mask = this._tagMask(ctx, args.TAG);
        if (mask === 0) return false;
        return (this.tilemaps.tagsAt(ctx.target, Cast.toNumber(args.X), Cast.toNumber(args.Y)) & mask) !== 0;
    }

    tileValueAt (args, util) {
        const ctx = this._context(util);
        if (!ctx) return '';
        const tm = this.tilemaps;
        const p = tm.cellAtStage(ctx.target, ctx.map, Cast.toNumber(args.X), Cast.toNumber(args.Y), this._point);
        const c = p[0];
        const r = p[1];
        const info = Cast.toString(args.PROP);
        const key = keyOf('tileProps', info);
        // 从上往下找第一块有东西的
        for (let i = ctx.map.layers.length - 1; i >= 0; i--) {
            const layer = ctx.map.layers[i];
            if (!layer.collide) continue;
            const tile = ctx.store.tileOf(ctx.map, layer.data().get(c, r));
            if (!tile) continue;
            const data = tile.tileset.tiles[tile.index];
            // 作者自己加的属性和内置的三项重名时，听作者的
            if (data && data.props && Object.prototype.hasOwnProperty.call(data.props, info)) return data.props[info];
            if (key === 'name') return tile.tileset.nameOf(tile.index);
            if (key === 'index') return tile.index;
            if (key === 'cost') return tile.tileset.costOf(tile.index);
            return '';
        }
        return '';
    }

    rayDistance (args, util) {
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return RAY_LIMIT;
        // 重做前这个参数叫 FLAG：旧作品里的这块照样认，不然恒返回上限
        const mask = this._tagMask(ctx, args.TAG === undefined ? args.FLAG : args.TAG);
        if (mask === 0) return RAY_LIMIT;
        const direction = this._direction(args.DIR);
        const distance = this.tilemaps.rayDistance(util.target, ctx.target, direction[0], direction[1], mask, RAY_LIMIT);
        if (distance === Infinity) return RAY_LIMIT;
        this._rememberHit(util, mask);
        return distance;
    }

    isLineClear (args, util) {
        const ctx = this._context(util);
        if (!ctx) return true;
        const mask = this._tagMask(ctx, args.TAG);
        if (mask === 0) return true;
        return this.tilemaps.lineClear(ctx.target, util.target.x, util.target.y,
            Cast.toNumber(args.X), Cast.toNumber(args.Y), mask);
    }

    hitTileValue (args, util) {
        const hit = this._hitOf(util);
        const ctx = this._context(util);
        if (!hit || !ctx) return '';
        const info = keyOf('hitProps', args.PROP);
        if (info === 'col') return hit.c;
        if (info === 'row') return hit.r;
        if (info === 'x' || info === 'y') {
            const p = this.tilemaps.cellToStage(ctx.target, ctx.map, hit.c, hit.r, this._point);
            return Math.round((info === 'x' ? p[0] : p[1]) * 1000) / 1000;
        }
        if (info !== 'name') return '';
        const layer = this._hitLayer(ctx, hit);
        return layer ? this._tileName(ctx, layer.data().get(hit.c, hit.r)) : '';
    }

    cellAt (args, util) {
        const ctx = this._context(util);
        if (!ctx) return 0;
        const p = this.tilemaps.cellAtStage(ctx.target, ctx.map, Cast.toNumber(args.X), Cast.toNumber(args.Y), this._point);
        return keyOf('axes', args.AXIS) === 'row' ? p[1] : p[0];
    }

    cellPoint (args, util) {
        const ctx = this._context(util);
        if (!ctx) return 0;
        const p = this.tilemaps.cellToStage(ctx.target, ctx.map, this._col(args.COL), this._col(args.ROW), this._point);
        return Math.round((keyOf('xys', args.XY) === 'y' ? p[1] : p[0]) * 1000) / 1000;
    }

    // ------------------------------------------------------------------ 标记

    _markersOf (ctx, type) {
        const name = Cast.toString(type);
        return ctx.map.markers.filter(marker => marker.type === name);
    }

    /**
     * 标记的一项。x、y 是舞台坐标；宽高按地图角色的大小折算。
     * @param {object} ctx {target, map}。
     * @param {object} marker 标记。
     * @param {*} prop 下拉的值：内置的六项，或者标记上自己加的属性名。
     * @returns {*} 值；没有是空。
     */
    _markerProp (ctx, marker, prop) {
        const text = Cast.toString(prop);
        // 作者自己加的属性和内置的重名时，听作者的
        if (Object.prototype.hasOwnProperty.call(marker.props, text)) return marker.props[text];
        const key = keyOf('markerProps', text);
        if (key === 'x' || key === 'y') {
            const p = this.tilemaps.markerOnStage(ctx.target, ctx.map, marker, this._point);
            return Math.round((key === 'x' ? p[0] : p[1]) * 1000) / 1000;
        }
        if (key === 'name') return marker.name;
        if (key === 'type') return marker.type;
        if (key === 'width') return marker.w * Math.abs(ctx.target.size) / 100;
        if (key === 'height') return marker.h * Math.abs(ctx.target.size) / 100;
        return '';
    }

    goToMarker (args, util) {
        const ctx = this._context(util);
        if (!ctx || ctx.target === util.target) return;
        const marker = this._markersOf(ctx, args.TYPE)[Math.floor(Cast.toNumber(args.INDEX)) - 1];
        if (!marker) return;
        const p = this.tilemaps.markerOnStage(ctx.target, ctx.map, marker, this._point);
        util.target.setXY(p[0], p[1]);
    }

    cloneAtMarkers (args, util) {
        const ctx = this._context(util);
        if (!ctx) return;
        const source = this._sprite(util, args.SPRITE);
        if (!source) return;
        for (const marker of this._markersOf(ctx, args.TYPE)) {
            // 克隆体满了：后面的都不会成功
            if (!this.tilemaps.cloneAtMarker(source, ctx.target, ctx.map, marker)) break;
        }
    }

    myMarkerValue (args, util) {
        const marker = util.target.tilemapMarker;
        const mapTarget = util.target.tilemapMarkerMap;
        if (!marker || !mapTarget) return '';
        const map = this.tilemaps.mapOf(mapTarget);
        return map ? this._markerProp({target: mapTarget, map}, marker, args.PROP) : '';
    }

    markerCount (args, util) {
        const ctx = this._context(util);
        return ctx ? this._markersOf(ctx, args.TYPE).length : 0;
    }

    markerValue (args, util) {
        const ctx = this._context(util);
        if (!ctx) return '';
        const marker = this._markersOf(ctx, args.TYPE)[Math.floor(Cast.toNumber(args.INDEX)) - 1];
        return marker ? this._markerProp(ctx, marker, args.PROP) : '';
    }

    isInRegion (args, util) {
        const ctx = this._context(util);
        if (!ctx) return false;
        return this.tilemaps.regionAt(ctx.target, Cast.toString(args.TYPE), util.target.x, util.target.y) !== null;
    }

    whenRegion (args, util) {
        const inside = this.isInRegion(args, util);
        if (keyOf('regionEvents', args.EVENT) !== 'leave') return inside;
        // 「离开」：现在不在、而且之前在过（道理同「当我离开 [ ] 的瓦片」）
        const seen = util.target.tilemapSeen || (util.target.tilemapSeen = {});
        const key = `region:${Cast.toString(args.TYPE)}`;
        if (inside) {
            seen[key] = true;
            return false;
        }
        return seen[key] === true;
    }

    // ------------------------------------------------------------------ 地图与图层

    switchMap (args, util) {
        const tm = this.tilemaps;
        const mapTarget = tm.targetFor(util.target);
        if (!mapTarget) return;
        tm.switchMap(mapTarget, keyOf('maps', args.MAP) || Cast.toString(args.MAP), true);
    }

    whenMapSwitched (args, util) {
        // 由 manager 在积木真的把地图换了之后发；换成了哪一张带在线程上
        const event = util.thread && util.thread.hatParam && util.thread.hatParam.tilemap;
        if (!event) return false;
        const want = Cast.toString(args.MAP);
        return keyOf('mapsAny', want) === '_any_' || want === event.map || want === event.id;
    }

    mapValue (args, util) {
        const ctx = this._context(util);
        if (!ctx) return '';
        const info = keyOf('mapProps', args.PROP);
        switch (info) {
        case 'name': return ctx.map.name;
        case 'index': return ctx.store.maps.indexOf(ctx.map) + 1;
        case 'cols': return ctx.map.cols;
        case 'rows': return ctx.map.rows;
        case 'tileWidth': return ctx.map.tileWidth;
        case 'tileHeight': return ctx.map.tileHeight;
        case 'scaleX': return ctx.target.stretch[0];
        case 'scaleY': return ctx.target.stretch[1];
        case 'left':
        case 'right':
        case 'top':
        case 'bottom': {
            const edges = this.tilemaps.mapEdges(ctx.target, this._edges);
            if (!edges) return '';
            const value = info === 'left' ? edges[0] : (info === 'right' ? edges[1] : (info === 'top' ? edges[2] : edges[3]));
            return Math.round(value * 1000) / 1000;
        }
        default: return '';
        }
    }

    /**
     * 缩放就是地图角色的拉伸：渲染、坐标换算（toMap / toStage）、碰撞、物理、光照本来就认它，
     * 这里只是在地图分类里给一个入口。和拉伸一样不在停止时还原。
     * @param {object} args 积木参数。
     * @param {object} util 积木的执行上下文。
     */
    setMapScale (args, util) {
        const ctx = this._context(util);
        if (ctx) ctx.target.setStretch(Cast.toNumber(args.X), Cast.toNumber(args.Y));
    }

    resetMap (args, util) {
        const ctx = this._context(util);
        if (ctx) this.tilemaps.resetMapOf(ctx.target);
    }

    useMap (args, util) {
        const other = this.runtime.getSpriteTargetByName(Cast.toString(args.SPRITE));
        util.target.tilemapUse = other && this.tilemaps.mapOf(other) ? other : null;
    }

    snapshot (args, util) {
        const ctx = this._context(util);
        return ctx ? this.tilemaps.snapshot(ctx.target) : '';
    }

    restore (args, util) {
        const ctx = this._context(util);
        if (ctx) this.tilemaps.restore(ctx.target, Cast.toString(args.DATA));
    }

    _live (layer) {
        if (!layer.live) layer.live = {};
        return layer.live;
    }

    setLayerVisible (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return;
        const show = keyOf('shows', args.VISIBLE);
        if (!show) return;
        this._live(layer).visible = show === 'show';
        this.tilemaps.layerChanged(ctx.target.sprite, layer);
        this.runtime.requestRedraw();
    }

    /**
     * 图层的一项现在是多少（积木改过的听积木的，没改过的是编辑器里设的）。
     * @param {TileLayer} layer 层。
     * @param {string} prop 'opacity' / 'parallax'。
     * @returns {number} 百分比：不透明度 100 完全看得见；视差 100 跟着地图走、50 走一半、0 钉在画面上。
     */
    _layerGet (layer, prop) {
        const live = layer.live;
        if (prop === 'opacity') {
            return (live && typeof live.opacity === 'number' ? live.opacity : layer.opacity) * 100;
        }
        const parallax = (live && live.parallax) || layer.parallax;
        return (parallax ? parallax[0] : 1) * 100;
    }

    /**
     * 把图层的一项画成某个数（只改这一次运行的，停止后恢复）。
     * @param {Sprite} sprite 地图的角色。
     * @param {TileLayer} layer 层。
     * @param {string} prop 'opacity' / 'parallax'。
     * @param {number} value 百分比。
     */
    _layerApply (sprite, layer, prop, value) {
        const live = this._live(layer);
        if (prop === 'opacity') {
            live.opacity = Math.max(0, Math.min(100, value)) / 100;
        } else {
            const factor = Math.max(-1000, Math.min(1000, value)) / 100;
            live.parallax = [factor, factor];
        }
        this.tilemaps.layerChanged(sprite, layer);
        this.runtime.requestRedraw();
    }

    /**
     * 直接设值：正在渐变这一项的那段脚本被顶掉，立刻往下走。
     * @param {object} ctx _context 的结果。
     * @param {TileLayer} layer 层。
     * @param {string} prop 'opacity' / 'parallax'。
     * @param {number} value 百分比。
     */
    _layerSet (ctx, layer, prop, value) {
        const live = this._live(layer);
        if (live.fades) live.fades[prop] = null;
        this._layerApply(ctx.target.sprite, layer, prop, value);
    }

    setLayer (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        const prop = keyOf('layerProps', args.PROP);
        if (!layer || !prop) return;
        this._layerSet(ctx, layer, prop, Cast.toNumber(args.VALUE));
    }

    changeLayer (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        const prop = keyOf('layerProps', args.PROP);
        if (!layer || !prop) return;
        this._layerSet(ctx, layer, prop, this._layerGet(layer, prop) + Cast.toNumber(args.VALUE));
    }

    layerValue (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        const prop = keyOf('layerProps', args.PROP);
        if (!layer || !prop) return 0;
        return Math.round(this._layerGet(layer, prop) * 1000) / 1000;
    }

    /**
     * 在几秒内把图层的一项变过去，变完才接着往下（和「在 1 秒内滑行到」一个规矩）。
     * 同一层同一项又被设了值、起了新的渐变，或者地图被恢复原样：这一次立刻放行，不再往下变。
     * 计时用这条脚本所在场景的钟：作品暂停、场景暂停时不走。
     * @param {object} args 积木的参数。
     * @param {object} util 积木的执行上下文。
     */
    fadeLayer (args, util) {
        const frame = util.stackFrame;
        const running = frame.tilemapFade;
        if (running) {
            const live = running.layer.live;
            if (!live || !live.fades || live.fades[running.prop] !== running) {
                frame.tilemapFade = null;
                return;
            }
            const k = running.timer.timeElapsed() / running.ms;
            if (k < 1) {
                this._layerApply(running.sprite, running.layer, running.prop, running.from + ((running.to - running.from) * k));
                util.yield();
                return;
            }
            live.fades[running.prop] = null;
            frame.tilemapFade = null;
            this._layerApply(running.sprite, running.layer, running.prop, running.to);
            return;
        }
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        const prop = keyOf('layerProps', args.PROP);
        if (!layer || !prop) return;
        const to = Cast.toNumber(args.VALUE);
        const seconds = Cast.toNumber(args.SECONDS);
        if (!(seconds > 0)) {
            this._layerSet(ctx, layer, prop, to);
            return;
        }
        const fade = {
            layer, prop, sprite: ctx.target.sprite, from: this._layerGet(layer, prop), to, ms: seconds * 1000,
            timer: util.nowObj ? new Timer(util.nowObj) : new Timer()
        };
        fade.timer.start();
        const live = this._live(layer);
        if (!live.fades) live.fades = {};
        // 顶掉这一层这一项上正在变的那一次
        live.fades[prop] = fade;
        frame.tilemapFade = fade;
        util.yield();
    }

    tintLayer (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return;
        const rgb = Cast.toRgbColorObject(args.COLOR);
        // 白色也要写成 [1, 1, 1]：null 是「积木没碰过」，会退回编辑器里设的染色
        this._live(layer).tint = [rgb.r / 255, rgb.g / 255, rgb.b / 255];
        this.tilemaps.layerChanged(ctx.target.sprite, layer);
        this.runtime.requestRedraw();
    }

    moveLayer (args, util) {
        const ctx = this._context(util);
        const layer = this._layer(ctx, args.LAYER);
        if (!layer) return;
        // 积木在克隆体里跑、说的又是自己这个角色时，指的是这只克隆体
        const other = this._sprite(util, args.SPRITE);
        if (!other) return;
        const where = keyOf('frontBehind', args.WHERE);
        if (!where) return;
        this.tilemaps.moveLayer(ctx.target, layer, where === 'behind' ? 'below' : 'above', other, true);
    }

    // ------------------------------------------------------------------ 迷雾

    setFog (args, util) {
        const ctx = this._context(util);
        if (!ctx) return;
        const what = keyOf('fogs', args.FOG);
        if (what === 'on') this.tilemaps.fogCover(ctx.target);
        else if (what === 'off') this.tilemaps.fogClear(ctx.target);
    }

    revealFog (args, util) {
        const ctx = this._context(util);
        if (!ctx) return;
        this.tilemaps.fogReveal(ctx.target, util.target.x, util.target.y, Cast.toNumber(args.RADIUS));
    }

    isSeen (args, util) {
        const ctx = this._context(util);
        if (!ctx) return true;
        const state = this.tilemaps.fogState(ctx.target, util.target.x, util.target.y);
        return keyOf('seens', args.SEEN) === 'explored' ? state >= 1 : state === 2;
    }
}

GandiTilemapBlocks.TILE_BITS = TILE_BITS;
GandiTilemapBlocks.makeCell = makeCell;
// 文案的原表（format-message 用过以后会把 MESSAGES 里的字换成编译过的对象，这一张不会被动）
GandiTilemapBlocks.STRINGS = STRINGS;
GandiTilemapBlocks.FIXED_MENUS = FIXED_MENUS;
GandiTilemapBlocks.OPEN_MENUS = OPEN_MENUS;
GandiTilemapBlocks.SPECIAL_ITEMS = SPECIAL_ITEMS;

module.exports = GandiTilemapBlocks;
