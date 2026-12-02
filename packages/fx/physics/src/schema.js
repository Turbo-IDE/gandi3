import {normalizeWorld, normalizeBody, normalizeShape, normalizeJoint, copy, JOINT_TYPES} from './config.js';
import {normalizeField} from './fields.js';
import {normalizePointGroup} from './point-system.js';
import {particleProperties} from './particle-config.js';
import {normalizeSoftConfig} from './soft-config.js';

const labels = {
    id: 'ID',
    name: '名称',
    world: '物理世界',
    space: '坐标空间',
    type: '类型',
    enabled: '启用',
    x: 'X 坐标',
    y: 'Y 坐标',
    direction: '方向',
    scaleX: '横向缩放',
    scaleY: '纵向缩放',
    vx: 'X 速度',
    vy: 'Y 速度',
    angularVelocity: '角速度',
    view: '视角',
    groundFriction: '地面摩擦',
    footprint: '脚底碰撞高度',
    depthSort: '深度排序',
    depthOffset: '深度偏移',
    gravityX: '重力 X',
    gravityY: '重力 Y',
    timeScale: '时间倍率',
    hz: '每秒物理步数',
    step: '物理步长',
    maxSteps: '每帧最多追赶步数',
    velocityIterations: '速度迭代次数',
    positionIterations: '位置迭代次数',
    pointSubsteps: '物理点耦合子步数',
    liquidQueryBudget: '液体查询计算预算',
    resetOnGreenFlag: '绿旗恢复初始状态',
    allowSleep: '自动休眠',
    boundary: '边界模式',
    maximum: '物体数量上限',
    'bounds.left': '边界左侧',
    'bounds.right': '边界右侧',
    'bounds.bottom': '边界底部',
    'bounds.top': '边界顶部',
    massMode: '质量计算方式',
    mass: '质量',
    density: '密度',
    centerX: '质心偏移 X',
    centerY: '质心偏移 Y',
    friction: '摩擦',
    restitution: '弹性',
    restitutionThreshold: '低速不反弹阈值',
    linearDamping: '线性阻尼',
    angularDamping: '角阻尼',
    gravityScale: '重力倍率',
    fixedRotation: '锁定旋转',
    bullet: '高速连续碰撞',
    awake: '唤醒',
    active: '启用物体',
    layer: '碰撞图层',
    collidesWith: '可碰撞图层',
    inheritClones: '克隆继承物理',
    hiddenMode: '隐藏时行为',
    width: '宽度',
    height: '高度',
    radius: '半径',
    sensor: '只检测接触',
    source: '指定造型',
    followCostume: '跟随造型变化',
    threshold: '透明度阈值',
    precision: '轮廓简化精度',
    vertices: '顶点',
    holes: '孔洞',
    a: '端点 A',
    b: '端点 B',
    ax: '锚点 A 局部 X',
    ay: '锚点 A 局部 Y',
    bx: '锚点 B 局部 X',
    by: '锚点 B 局部 Y',
    axisX: '滑轨世界轴向 X',
    axisY: '滑轨世界轴向 Y',
    frequency: '弹簧频率',
    damping: '阻尼',
    length: '目标长度',
    maxLength: '最大长度',
    lower: '下限',
    upper: '上限',
    limit: '启用限制',
    motor: '启用电机',
    motorSpeed: '电机速度',
    maxMotorForce: '电机最大力或扭矩',
    breakForce: '断裂力阈值',
    breakTorque: '断裂扭矩阈值',
    collideConnected: '两端允许碰撞',
    referenceDirection: '初始相对方向',
    kind: '作用类型',
    follow: '跟随对象',
    layers: '影响图层',
    forceX: '局部力 X',
    forceY: '局部力 Y',
    strength: '作用力强度',
    falloff: '距离衰减指数',
    range: '衰减距离',
    prewarming: '是否正在预热',
    prewarmProgress: '预热进度',
    prewarmSeconds: '已预热秒数',
    time: '模拟时间',
    steps: '累计物理步数',
    paused: '是否暂停',
    bodies: '物体数量',
    joints: '关节数量',
    fields: '作用区域数量',
    contacts: '接触对数',
    simulationMs: '本帧求解耗时',
    droppedTime: '丢弃追赶时间',
    events: '待分发事件',
    force: '受力',
    torque: '扭矩',
    angle: '相对角度',
    cameraMode: '相机跟随模式',
    cameraCompatible: '相机与物理世界是否匹配',
    cameraError: '相机兼容提示',
    controlOwner: '其他物理控制者',
    controlConflict: '存在物理控制冲突',
    controlError: '物理控制冲突提示',
    targetName: '角色名称',
    isClone: '是否克隆体',
    speed: '速度大小',
    exists: '是否存在',
    effectiveFixedRotation: '实际旋转锁定',
    interpolate: '画面插值',
    clock: '时钟方式',
    mouseDrag: '鼠标拖拽',
    impactSpeed: '撞击速度阈值',
    oneWay: '单向平台',
    scriptMove: '脚本移动方式',
    maxForce: '最大力',
    maxTorque: '最大扭矩',
    correction: '位姿修正比例',
    targetX: '目标 X',
    targetY: '目标 Y',
    onGround: '站在地面上'
};
const enums = {
    world: {
        space: ['world', 'screen'],
        view: ['side', 'topdown', 'oblique'],
        boundary: ['none', 'floor', 'box', 'custom'],
        clock: ['realtime', 'frame'],
        mouseDrag: ['editor', 'always', 'off']
    },
    body: {
        type: ['dynamic', 'static', 'kinematic', 'character'],
        massMode: ['mass', 'density'],
        hiddenMode: ['keep', 'pause', 'noCollision'],
        scriptMove: ['slide', 'teleport']
    },
    shape: {type: ['rectangle', 'circle', 'capsule', 'polygon', 'costume', 'edge']},
    joint: {type: JOINT_TYPES},
    field: {kind: ['force', 'attract', 'repel', 'vortex', 'damping']}
};
labels.initialDensityBudget = '液体初始化邻域预算';
Object.assign(labels, {
    affectRigid: '影响刚体',
    affectSoft: '影响软体与软绳',
    affectGranular: '影响颗粒与场景碰撞粒子',
    affectFluid: '影响液体'
});
const units = {
    x: '舞台单位',
    y: '舞台单位',
    width: '舞台单位',
    height: '舞台单位',
    radius: '舞台单位',
    length: '舞台单位',
    maxLength: '舞台单位',
    vx: '舞台单位/秒',
    vy: '舞台单位/秒',
    gravityX: '舞台单位/秒²',
    gravityY: '舞台单位/秒²',
    direction: 'Scratch 度',
    angularVelocity: 'Scratch 度/秒',
    mass: '质量单位',
    density: '质量单位/内部米²',
    forceX: '质量单位×舞台单位/秒²',
    forceY: '质量单位×舞台单位/秒²',
    strength: '质量单位×舞台单位/秒²',
    frequency: 'Hz',
    damping: '比例；作用区域为 1/秒',
    step: '秒',
    hz: 'Hz',
    impactSpeed: '舞台单位/秒',
    targetX: '舞台单位',
    targetY: '舞台单位'
};
const liquidLabels = {
    spacing: '参考间距',
    mass: '单点质量',
    density: '参考密度',
    radius: '物理碰撞半径',
    viscosity: '粘度',
    surfaceTension: '表面张力',
    compliance: '压缩容许度',
    immersionResolution: '浸入查询网格精度',
    immersionIterations: '浸入查询迭代次数',
    bidirectional: '双向作用',
    selfCollision: '粒子相互碰撞',
    maximum: '液体点数量上限',
    iterations: '密度迭代次数',
    life: '点寿命（0 为无限）',
    count: '液体点数量',
    'appearance.mode': '显示方式',
    'appearance.color': '液体颜色',
    'appearance.alpha': '透明度',
    'appearance.radius': '显示半径',
    'appearance.smoothness': '液面平滑程度',
    'appearance.resolution': '液面分辨率倍率',
    'appearance.texture': '图片纹理',
    'appearance.textureScale': '纹理重复间距',
    'lighting.receive': '参与光源计算',
    'lighting.occlude': '作为光学遮挡体',
    'lighting.transmission': '透光率',
    'lighting.glow': '纹理辉光强度',
    'lighting.layer': '发光图层',
    'lighting.affectsLayers': '影响的光源图层'
};
Object.assign(liquidLabels, {
    collisionScope: '粒子碰撞范围',
    initialDensityMode: '出生密度处理',
    initialDensityIterations: '初始化迭代次数',
    initialDensityTolerance: '初始化压缩容差'
});
enums.liquid = {
    'appearance.mode': ['points', 'surface'],
    collisionScope: ['group', 'layers'],
    initialDensityMode: ['relax', 'pressure']
};
const base = {
    world: normalizeWorld(),
    body: normalizeBody(),
    shape: normalizeShape(),
    joint: normalizeJoint({id: 'joint', a: 'a', b: 'b', type: 'distance', length: 100, maxLength: 100}),
    field: normalizeField(),
    liquid: normalizePointGroup({mode: 'fluid'})
};
const blocked = {
    world: ['id', 'step'],
    body: ['id', 'target', 'shapes'],
    shape: ['id'],
    joint: ['id', 'localAxisX', 'localAxisY', 'referenceDirection'],
    field: ['id', 'shape'],
    liquid: ['id', 'mode']
};
const flatten = (object, prefix = '') =>
    Object.entries(object).flatMap(([key, value]) =>
        ['bounds', 'appearance', 'lighting'].includes(key)
            ? flatten(value, prefix + key + '.')
            : [[prefix + key, value]]
    );
export const physicsSchema = Object.fromEntries(
    Object.entries(base).map(([kind, defaults]) => [
        kind,
        flatten(defaults)
            .filter(([key]) => !blocked[kind].includes(key))
            .map(([key, value]) => ({
                key,
                label: (kind === 'liquid' && liquidLabels[key]) || labels[key] || key,
                type: value === null ? 'number' : Array.isArray(value) ? 'array' : typeof value,
                default: copy(value),
                nullable: value === null,
                ...(units[key] ? {unit: units[key]} : {}),
                ...(kind === 'liquid' && key === 'density' ? {unit: '质量单位/舞台单位²'} : {}),
                ...(enums[kind]?.[key] ? {values: enums[kind][key]} : {})
            }))
    ])
);
export const propertyMenu = (kind, numeric = false) =>
    physicsSchema[kind].filter(p => !numeric || p.type === 'number').map(p => ({value: p.key, text: p.label}));
physicsSchema.particle = particleProperties;
const softLabels = {
    name: '名称',
    mass: '节点质量',
    radius: '节点与边界碰撞半径',
    gravityScale: '重力倍率',
    damping: '阻尼',
    stretchCompliance: '拉伸柔顺度',
    bendCompliance: '弯曲柔顺度',
    areaCompliance: '面积柔顺度',
    friction: '摩擦',
    restitution: '弹性',
    restitutionThreshold: '低速不反弹阈值',
    iterations: '约束迭代次数',
    layer: '碰撞图层',
    collidesWith: '可碰撞图层',
    enabled: '启用',
    selfCollision: '软体自碰撞',
    bidirectional: '对刚体双向作用',
    preserveArea: '保持面积',
    inheritClones: '克隆继承软体',
    followCostume: '跟随当前造型',
    spacing: '网格间距',
    threshold: '透明度阈值',
    precision: '轮廓简化精度'
};
Object.assign(softLabels, {
    tearEnabled: '启用拉伸撕裂',
    tearThreshold: '撕裂长度倍率',
    shapeStiffness: '形状保持',
    collideBodies: '碰撞对象'
});
physicsSchema.soft = Object.entries({
    ...normalizeSoftConfig({id: 'soft'}),
    followCostume: true,
    spacing: 16,
    threshold: 0.1,
    precision: 0
})
    .filter(([key]) => !['id', 'kind'].includes(key))
    .map(([key, value]) => ({
        key,
        label: softLabels[key],
        type: typeof value,
        default: copy(value),
        ...(key === 'tearThreshold' ? {unit: '当前长度/静止长度，必须大于 1'} : {}),
        ...(key === 'collideBodies' ? {values: ['all', 'dynamic']} : {})
    }));
physicsSchema.softNode = [
    ['x', 'X 坐标', '舞台单位'],
    ['y', 'Y 坐标', '舞台单位'],
    ['vx', 'X 速度', '舞台单位/秒'],
    ['vy', 'Y 速度', '舞台单位/秒'],
    ['mass', '质量', '质量单位'],
    ['radius', '碰撞半径', '舞台单位']
].map(([key, label, unit]) => ({key, label, unit, type: 'number'}));
const ropeDefaults = normalizeSoftConfig({id: 'rope', kind: 'rope'}),
    ropeLabels = {
        'appearance.visible': '显示软绳',
        'appearance.width': '显示宽度',
        'appearance.color': '颜色',
        'appearance.alpha': '透明度',
        'appearance.texture': '图片纹理',
        'appearance.textureMode': '纹理铺设',
        'appearance.textureScale': '纹理重复长度',
        'appearance.cap': '端点形状',
        'lighting.receive': '参与光源计算',
        'lighting.occlude': '作为光学遮挡体',
        'lighting.transmission': '透光率',
        'lighting.glow': '辉光强度',
        'lighting.layer': '光源图层',
        'lighting.affectsLayers': '影响光源图层'
    };
physicsSchema.rope = [
    ...physicsSchema.soft
        .filter(d => Object.hasOwn(ropeDefaults, d.key) && d.key !== 'inheritClones' && d.key !== 'shapeStiffness')
        .map(d => ({...d, default: copy(ropeDefaults[d.key])})),
    ...['appearance', 'lighting'].flatMap(section =>
        Object.entries(ropeDefaults[section]).map(([key, value]) => ({
            key: section + '.' + key,
            label: ropeLabels[section + '.' + key],
            type: Array.isArray(value) ? 'array' : typeof value,
            default: copy(value),
            ...(key === 'textureMode'
                ? {values: ['repeat', 'stretch']}
                : key === 'cap'
                  ? {values: ['round', 'butt']}
                  : {})
        }))
    )
];
export const labelled = keys => keys.map(value => ({value, text: labels[value] || value}));
export function increaseProperty(kind, key, current, delta) {
    const def = physicsSchema[kind]?.find(p => p.key === key);
    if (def?.type !== 'number' || typeof current !== 'number' || !Number.isFinite(current))
        throw Error('只能增加已有数值参数：' + key);
    if (!['number', 'string'].includes(typeof delta) || String(delta).trim() === '' || !Number.isFinite(Number(delta)))
        throw Error('增加量需要有限数值');
    return validateProperty(kind, key, current + Number(delta));
}
export function validateProperty(kind, key, value) {
    const def = physicsSchema[kind]?.find(p => p.key === key);
    if (!def) throw Error('未知或只读参数：' + key);
    if (value === null && def.nullable) return value;
    if (def.type === 'number' && (value === '' || !Number.isFinite(Number(value))))
        throw Error('参数需要有限数值：' + def.label);
    if (def.type === 'boolean' && ![true, false, 'true', 'false', 1, 0, '1', '0'].includes(value))
        throw Error('参数需要开启或关闭：' + def.label);
    if (def.type === 'array' && !Array.isArray(value)) throw Error('参数需要 JSON 数组：' + def.label);
    if (def.values && !def.values.includes(value)) throw Error('参数值无效：' + def.label);
    return value;
}
export function validatePatch(kind, patch) {
    if (!patch || Array.isArray(patch) || typeof patch !== 'object') throw Error('配置必须为 JSON 对象');
    const visit = (object, prefix = '') => {
        for (const [key, value] of Object.entries(object)) {
            const path = prefix + key;
            if (['bounds', 'appearance', 'lighting'].includes(path)) {
                if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('配置分组无效');
                visit(value, path + '.');
            } else validateProperty(kind, path, value);
        }
    };
    visit(patch);
    return patch;
}
