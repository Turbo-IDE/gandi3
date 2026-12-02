import {normalizePointGroup} from './point-system.js';
import {copy} from './config.js';

const choice = (value, values, fallback) => {
    if (value === undefined) return fallback;
    if (!values.includes(value)) throw Error('粒子联动物理选项无效：' + value);
    return value;
};
/**
 * 粒子系统交过来的挂接参数 → 一份完整的配置。
 *
 * `liquid` 是液体的**名字**（作者在积木「灌满 [水]」里起的那个），不是内部的组 id：id 每次运行都
 * 不一样，粒子效果里存不住；名字作者认得，液体删了重灌也还是它。写了它，这个发射器的粒子就是
 * 那种液体里的水滴，点的参数（半径、粘度……）跟着那种液体走，`point` 不起作用。
 */
export function normalizeParticleBinding(input) {
    const emitter = String(input?.emitter || '');
    if (!emitter || emitter.length > 80) throw Error('需要有效的发射器 ID');
    const liquid = String(input.liquid ?? '')
            .trim()
            .slice(0, 100),
        mode = choice(input.mode, ['scene', 'granular', 'fluid'], liquid ? 'fluid' : 'scene');
    if (liquid && mode !== 'fluid') throw Error('接入液体必须使用液体模式');
    const scale = input.radiusScale === undefined ? 0.5 : Number(input.radiusScale);
    if (!Number.isFinite(scale) || scale <= 0 || scale > 100) throw Error('物理半径比例必须大于 0 且不超过 100');
    return {
        emitter,
        world: String(input.world || 'default'),
        mode,
        liquid,
        point: normalizePointGroup({...input.point, id: '@particles:' + emitter, mode, life: 0}),
        radiusMode: choice(input.radiusMode, ['fixed', 'size'], 'fixed'),
        radiusScale: scale,
        speedCurve: choice(input.speedCurve, ['none', 'birth', 'drive'], 'birth'),
        rotationCurve: choice(input.rotationCurve, ['none', 'birth', 'drive'], 'drive'),
        exitVelocity: choice(input.exitVelocity, ['preserve', 'clear'], 'preserve')
    };
}

export const particleOptionLabels = {
    world: '场景',
    screen: '屏幕',
    scene: '只碰撞场景',
    granular: '相互碰撞的颗粒',
    fluid: '液体',
    fixed: '固定半径',
    size: '按粒子尺寸比例',
    none: '不参与',
    birth: '只在出生时应用',
    drive: '持续应用',
    preserve: '保留当前速度',
    clear: '清除速度',
    group: '仅本组',
    layers: '按碰撞图层',
    relax: '先整理初始密度',
    pressure: '保留初始压力'
};
const descriptor = (key, label, type, defaultValue, extra = {}) => ({
    key,
    label,
    type,
    default: copy(defaultValue),
    ...extra
});
const root = normalizeParticleBinding({emitter: 'schema'});
export const particleProperties = [
    descriptor('world', '物理世界', 'string', 'default'),
    descriptor('liquid', '接入液体', 'string', ''),
    descriptor('mode', '物理模式', 'string', 'scene', {values: ['scene', 'granular', 'fluid']}),
    descriptor('radiusMode', '物理半径方式', 'string', 'fixed', {values: ['fixed', 'size']}),
    descriptor('radiusScale', '尺寸转半径比例', 'number', 0.5, {min: 0.000001, max: 100}),
    descriptor('speedCurve', '速度曲线', 'string', 'birth', {values: ['none', 'birth', 'drive']}),
    descriptor('rotationCurve', '旋转曲线', 'string', 'drive', {values: ['none', 'birth', 'drive']}),
    descriptor('exitVelocity', '退出物理时的速度', 'string', 'preserve', {values: ['preserve', 'clear']}),
    ...[
        ['spacing', '参考间距', 0.1, 1000, '舞台单位'],
        ['mass', '单粒子质量', 1e-6, 1e6, '质量单位'],
        ['radius', '物理碰撞半径', 0.01, 1000, '舞台单位'],
        ['density', '参考密度', 1e-12, 1e6, '质量单位/舞台单位²'],
        ['viscosity', '粘度', 0, 1],
        ['surfaceTension', '表面张力', 0, 1e4],
        ['compliance', '压缩容许度', 0, 1],
        ['initialDensityIterations', '初始化迭代次数', 1, 128],
        ['initialDensityTolerance', '初始化压缩容差', 1e-6, 0.1],
        ['gravityScale', '重力倍率', -100, 100],
        ['damping', '阻尼', 0, 100, '1/秒'],
        ['restitution', '弹性', 0, 1],
        ['restitutionThreshold', '低速不反弹阈值', 0, 1e6, '舞台单位/秒'],
        ['friction', '摩擦', 0, 10],
        ['layer', '碰撞图层', 1, 16],
        ['maximum', '物理点数量上限', 1, 10000],
        ['iterations', '求解迭代次数', 1, 16]
    ].map(([key, label, min, max, unit]) =>
        descriptor('point.' + key, label, 'number', root.point[key], {
            min,
            max,
            ...(unit ? {unit} : {}),
            ...(['layer', 'maximum', 'iterations', 'initialDensityIterations'].includes(key) ? {integer: true} : {})
        })
    ),
    descriptor('point.initialDensityMode', '出生密度处理', 'string', 'relax', {values: ['relax', 'pressure']}),
    descriptor('point.collidesWith', '可碰撞图层', 'layers', 'all'),
    descriptor('point.bidirectional', '对物体产生反作用', 'boolean', true),
    descriptor('point.selfCollision', '粒子相互碰撞', 'boolean', true),
    descriptor('point.collisionScope', '粒子碰撞范围', 'string', 'layers', {values: ['group', 'layers']})
];
export function validateParticlePatch(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('粒子物理配置必须为 JSON 对象');
    const validate = (value, key) => {
        const def = particleProperties.find(d => d.key === key);
        if (!def) throw Error('未知或只读粒子物理参数：' + key);
        if (def.type === 'number') {
            const n = Number(value);
            if (
                typeof value === 'boolean' ||
                value === null ||
                value === '' ||
                !Number.isFinite(n) ||
                n < def.min ||
                n > def.max ||
                (def.integer && !Number.isInteger(n))
            )
                throw Error('粒子物理参数超出范围：' + def.label);
        } else if (def.type === 'boolean' && ![true, false, 'true', 'false', 1, 0, '1', '0'].includes(value))
            throw Error('粒子物理参数需要开启或关闭：' + def.label);
        else if (def.type === 'layers' && value !== 'all') {
            const layers = Array.isArray(value)
                ? value
                : typeof value === 'string'
                  ? value.split(/[,，\s]+/).filter(Boolean)
                  : null;
            if (!layers || layers.some(v => !Number.isInteger(Number(v)) || Number(v) < 1 || Number(v) > 16))
                throw Error('可碰撞图层需要 all 或 1～16 的图层列表');
        } else if (def.type === 'string' && typeof value !== 'string')
            throw Error('粒子物理参数需要文本：' + def.label);
        if (def.values && !def.values.includes(value)) throw Error('粒子物理选项无效：' + def.label);
    };
    for (const [key, value] of Object.entries(patch)) {
        if (key === 'point') {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('point 配置分组无效');
            for (const [k, v] of Object.entries(value)) validate(v, 'point.' + k);
        } else validate(value, key);
    }
    return patch;
}
