import {copy} from './config.js';

const finite = (v, key, min, max) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw Error('软绳外观参数无效：' + key);
    return v;
};
const flag = (v, key) => {
    if (typeof v !== 'boolean') throw Error('软绳开关参数无效：' + key);
    return v;
};
export function ropeAppearance(v = {}) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('软绳外观需要配置对象');
    // 麻绳的颜色：白背景、深色背景上都看得见（原来默认是白的，空白作品里拉一根绳什么都看不到）
    const color = v.color ?? '#c49a62';
    if (!/^#[\da-f]{6}$/i.test(color)) throw Error('软绳颜色需要 #RRGGBB');
    const texture = v.texture ?? '';
    if (typeof texture !== 'string' || texture.length > 24000000) throw Error('软绳纹理来源无效');
    const textureMode = v.textureMode ?? 'repeat',
        cap = v.cap ?? 'round';
    if (!['repeat', 'stretch'].includes(textureMode) || !['round', 'butt'].includes(cap))
        throw Error('软绳纹理或端点模式无效');
    return {
        visible: flag(v.visible ?? true, 'visible'),
        width: finite(v.width ?? 8, 'width', 0.01, 4000),
        color,
        alpha: finite(v.alpha ?? 1, 'alpha', 0, 1),
        texture,
        textureMode,
        textureScale: finite(v.textureScale ?? 32, 'textureScale', 0.01, 1e6),
        cap
    };
}
export function ropeLighting(v = {}) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('软绳光学参数需要配置对象');
    const affectsLayers = copy(v.affectsLayers ?? 'all'),
        layer = finite(v.layer ?? 1, 'layer', 1, 16);
    if (
        !Number.isInteger(layer) ||
        (affectsLayers !== 'all' &&
            (!Array.isArray(affectsLayers) || affectsLayers.some(n => !Number.isInteger(n) || n < 1 || n > 16)))
    )
        throw Error('软绳光源图层无效');
    return {
        receive: flag(v.receive ?? true, 'receive'),
        occlude: flag(v.occlude ?? false, 'occlude'),
        transmission: finite(v.transmission ?? 100, 'transmission', 0, 100),
        glow: finite(v.glow ?? 0, 'glow', 0, 20),
        layer,
        affectsLayers
    };
}
