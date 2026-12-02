import React, {useState} from 'react';
import {LuSearch} from 'react-icons/lu';
import {t, tm} from '@/i18n';

/**
 * 写代码时右栏的「参考」：这一层能用的回调、字段、函数和现成的片段，点一项插到光标处。
 *
 * 代替以前代码框头上的「插入片段」「能用什么」两个下拉：那两个是一长串「名字：说明」挤在一行里的菜单，
 * 看不出哪些是字段、哪些是函数，也看不到片段插进去是什么。这里按类分组，每项写明名字、类型、一句说明；
 * 片段直接把代码摆出来。字段和函数要和引擎对上（代码：script-runtime.js，着色器：shaders.js）。
 */

export interface RefEntry {
    /** 显示的名字（代码字体）。 */
    name: string;
    /** 类型或签名，比如 number、vec2、(p, ctx)。 */
    type?: string;
    desc: string;
    /** 点了插进去的文字。 */
    insert: string;
}

export interface RefSnippet {
    title: string;
    desc: string;
    code: string;
}

interface RefGroup {
    title: string;
    entries?: RefEntry[];
    snippets?: RefSnippet[];
}

const CODE_GROUPS: RefGroup[] = [
    {title: tm('回调函数'), entries: [
        {name: 'onSpawn', type: '(p, ctx)', desc: tm('每颗粒子生成时调用一次'), insert: 'function onSpawn(p, ctx) {\n    \n}\n'},
        {name: 'onUpdate', type: '(p, ctx)', desc: tm('每颗粒子每帧调用'), insert: 'function onUpdate(p, ctx) {\n    \n}\n'},
        {name: 'onCollision', type: '(p, ctx)', desc: tm('粒子与碰撞体接触时调用'), insert: 'function onCollision(p, ctx) {\n    \n}\n'},
        {name: 'onDeath', type: '(p, ctx)', desc: tm('粒子消亡时调用'), insert: 'function onDeath(p, ctx) {\n    \n}\n'}
    ]},
    {title: tm('粒子属性 p'), entries: [
        {name: 'p.x, p.y', type: 'number', desc: tm('位置，相对发射口'), insert: 'p.x'},
        {name: 'p.vx, p.vy', type: 'number', desc: tm('速度（像素 / 秒）'), insert: 'p.vx'},
        {name: 'p.age', type: 'number', desc: tm('已存活时间（秒）'), insert: 'p.age'},
        {name: 'p.life', type: 'number', desc: tm('寿命（秒）'), insert: 'p.life'},
        {name: 'p.progress', type: 'number', desc: tm('寿命进度 0–1，只读'), insert: 'p.progress'},
        {name: 'p.size', type: 'number', desc: tm('大小（像素）'), insert: 'p.size'},
        {name: 'p.rotation, p.spin', type: 'number', desc: tm('旋转角度与角速度（度）'), insert: 'p.rotation'},
        {name: 'p.opacity', type: 'number', desc: tm('不透明度 0–1'), insert: 'p.opacity'},
        {name: 'p.red, p.green, p.blue', type: 'number', desc: tm('颜色分量 0–1'), insert: 'p.red'},
        {name: 'p.color', type: 'string', desc: tm('颜色 #RRGGBB'), insert: 'p.color'},
        {name: 'p.data', type: 'object', desc: tm('自定义数值，最多 16 个'), insert: 'p.data.'},
        {name: 'p.kill()', type: 'void', desc: tm('立即移除这颗粒子'), insert: 'p.kill();'}
    ]},
    {title: tm('上下文 ctx'), entries: [
        {name: 'ctx.dt', type: 'number', desc: tm('本帧时长（秒）'), insert: 'ctx.dt'},
        {name: 'ctx.time', type: 'number', desc: tm('发射器已运行时间（秒）'), insert: 'ctx.time'},
        {name: 'ctx.mouse', type: '{x, y}', desc: tm('鼠标在舞台上的位置'), insert: 'ctx.mouse'},
        {name: 'ctx.params', type: 'object', desc: tm('效果参数'), insert: 'ctx.params.'},
        {name: 'ctx.hit', type: 'object', desc: tm('碰撞信息，仅在 onCollision 中有值'), insert: 'ctx.hit'},
        {name: 'ctx.reason', type: 'string', desc: tm('消亡原因，仅在 onDeath 中有值'), insert: 'ctx.reason'},
        {name: 'ctx.random(min, max)', type: 'number', desc: tm('随机数，默认 0–1'), insert: 'ctx.random()'},
        {name: 'ctx.clamp(v, a, b)', type: 'number', desc: tm('限制在区间内'), insert: 'ctx.clamp(, 0, 1)'},
        {name: 'ctx.lerp(a, b, t)', type: 'number', desc: tm('线性插值'), insert: 'ctx.lerp(, , )'},
        {name: 'ctx.emit(layer, count)', type: 'boolean', desc: tm('在当前粒子位置生成另一层的粒子'), insert: "ctx.emit('', 8)"},
        {name: 'ctx.target(name)', type: '{x, y} | null', desc: tm('某个角色在舞台上的位置'), insert: "ctx.target('')"},
        {name: 'ctx.worldPosition(p)', type: '{x, y}', desc: tm('粒子在舞台上的位置'), insert: 'ctx.worldPosition(p)'}
    ]},
    {title: tm('代码片段'), snippets: [
        {title: tm('正弦摆动'), desc: tm('按存活时间左右摆动'), code: 'function onUpdate(p, ctx) {\n    p.vx += Math.cos(p.age * 6) * 120 * ctx.dt;\n}\n'},
        {title: tm('跟随鼠标'), desc: tm('向鼠标方向加速，距离越远越快'), code: 'function onUpdate(p, ctx) {\n    const at = ctx.worldPosition(p);\n    p.vx += (ctx.mouse.x - at.x) * 3 * ctx.dt;\n    p.vy += (ctx.mouse.y - at.y) * 3 * ctx.dt;\n}\n'},
        {title: tm('远离鼠标'), desc: tm('距离鼠标 80 像素以内时被推开'), code: 'function onUpdate(p, ctx) {\n    const at = ctx.worldPosition(p);\n    const dx = at.x - ctx.mouse.x, dy = at.y - ctx.mouse.y;\n    const d = Math.hypot(dx, dy);\n    if (d < 80 && d > 0) {\n        p.vx += dx / d * 900 * ctx.dt;\n        p.vy += dy / d * 900 * ctx.dt;\n    }\n}\n'},
        {title: tm('按变量着色'), desc: tm('粒子变量 heat 越高越红（变量在「高级」中添加）'), code: 'function onUpdate(p, ctx) {\n    const h = ctx.clamp(p.heat, 0, 1);\n    p.red = 1;\n    p.green = 1 - h * 0.8;\n    p.blue = 1 - h;\n}\n'},
        {title: tm('消亡时迸发'), desc: tm('寿命结束时在「火花」层生成 8 颗'), code: "function onDeath(p, ctx) {\n    if (ctx.reason === 'lifetime') {\n        ctx.emit('火花', 8);\n    }\n}\n"},
        {title: tm('碰撞时变色'), desc: tm('接触碰撞体后变为随机颜色'), code: 'function onCollision(p, ctx) {\n    p.red = ctx.random();\n    p.green = ctx.random();\n    p.blue = ctx.random();\n}\n'}
    ]}
];

const SHADER_GROUPS: RefGroup[] = [
    {title: tm('入口函数'), entries: [
        {name: 'look', type: 'vec4 (Particle p)', desc: tm('返回这颗粒子每个像素的颜色'), insert: 'vec4 look(Particle p) {\n    return p.color;\n}\n'}
    ]},
    {title: tm('粒子字段 p'), entries: [
        {name: 'p.uv', type: 'vec2', desc: tm('方块内位置 0–1'), insert: 'p.uv'},
        {name: 'p.local', type: 'vec2', desc: tm('以中心为原点 -1–1'), insert: 'p.local'},
        {name: 'p.color', type: 'vec4', desc: tm('当前颜色'), insert: 'p.color'},
        {name: 'p.progress', type: 'float', desc: tm('寿命进度 0–1'), insert: 'p.progress'},
        {name: 'p.age, p.life', type: 'float', desc: tm('已存活时间与寿命（秒）'), insert: 'p.age'},
        {name: 'p.seed', type: 'float', desc: tm('每颗粒子固定的随机数 0–1'), insert: 'p.seed'},
        {name: 'p.size', type: 'float', desc: tm('大小（像素）'), insert: 'p.size'},
        {name: 'p.velocity', type: 'vec2', desc: tm('速度'), insert: 'p.velocity'},
        {name: 'p.frame', type: 'float', desc: tm('序列帧编号'), insert: 'p.frame'},
        {name: 'p.custom', type: 'vec4', desc: tm('传给着色器的粒子变量（前 4 个）'), insert: 'p.custom.x'}
    ]},
    {title: tm('内置变量与函数'), entries: [
        {name: 'time', type: 'float', desc: tm('时间（秒）'), insert: 'time'},
        {name: 'param(i)', type: 'float', desc: tm('效果参数，按顺序'), insert: 'param(0)'},
        {name: 'sampleMain(uv)', type: 'vec4', desc: tm('外观中选择的贴图'), insert: 'sampleMain(p.uv)'},
        {name: 'behind(offset)', type: 'vec4', desc: tm('背后的画面，需将混合设为「扭曲」'), insert: 'behind(p.local * distortion)'},
        {name: 'noise(v)', type: 'float', desc: tm('噪声 -1–1'), insert: 'noise(p.local * 3.0)'},
        {name: 'fbm(v)', type: 'float', desc: tm('分形噪声'), insert: 'fbm(p.local * 3.0)'},
        {name: 'voronoi(v)', type: 'float', desc: tm('细胞距离'), insert: 'voronoi(p.local * 3.0)'},
        {name: 'hsv2rgb(c)', type: 'vec3', desc: tm('HSV 转 RGB'), insert: 'hsv2rgb(vec3(0.6, 0.8, 1.0))'},
        {name: 'rgb2hsv(c)', type: 'vec3', desc: tm('RGB 转 HSV'), insert: 'rgb2hsv(p.color.rgb)'},
        {name: 'sdCircle(p, r)', type: 'float', desc: tm('圆形距离场'), insert: 'sdCircle(p.local, 0.5)'},
        {name: 'sdBox(p, size)', type: 'float', desc: tm('矩形距离场'), insert: 'sdBox(p.local, vec2(0.5))'},
        {name: 'sdStar(p, r)', type: 'float', desc: tm('星形距离场'), insert: 'sdStar(p.local, 0.5)'}
    ]}
];

export interface ShaderTemplate {
    id: string;
    name: string;
    code: string;
    blend?: string;
}

/** 模板的名字（引擎 shader-templates.js 里是中文原文；这里标出来给翻译用，按 id 对上）。 */
export const TEMPLATE_NAMES: Record<string, string> = {
    dot: tm('圆点'), texture: tm('贴图'), ring: tm('扩散光环'), rainbow: tm('彩虹'), star: tm('闪烁星'), smoke: tm('烟'), flame: tm('火苗'),
    dissolve: tm('溶解'), plasma: tm('等离子'), bubble: tm('泡泡'), cells: tm('细胞'), haze: tm('热浪'), param: tm('使用效果参数')
};

const matches = (q: string, ...texts: string[]): boolean => !q || texts.some(x => x.toLowerCase().includes(q));

export const CodeReference: React.FC<{
    kind: 'code' | 'shader';
    onInsert: (text: string) => void;
    templates: ShaderTemplate[];
    onTemplate: (tp: ShaderTemplate) => void;
    readOnly?: boolean;
}> = ({kind, onInsert, templates, onTemplate, readOnly}) => {
    const [query, setQuery] = useState('');
    const q = query.trim().toLowerCase();
    const groups = kind === 'shader' ? SHADER_GROUPS : CODE_GROUPS;
    return (
        <div className="ped-ref">
            <label className="ped-ref-search">
                <LuSearch size={14} aria-hidden="true" />
                <input type="search" value={query} placeholder={t('搜索')} aria-label={t('搜索参考')} onChange={e => setQuery(e.currentTarget.value)} />
            </label>
            <div className="ped-ref-body">
                {kind === 'shader' && templates.length ? (
                    <section className="ped-ref-group">
                        <h4>{t('模板')}</h4>
                        <div className="ped-ref-templates">
                            {templates.filter(tp => matches(q, t(TEMPLATE_NAMES[tp.id] ?? tp.name))).map(tp => (
                                <button type="button" key={tp.id} className="ped-ref-template" disabled={readOnly}
                                    title={t('替换为「{name}」模板', {name: t(TEMPLATE_NAMES[tp.id] ?? tp.name)})}
                                    onClick={() => onTemplate(tp)}>{t(TEMPLATE_NAMES[tp.id] ?? tp.name)}</button>
                            ))}
                        </div>
                    </section>
                ) : null}
                {groups.map(g => {
                    const entries = (g.entries ?? []).filter(e => matches(q, e.name, t(e.desc)));
                    const snippets = (g.snippets ?? []).filter(s => matches(q, t(s.title), t(s.desc), s.code));
                    if (!entries.length && !snippets.length) {
                        return null;
                    }
                    return (
                        <section className="ped-ref-group" key={g.title}>
                            <h4>{t(g.title)}</h4>
                            {entries.map(e => (
                                <button type="button" key={e.name} className="ped-ref-entry" disabled={readOnly}
                                    title={t('插入到光标处')} onClick={() => onInsert(e.insert)}>
                                    <span className="ped-ref-sig">
                                        <code>{e.name}</code>
                                        {e.type ? <span className="ped-ref-type">{e.type}</span> : null}
                                    </span>
                                    <span className="ped-ref-desc">{t(e.desc)}</span>
                                </button>
                            ))}
                            {snippets.map(s => (
                                <div className="ped-ref-snippet" key={s.title}>
                                    <div className="ped-ref-snippet-head">
                                        <span className="ped-ref-snippet-title">{t(s.title)}</span>
                                        <button type="button" className="ped-ref-insert" disabled={readOnly} onClick={() => onInsert(`\n${s.code}`)}>{t('插入')}</button>
                                    </div>
                                    <span className="ped-ref-desc">{t(s.desc)}</span>
                                    <pre className="ped-ref-code">{s.code.trim()}</pre>
                                </div>
                            ))}
                        </section>
                    );
                })}
            </div>
        </div>
    );
};
