/*
 * 物理积木的英文。键是积木定义里的中文原文（blocks.js），和编辑器界面的 t() 同一种做法：
 * 少了哪一条就退回中文。参数占位符 [NAME] 这些必须原样留着，**先后也必须和中文原文一样**：代码模式是
 * 按积木文字里占位符出现的先后排参数的，英文挪了语序，同一行代码在两种界面语言里就成了两个意思
 * （先后不一样的译文 fx-core 的 createBlockText 会拦下来不用）。英文宁可生硬一点。
 *
 * 同一个中文词在两处要译成不同的英文时，键前面带上菜单名：`菜单名|中文`（见 blocks.js 的 items）。
 * 比如「角色」：分节标题是 Character，物理类型里是 character，「碰到的 [角色]」里是 sprite。
 */
export const EN = {
    '物理': 'Physics',
    '打开装配编辑器': 'Open the rig editor',

    /* 分节 */
    '身体': 'Body',
    '运动': 'Motion',
    '角色': 'Character',
    '查询': 'Queries',
    '关节': 'Joints',
    '液体': 'Liquids',
    '软体与绳': 'Soft bodies and ropes',
    '力场': 'Force fields',
    '世界': 'World',

    /* 最上面 */
    '把我的物理设为 [KIND]': 'set my physics to [KIND]',
    '把速度设为 x [X] y [Y]': 'set velocity to x [X] y [Y]',
    '把速度增加 x [X] y [Y]': 'change velocity by x [X] y [Y]',
    '推我一下 x [X] y [Y]': 'push me x [X] y [Y]',
    '站在地面上？': 'on the ground?',
    '碰到 [OTHER]？': 'touching [OTHER]?',
    '当我 [EVENT] [OTHER]': 'when I [EVENT] [OTHER]',
    '碰到的 [PROP]': 'hit [PROP]',

    /* 身体 */
    '把我的 [PROP] 设为 [VALUE]': 'set my [PROP] to [VALUE]',
    '把我的 [PROP] 增加 [VALUE]': 'change my [PROP] by [VALUE]',
    '把我的 [FLAG] 设为 [ONOFF]': 'set my [FLAG] to [ONOFF]',
    '我的 [PROP]': 'my [PROP]',
    '碰到的角色的 [PROP]': '[PROP] of the sprite I hit',
    '当我被撞的力度超过 [VALUE]': 'when I am hit harder than [VALUE]',

    /* 运动 */
    '把转速设为 [VALUE]': 'set spin to [VALUE]',
    '传送到 x [X] y [Y]': 'teleport to x [X] y [Y]',
    '移动 x [DX] y [DY]，碰到东西沿表面滑': 'move x [DX] y [DY] and slide along surfaces',
    '一直推我 [NAME] x [X] y [Y]': 'keep pushing me [NAME] x [X] y [Y]',
    '停止推我 [NAME]': 'stop pushing me [NAME]',

    /* 角色 */
    '按平台角色走：左右 [DIR] 跳 [JUMP]': 'walk as a platformer: left/right [DIR] jump [JUMP]',
    '按俯视角走 x [X] y [Y]': 'walk top-down x [X] y [Y]',
    '按爬梯走：上下 [Y]': 'climb up/down [Y]',
    '我往 x [DX] y [DY] 走会碰到的 [PROP]': 'what I would hit moving x [DX] y [DY]: [PROP]',
    '巡逻：速度 [SPEED]，到边缘 [LEDGE]': 'patrol at speed [SPEED], at ledges [LEDGE]',
    '让我 [FACE]': 'make me [FACE]',
    '角色的 [PROP]': 'character [PROP]',
    '把手感的 [PROP] 设为 [VALUE]': 'set feel [PROP] to [VALUE]',
    '和面前 [DISTANCE] 以内的东西交互': 'interact with what is within [DISTANCE] in front of me',
    '面前 [DISTANCE] 以内的物体': 'object within [DISTANCE] in front of me',

    /* 查询 */
    '从 x [X1] y [Y1] 到 x [X2] y [Y2] 的射线碰到的 [PROP]': 'ray from x [X1] y [Y1] to x [X2] y [Y2] hits [PROP]',
    '[TYPE] x [X] y [Y] 宽 [WIDTH] 高 [HEIGHT] 里的物体': 'objects in [TYPE] x [X] y [Y] width [WIDTH] height [HEIGHT]',
    '碰着我的物体': 'objects touching me',

    /* 关节 */
    '把我和 [OTHER] 用 [TYPE] 连起来 叫 [NAME]': 'join me to [OTHER] with a [TYPE] joint named [NAME]',
    '把关节 [NAME] 的 [PROP] 设为 [VALUE]': 'set joint [NAME] [PROP] to [VALUE]',
    '关节 [NAME] 的 [PROP]': 'joint [NAME] [PROP]',
    '断开关节 [NAME]': 'disconnect joint [NAME]',
    '当关节 [NAME] 断裂': 'when joint [NAME] breaks',
    '关节1': 'joint1',

    /* 液体 */
    '在 [TYPE] x [X] y [Y] 宽 [WIDTH] 高 [HEIGHT] 里灌满 [NAME]': 'fill [TYPE] x [X] y [Y] width [WIDTH] height [HEIGHT] with [NAME]',
    '往 [NAME] 注入 [COUNT] 滴，在 x [X] y [Y]，速度 x [VX] y [VY]':
        'into [NAME] add [COUNT] drops at x [X] y [Y] with velocity x [VX] y [VY]',
    // 液体和软体共用这两句（参数都叫 NAME）
    '把 [NAME] 的 [PROP] 设为 [VALUE]': 'set [NAME] [PROP] to [VALUE]',
    '[NAME] 的 [PROP]': '[NAME] [PROP]',
    '[ACTION] [NAME]': '[ACTION] [NAME]',
    'x [X] y [Y] 在 [NAME] 里？': 'x [X] y [Y] is in [NAME]?',
    '我泡在 [NAME] 里的比例': 'how much of me is in [NAME]',
    '当我 [EVENT] [NAME]': 'when I [EVENT] [NAME]',
    '水': 'water',

    /* 软体与绳 */
    '把我变成 [KIND]，网格间距 [SPACING]': 'turn me into [KIND] with mesh spacing [SPACING]',
    '拉一根绳 [NAME]，从 x [X1] y [Y1] 到 x [X2] y [Y2]，分 [SEGMENTS] 段':
        'stretch a rope [NAME] from x [X1] y [Y1] to x [X2] y [Y2] in [SEGMENTS] segments',
    '搭一座吊桥 [NAME]，从 x [X1] y [Y1] 到 x [X2] y [Y2]，下垂 [SAG]':
        'build a rope bridge [NAME] from x [X1] y [Y1] to x [X2] y [Y2] sagging [SAG]',
    '让 [NAME] [ACTION]': 'make [NAME] [ACTION]',
    '把 [NAME] 的颜色设为 [COLOR]': 'set [NAME] color to [COLOR]',
    '把 [NAME] 在 [TYPE] x [X] y [Y] 宽 [WIDTH] 高 [HEIGHT] 里的节点 [ACTION]':
        'for [NAME] nodes in [TYPE] x [X] y [Y] width [WIDTH] height [HEIGHT]: [ACTION]',
    '[NAME] 第 [NODE] 个节点的 [PROP]': '[NAME] node [NODE] [PROP]',
    '当 [NAME] 撕裂': 'when [NAME] tears',
    '绳1': 'rope1',
    '吊桥': 'bridge',

    /* 力场 */
    '在 x [X] y [Y] 半径 [RADIUS] 放一个 [KIND] 力场 叫 [NAME]': 'at x [X] y [Y] radius [RADIUS] place a [KIND] field named [NAME]',
    '把力场 [NAME] 的 [PROP] 设为 [VALUE]': 'set field [NAME] [PROP] to [VALUE]',
    '力场 [NAME] 里的物体': 'objects in field [NAME]',
    '删除力场 [NAME]': 'remove field [NAME]',

    /* 世界 */
    '[ACTION] 物理': '[ACTION] physics',
    '把世界的 [PROP] 设为 [VALUE]': 'set world [PROP] to [VALUE]',
    '世界的 [PROP]': 'world [PROP]',
    '先空跑 [SECONDS] 秒': 'run ahead for [SECONDS] secs',
    '世界存档': 'world snapshot',
    '读取世界存档 [DATA]': 'load world snapshot [DATA]',

    /* ---- 下拉 ---- */
    '任意物体': 'anything',
    '任意液体': 'any liquid',
    '我': 'me',
    'jointOthers|世界': 'the world',

    /* 物理类型 */
    '动态': 'dynamic',
    '静止': 'static',
    '随脚本': 'scripted',
    'kinds|角色': 'character',
    '关': 'off',
    '开': 'on',

    /* 当我 [ ] [ ] */
    '碰到': 'touch',
    '离开': 'leave',
    '踩到': 'stomp on',
    '被踩': 'get stomped by',
    '顶到': 'bump my head on',
    '被顶': 'get bumped from below by',
    '撞到': 'run into',
    '被撞': 'get run into by',
    '被交互': 'get interacted with by',

    /* 碰到的 [ ] */
    'hitValues|角色': 'sprite',
    '法线 x': 'normal x',
    '法线 y': 'normal y',
    '力度': 'impact',
    '我的碰撞体': 'my shape',
    '对方的碰撞体': 'other shape',

    /* 身体的属性和开关 */
    '摩擦': 'friction',
    '弹性': 'bounciness',
    '质量': 'mass',
    '阻尼': 'damping',
    '重力倍率': 'gravity scale',
    '碰撞层': 'collision layer',
    '脚底碰撞': 'footprint',
    '单向平台': 'one-way platform',
    '锁转': 'rotation lock',
    '只检测': 'sensor only',
    '高速': 'fast-moving',
    '前后遮挡': 'depth sorting',
    'x 速度': 'x velocity',
    'y 速度': 'y velocity',
    '速率': 'speed',
    '转速': 'spin',
    '物理类型': 'physics type',
    '方向': 'direction',
    '造型': 'costume',
    '名字': 'name',

    /* 角色 */
    '在地面上': 'on the ground',
    '碰到的墙': 'wall touched',
    '头碰到东西': 'head bumped',
    '在水里': 'in water',
    '朝向': 'facing',
    '四方向朝向': 'facing (4-way)',
    '朝向 x': 'facing x',
    '朝向 y': 'facing y',
    '在走': 'moving',
    '最高速度': 'top speed',
    '加速度': 'acceleration',
    '刹车': 'braking',
    '跳跃高度': 'jump height',
    '下落重力倍数': 'fall gravity scale',
    '最大下落速度': 'max fall speed',
    '台阶高度': 'step height',
    '擦角': 'corner correction',
    '落地弹起': 'landing bounce',
    '最大坡度': 'steepest slope',
    '推力': 'push power',
    '上坡速度': 'uphill speed',
    '下坡速度': 'downhill speed',
    '滑墙速度': 'wall slide speed',
    '蹬墙水平速度': 'wall jump x speed',
    '蹬墙竖直速度': 'wall jump y speed',
    '爬梯速度': 'climb speed',
    '脚下坡度': 'slope under me',
    '脚下法线 x': 'ground normal x',
    '脚下法线 y': 'ground normal y',
    '脚下的物体': 'object under me',
    '在爬梯': 'climbing',
    '在滑墙': 'wall sliding',
    '被压住': 'am crushed by',
    '把我变成水面 [NAME] 宽 [WIDTH] 高 [HEIGHT]': 'turn me into water surface [NAME] width [WIDTH] height [HEIGHT]',
    '在 [NAME] 的 x [X] 溅起水花，力度 [POWER]': 'splash [NAME] at x [X] with power [POWER]',
    '[NAME] 在 x [X] 的水面高度': 'surface height of [NAME] at x [X]',
    '湖': 'lake',
    '无': 'none',
    '把我变成流动的水 [NAME] 宽 [WIDTH] 高 [HEIGHT] 格子 [CELL]': 'turn me into flowing water [NAME] width [WIDTH] height [HEIGHT] cell [CELL]',
    '往 [NAME] 的 x [X] y [Y] 倒水 [AMOUNT] 半径 [RADIUS]': 'pour into [NAME] at x [X] y [Y] amount [AMOUNT] radius [RADIUS]',
    '把 [NAME] 的 [SLOT] 纹理设为造型 [COSTUME]': 'set [NAME] [SLOT] texture to costume [COSTUME]',
    '把 [NAME] 的着色器设为 [CODE]': 'set [NAME] shader to [CODE]',
    '把 [NAME] 的着色器参数 [INDEX] 设为 [VALUE]': 'set [NAME] shader param [INDEX] to [VALUE]',
    '把 [NAME] 的纹理设为造型 [COSTUME] [MODE]': 'set [NAME] texture to costume [COSTUME] [MODE]',
    '像素大小': 'pixel size',
    '颜色档数': 'color steps',
    '纹理大小': 'texture size',
    '纹理强度': 'texture strength',
    '纹理滚动 x': 'texture scroll x',
    '纹理滚动 y': 'texture scroll y',
    '水花': 'droplets',
    '着色器错误': 'shader error',
    '水面': 'surface',
    '平铺': 'repeat',
    '拉伸': 'stretch',
    '深水颜色': 'deep color',
    '清澈度': 'clarity',
    '波浪高度': 'wave height',
    '波浪速度': 'wave speed',
    '折射': 'refraction',
    '焦散': 'caustics',
    '光柱': 'light shafts',
    '倒影': 'reflection',
    '传送带速度': 'conveyor speed',
    '直接走下去': 'walk off',
    '掉头': 'turn around',
    '朝左': 'face left',
    '朝右': 'face right',

    /* 查询 */
    '物体': 'object',
    '距离': 'distance',
    '矩形': 'rectangle',
    '圆形': 'circle',

    /* 关节 */
    '弹簧': 'spring',
    '绳': 'rope',
    '铰链': 'hinge',
    '滑轨': 'slider',
    '焊接': 'weld',
    '轮子': 'wheel',
    '马达': 'motor',
    '拖拽': 'drag',
    '长度': 'length',
    '刚度': 'stiffness',
    '马达速度': 'motor speed',
    '马达力矩': 'motor torque',
    '下限': 'lower limit',
    '上限': 'upper limit',
    '断裂力': 'breaking force',

    /* 液体 */
    '粘度': 'viscosity',
    '密度': 'density',
    '表面张力': 'surface tension',
    '点间距': 'drop spacing',
    '颜色': 'color',
    '不透明度': 'opacity',
    '数量': 'count',
    '进入': 'enter',
    '清空': 'empty',
    '删除': 'delete',

    /* 软体与绳 */
    '弹性软体': 'a soft body',
    '布料': 'cloth',
    '恢复形状': 'restore its shape',
    '变回普通角色': 'become a normal sprite again',
    '形状保持': 'shape keeping',
    '拉伸柔度': 'stretchiness',
    '弯曲柔度': 'bendiness',
    '节点质量': 'node mass',
    '撕裂阈值': 'tear threshold',
    '宽度': 'width',
    '节点数': 'node count',
    '钉在原地': 'pin in place',
    '钉在我身上': 'pin to me',
    '松开': 'unpin',
    '半径': 'radius',
    '钉住了': 'pinned',

    /* 力场 */
    '风': 'wind',
    '吸引': 'attract',
    '排斥': 'repel',
    '旋涡': 'vortex',
    '强度': 'strength',
    '衰减': 'falloff',

    /* 世界 */
    '暂停': 'pause',
    '继续': 'resume',
    '单步': 'step',
    '重置': 'reset',
    '记住现在的样子': 'remember the current state of',
    '重力 y': 'gravity y',
    '重力 x': 'gravity x',
    '时间倍率': 'time scale',
    '地面摩擦': 'ground friction',
    '物体数量': 'body count',
    '关节数量': 'joint count',
    '时间': 'time',
    '暂停了': 'paused'
};
