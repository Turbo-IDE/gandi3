import {hasEditor, redrawAfterCommands} from '@gandi-engine/fx-core/src/host.js';
import {createBlockText} from '@gandi-engine/fx-core/src/l10n.js';
import {parseColor} from '@gandi-engine/fx-core/src/color.js';
import {ID, UNIT_SCALE, pathPatch, getPath, number} from './config.js';
import {validateProperty} from './schema.js';
import {PHYSICS_NS, FEEL_KEYS} from './rig.js';
import {PLATFORMER_LIMITS} from './platformer.js';
import {EN} from './l10n-en.js';
import {shaderFileMenu, shaderSource} from '@gandi-engine/fx-core/src/shader-check.js';

/**
 * 物理的积木。
 *
 * 设置在装配里配（类型、材质、手感……一个物体怎么动是它的属性），积木只管运行起来以后
 * 的事：推一下、问碰到谁、连关节、灌液体。几条规矩（和光照、粒子同一套）：
 *
 * - **说的都是「我」**：执行积木的那个角色（克隆体就是它自己）。要动别的角色，发个广播
 *   让它自己来。
 * - **下拉里只放常用的**，值都是选出来的，不用记英文键、不用手打。少见的设置在装配里。
 *   特殊的那几项照 Scratch 自己的写法：`_any_`（任意）、`_myself_`（我）、`_world_`（世界）。
 * - **物体报名字**（角色名），不报内部 id。
 * - **关节、液体、绳、力场按名字找**。同名的一起响应，读数读第一个；关节先找我身上的，
 *   一个都没有才找全场的。**同名再建一次就是换掉原来那个**（关节是「我和谁」之间的，只换
 *   我自己连出去的那一个），放在循环里、重跑一遍初始化都不会越建越多。
 * - 最常用的八块直接铺在最上面；身体、运动、角色三节默认展开，其余六节默认折起。
 *
 * opcode、参数名、菜单键是存进作品的，上线后不能改。积木上的字可以再润色：这里的中文原文
 * 就是译文表的键（l10n-en.js）。
 */

/* ---- 下拉里的几个特殊值：照 Scratch 自己的写法（_myself_、_mouse_、_edge_ 那一族） ---- */
export const ANY = '_any_';
export const MYSELF = '_myself_';
export const WORLD = '_world_';

/* ---- 菜单：键 → 中文显示名。键是最终 API ---- */

const KINDS = [
    ['dynamic', '动态'],
    ['static', '静止'],
    ['kinematic', '随脚本'],
    ['character', '角色'],
    // 「开」= 装配里选的那种类型（关掉之后再开回来，不用在脚本里再写一遍是哪种）
    ['on', '开'],
    ['off', '关']
];
const ON_OFFS = [
    ['on', '开'],
    ['off', '关']
];
const HIT_EVENTS = [
    ['touch', '碰到'],
    ['leave', '离开'],
    ['stomp', '踩到'],
    ['stomped', '被踩'],
    ['head', '顶到'],
    ['headed', '被顶'],
    ['side', '撞到'],
    ['sided', '被撞'],
    ['interacted', '被交互'],
    ['crushed', '被压住']
];
const HIT_VALUES = [
    ['other', '角色'],
    ['x', 'x'],
    ['y', 'y'],
    ['nx', '法线 x'],
    ['ny', '法线 y'],
    ['impulse', '力度'],
    ['shape', '我的碰撞体'],
    ['otherShape', '对方的碰撞体']
];
/** 「把 [ ] 设为」那几项数值属性。 */
const PROPS = [
    ['friction', '摩擦'],
    ['restitution', '弹性'],
    ['mass', '质量'],
    ['linearDamping', '阻尼'],
    ['gravityScale', '重力倍率'],
    ['layer', '碰撞层'],
    ['footprint', '脚底碰撞'],
    ['surfaceSpeed', '传送带速度']
];
const FLAGS = [
    ['oneWay', '单向平台'],
    ['fixedRotation', '锁转'],
    ['sensor', '只检测'],
    ['bullet', '高速'],
    ['depthSort', '前后遮挡']
];
const MY_VALUES = [
    ['vx', 'x 速度'],
    ['vy', 'y 速度'],
    ['speed', '速率'],
    ['spin', '转速'],
    ['mass', '质量'],
    ['friction', '摩擦'],
    ['restitution', '弹性'],
    ['gravityScale', '重力倍率'],
    ['kind', '物理类型']
];
/** 碰到的那个角色的几样东西；下拉之外填别的字就是读它的变量。 */
const OTHER_PROPS = [
    ['x', 'x'],
    ['y', 'y'],
    ['direction', '方向'],
    ['costume', '造型'],
    ['name', '名字']
];
/** 只有「角色」才有的读数。在不在地面上问「站在地面上？」，速度问「我的 [x 速度]」，这里不重复。 */
const CHAR_VALUES = [
    ['wall', '碰到的墙'],
    ['ceiling', '头碰到东西'],
    ['inWater', '在水里'],
    ['facing', '朝向'],
    ['face4', '四方向朝向'],
    ['faceX', '朝向 x'],
    ['faceY', '朝向 y'],
    ['moving', '在走'],
    ['slopeAngle', '脚下坡度'],
    ['groundNormalX', '脚下法线 x'],
    ['groundNormalY', '脚下法线 y'],
    ['groundObject', '脚下的物体'],
    ['climbing', '在爬梯'],
    ['wallSliding', '在滑墙']
];
const FEELS = [
    ['maxSpeed', '最高速度'],
    ['acceleration', '加速度'],
    ['deceleration', '刹车'],
    ['jumpHeight', '跳跃高度'],
    ['fallGravity', '下落重力倍数'],
    ['maxFallSpeed', '最大下落速度'],
    ['stepHeight', '台阶高度'],
    ['cornerCorrection', '擦角'],
    ['bounce', '落地弹起'],
    ['maxSlope', '最大坡度'],
    ['pushPower', '推力'],
    ['uphillSpeed', '上坡速度'],
    ['downhillSpeed', '下坡速度'],
    ['wallSlide', '滑墙速度'],
    ['wallJumpX', '蹬墙水平速度'],
    ['wallJumpY', '蹬墙竖直速度'],
    ['climbSpeed', '爬梯速度']
];
const LEDGE_MODES = [
    ['fall', '直接走下去'],
    ['turn', '掉头']
];
const FACE_MODES = [
    ['turn', '掉头'],
    ['left', '朝左'],
    ['right', '朝右']
];
const RAY_VALUES = [
    ['object', '物体'],
    ['x', 'x'],
    ['y', 'y'],
    ['distance', '距离'],
    ['nx', '法线 x'],
    ['ny', '法线 y']
];
const REGION_TYPES = [
    ['rectangle', '矩形'],
    ['circle', '圆形']
];
const JOINT_TYPES = [
    ['distance', '距离'],
    ['spring', '弹簧'],
    ['rope', '绳'],
    ['revolute', '铰链'],
    ['prismatic', '滑轨'],
    ['weld', '焊接'],
    ['wheel', '轮子'],
    ['motor', '马达'],
    ['friction', '摩擦'],
    ['mouse', '拖拽']
];
const JOINT_PROPS = [
    ['length', '长度'],
    ['frequency', '刚度'],
    ['damping', '阻尼'],
    ['motorSpeed', '马达速度'],
    ['maxMotorForce', '马达力矩'],
    ['lower', '下限'],
    ['upper', '上限'],
    ['breakForce', '断裂力']
];
const LIQUID_PROPS = [
    ['viscosity', '粘度'],
    ['damping', '阻尼'],
    ['density', '密度'],
    ['surfaceTension', '表面张力'],
    ['spacing', '点间距'],
    ['gravityScale', '重力倍率'],
    ['color', '颜色'],
    ['opacity', '不透明度'],
    ['deepColor', '深水颜色'],
    ['clarity', '清澈度'],
    ['wave', '波浪高度'],
    ['waveSpeed', '波浪速度'],
    ['refraction', '折射'],
    ['caustics', '焦散'],
    ['rays', '光柱'],
    ['reflection', '倒影'],
    ['pixelSize', '像素大小'],
    ['colorSteps', '颜色档数'],
    ['textureScale', '纹理大小'],
    ['textureStrength', '纹理强度'],
    ['textureScrollX', '纹理滚动 x'],
    ['textureScrollY', '纹理滚动 y'],
    ['droplets', '水花']
];
/** 只有水面才有的几项：对液体（一滴一滴的那种）不起作用。 */
const WATER_ONLY = [
    'deepColor',
    'clarity',
    'wave',
    'waveSpeed',
    'refraction',
    'caustics',
    'rays',
    'reflection',
    'pixelSize',
    'colorSteps',
    'textureStrength',
    'textureScrollX',
    'textureScrollY',
    'droplets'
];
/** 颜色和不透明度在液体配置的 appearance 里（那里的不透明度是 0–1，积木上是 0–100）。 */
const LIQUID_PATHS = {color: 'appearance.color', opacity: 'appearance.alpha', textureScale: 'appearance.textureScale'};
const LIQUID_VALUES = [...LIQUID_PROPS, ['count', '数量'], ['shaderError', '着色器错误']];
const WATER_TEXTURES = [
    ['surface', '水面'],
    ['caustics', '焦散']
];
const ROPE_TEXTURE_MODES = [
    ['repeat', '平铺'],
    ['stretch', '拉伸']
];
const LIQUID_PHASES = [
    ['enter', '进入'],
    ['leave', '离开']
];
const LIQUID_ACTIONS = [
    ['clear', '清空'],
    ['delete', '删除']
];
const SOFT_KINDS = [
    ['soft', '弹性软体'],
    ['cloth', '布料']
];
const SOFT_ACTIONS = [
    ['reset', '恢复形状'],
    ['remove', '变回普通角色'],
    ['delete', '删除']
];
const SOFT_PROPS = [
    ['damping', '阻尼'],
    ['shapeStiffness', '形状保持'],
    ['stretchCompliance', '拉伸柔度'],
    ['bendCompliance', '弯曲柔度'],
    ['mass', '节点质量'],
    ['friction', '摩擦'],
    ['tearThreshold', '撕裂阈值'],
    // 绳、吊桥画出来的粗细。软体角色画的是造型，没有这一项
    ['width', '宽度'],
    ['textureScale', '纹理大小']
];
/** 积木上的键 → 配置里的路径（外观收在 appearance 下面）。 */
const SOFT_PATHS = {textureScale: 'appearance.textureScale', width: 'appearance.width', color: 'appearance.color'};
const SOFT_VALUES = [...SOFT_PROPS, ['nodes', '节点数']];
const PINS = [
    ['pinWorld', '钉在原地'],
    ['pinMe', '钉在我身上'],
    ['unpin', '松开']
];
const NODE_VALUES = [
    ['x', 'x'],
    ['y', 'y'],
    ['vx', 'x 速度'],
    ['vy', 'y 速度'],
    ['mass', '质量'],
    ['radius', '半径'],
    ['fixed', '钉住了']
];
const FIELD_KINDS = [
    ['force', '风'],
    ['attract', '吸引'],
    ['repel', '排斥'],
    ['vortex', '旋涡'],
    ['damping', '阻尼']
];
const FIELD_PROPS = [
    ['strength', '强度'],
    ['x', 'x'],
    ['y', 'y'],
    ['radius', '半径'],
    ['direction', '方向'],
    ['falloff', '衰减']
];
const WORLD_DOS = [
    ['pause', '暂停'],
    ['resume', '继续'],
    ['step', '单步'],
    ['reset', '重置'],
    ['record', '记住现在的样子']
];
const WORLD_PROPS = [
    ['gravityY', '重力 y'],
    ['gravityX', '重力 x'],
    ['timeScale', '时间倍率'],
    ['groundFriction', '地面摩擦']
];
const WORLD_VALUES = [
    ['bodies', '物体数量'],
    ['joints', '关节数量'],
    ['time', '时间'],
    ['paused', '暂停了'],
    ['gravityY', '重力 y'],
    ['gravityX', '重力 x'],
    ['timeScale', '时间倍率']
];
/** 角色事件里算「碰到」的那几种（交互不算）。 */
const TOUCH_KINDS = ['stomp', 'stomped', 'head', 'headed', 'side', 'sided'];

/**
 * 手打的、变量给的值也认：键本身、中文显示名、英文显示名都行；认不出回 null。
 * @param {Array<Array<string>>} list 菜单 [[键, 中文名], …]
 * @returns {(value: *) => ?string} 认键
 */
const keyFinder = (list, menuName = '') => {
    const map = new Map();
    for (const [key, label] of list) {
        map.set(key, key);
        map.set(key.toLowerCase(), key);
        map.set(label, key);
        const english = EN[`${menuName}|${label}`] ?? EN[label];
        if (typeof english === 'string') {
            map.set(english, key);
            map.set(english.toLowerCase(), key);
        }
    }
    return value => {
        const text = String(value ?? '').trim();
        return map.get(text) ?? map.get(text.toLowerCase()) ?? null;
    };
};
/**
 * 下拉里的一个词在当前语言里怎么说。同一个中文词在两张菜单里要译成不同的英文时，译文表里
 * 有一条带菜单名的（`菜单名|中文`），先认它。
 */
const menuText = (t, menuName, label) => {
    const scoped = `${menuName}|${label}`,
        said = t(scoped);
    return said === scoped ? t(label) : said;
};
const kindOf = keyFinder(KINDS, 'kinds');
const propOf = keyFinder(PROPS);
const flagOf = keyFinder(FLAGS);
const feelOf = keyFinder(FEELS);
const otherPropOf = keyFinder(OTHER_PROPS);
const worldPropOf = keyFinder(WORLD_PROPS);
const worldValueOf = keyFinder(WORLD_VALUES);
const isAny = keyFinder([
    [ANY, '任意物体'],
    [ANY, '任意液体']
]);
const isMyself = keyFinder([[MYSELF, '我']]);
const isWorld = keyFinder([[WORLD, '世界']], 'jointOthers');
/** 没填、填了「任意…」：都算任意。 */
const anyOf = v => v === undefined || v === null || v === '' || isAny(v) !== null;

const on = v => v === 'on' || v === true || v === 'true' || v === 1 || v === '开';
const truthy = v => v === true || v === 'true' || v === 1 || v === '1';
const finiteNumber = v => {
    const n = Number(v);
    if (v === '' || v === null || v === undefined || !Number.isFinite(n)) throw Error('这里需要一个数');
    return n;
};
const round3 = v => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v);
/** 读数：对象转成 JSON，没有就是空串。 */
const plain = v => (v && typeof v === 'object' ? JSON.stringify(v) : (v ?? ''));
const regionOf = (a, w, h) => ({
    type: a.TYPE,
    x: number(a.X, 0),
    y: number(a.Y, 0),
    width: number(a.WIDTH, w),
    height: number(a.HEIGHT, h),
    radius: number(a.WIDTH, w) / 2
});

const num = v => ({type: 'number', defaultValue: v});
const str = v => ({type: 'string', defaultValue: v});
/** 色块（和光照、粒子的颜色积木一个写法）。 */
const color = v => ({type: 'color', defaultValue: v});
const menu = (name, value) => ({type: 'string', menu: name, ...(value === undefined ? {} : {defaultValue: value})});

/**
 * 积木和菜单的定义。
 * @param {object} ext 扩展实例（要它的 runtime 取当前语言）。
 * @returns {{blocks: Array, menus: object}} getInfo 里的那两项。
 */
export function physicsBlocks(ext) {
    const t = createBlockText(ext.runtime, {en: EN});
    const cmd = (opcode, text, args = {}, extra = {}) => ({
        opcode,
        blockType: 'command',
        text: t(text),
        arguments: args,
        ...extra
    });
    const rep = (opcode, text, args = {}, extra = {}) => ({
        opcode,
        blockType: 'reporter',
        text: t(text),
        arguments: args,
        disableMonitor: true,
        ...extra
    });
    const boo = (opcode, text, args = {}, extra = {}) => ({
        opcode,
        blockType: 'Boolean',
        text: t(text),
        arguments: args,
        // 问的是「我」：舞台监视器上没有「我」，不给那个勾
        disableMonitor: true,
        ...extra
    });
    const hat = (opcode, text, args = {}, extra = {}) => ({
        opcode,
        blockType: 'hat',
        text: t(text),
        arguments: args,
        isEdgeActivated: false,
        shouldRestartExistingThreads: false,
        ...extra
    });
    const fold = (title, closed) => `---${t(title)}|${closed ? 'fold-closed' : 'fold'}`;
    const me = {filter: ['sprite']};
    /** 定死的菜单：`{菜单名: [[键, 中文名], …]}` → getInfo 要的形状。 */
    const fixed = lists =>
        Object.fromEntries(
            Object.entries(lists).map(([name, list]) => [
                name,
                {items: list.map(([value, label]) => ({value, text: menuText(t, name, label)}))}
            ])
        );

    const info = {
        blocks: [
            ...(hasEditor() ? [{blockType: 'button', text: t('打开装配编辑器'), func: 'openRig'}] : []),
            /*
             * 最常用的八块不进任何一节：一进分类先看到积木，不是一排标题。
             * 这些积木说的都是「我」—— 要动别的角色，发个广播让它自己来。
             */
            cmd('setKind', '把我的物理设为 [KIND]', {KIND: menu('kinds', 'dynamic')}, me),
            cmd('setVel', '把速度设为 x [X] y [Y]', {X: num(0), Y: num(100)}, me),
            cmd('changeVel', '把速度增加 x [X] y [Y]', {X: num(0), Y: num(100)}, me),
            cmd('push', '推我一下 x [X] y [Y]', {X: num(0), Y: num(200)}, me),
            boo('isOnGround', '站在地面上？', {}, me),
            boo('isTouching', '碰到 [OTHER]？', {OTHER: menu('who', ANY)}, me),
            hat('whenHit', '当我 [EVENT] [OTHER]', {EVENT: menu('hitEvents', 'touch'), OTHER: menu('who', ANY)}, me),
            rep('hitValue', '碰到的 [PROP]', {PROP: menu('hitValues', 'other')}),

            fold('身体', false),
            cmd('setMine', '把我的 [PROP] 设为 [VALUE]', {PROP: menu('props', 'friction'), VALUE: num(0.3)}, me),
            cmd('changeMine', '把我的 [PROP] 增加 [VALUE]', {PROP: menu('props', 'mass'), VALUE: num(1)}, me),
            cmd('setFlag', '把我的 [FLAG] 设为 [ONOFF]', {FLAG: menu('flags', 'oneWay'), ONOFF: menu('onOffs', 'on')}, me),
            rep('myValue', '我的 [PROP]', {PROP: menu('myValues', 'vx')}, me),
            rep('otherValue', '碰到的角色的 [PROP]', {PROP: menu('otherProps', 'x')}),
            hat('whenImpact', '当我被撞的力度超过 [VALUE]', {VALUE: num(10)}, me),

            fold('运动', false),
            cmd('setSpin', '把转速设为 [VALUE]', {VALUE: num(90)}, me),
            cmd('teleportTo', '传送到 x [X] y [Y]', {X: num(0), Y: num(0)}, me),
            cmd('slide', '移动 x [DX] y [DY]，碰到东西沿表面滑', {DX: num(10), DY: num(0)}, me),
            cmd('startForce', '一直推我 [NAME] x [X] y [Y]', {NAME: str(t('风')), X: num(0), Y: num(100)}, me),
            cmd('stopForce', '停止推我 [NAME]', {NAME: str(t('风'))}, me),

            fold('角色', false),
            cmd('platformer', '按平台角色走：左右 [DIR] 跳 [JUMP]', {DIR: num(0), JUMP: {type: 'Boolean'}}, me),
            cmd('topdown', '按俯视角走 x [X] y [Y]', {X: num(0), Y: num(0)}, me),
            cmd('climb', '按爬梯走：上下 [Y]', {Y: num(0)}, me),
            cmd('walkPatrol', '巡逻：速度 [SPEED]，到边缘 [LEDGE]', {SPEED: num(60), LEDGE: menu('ledgeModes', 'turn')}, me),
            cmd('setFacing', '让我 [FACE]', {FACE: menu('faceModes', 'turn')}, me),
            rep('charValue', '角色的 [PROP]', {PROP: menu('charValues', 'wall')}, me),
            cmd('setFeel', '把手感的 [PROP] 设为 [VALUE]', {PROP: menu('feels', 'maxSpeed'), VALUE: num(240)}, me),
            cmd('interactFront', '和面前 [DISTANCE] 以内的东西交互', {DISTANCE: num(16)}, me),
            rep('objectAhead', '面前 [DISTANCE] 以内的物体', {DISTANCE: num(16)}, me),

            fold('查询', true),
            rep('rayValue', '从 x [X1] y [Y1] 到 x [X2] y [Y2] 的射线碰到的 [PROP]', {
                X1: num(0),
                Y1: num(0),
                X2: num(100),
                Y2: num(0),
                PROP: menu('rayValues', 'object')
            }),
            rep('sweepValue', '我往 x [DX] y [DY] 走会碰到的 [PROP]', {
                DX: num(100),
                DY: num(0),
                PROP: menu('rayValues', 'object')
            }, me),
            rep('objectsIn', '[TYPE] x [X] y [Y] 宽 [WIDTH] 高 [HEIGHT] 里的物体', {
                TYPE: menu('regionTypes', 'rectangle'),
                X: num(0),
                Y: num(0),
                WIDTH: num(100),
                HEIGHT: num(100)
            }),
            rep('touchers', '碰着我的物体', {}, me),

            fold('关节', true),
            cmd(
                'connect',
                '把我和 [OTHER] 用 [TYPE] 连起来 叫 [NAME]',
                {OTHER: menu('jointOthers', WORLD), TYPE: menu('jointTypes', 'revolute'), NAME: str(t('关节1'))},
                me
            ),
            cmd('setJoint', '把关节 [NAME] 的 [PROP] 设为 [VALUE]', {
                NAME: menu('jointNames', t('关节1')),
                PROP: menu('jointProps', 'length'),
                VALUE: num(100)
            }),
            rep('jointValue', '关节 [NAME] 的 [PROP]', {
                NAME: menu('jointNames', t('关节1')),
                PROP: menu('jointProps', 'length')
            }),
            cmd('removeJoint', '断开关节 [NAME]', {NAME: menu('jointNames', t('关节1'))}),
            hat('whenJointBreak', '当关节 [NAME] 断裂', {NAME: menu('jointNames', t('关节1'))}),

            fold('液体', true),
            cmd('fillLiquid', '在 [TYPE] x [X] y [Y] 宽 [WIDTH] 高 [HEIGHT] 里灌满 [NAME]', {
                TYPE: menu('regionTypes', 'rectangle'),
                X: num(0),
                Y: num(0),
                WIDTH: num(200),
                HEIGHT: num(100),
                NAME: str(t('水'))
            }),
            cmd('injectLiquid', '往 [NAME] 注入 [COUNT] 滴，在 x [X] y [Y]，速度 x [VX] y [VY]', {
                NAME: str(t('水')),
                COUNT: num(10),
                X: num(0),
                Y: num(0),
                VX: num(0),
                VY: num(0)
            }),
            cmd('setLiquid', '把 [NAME] 的 [PROP] 设为 [VALUE]', {
                NAME: menu('liquidNames', t('水')),
                PROP: menu('liquidProps', 'viscosity'),
                VALUE: str('1')
            }),
            cmd('makeWater', '把我变成水面 [NAME] 宽 [WIDTH] 高 [HEIGHT]', {
                NAME: str(t('湖')),
                WIDTH: num(480),
                HEIGHT: num(120)
            }, me),
            cmd('splashWater', '在 [NAME] 的 x [X] 溅起水花，力度 [POWER]', {
                NAME: menu('liquidNames', t('湖')),
                X: num(0),
                POWER: num(100)
            }),
            rep('waterLevel', '[NAME] 在 x [X] 的水面高度', {NAME: menu('liquidNames', t('湖')), X: num(0)}),
            cmd('makeFlowWater', '把我变成流动的水 [NAME] 宽 [WIDTH] 高 [HEIGHT] 格子 [CELL]', {
                NAME: str(t('水')),
                WIDTH: num(480),
                HEIGHT: num(360),
                CELL: num(8)
            }, me),
            cmd('pourWater', '往 [NAME] 的 x [X] y [Y] 倒水 [AMOUNT] 半径 [RADIUS]', {
                NAME: menu('liquidNames', t('水')),
                X: num(0),
                Y: num(100),
                AMOUNT: num(1),
                RADIUS: num(16)
            }),
            cmd('setLiquidTexture', '把 [NAME] 的 [SLOT] 纹理设为造型 [COSTUME]', {
                NAME: menu('liquidNames', t('湖')),
                SLOT: menu('waterTextures', 'surface'),
                COSTUME: menu('myCostumes', '')
            }, me),
            cmd('setWaterShader', '把 [NAME] 的着色器设为 [CODE]', {
                NAME: menu('liquidNames', t('湖')),
                CODE: menu('shaderFiles', '')
            }),
            cmd('setWaterParam', '把 [NAME] 的着色器参数 [INDEX] 设为 [VALUE]', {
                NAME: menu('liquidNames', t('湖')),
                INDEX: num(0),
                VALUE: num(0)
            }),
            rep('liquidValue', '[NAME] 的 [PROP]', {
                NAME: menu('liquidNames', t('水')),
                PROP: menu('liquidValues', 'count')
            }),
            cmd('liquidAction', '[ACTION] [NAME]', {
                ACTION: menu('liquidActions', 'clear'),
                NAME: menu('liquidNames', t('水'))
            }),
            boo('isInLiquid', 'x [X] y [Y] 在 [NAME] 里？', {
                X: num(0),
                Y: num(0),
                NAME: menu('liquidNames', t('水'))
            }),
            rep('immersion', '我泡在 [NAME] 里的比例', {NAME: menu('liquidNames', t('水'))}, me),
            hat(
                'whenLiquid',
                '当我 [EVENT] [NAME]',
                {EVENT: menu('liquidPhases', 'enter'), NAME: menu('liquidAny', ANY)},
                me
            ),

            fold('软体与绳', true),
            cmd(
                'enableSoft',
                '把我变成 [KIND]，网格间距 [SPACING]',
                {KIND: menu('softKinds', 'soft'), SPACING: num(16)},
                me
            ),
            cmd('placeRope', '拉一根绳 [NAME]，从 x [X1] y [Y1] 到 x [X2] y [Y2]，分 [SEGMENTS] 段', {
                NAME: str(t('绳1')),
                X1: num(-100),
                Y1: num(100),
                X2: num(100),
                Y2: num(100),
                SEGMENTS: num(20)
            }),
            cmd('placeBridge', '搭一座吊桥 [NAME]，从 x [X1] y [Y1] 到 x [X2] y [Y2]，下垂 [SAG]', {
                NAME: str(t('吊桥')),
                X1: num(-100),
                Y1: num(0),
                X2: num(100),
                Y2: num(0),
                SAG: num(20)
            }),
            cmd('softAction', '让 [NAME] [ACTION]', {
                NAME: menu('softNames', MYSELF),
                ACTION: menu('softActions', 'reset')
            }),
            cmd('setSoft', '把 [NAME] 的 [PROP] 设为 [VALUE]', {
                NAME: menu('softNames', MYSELF),
                PROP: menu('softProps', 'damping'),
                VALUE: num(0.1)
            }),
            // 只有绳、吊桥有自己的颜色，所以默认指着一根绳，不是「我」
            cmd('setSoftColor', '把 [NAME] 的颜色设为 [COLOR]', {
                NAME: menu('softNames', t('绳1')),
                COLOR: color('#a86a32')
            }),
            cmd('setRopeTexture', '把 [NAME] 的纹理设为造型 [COSTUME] [MODE]', {
                NAME: menu('softNames', t('绳1')),
                COSTUME: menu('myCostumes', ''),
                MODE: menu('ropeTextureModes', 'repeat')
            }, me),
            rep('softValue', '[NAME] 的 [PROP]', {
                NAME: menu('softNames', MYSELF),
                PROP: menu('softValues', 'damping')
            }),
            cmd('pinNodes', '把 [NAME] 在 [TYPE] x [X] y [Y] 宽 [WIDTH] 高 [HEIGHT] 里的节点 [ACTION]', {
                NAME: menu('softNames', MYSELF),
                TYPE: menu('regionTypes', 'rectangle'),
                X: num(0),
                Y: num(0),
                WIDTH: num(40),
                HEIGHT: num(40),
                ACTION: menu('pins', 'pinWorld')
            }),
            rep('nodeValue', '[NAME] 第 [NODE] 个节点的 [PROP]', {
                NAME: menu('softNames', MYSELF),
                NODE: num(1),
                PROP: menu('nodeValues', 'x')
            }),
            hat('whenSoftTear', '当 [NAME] 撕裂', {NAME: menu('softNames', MYSELF)}),

            fold('力场', true),
            cmd('placeField', '在 x [X] y [Y] 半径 [RADIUS] 放一个 [KIND] 力场 叫 [NAME]', {
                X: num(0),
                Y: num(0),
                RADIUS: num(120),
                KIND: menu('fieldKinds', 'force'),
                NAME: str(t('风'))
            }),
            cmd('setField', '把力场 [NAME] 的 [PROP] 设为 [VALUE]', {
                NAME: menu('fieldNames', t('风')),
                PROP: menu('fieldProps', 'strength'),
                VALUE: num(100)
            }),
            rep('objectsInField', '力场 [NAME] 里的物体', {NAME: menu('fieldNames', t('风'))}),
            cmd('removeField', '删除力场 [NAME]', {NAME: menu('fieldNames', t('风'))}),

            fold('世界', true),
            cmd('worldAction', '[ACTION] 物理', {ACTION: menu('worldDos', 'pause')}),
            cmd('setWorld', '把世界的 [PROP] 设为 [VALUE]', {PROP: menu('worldProps', 'gravityY'), VALUE: num(-980)}),
            rep('worldValue', '世界的 [PROP]', {PROP: menu('worldValues', 'bodies')}),
            cmd('warmUp', '先空跑 [SECONDS] 秒', {SECONDS: num(3)}),
            rep('snapshot', '世界存档'),
            cmd('restore', '读取世界存档 [DATA]', {DATA: str('{}')})
        ],
        menus: {
            ...fixed({
                kinds: KINDS,
                onOffs: ON_OFFS,
                hitEvents: HIT_EVENTS,
                hitValues: HIT_VALUES,
                props: PROPS,
                flags: FLAGS,
                myValues: MY_VALUES,
                charValues: CHAR_VALUES,
                feels: FEELS,
                ledgeModes: LEDGE_MODES,
                faceModes: FACE_MODES,
                rayValues: RAY_VALUES,
                regionTypes: REGION_TYPES,
                jointTypes: JOINT_TYPES,
                jointProps: JOINT_PROPS,
                liquidProps: LIQUID_PROPS,
                waterTextures: WATER_TEXTURES,
                ropeTextureModes: ROPE_TEXTURE_MODES,
                liquidValues: LIQUID_VALUES,
                liquidPhases: LIQUID_PHASES,
                liquidActions: LIQUID_ACTIONS,
                softKinds: SOFT_KINDS,
                softActions: SOFT_ACTIONS,
                softProps: SOFT_PROPS,
                softValues: SOFT_VALUES,
                pins: PINS,
                nodeValues: NODE_VALUES,
                fieldKinds: FIELD_KINDS,
                fieldProps: FIELD_PROPS,
                worldDos: WORLD_DOS,
                worldProps: WORLD_PROPS,
                worldValues: WORLD_VALUES
            }),
            // 下拉之外还能填变量名，所以收积木
            otherProps: {acceptReporters: true, items: fixed({otherProps: OTHER_PROPS}).otherProps.items},
            /* 名字是作品里现有的：角色名，和积木里起过的名字 */
            who: {acceptReporters: true, items: 'whoMenu'},
            jointOthers: {acceptReporters: true, items: 'jointOtherMenu'},
            jointNames: {acceptReporters: true, items: 'jointNameMenu'},
            liquidNames: {acceptReporters: true, items: 'liquidNameMenu'},
            shaderFiles: {acceptReporters: true, isTypeable: true, items: 'shaderFileMenu'},
            myCostumes: {acceptReporters: true, items: 'myCostumeMenu'},
            liquidAny: {acceptReporters: true, items: 'liquidAnyMenu'},
            softNames: {acceptReporters: true, items: 'softNameMenu'},
            fieldNames: {acceptReporters: true, items: 'fieldNameMenu'}
        }
    };
    redrawAfterCommands(ext, info.blocks);
    return info;
}

export const physicsMethods = {
    openRig() {
        globalThis.__gandi3OpenBeside?.('rig', 'blocks');
    },
    /** 出错不抛到积木外面：记进控制器的错误表，这一块当作什么都没做（读数给 fallback）。 */
    safe(callback, fallback = '') {
        try {
            const result = callback();
            return result?.catch
                ? result.catch(e => {
                      this.controller.error(e);
                      return fallback;
                  })
                : result;
        } catch (e) {
            this.controller.error(e);
            return fallback;
        }
    },
    /** 文字输入里的值：能当 JSON 读就读（数、真假），读不了原样（颜色、名字）。 */
    value(v) {
        if (typeof v !== 'string') {
            return v;
        }
        try {
            return JSON.parse(v);
        } catch {
            return v;
        }
    },
    // 积木永远不写进作品（光照、粒子、瓦片地图同一条）：作品在跑也好、在编辑器里单击一块也好，
    // 改动都只管这一次 —— 不存进作品，也不改绿旗恢复到的初始状态
    runtimeOptions() {
        return {persist: false, rebase: false};
    },
    /** 执行这块积木的角色在哪个场景（作品只有一个场景时也有 id；没有场景管理器是空串）。 */
    sceneOf(u) {
        const scenes = this.runtime.scenes;
        return String(scenes?.sceneIdOf?.(u?.target) ?? scenes?.current?.()?.id ?? '');
    },
    /** 记一笔：这样东西是这个场景的积木建的。记在 id 上 —— 改属性会把记录换成新对象，id 不变。 */
    made(kind, id, u) {
        this.madeIn.set(`${kind}:${id}`, this.sceneOf(u));
    },
    /**
     * 切到一个场景、或者场景从头开始（SCENE_SWITCHED，这时前台已经是新场景）：
     * 这个场景里积木建的、改的清掉，回到装配和场景设置里的样子；已经离场的场景留下的也清掉。
     * 别的还在场上跑着的场景不动。光照、粒子是同一个做法。
     */
    sceneSwitched() {
        const scenes = this.runtime.scenes,
            c = this.controller;
        if (!scenes || c.disposed) return;
        const front = String(scenes.current?.()?.id ?? ''),
            live = new Set((scenes.liveScenes?.() || []).map(s => String(s.id))),
            // 没记过是哪个场景建的（读世界存档换进来的）按离场的算
            gone = key => {
                const scene = this.madeIn.get(key);
                return scene === undefined || scene === front || !live.has(scene);
            };
        this.safe(() => {
            for (const world of c.worlds.values()) {
                for (const record of [...world.joints.values()])
                    if (record.runtime && gone('joint:' + record.id)) world.removeJoint(record.id);
                for (const entry of [...world.fields.entries.values()])
                    if (entry.runtime && gone('field:' + entry.id)) world.fields.remove(entry.id);
                for (const group of [...(world._points?.groups.values() || [])])
                    if (group.runtime && !group.external && !group.structure && gone('liquid:' + group.id))
                        c.pointGroups.remove(world.id, group.id);
                for (const record of [...(world._softBodies?.entries.values() || [])]) {
                    if (!record.runtime || !gone('soft:' + record.id)) continue;
                    if (record.config.kind === 'rope') world.softBodies.remove(record.id);
                    else {
                        const mine = [...c.softTargets.entries.values()].find(e => e.world === world && e.record === record);
                        if (mine?.target) c.softTargets.remove(mine.target);
                        else world.softBodies.remove(record.id);
                    }
                }
                // 积木改过的世界设置、记下的重置基准：回到场景设置里的那一份
                if (world.authoredConfig) {
                    const authored = world.authoredConfig;
                    world.authoredConfig = null;
                    world.configure(authored);
                }
                c.dropRuntimeInitial(world);
            }
            for (const key of [...this.madeIn.keys()]) if (gone(key)) this.madeIn.delete(key);
            // 这个场景的角色身上积木改过的设置
            this.physicsRig.clearOverridesWhere?.(target => scenes.isInScene?.(target, front) ?? true);
            this.physicsRig.refresh();
            c.followSceneView();
            c.touched();
        });
    },
    /** 这条线是哪顶帽子起的：帽子带的那份事件（冻结的）。 */
    event(u) {
        return u.thread?.hatParam?.physics;
    },
    /** 积木文字、下拉里的字：跟着编辑器的语言走。 */
    t(text) {
        return (this.blockText ||= createBlockText(this.runtime, {en: EN}))(text);
    },

    /* ---- 事件 → 帽子 ---- */
    dispatch(event) {
        const start = (opcode, fields, target, payload) =>
            this.runtime.startHats?.(`${ID}_${opcode}`, fields, target, {physics: Object.freeze(payload)});
        if (event.type === 'softTear') {
            const softName = this.controller.worlds.get(event.world)?._softBodies?.entries.get(event.soft)?.config.name;
            start('whenSoftTear', null, null, {...event, softName});
            return;
        }
        if (event.type === 'character') {
            // 一次接触两边各收到一个：踩到 / 被踩、顶到 / 被顶、撞到 / 被撞
            const mirror = {stomp: 'stomped', head: 'headed', side: 'sided', interact: 'interacted'}[event.kind];
            for (const [id, other, kind] of [
                [event.a, event.b, event.kind],
                [event.b, event.a, mirror]
            ]) {
                const target = kind && this.controller.objects.get(id)?.target;
                // 把对方角色本身也带上：同一帧里它可能先把自己删了（吃掉的道具），变量照样读得到
                const otherTarget = this.controller.objects.get(other)?.target;
                if (target)
                    start('whenHit', null, target, {
                        ...event,
                        kind,
                        other,
                        otherName: this.nameOfBody(other),
                        otherTarget
                    });
            }
            return;
        }
        if (event.type === 'jointBreak') {
            // 不指定角色：谁都可以听。各只克隆体各有一个同名关节时谁该收到，见 whenJointBreak
            start('whenJointBreak', null, null, {...event});
            return;
        }
        if (event.type === 'liquid') {
            const target = this.controller.objects.get(event.object)?.target;
            if (target) start('whenLiquid', {EVENT: event.phase}, target, {...event});
            return;
        }
        // 「物理点碰到身体」（pointContact）没有对应的帽子：粒子那边自己有「当粒子 [通知]」
        if (event.type !== 'begin' && event.type !== 'end' && event.type !== 'impact') return;
        for (const [id, other, flip] of [
            [event.a, event.b, false],
            [event.b, event.a, true]
        ]) {
            const entry = this.controller.objects.get(id);
            if (!entry?.target) {
                continue;
            }
            const snapshot = {
                ...event,
                other,
                otherName: this.nameOfBody(other),
                otherTarget: this.controller.objects.get(other)?.target,
                nx: event.nx * (flip ? -1 : 1),
                ny: event.ny * (flip ? -1 : 1),
                shape: flip ? event.shapeB : event.shapeA,
                otherShape: flip ? event.shapeA : event.shapeB
            };
            start(event.type === 'impact' ? 'whenImpact' : 'whenHit', null, entry.target, snapshot);
        }
    },

    /* ================= 说的都是「我」 =================
     *
     * 身体一律是执行这块积木的角色（克隆体就是它自己那一只）。物体一律报角色的名字，不报
     * 内部 id —— 作者认得的是名字，而且 id 每次运行都不一样。
     */

    /** 我的身体。没开物理会抛「找不到物理对象」，由 safe 接住。 */
    mine(u) {
        return this.controller.body('self', u?.target);
    },
    /** 身体 id → 作者认得的名字：角色名；地形这种没有角色的用它自己的名字。 */
    nameOfBody(id) {
        const e = this.controller.objects.get(id);
        return e?.target?.sprite?.name ?? e?.record?.config?.name ?? '';
    },
    /** 一串身体 id → 去重后的名字表（JSON）。 */
    namesJSON(ids) {
        const names = new Set();
        for (const id of ids) {
            const name = this.nameOfBody(id);
            if (name) names.add(name);
        }
        return JSON.stringify([...names]);
    },
    /** 角色名 → 它的身体：本体优先，只有克隆体开了物理就拿第一只。 */
    bodyOfSprite(name) {
        let found = null;
        for (const e of this.controller.targets.values()) {
            if (e.target?.sprite?.name !== name) continue;
            if (e.target.isOriginal) return e;
            found = found || e;
        }
        if (!found) throw Error(`找不到开了物理的角色「${name}」`);
        return found;
    },
    /** 运行中改身体的设置：盖在装配那一份上面，只管这一只、这一次运行（停止就清掉）。 */
    overrideMine(u, patch) {
        if (!u?.target || u.target.isStage) throw Error('舞台没有物理身体');
        this.physicsRig.override(u.target, patch);
        this.physicsRig.refreshTarget(u.target);
    },
    /**
     * 我的身体还在建就等它建好再做。
     *
     * 头一回给一张造型建身体要描它的轮廓，那是异步的：「把我的物理设为 动态」后面紧跟的
     * 「把速度设为」会扑个空。让积木等这一下（返回 Promise，这条脚本停在这块上），
     * 比让作者自己塞一块「等待 0 秒」强。建好的、建不成的都照常往下走。
     */
    afterBody(u, run) {
        // 绿旗第一帧：装配里开着物理，身体却还没开始建（rig 在这一步的积木之后才同步）。先让它建起来，等着，
        // 不然第一帧的「移到 x y」报「找不到物理对象」
        const target = u?.target;
        if (target && !target.isStage && !this.controller.targets.has(target.id) && !this.controller.pending.has(target.id)) {
            try { this.physicsRig.refreshTarget(target); } catch { /* reported by the block */ }
        }
        const building = this.controller.pending.get(u?.target?.id)?.promise;
        if (!building) return run();
        // 等完身体再跑的这一下不在任何脚本线程里：出错时记下是哪个角色的积木
        const later = () => {
            this.controller.blockTarget = target ?? null;
            try { return run(); } finally { this.controller.blockTarget = null; }
        };
        return building.then(later, later);
    },
    /** 我现在生效的设置：装配里配的，加上积木改过的。 */
    myData(u) {
        return this.physicsRig.dataFor(u.target);
    },
    /** 和我碰着的那些身体的 id。 */
    touchingIds(e) {
        const ids = new Set();
        for (const {event} of e.world.contacts.values()) {
            if (event.a === e.id) ids.add(event.b);
            else if (event.b === e.id) ids.add(event.a);
        }
        // 「角色」不走刚体的接触表：这一步扫到的东西、和别的角色的重叠都记在角色状态里
        if (e.record.config.type === 'character') {
            const s = this.controller.characters.state(e.id);
            for (const {other} of s.touching.values()) ids.add(other);
            for (const key of s.overlaps) {
                const at = key.indexOf('|');
                const a = key.slice(0, at),
                    b = key.slice(at + 1);
                ids.add(a === e.id ? b : a);
            }
        }
        return ids;
    },

    setKind(a, u) {
        return this.safe(() => {
            const kind = kindOf(a.KIND);
            if (!kind) throw Error('物理类型只有：动态、静止、随脚本、角色、开、关');
            if (kind === 'off') return this.overrideMine(u, {on: false});
            // 「开」：打开，类型回到装配里选的那种（把积木改过的类型拿掉）
            this.overrideMine(u, kind === 'on' ? {on: true, type: undefined} : {on: true, type: kind});
            // 等身体建好再往下：下一块就能用它
            return this.afterBody(u, () => undefined);
        });
    },
    setVel(a, u) {
        return this.afterBody(u, () =>
            this.safe(() => this.controller.updateBody(this.mine(u).id, {vx: a.X, vy: a.Y}, this.runtimeOptions()))
        );
    },
    changeVel(a, u) {
        return this.afterBody(u, () =>
            this.safe(() => {
                const e = this.mine(u),
                    v = e.world.motion(e.id);
                return this.controller.updateBody(
                    e.id,
                    {vx: v.vx + number(a.X, 0), vy: v.vy + number(a.Y, 0)},
                    this.runtimeOptions()
                );
            })
        );
    },
    push(a, u) {
        return this.afterBody(u, () =>
            this.safe(() => {
                const e = this.mine(u);
                e.world.impulse(e.id, number(a.X, 0), number(a.Y, 0));
            })
        );
    },
    isOnGround(a, u) {
        return this.safe(() => {
            const e = this.mine(u);
            // 「角色」是运动学物体，和静止的地面之间没有刚体接触：在不在地上问角色系统
            if (e.record.config.type === 'character') return this.controller.characters.state(e.id).grounded;
            return e.world.onGround(e.id);
        }, false);
    },
    isTouching(a, u) {
        return this.safe(() => {
            const ids = this.touchingIds(this.mine(u));
            if (anyOf(a.OTHER)) return ids.size > 0;
            const want = String(a.OTHER);
            for (const id of ids) if (this.nameOfBody(id) === want) return true;
            return false;
        }, false);
    },
    whenHit(a, u) {
        const e = this.event(u);
        if (!e) return false;
        const want = String(a.EVENT);
        const happened =
            e.type === 'character'
                ? want === 'touch'
                    ? TOUCH_KINDS.includes(e.kind)
                    : want === e.kind
                : (want === 'touch' && e.type === 'begin') || (want === 'leave' && e.type === 'end');
        return happened && (anyOf(a.OTHER) || String(a.OTHER) === e.otherName);
    },
    hitValue(a, u) {
        const e = this.event(u);
        if (!e) return '';
        if (a.PROP === 'other') return e.otherName ?? this.nameOfBody(e.other);
        return round3(e[a.PROP]) ?? '';
    },
    /** 碰到的那个角色（克隆体也是它自己那一份）的 x、y、方向、造型、名字，或者它的某个变量。 */
    otherValue(a, u) {
        const e = this.event(u),
            target = e && (e.otherTarget || this.controller.objects.get(e.other)?.target);
        if (!target) return '';
        switch (otherPropOf(a.PROP)) {
            case 'x':
                return target.x;
            case 'y':
                return target.y;
            case 'direction':
                return target.direction;
            case 'costume':
                return target.getCostumes()[target.currentCostume]?.name ?? '';
            case 'name':
                return target.sprite?.name ?? '';
            default: {
                const v = target.lookupVariableByNameAndType(String(a.PROP), '');
                return v ? v.value : '';
            }
        }
    },

    /* ---- 身体 ---- */
    setMine(a, u) {
        this.safe(() => {
            const key = propOf(a.PROP);
            if (!key) throw Error('不认识的属性：' + a.PROP);
            this.overrideMine(u, {[key]: finiteNumber(a.VALUE)});
        });
    },
    changeMine(a, u) {
        this.safe(() => {
            const key = propOf(a.PROP);
            if (!key) throw Error('不认识的属性：' + a.PROP);
            this.overrideMine(u, {[key]: (Number(this.myData(u)[key]) || 0) + finiteNumber(a.VALUE)});
        });
    },
    setFlag(a, u) {
        this.safe(() => {
            const key = flagOf(a.FLAG),
                value = on(a.ONOFF);
            if (!key) throw Error('不认识的开关：' + a.FLAG);
            // 前后遮挡：没开物理的角色也能用，所以直接交给排序器；开了物理的连身体那一项一起改
            if (key === 'depthSort')
                this.controller.depth.set(u.target, value, Number(this.myData(u).depthOffset) || 0);
            this.overrideMine(u, {[key]: value});
        });
    },
    myValue(a, u) {
        return this.safe(() => {
            const key = String(a.PROP);
            if (key === 'kind') {
                const d = this.myData(u);
                // 读到的是键（和「把我的物理设为」的下拉同一组），不是下拉上显示的字：换了界面语言也一样
                return d.on === true ? String(d.type || 'dynamic') : 'off';
            }
            if (['mass', 'friction', 'restitution', 'gravityScale'].includes(key)) return Number(this.myData(u)[key]);
            const e = this.mine(u),
                m = e.world.motion(e.id);
            if (key === 'speed') return Math.hypot(m.vx, m.vy);
            if (key === 'spin') return m.angularVelocity;
            return m[key] ?? '';
        }, 0);
    },
    whenImpact(a, u) {
        return (this.event(u)?.impulse || 0) > Number(a.VALUE);
    },

    /* ---- 运动 ---- */
    setSpin(a, u) {
        return this.afterBody(u, () =>
            this.safe(() =>
                this.controller.updateBody(this.mine(u).id, {angularVelocity: a.VALUE}, this.runtimeOptions())
            )
        );
    },
    teleportTo(a, u) {
        // 速度留着：要停下来就再接一块「把速度设为 0 0」
        return this.afterBody(u, () =>
            this.safe(() => {
                const e = this.mine(u);
                e.world.teleport(e.id, number(a.X, 0), number(a.Y, 0), undefined, false);
                if (e.target) this.controller.writeTarget(e);
            })
        );
    },
    slide(a, u) {
        return this.afterBody(u, () =>
            this.safe(() => {
                const e = this.mine(u);
                e.world.moveAndSlide(e.id, number(a.DX, 0), number(a.DY, 0));
                if (e.target) this.controller.writeTarget(e, 1, true);
            })
        );
    },
    startForce(a, u) {
        return this.afterBody(u, () =>
            this.safe(() => {
                const e = this.mine(u);
                e.world.setForce(e.id, String(a.NAME), number(a.X, 0), number(a.Y, 0));
            })
        );
    },
    stopForce(a, u) {
        this.safe(() => {
            const e = this.mine(u);
            e.world.removeForce(e.id, String(a.NAME));
        });
    },

    /* ---- 角色 ---- */
    /** 我的身体，而且类型是「角色」。 */
    character(u) {
        const e = this.mine(u);
        if (e.record.config.type !== 'character') throw Error('请把物体类型设为「角色」');
        return e;
    },
    platformer(a, u) {
        this.safe(() => {
            const e = this.mine(u),
                jump = truthy(a.JUMP);
            if (e.record.config.type === 'character') this.controller.characters.input(e.id, number(a.DIR, 0), 0, jump);
            else this.controller.platformer.input(e.id, number(a.DIR, 0), jump);
        });
    },
    topdown(a, u) {
        this.safe(() => {
            const e = this.character(u),
                c = this.controller.characters;
            // 平台跳跃的角色改成俯视；俯视、按格子走（包括场景视角决定的）照旧
            if (c.modeOf(e.world, c.state(e.id)) === 'platformer') c.configure(e.id, 'mode', 'topdown');
            c.input(e.id, number(a.X, 0), number(a.Y, 0), false);
        });
    },
    climb(a, u) {
        this.safe(() => {
            const e = this.character(u);
            this.controller.characters.climb(e.id, number(a.Y, 0));
        });
    },
    walkPatrol(a, u) {
        this.safe(() => {
            const e = this.character(u);
            this.controller.characters.patrol(e.id, number(a.SPEED, 60), a.LEDGE === 'turn');
        });
    },
    setFacing(a, u) {
        this.safe(() => {
            const e = this.character(u),
                c = this.controller.characters,
                s = c.state(e.id);
            c.turn(e.id, a.FACE === 'left' ? -1 : a.FACE === 'right' ? 1 : -s.facing);
        });
    },
    charValue(a, u) {
        return this.safe(() => {
            const id = this.character(u).id,
                c = this.controller.characters;
            if (String(a.PROP) === 'groundObject') {
                const s = c.state(id);
                return s.grounded && s.ground ? this.nameOfBody(s.ground) || '' : '';
            }
            return round3(c.value(id, String(a.PROP)));
        }, '');
    },
    setFeel(a, u) {
        this.safe(() => {
            const key = feelOf(a.PROP) ?? String(a.PROP);
            if (!FEEL_KEYS.includes(key)) throw Error('不认识的手感参数：' + a.PROP);
            const value = finiteNumber(a.VALUE);
            // 改了其中一项，就不再是装配里选的那一套现成手感了
            this.overrideMine(u, {[key]: value, feel: 'custom'});
            // 动态刚体被「按平台角色走」带着走时，手感在平台角色那一套里（不是「角色」类型的身体读不到上面那份）
            const e = this.mine(u);
            if (e.record.config.type !== 'character' && key in PLATFORMER_LIMITS) {
                this.controller.platformer.configure(e.id, key, value);
            }
        });
    },
    /** 面前最近的物体：先找到，再发一对事件（交互了 / 被交互），对方的「当我 [被交互]」能接。 */
    interactFront(a, u) {
        this.safe(() => {
            const e = this.character(u),
                other = this.controller.characters.inFront(e.world, e.record, number(a.DISTANCE, 16));
            if (other) this.controller.characters.emit(e.world, 'interact', e.id, other);
        });
    },
    objectAhead(a, u) {
        return this.safe(() => {
            const e = this.character(u),
                other = this.controller.characters.inFront(e.world, e.record, number(a.DISTANCE, 16));
            return (other && this.nameOfBody(other)) || '';
        }, '');
    },

    /* ---- 查询 ---- */
    sweepValue(a, u) {
        return this.safe(() => {
            const e = this.mine(u),
                hit = e.world.sweep(e.record, number(a.DX, 0), number(a.DY, 0)),
                prop = String(a.PROP);
            if (prop === 'object') return hit.object ? this.nameOfBody(hit.object) || '' : '';
            return round3(hit[prop]) ?? '';
        }, '');
    },
    rayValue(a, u) {
        return this.safe(() => {
            const world = this.controller.world('default'),
                x1 = number(a.X1, 0),
                y1 = number(a.Y1, 0),
                x2 = number(a.X2, 0),
                y2 = number(a.Y2, 0),
                // 从自己身上发出去的射线不该先打中自己
                mine = this.controller.targets.get(u?.target?.id)?.id ?? null,
                key = `${x1},${y1},${x2},${y2},${mine}`,
                now = performance.now();
            /*
             * 一条射线常常连着问「物体」「x」「y」：同一步里同一条只算一次。物理没在走的时候
             * （编辑器里单击积木）步数不动，所以再加一道时间：过了一帧就重算。
             */
            let hit = this.rays.get(key);
            if (!hit || hit.steps !== world.steps || now - hit.at > 34) {
                if (this.rays.size > 64) this.rays.clear();
                hit = {steps: world.steps, at: now, first: world.raycast(x1, y1, x2, y2, {ignore: mine})[0] ?? null};
                this.rays.set(key, hit);
            }
            if (!hit.first) return '';
            if (a.PROP === 'object') return this.nameOfBody(hit.first.object);
            return round3(hit.first[a.PROP]) ?? '';
        }, '');
    },
    objectsIn(a) {
        return this.safe(
            () => this.namesJSON(this.controller.world('default').queryRegion(regionOf(a, 100, 100))),
            '[]'
        );
    },
    touchers(a, u) {
        return this.safe(() => this.namesJSON(this.touchingIds(this.mine(u))), '[]');
    },

    /* ================= 按名字找的那几样 =================
     *
     * 关节、液体、绳、力场：作者起的名字就是它。同名的全算（一起响应），读数读第一个。
     * 名字找不到不算出错：那一块什么都不做，读数是空的 —— 关节断了之后还在读它的长度是常事。
     */

    /* ---- 关节 ---- */
    /**
     * 叫这个名字的关节。先找我身上的（我连出去的排前面，别人连到我身上的也算）；我身上一个
     * 都没有，再找全场的。每只克隆体各连一个同名的关节时，各自动的就是自己那一个。
     * @returns {Array<{world, record}>} 关节表
     */
    jointsNamed(name, u) {
        const text = String(name ?? ''),
            me = this.controller.targets.get(u?.target?.id)?.id,
            mine = [],
            toMe = [],
            rest = [];
        for (const world of this.controller.worlds.values())
            for (const record of world.joints.values()) {
                if (record.config.name !== text) continue;
                (me && record.config.a === me ? mine : me && record.config.b === me ? toMe : rest).push({world, record});
            }
        return mine.length || toMe.length ? [...mine, ...toMe] : rest;
    },
    /** 运行中删掉一个运行前就有的关节：把它运行前的样子留给绿旗恢复和存作品。 */
    dropJoint(world, record) {
        if (!record.runtime) this.controller.retire(world, 'joints', record.authored || record.config);
        world.removeJoint(record.id);
    },
    connect(a, u) {
        return this.afterBody(u, () =>
            this.safe(() => {
                const e = this.mine(u),
                    name = String(a.NAME),
                    other = isWorld(a.OTHER) ? null : this.bodyOfSprite(String(a.OTHER));
                if (other && other.world !== e.world) throw Error('关节两端必须在同一世界');
                if (other === e) throw Error('关节要连的是别的角色');
                /*
                 * 同名再连一次：我已经用同一种关节连着同一个对象，就什么都不做（调过的长度、马达照旧，
                 * 放在循环里不会每帧重连）；连的东西或者种类变了，才换掉我原来连出去的那一个。
                 * 别人连到我身上的同名关节不动。
                 */
                const to = other ? other.id : '@world';
                let kept = false;
                for (const record of [...e.world.joints.values()]) {
                    if (record.config.a !== e.id || record.config.name !== name) continue;
                    if (!kept && record.config.type === a.TYPE && record.config.b === to) kept = true;
                    else this.dropJoint(e.world, record);
                }
                if (kept) return;
                const joint = this.controller.markRuntime(
                    e.world.createJoint({
                        id: 'joint:' + globalThis.crypto.randomUUID(),
                        name,
                        type: a.TYPE,
                        a: e.id,
                        b: to,
                        ...this.jointAnchor(e, other, String(a.TYPE))
                    })
                );
                this.made('joint', joint.id, u);
                // 连过这个名字的两头都记一笔：「当关节 [ ] 断裂」靠它分清谁是当事人
                for (const end of [e, other]) if (end) (end.jointNames ||= new Set()).add(name);
                this.controller.changed();
            })
        );
    },
    /**
     * 关节在对方身上连在哪一点（对方的本地坐标）。我这一头总是我的中心。
     *
     * - 另一头是「世界」：钉在我现在所在的这个点上（钉在原地）。铰链就是绕着这一点转，焊接就是定在
     *   这儿；距离、弹簧、绳是拴在这一点上，长度从 0 起，要多长再「把长度设为」。
     * - 另一头是别的角色：铰链、焊接、滑轨、轮子的轴在我的中心（轮子装到车身上，轴在轮子中心），
     *   连上的那一刻谁都不动；距离、弹簧、绳连的是两个中心，长度就是现在的距离。
     *
     * 拖拽关节拉的是我自己，不用给点。
     */
    jointAnchor(e, other, type) {
        if (type === 'mouse') return {};
        if (other && ['distance', 'spring', 'rope'].includes(type)) return {};
        const here = e.record.native.getPosition(),
            p = other ? other.record.native.getLocalPoint(here) : here;
        return {bx: p.x * UNIT_SCALE, by: p.y * UNIT_SCALE};
    },
    setJoint(a, u) {
        this.safe(() => {
            const key = String(a.PROP),
                value = validateProperty('joint', key, finiteNumber(a.VALUE)),
                patch = {[key]: value};
            // 设了马达、设了上下限就是要用它：开关一起打开，不用再去找一个「启用」
            if (key === 'motorSpeed' || key === 'maxMotorForce') patch.motor = true;
            if (key === 'lower' || key === 'upper') patch.limit = true;
            const found = this.jointsNamed(a.NAME, u);
            for (const {world, record} of found) {
                this.controller.noteAuthored(record);
                // 绳的「长度」是它最长能拉到多长
                world.updateJoint(
                    record.id,
                    key === 'length' && record.config.type === 'rope' ? {maxLength: Math.max(0.001, value)} : patch
                );
            }
            if (found.length) this.controller.changed();
        });
    },
    jointValue(a, u) {
        return this.safe(() => {
            const first = this.jointsNamed(a.NAME, u)[0];
            if (!first) return '';
            const key = String(a.PROP),
                config = first.record.config;
            // 读到的是设的那个数：绳读最长能拉到多长，距离、弹簧读定下的长度；别的关节没有「长度」，读两头现在隔多远
            if (key === 'length') {
                if (config.type === 'rope') return round3(config.maxLength);
                if (config.type === 'distance' || config.type === 'spring') return round3(config.length);
                return round3(first.world.jointState(first.record.id)?.length) ?? '';
            }
            return round3(config[key]) ?? '';
        });
    },
    removeJoint(a, u) {
        this.safe(() => {
            const found = this.jointsNamed(a.NAME, u);
            for (const {world, record} of found) this.dropJoint(world, record);
            if (found.length) this.controller.changed();
        });
    },
    /**
     * 「当关节 [名字] 断裂」谁收到：
     * - 断的那个关节连着的两头，各收到；
     * - 自己没有（这次运行里也没连过）叫这个名字的关节的角色、舞台：旁观者，叫这个名字的谁断了都收到；
     * - 自己有同名关节、但断的不是它的：不收。每只克隆体各连一个「链」，断哪一节就只有那一节知道。
     */
    whenJointBreak(a, u) {
        const e = this.event(u);
        if (!e || e.type !== 'jointBreak' || String(a.NAME) !== e.name) return false;
        const me = this.controller.targets.get(u?.target?.id);
        if (!me || e.a === me.id || e.b === me.id) return true;
        if (me.jointNames?.has(e.name)) return false;
        for (const record of me.world.joints.values())
            if (record.config.name === e.name && (record.config.a === me.id || record.config.b === me.id)) return false;
        return true;
    },

    /* ---- 液体 ---- */
    /** 叫这个名字的液体（发射器自己的点组、颗粒不算）。 */
    liquidsNamed(name) {
        const text = String(name ?? ''),
            out = [];
        for (const world of this.controller.worlds.values())
            for (const group of world._points?.groups.values() || [])
                if (group.config.mode === 'fluid' && !group.external && group.config.name === text)
                    out.push({world: world.id, id: group.id});
        return out;
    },
    /** 名字 → 这种液体；还没有就建一种（「灌满 水」不用先「创建 水」）。 */
    liquidFor(name, u) {
        const text = String(name ?? '').trim();
        if (!text) throw Error('液体要有个名字');
        const found = this.liquidsNamed(text);
        if (found.length) return found;
        const made = this.controller.pointGroups.create('default', {name: text, mode: 'fluid'});
        this.made('liquid', made.id, u);
        return [{world: 'default', id: made.id}];
    },
    fillLiquid(a, u) {
        return this.safe(async () => {
            const found = this.liquidFor(a.NAME, u),
                region = regionOf(a, 200, 100),
                groups = this.controller.pointGroups;
            // 同一块地方再灌一次不会越灌越多：先把这块区域里原有的这种液体清掉，再灌满
            for (const {world, id} of found) await groups.removeRegion(world, id, region, u?.target);
            // 间距是液体自己的属性（「把 水 的 点间距 设为」）
            return groups.fill(found[0].world, found[0].id, region, undefined, u?.target);
        });
    },
    injectLiquid(a, u) {
        return this.safe(() => {
            const {world, id} = this.liquidFor(a.NAME, u)[0];
            return this.controller.pointGroups.inject(world, id, {count: a.COUNT, x: a.X, y: a.Y, vx: a.VX, vy: a.VY});
        });
    },
    makeWater(a, u) {
        this.safe(() => {
            this.controller.waters.make(u?.target, String(a.NAME), number(a.WIDTH, 480), number(a.HEIGHT, 120));
        });
    },
    makeFlowWater(a, u) {
        this.safe(() => {
            this.controller.waters.makeFlow(
                this.controller.world('default'),
                u?.target,
                String(a.NAME),
                number(a.WIDTH, 480),
                number(a.HEIGHT, 360),
                number(a.CELL, 8)
            );
        });
    },
    pourWater(a) {
        this.safe(() => {
            for (const water of this.controller.waters.named(a.NAME))
                this.controller.waters.pour(water, number(a.X, 0), number(a.Y, 0), number(a.AMOUNT, 1), number(a.RADIUS, 16));
        });
    },
    /** 空的造型名是撤掉纹理。水面两个槽；液体只有水面那一个，走它自己的配置。 */
    setLiquidTexture(a, u) {
        return this.safe(() => {
            const name = String(a.COSTUME ?? '').trim(),
                source = name ? 'costume:' + name : '',
                slot = a.SLOT === 'caustics' ? 'caustics' : 'surface';
            for (const water of this.controller.waters.named(a.NAME)) {
                water.textures[slot] = source;
                this.controller.requestDraw();
            }
            if (slot !== 'surface') return undefined;
            const groups = this.liquidsNamed(a.NAME);
            return groups.length
                ? Promise.all(
                      groups.map(({world, id}) =>
                          this.controller.pointGroups.update(world, id, {appearance: {texture: source}}, u?.target)
                      )
                  ).then(() => undefined)
                : undefined;
        });
    },
    setWaterShader(a) {
        this.safe(() => {
            const {code, file} = shaderSource(this.controller.runtime, a.CODE);
            for (const water of this.controller.waters.named(a.NAME)) {
                water.code = code;
                water.shaderFile = file;
                water.shaderAssetId = undefined;
                water.shaderError = '';
                this.controller.requestDraw();
            }
        });
    },
    setWaterParam(a) {
        this.safe(() => {
            const index = Math.max(0, Math.min(3, Math.floor(number(a.INDEX, 0)))),
                value = finiteNumber(a.VALUE);
            for (const water of this.controller.waters.named(a.NAME)) {
                water.params[index] = value;
                this.controller.requestDraw();
            }
        });
    },
    splashWater(a) {
        this.safe(() => {
            for (const water of this.controller.waters.named(a.NAME))
                this.controller.waters.splash(water, number(a.X, 0), number(a.POWER, 100), 24);
        });
    },
    waterLevel(a) {
        return this.safe(() => {
            const water = this.controller.waters.named(a.NAME)[0];
            return water ? round3(this.controller.waters.surfaceAt(water, number(a.X, 0))) : '';
        }, '');
    },
    /** 水面也按名字找：同名的水面和液体各改各的。 */
    setWater(a) {
        const waters = this.controller.waters,
            found = waters.named(a.NAME),
            key = String(a.PROP);
        if (!found.length || key === 'viscosity' || key === 'surfaceTension' || key === 'spacing' || key === 'gravityScale')
            return;
        let value;
        if (key === 'color' || key === 'deepColor') {
            value = parseColor(a.VALUE);
            if (!value) throw Error('认不出这个颜色：' + a.VALUE);
        } else if (key === 'opacity') value = Math.max(0, Math.min(100, finiteNumber(a.VALUE))) / 100;
        else value = finiteNumber(a.VALUE);
        for (const water of found) waters.configure(water, key === 'opacity' ? 'alpha' : key, value);
    },
    setLiquid(a) {
        return this.safe(() => {
            this.setWater(a);
            const key = String(a.PROP),
                path = LIQUID_PATHS[key] || key;
            if (WATER_ONLY.includes(key)) return;
            if (this.controller.waters.named(a.NAME).length && !this.liquidsNamed(a.NAME).length) return;
            let value = this.value(a.VALUE);
            if (key === 'color') {
                // 色块给的 #rrggbb、手打的 #rgb、变量里的颜色数都认（四个扩展同一套）
                value = parseColor(a.VALUE);
                if (!value) throw Error('认不出这个颜色：' + a.VALUE);
            } else if (key === 'opacity') value = Math.max(0, Math.min(100, finiteNumber(a.VALUE))) / 100;
            const patch = pathPatch(path, validateProperty('liquid', path, value));
            for (const {world, id} of this.liquidsNamed(a.NAME)) this.controller.pointGroups.update(world, id, patch);
        });
    },
    liquidValue(a) {
        return this.safe(() => {
            const water = this.controller.waters.named(a.NAME)[0];
            if (water) {
                if (a.PROP === 'opacity') return round3(water.config.alpha * 100);
                if (a.PROP === 'shaderError') return water.shaderError || '';
                if (a.PROP === 'count') return water.grid ? round3(water.grid.total()) : '';
                const value = water.config[String(a.PROP)];
                return value === undefined ? '' : round3(value);
            }
            const first = this.liquidsNamed(a.NAME)[0];
            if (!first) return '';
            const g = this.controller.pointGroups.get(first.world, first.id);
            if (a.PROP === 'count') return g.count ?? 0;
            const value = getPath(g.config, LIQUID_PATHS[a.PROP] || String(a.PROP));
            return a.PROP === 'opacity' ? round3(Number(value) * 100) : plain(value);
        });
    },
    liquidAction(a) {
        return this.safe(() => {
            if (a.ACTION === 'delete')
                for (const water of this.controller.waters.named(a.NAME)) this.controller.waters.remove(water);
            for (const {world, id} of this.liquidsNamed(a.NAME)) {
                if (a.ACTION === 'delete') this.controller.pointGroups.remove(world, id);
                else this.controller.pointGroups.clear(world, id);
            }
        });
    },
    isInLiquid(a) {
        return this.safe(
            () =>
                this.controller.waters
                    .named(a.NAME)
                    .some(water => this.controller.waters.contains(water, number(a.X, 0), number(a.Y, 0))) ||
                this.liquidsNamed(a.NAME).some(({world, id}) =>
                    Boolean(this.controller.pointGroups.contains(world, id, number(a.X, 0), number(a.Y, 0)))
                ),
            false
        );
    },
    immersion(a, u) {
        return this.safe(() => {
            const e = this.mine(u),
                water = this.controller.waters.named(a.NAME)[0],
                first = this.liquidsNamed(a.NAME)[0];
            if (water) {
                const p = e.record.native.getPosition();
                return round3(this.controller.waters.immersion(water, this.controller.characters.bounds(e.record, p.x, p.y)));
            }
            if (!first) return 0;
            // 0 到 1：身体有多大一部分泡在这种液体里
            return round3(this.controller.pointGroups.immersion(first.world, first.id, e.id).ratio);
        }, 0);
    },
    whenLiquid(a, u) {
        const e = this.event(u);
        return (
            Boolean(e) &&
            e.type === 'liquid' &&
            e.phase === a.EVENT &&
            (anyOf(a.NAME) || String(a.NAME) === e.liquidName)
        );
    },

    /* ---- 软体与绳 ---- */
    /** 我变成的那个软体；我不是软体就没有。 */
    mySoft(u) {
        return this.controller.softTargets.entries.get(u?.target?.id) || null;
    },
    /**
     * 「我」或者一个名字 → 软体 / 绳。选「我」而我不是软体算出错（多半是忘了先「把我变成软体」）；
     * 名字找不到是空表。
     */
    softsNamed(value, u) {
        // 参数根本没有（上一版的同名积木，那时这个参数叫 SOFT）：认不出指的是谁，这一块什么都不做。
        // 不能当成「我」：上一版的「让 [绳1] [删除]」会变成把我自己删了
        if (value === undefined) return [];
        if (value === null || value === '' || isMyself(value)) {
            const e = this.mySoft(u);
            if (!e) throw Error('当前角色还不是软体');
            return [e];
        }
        const text = String(value),
            out = [];
        for (const world of this.controller.worlds.values())
            for (const record of world._softBodies?.entries.values() || []) {
                if (record.config.name !== text) continue;
                out.push(
                    record.config.kind === 'rope'
                        ? this.controller.ropes.get(world, record)
                        : [...this.controller.softTargets.entries.values()].find(
                              e => e.world === world && e.record === record
                          ) || {world, record, target: null}
                );
            }
        return out;
    },
    /** 运行中删掉一个作者建的软体 / 绳：先把它运行前的定义留给绿旗恢复和存作品。 */
    retireSoft(e) {
        if (e.record.runtime || e.record.binding?.transient) return;
        this.controller.retire(
            e.world,
            'softBodies',
            this.controller.softTargets.savedDefinition(e.world.softBodies.definition(e.record, false))
        );
    },
    dropSoft(e) {
        this.retireSoft(e);
        if (e.target) this.controller.softTargets.remove(e.target);
        else e.world.softBodies.remove(e.record.id);
    },
    enableSoft(a, u) {
        return this.safe(() => {
            // 装配里开着刚体的角色也能变软体：软体优先，这次运行里先把刚体关掉（同「把我的物理设为 关」，停止后还原）。
            // 以前这里直接报「请先解除角色的刚体属性」，积木看起来什么都没做
            if (u?.target && !u.target.isStage && this.controller.targets.has(u.target.id)) this.overrideMine(u, {on: false});
            const mark = e => {
                if (e?.record) {
                    this.controller.markRuntime(e.record);
                    this.made('soft', e.record.id, u);
                }
                return e;
            };
            const result = this.controller.softTargets.enable(u?.target, {
                world: 'default',
                kind: a.KIND,
                spacing: Number(a.SPACING)
            });
            return result?.then ? result.then(mark) : mark(result);
        });
    },
    /**
     * 拉一根叫这个名字的绳（吊桥也是绳）。
     *
     * 同名的已经有了：两头、段数都和上次一样，就什么都不做（绳正荡着，放在循环里不会每帧把它
     * 拉直重来）；不一样才换掉原来那根。只换绳，变成软体的角色碰巧同名不算。
     */
    placeNamedRope(name, geometry, options, u) {
        const placed = JSON.stringify([geometry, options]),
            alive = new Set();
        let kept = null;
        for (const world of this.controller.worlds.values())
            for (const record of [...(world._softBodies?.entries.values() || [])]) {
                alive.add(record.id);
                if (record.config.kind !== 'rope' || record.config.name !== name) continue;
                // 记在 id 上，不记在对象上：钉节点、改属性都会把绳的记录换成新的对象
                if (!kept && this.placedRopes.get(record.id) === placed) kept = record;
                else this.dropSoft(this.controller.ropes.get(world, record));
            }
        for (const id of this.placedRopes.keys()) if (!alive.has(id)) this.placedRopes.delete(id);
        // 上一根还在建（贴图没载完）也算有了
        if (kept || this.placingRopes.get(name) === placed) return undefined;
        this.placingRopes.set(name, placed);
        const forget = () => this.placingRopes.get(name) === placed && this.placingRopes.delete(name);
        return this.controller.ropes.create('default', name, geometry, options, u?.target).then(
            e => {
                forget();
                this.placedRopes.set(e.record.id, placed);
                this.made('soft', e.record.id, u);
                return e;
            },
            error => {
                forget();
                throw error;
            }
        );
    },
    placeRope(a, u) {
        return this.safe(() =>
            this.placeNamedRope(
                String(a.NAME),
                {x1: Number(a.X1), y1: Number(a.Y1), x2: Number(a.X2), y2: Number(a.Y2), segments: Number(a.SEGMENTS)},
                {},
                u
            )
        );
    },
    placeBridge(a, u) {
        return this.safe(() =>
            this.placeNamedRope(
                String(a.NAME),
                {
                    x1: Number(a.X1),
                    y1: Number(a.Y1),
                    x2: Number(a.X2),
                    y2: Number(a.Y2),
                    segments: 20,
                    sag: Number(a.SAG),
                    pinEnds: true
                },
                // 吊桥要能托住人：约束迭代给满，人站上去绳子不被拉长。只撞会动的刚体：两端钉住就撑得住，
                // 不撞岸（钉点就在岸角上，撞了会卡进墙里），也不去推站在上面的角色（角色靠脚下支撑站着）
                {iterations: 16, collideBodies: 'dynamic'},
                u
            )
        );
    },
    softAction(a, u) {
        return this.safe(() => {
            const found = this.softsNamed(a.NAME, u);
            for (const e of found) {
                if (a.ACTION === 'reset') {
                    if (e.record.config.kind === 'rope') this.controller.ropes.reset(e);
                    else this.controller.softTargets.resetOne(e);
                } else if (a.ACTION === 'remove') {
                    // 「变回普通角色」只对变软的角色说得通：绳、吊桥不是角色，要拿掉它们用「删除」
                    if (e.record.config.kind !== 'rope') this.dropSoft(e);
                } else this.dropSoft(e);
            }
            if (found.length && a.ACTION !== 'reset') this.controller.changed();
        });
    },
    setSoft(a, u) {
        return this.safe(() => {
            const key = String(a.PROP),
                path = SOFT_PATHS[key] || key,
                value = finiteNumber(a.VALUE);
            return Promise.all(
                this.softsNamed(a.NAME, u).map(e => {
                    const rope = e.record.config.kind === 'rope';
                    // 外观（宽度）只有绳、吊桥有：同名的里头不是绳的那些跳过，不算错
                    if (path !== key && !rope) return null;
                    const patch = pathPatch(path, validateProperty(rope ? 'rope' : 'soft', path, value));
                    // 设了撕裂阈值就是要它能撕
                    if (key === 'tearThreshold') patch.tearEnabled = true;
                    this.controller.noteAuthored(e.record);
                    return rope
                        ? this.controller.ropes.update(e, patch, u?.target)
                        : this.controller.softTargets.update(e, patch);
                })
            );
        });
    },
    /** 绳、吊桥的纹理。空的造型名是撤掉。软体角色画的是它的造型，不用这个。 */
    setRopeTexture(a, u) {
        return this.safe(() => {
            const name = String(a.COSTUME ?? '').trim(),
                patch = {
                    appearance: {texture: name ? 'costume:' + name : '', textureMode: a.MODE === 'stretch' ? 'stretch' : 'repeat'}
                };
            return Promise.all(
                this.softsNamed(a.NAME, u)
                    .filter(e => e.record.config.kind === 'rope')
                    .map(e => {
                        this.controller.noteAuthored(e.record);
                        // 绳的颜色是乘在纹理上的。还是默认的麻绳色就换成白的，贴上去才是图本来的颜色；自己设过颜色的留着
                        const color = e.record.config.appearance.color === '#c49a62' && name ? {color: '#ffffff'} : {};
                        return this.controller.ropes.update(e, {appearance: {...patch.appearance, ...color}}, u?.target);
                    })
            ).then(() => undefined);
        });
    },
    /** 绳、吊桥的颜色。软体角色画的是它的造型，没有自己的颜色：同名的里头不是绳的跳过。 */
    setSoftColor(a, u) {
        return this.safe(() => {
            // 色块给的 #rrggbb、手打的 #rgb、变量里的颜色数都认（四个扩展同一套）
            const value = parseColor(a.COLOR);
            if (!value) throw Error('认不出这个颜色：' + a.COLOR);
            const patch = pathPatch(SOFT_PATHS.color, validateProperty('rope', SOFT_PATHS.color, value));
            return Promise.all(
                this.softsNamed(a.NAME, u)
                    .filter(e => e.record.config.kind === 'rope')
                    .map(e => {
                        this.controller.noteAuthored(e.record);
                        return this.controller.ropes.update(e, patch, u?.target);
                    })
            );
        });
    },
    softValue(a, u) {
        return this.safe(() => {
            const e = this.softsNamed(a.NAME, u)[0];
            if (!e) return '';
            const key = String(a.PROP);
            if (key === 'nodes') return e.record.indices?.length ?? this.controller.softTargets.status(e).nodes ?? 0;
            return plain(getPath(e.record.config, SOFT_PATHS[key] || key));
        });
    },
    pinNodes(a, u) {
        return this.safe(() => {
            const region = JSON.stringify(regionOf(a, 40, 40)),
                api = this.controller.softNodes,
                apply = (e, nodes) => {
                    if (a.ACTION === 'unpin') api.unpin(e, nodes);
                    else if (a.ACTION === 'pinMe') {
                        // 我没开物理就没有身体可钉：钉在原地
                        const me = this.controller.targets.get(u?.target?.id);
                        api.pin(e, nodes, me ? me.id : '@world');
                    } else api.pin(e, nodes, '@world');
                },
                waiting = [];
            for (const e of this.softsNamed(a.NAME, u)) {
                const nodes = api.select(e, region, u?.target);
                if (nodes?.then) waiting.push(nodes.then(found => apply(e, found)));
                else apply(e, nodes);
            }
            return waiting.length ? Promise.all(waiting).then(() => undefined) : undefined;
        });
    },
    nodeValue(a, u) {
        return this.safe(() => {
            const e = this.softsNamed(a.NAME, u)[0];
            if (!e) return '';
            const api = this.controller.softNodes;
            return round3(api.snapshot(e, api.indices(e, [Number(a.NODE)]))?.[0]?.[a.PROP]) ?? '';
        });
    },
    whenSoftTear(a, u) {
        const e = this.event(u);
        if (e?.type !== 'softTear') {
            return false;
        }
        // 参数根本没有（上一版的同名帽子，那时叫 SOFT）：认不出等的是谁，不触发
        if (a.NAME === undefined) return false;
        if (a.NAME === null || a.NAME === '' || isMyself(a.NAME)) {
            const mine = this.mySoft(u);
            return Boolean(mine) && mine.world.id === e.world && mine.record.id === e.soft;
        }
        return String(a.NAME) === e.softName;
    },

    /* ---- 力场 ---- */
    fieldsNamed(name) {
        const text = String(name ?? ''),
            out = [];
        for (const world of this.controller.worlds.values())
            for (const entry of world.fields.entries.values()) if (entry.config.name === text) out.push({world, entry});
        return out;
    },
    /** 运行中删掉一个运行前就有的力场：把它运行前的样子留给绿旗恢复和存作品。 */
    dropField(world, entry) {
        if (!entry.runtime)
            this.controller.retire(world, 'fields', {...(entry.authored || entry.config), contours: entry.contours});
        world.fields.remove(entry.id);
    },
    /**
     * 力场的「强度」「半径」落到配置里的哪几项。
     *
     * 「强度」对每一种力场都管用：风是推力的大小（朝「方向」推），阻尼是拖慢的快慢（100 = 每秒
     * 慢掉六成多），其余三种是吸、推、转的力。半径是那个圆的大小，「衰减」按它算（到圆边上衰减到 0）。
     */
    fieldPatch(kind, key, value) {
        if (key === 'radius') return {shape: {type: 'circle', radius: value}, range: value};
        if (key !== 'strength') return pathPatch(key, validateProperty('field', key, value));
        const strength = validateProperty('field', 'strength', value);
        if (kind === 'force') return {strength, forceX: strength, forceY: 0};
        if (kind === 'damping') return {strength, damping: Math.min(100, strength / 100)};
        return {strength};
    },
    placeField(a, u) {
        return this.safe(() => {
            const name = String(a.NAME),
                at = {x: number(a.X, 0), y: number(a.Y, 0)},
                radius = number(a.RADIUS, 120, 0.01),
                [first, ...rest] = this.fieldsNamed(name);
            for (const {world, entry} of rest) this.dropField(world, entry);
            /*
             * 同名的已经有了：同一种力场就只是挪过来（位置、半径），积木调过的强度、方向照旧 ——
             * 放在「重复执行」里跟着鼠标走，不会每帧把调过的值清掉。换了种类才换掉原来那个。
             */
            if (first && first.entry.config.kind === a.KIND)
                return this.controller.updateField(
                    first.world.id,
                    first.entry.id,
                    {...at, ...this.fieldPatch(a.KIND, 'radius', radius)},
                    u?.target
                );
            if (first) this.dropField(first.world, first.entry);
            const note = entry => (this.made('field', entry.id, u), entry);
            const created = this.controller.createField(
                'default',
                {name, kind: a.KIND, ...at, ...this.fieldPatch(a.KIND, 'radius', radius)},
                {target: u?.target}
            );
            return created?.then ? created.then(note) : note(created);
        });
    },
    setField(a, u) {
        return this.safe(() => {
            const key = String(a.PROP),
                value = finiteNumber(a.VALUE);
            return Promise.all(
                this.fieldsNamed(a.NAME).map(({world, entry}) =>
                    this.controller.updateField(
                        world.id,
                        entry.id,
                        this.fieldPatch(entry.config.kind, key, value),
                        u?.target
                    )
                )
            );
        });
    },
    objectsInField(a) {
        return this.safe(() => {
            const ids = new Set();
            for (const {world, entry} of this.fieldsNamed(a.NAME)) for (const id of world.fields.query(entry.id)) ids.add(id);
            return this.namesJSON(ids);
        }, '[]');
    },
    removeField(a) {
        this.safe(() => {
            const found = this.fieldsNamed(a.NAME);
            for (const {world, entry} of found) this.dropField(world, entry);
            if (found.length) this.controller.changed();
        });
    },

    /* ---- 世界（只管默认世界；视角在场景上，边界在舞台的「物理世界」里配） ---- */
    worldAction(a) {
        this.safe(() => {
            const c = this.controller,
                w = c.world('default');
            switch (a.ACTION) {
                case 'pause':
                    w.paused = true;
                    break;
                case 'resume':
                    w.paused = false;
                    c.stopped = false;
                    c.paused = false;
                    c.lastTime = null;
                    break;
                case 'step':
                    c.stepWorld('default');
                    break;
                case 'reset':
                    c.resetWorld('default');
                    break;
                case 'record':
                    c.recordWorldInitial('default');
                    break;
                default:
                    throw Error('不认识的操作：' + a.ACTION);
            }
        });
    },
    setWorld(a) {
        this.safe(() => {
            const key = worldPropOf(a.PROP);
            if (!key) throw Error('不认识的世界属性：' + a.PROP);
            this.controller.updateWorld('default', {[key]: finiteNumber(a.VALUE)}, this.runtimeOptions());
        });
    },
    worldValue(a) {
        return this.safe(() => {
            const key = worldValueOf(a.PROP);
            if (!key) throw Error('不认识的世界属性：' + a.PROP);
            const w = this.controller.world('default'),
                status = w.inspect();
            return round3(key in status ? status[key] : w.config[key]) ?? '';
        });
    },
    warmUp(a) {
        return this.safe(() => this.controller.prewarmWorld('default', a.SECONDS));
    },
    snapshot() {
        return this.safe(() => JSON.stringify(this.controller.worldCheckpoint('default')));
    },
    restore(a) {
        return this.safe(() => this.controller.restoreCheckpoint(a.DATA));
    },

    /* ---- 菜单 ---- */
    /** 作品里所有角色的积木中，这几种积木的某个文字参数填过的名字（比如「拉一根绳」起的名字）。 */
    namesInBlocks(opcodes, input) {
        const want = new Set(opcodes.map(o => `${ID}_${o}`)),
            names = new Set();
        const scenes = this.runtime.scenes;
        const targets = scenes?.allOriginalTargets ? scenes.allOriginalTargets() : this.runtime.targets;
        for (const target of targets) {
            const all = target.blocks?._blocks || {};
            for (const id in all) {
                const block = all[id];
                if (!want.has(block.opcode)) continue;
                const shadow = all[block.inputs?.[input]?.shadow];
                // 只认直接填的字；塞了变量的不知道值，不猜
                if (block.inputs?.[input]?.block !== block.inputs?.[input]?.shadow) continue;
                const text = shadow?.fields?.TEXT?.value;
                if (typeof text === 'string' && text.trim()) names.add(text.trim());
            }
        }
        return names;
    },
    /** 积木里起过的名字 + 现在世界里有的，拼成一张菜单；一个都没有就给那个默认名字。 */
    nameMenu(names, live, fallback) {
        for (const name of live) if (name) names.add(name);
        if (!names.size) names.add(fallback);
        return [...names].map(name => ({value: name, text: name}));
    },
    spriteNames() {
        return this.runtime.targets.filter(t => !t.isStage && t.isOriginal).map(t => t.getName());
    },
    whoMenu() {
        return [{value: ANY, text: this.t('任意物体')}, ...this.spriteNames().map(n => ({value: n, text: n}))];
    },
    jointOtherMenu() {
        return [
            {value: WORLD, text: menuText(text => this.t(text), 'jointOthers', '世界')},
            ...this.spriteNames().map(n => ({value: n, text: n}))
        ];
    },
    jointNameMenu() {
        return this.nameMenu(
            this.namesInBlocks(['connect'], 'NAME'),
            [...this.controller.worlds.values()].flatMap(w => [...w.joints.values()].map(j => j.config.name)),
            this.t('关节1')
        );
    },
    /** 正在编辑的角色的造型，和「将造型切换为」一样。第一项是不用纹理。 */
    myCostumeMenu() {
        const target = this.controller.runtime.getEditingTarget?.();
        return [
            {text: this.t('无'), value: ''},
            ...(target?.getCostumes?.() || []).map(costume => ({
                text: String(costume.name).split('//').pop(),
                value: costume.name
            }))
        ];
    },
    shaderFileMenu() {
        return shaderFileMenu(this.controller.runtime);
    },
    liquidNameMenu() {
        return this.nameMenu(
            this.namesInBlocks(['fillLiquid', 'injectLiquid', 'makeWater'], 'NAME'),
            [
                ...[...this.controller.worlds.values()].flatMap(w =>
                    [...(w._points?.groups.values() || [])]
                        .filter(g => g.config.mode === 'fluid' && !g.external)
                        .map(g => g.config.name)
                ),
                ...[...this.controller.waters.bodies.values()].map(water => water.name)
            ],
            this.t('水')
        );
    },
    liquidAnyMenu() {
        return [{value: ANY, text: this.t('任意液体')}, ...this.liquidNameMenu()];
    },
    softNameMenu() {
        const names = this.namesInBlocks(['placeRope', 'placeBridge'], 'NAME');
        for (const w of this.controller.worlds.values())
            for (const r of w._softBodies?.entries.values() || []) if (r.config.kind === 'rope') names.add(r.config.name);
        return [{value: MYSELF, text: this.t('我')}, ...[...names].map(name => ({value: name, text: name}))];
    },
    fieldNameMenu() {
        return this.nameMenu(
            this.namesInBlocks(['placeField'], 'NAME'),
            [...this.controller.worlds.values()].flatMap(w => [...w.fields.entries.values()].map(f => f.config.name)),
            this.t('风')
        );
    }
};

export {PHYSICS_NS};
