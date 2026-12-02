/**
 * 粒子编辑器读写的那份「效果」，和对它的全部改法。界面只通过这个文件碰数据。
 *
 * 形状是粒子扩展的效果文档（gandi-engine/packages/particles 的 effect-doc.js）：
 *
 *   {id, name, rev, params, vars, code, main, layers: [层]}
 *
 * 每一层是一份扁平配置；没有「模块栈」：单项的字段是中性值就等于没用，一列的东西（定时爆发、力场、子粒子、
 * 变化）每条自己带 `on`，数组顺序就是先后。「变成另一层」是子粒子里时机为 `life`、带 `become` 的一条。
 *
 * 这里全是纯函数，不碰 React，也不碰控制器（控制器在 api.ts）。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Any = any;

export interface EffectParam {
    id: string;
    name: string;
    type: 'number' | 'color' | 'bool';
    default: Any;
    min?: number;
    max?: number;
    step?: number;
}

export interface EffectVar {
    id: string;
    name: string;
    default: number;
    shader: boolean;
}

export interface Layer {
    id: string;
    name: string;
    [key: string]: Any;
}

export interface Effect {
    id: string;
    name: string;
    folder?: string;
    rev: number;
    builtin?: boolean;
    params: EffectParam[];
    vars: EffectVar[];
    code: Record<string, {name: string; code: string}>;
    main: string;
    layers: Layer[];
    description?: string;
    tags?: string;
    thumbTime?: number;
    [key: string]: Any;
}

export type KidWhen = 'death' | 'collision' | 'birth' | 'interval' | 'distance' | 'life';

export interface Kid {
    id: string;
    on: boolean;
    when: KidWhen;
    at?: number;
    unit?: 'life' | 'seconds';
    every?: number;
    target: string;
    count: number;
    become?: boolean;
    probability: number;
    inheritVelocity: number;
    inheritColor: boolean;
    inheritSize: boolean;
    inheritVars: boolean;
    notify: string;
}

export const LIMITS = {layers: 16, params: 16, vars: 16, bursts: 16, forces: 16, kids: 16, setters: 32, code: 32, stops: 16, sources: 16};

/* ---- 小工具 ------------------------------------------------------------------ */

export const clone = <T, >(v: T): T => JSON.parse(JSON.stringify(v));

export const getPath = (obj: Any, path: string): Any =>
    path.split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);

/** 不改原对象：沿路径一层层浅拷贝。 */
export const setPath = <T, >(obj: T, path: string, value: unknown): T => {
    const keys = path.split('.');
    const out: Any = Array.isArray(obj) ? [...(obj as Any)] : {...(obj as Any)};
    let at = out;
    for (const k of keys.slice(0, -1)) {
        at[k] = Array.isArray(at[k]) ? [...at[k]] : {...(at[k] ?? {})};
        at = at[k];
    }
    at[keys[keys.length - 1]] = value;
    return out;
};

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const fmt = (n: number): string => String(Math.round(Number(n) * 100) / 100);

/** 起一个不撞的 id / 名字：base、base2、base3… */
export const uniqueId = (base: string, taken: Iterable<string>): string => {
    const set = new Set(taken);
    const stem = base.replace(/[^A-Za-z0-9_\-一-鿿]/g, '').slice(0, 36) || 'x';
    let id = stem;
    let n = 2;
    while (set.has(id)) {
        id = `${stem}${n++}`;
    }
    return id;
};

export const uniqueName = (base: string, taken: Iterable<string>): string => {
    const set = new Set(taken);
    let name = base;
    let n = 2;
    while (set.has(name)) {
        name = `${base} ${n++}`;
    }
    return name;
};

/* ---- 中性值：一个字段是这个值就等于没用 ---------------------------------------- */

const FLAT = [[0, 1], [1, 1]];
const WHITE = [[0, '#ffffff'], [1, '#ffffff']];

/** 字段路径 → 不起作用的值。「更多」的摘要、「恢复默认」、「这一层出不出粒子」都问它。 */
export const NEUTRAL: Record<string, unknown> = {
    rate: 0, burst: 0, burstEven: false, spawnDistance: 0, duration: 0, prewarm: 0,
    'shape.type': 'point', 'shape.edge': false, 'shape.followCamera': false, 'shape.orient': 'none', 'shape.takeColor': false, 'shape.closed': false,
    'environment.recycle': false, space: 'world',
    'motion.gravityX': 0, 'motion.gravityY': 0, 'motion.windX': 0, 'motion.windY': 0, 'motion.drag': 0, 'motion.noise': 0,
    'curves.size': FLAT, 'curves.alpha': FLAT, 'curves.speed': FLAT, 'curves.rotation': [[0, 0], [1, 0]], 'curves.color': WHITE,
    'collision.on': false, 'physics.on': false,
    'appearance.blend': 'alpha', 'appearance.orient': 'fixed', 'appearance.aspect': 1, 'appearance.shader.on': false,
    'trail.mode': 'none', 'lighting.emission': 0, 'lighting.illuminate': 0, spin: [0, 0]
};

/** 空白层的数（控制器的 blankLayer 给的就是这些）：「恢复默认」回到这里。 */
export const BLANK: Record<string, unknown> = {
    rate: 30, burst: 0, life: [1, 1.5], speed: [40, 80], direction: 0, spread: 40, size: [8, 14], rotation: [0, 360], spin: [0, 0],
    maximum: 1000, seed: 12345, 'shape.width': 80, 'shape.height': 80, 'motion.frequency': 1,
    'collision.radius': 2, 'collision.restitution': 0.7, 'collision.pierce': 1, 'lighting.radius': 120, 'lighting.receive': true,
    'trail.spacing': 8, 'trail.width': 8, 'trail.lifetime': 0.6, 'trail.segments': 10, 'trail.breakDistance': 200,
    'appearance.stretch': 0.02, 'appearance.distort': 16, 'appearance.columns': 1, 'appearance.rows': 1, 'appearance.fps': 12,
    'environment.margin': 160, 'environment.delay': 0.5
};

export const defaultOf = (path: string): unknown => (path in NEUTRAL ? NEUTRAL[path] : BLANK[path]);

export const isNeutral = (layer: Layer, path: string): boolean => {
    const v = getPath(layer, path);
    return v === undefined || same(v, NEUTRAL[path]);
};

/** 曲线是平的：这个数在一生里不变。 */
export const isFlat = (points: [number, number][] | undefined): boolean =>
    !points || points.every(p => Math.abs(p[1] - points[0][1]) < 1e-6);

export const isPlainColour = (stops: [number, string][] | undefined): boolean =>
    !stops || stops.every(s => s[1].toLowerCase() === stops[0][1].toLowerCase());

/* ---- 层和层的关系 -------------------------------------------------------------- */

export const layerOf = (effect: Effect, id: string): Layer | undefined => effect.layers.find(l => l.id === id);

export const kidsOf = (layer: Layer): Kid[] => (layer.events as Kid[] | undefined) ?? [];

/** 谁生了谁：子层 id → 父层 id 和那一条。成环的那条不算。 */
export const parentsOf = (effect: Effect): Map<string, {parent: string; kid: Kid}> => {
    const parent = new Map<string, {parent: string; kid: Kid}>();
    for (const l of effect.layers) {
        for (const k of kidsOf(l)) {
            // 关着的那条也算：关掉只是这一阵不生，层还是挂在它下面
            if (k.target && k.target !== l.id && !parent.has(k.target) && effect.layers.some(x => x.id === k.target)) {
                parent.set(k.target, {parent: l.id, kid: k});
            }
        }
    }
    for (const [kid] of [...parent]) {
        const seen = new Set<string>();
        let at: string | undefined = kid;
        while (at && parent.has(at)) {
            if (seen.has(at)) {
                parent.delete(kid);
                break;
            }
            seen.add(at);
            at = parent.get(at)?.parent;
        }
    }
    return parent;
};

export interface TreeRow {
    layer: Layer;
    depth: number;
    origin: {parent: Layer; kid: Kid} | null;
}

/** 左卡片的次序：自己发的层按效果里的顺序，被生出来的层紧跟在生它的那层下面。 */
export const treeOrder = (effect: Effect): TreeRow[] => {
    const parent = parentsOf(effect);
    const out: TreeRow[] = [];
    const seen = new Set<string>();
    const visit = (layer: Layer, depth: number): void => {
        if (seen.has(layer.id) || depth > 4) {
            return;
        }
        seen.add(layer.id);
        const from = parent.get(layer.id);
        const p = from ? layerOf(effect, from.parent) : undefined;
        out.push({layer, depth, origin: from && p ? {parent: p, kid: from.kid} : null});
        for (const kid of effect.layers) {
            if (parent.get(kid.id)?.parent === layer.id) {
                visit(kid, depth + 1);
            }
        }
    };
    for (const l of effect.layers) {
        if (!parent.has(l.id)) {
            visit(l, 0);
        }
    }
    for (const l of effect.layers) {
        visit(l, 0);
    }
    return out;
};

/** 这一层自己发不发。 */
export const emitsByItself = (layer: Layer): boolean =>
    Number(layer.rate) > 0 || Number(layer.burst) > 0 || Number(layer.spawnDistance) > 0 ||
    ((layer.bursts as Any[] | undefined) ?? []).some(b => b.on !== false && Number(b.count) > 0) ||
    ((layer.trail as Any)?.mode ?? 'none') !== 'none';

/** 这一层现在出不出粒子（自己不发、也没人生它）。 */
export const emitsNothing = (effect: Effect, layer: Layer): boolean =>
    !emitsByItself(layer) && !parentsOf(effect).has(layer.id);

/** 每一层都不是一直发：只有爆发，或者有时长且不循环。控制器的 isFinite 没有时用它。 */
export const endsByItself = (effect: Effect): boolean => {
    const parent = parentsOf(effect);
    const own = effect.layers.filter(l => !parent.has(l.id) || emitsByItself(l));
    const lasting = (l: Layer): boolean => {
        const timed = Number(l.duration) > 0 && l.loop === false;
        const continuous = Number(l.rate) > 0 || Number(l.spawnDistance) > 0 || ((l.trail as Any)?.mode ?? 'none') !== 'none' ||
            ((l.bursts as Any[] | undefined) ?? []).some(b => b.on !== false && Number(b.cycles) === 0);
        return continuous && !timed;
    };
    return own.length > 0 && !own.some(lasting) && own.some(l => emitsByItself(l));
};

/*
 * 被别的层生出来的层自己不发时，引擎要一个「只由事件生成」的标记才不会把它当成一直发的；
 * 界面上没有这个开关，每次改完按「有没有人生我、我自己发不发」推一遍。
 */
export const tidy = (effect: Effect): Effect => {
    const parent = parentsOf(effect);
    let changed = false;
    const layers = effect.layers.map(l => {
        const only = parent.has(l.id) && !(Number(l.rate) > 0) && !(Number(l.burst) > 0) && !(Number(l.spawnDistance) > 0) &&
            !((l.bursts as Any[] | undefined) ?? []).some(b => b.on !== false);
        if (Boolean(l.eventOnly) === only) {
            return l;
        }
        changed = true;
        return {...l, eventOnly: only};
    });
    const main = effect.layers.some(l => l.id === effect.main) ? effect.main : effect.layers[0]?.id ?? '';
    return changed || main !== effect.main ? {...effect, layers, main} : effect;
};

/* ---- 改效果 -------------------------------------------------------------------- */

export const patchLayer = (effect: Effect, id: string, patch: Record<string, unknown>): Effect => ({
    ...effect,
    layers: effect.layers.map(l => {
        if (l.id !== id) {
            return l;
        }
        let next = l;
        for (const [path, value] of Object.entries(patch)) {
            next = setPath(next, path, value);
        }
        return next;
    })
});

export const addLayer = (effect: Effect, layer: Layer, after?: string): Effect => {
    const layers = [...effect.layers];
    const at = after ? layers.findIndex(l => l.id === after) : -1;
    layers.splice(at < 0 ? layers.length : at + 1, 0, layer);
    return {...effect, layers};
};

export const removeLayer = (effect: Effect, id: string): Effect => {
    if (effect.layers.length <= 1) {
        return effect;
    }
    // 指着它的子粒子改成「不生成」，别留一条指向不存在的层；「变成它」的那条没有东西可变了，直接去掉
    const layers = effect.layers.filter(l => l.id !== id).map(l => (kidsOf(l).some(k => k.target === id) ?
        {...l, events: kidsOf(l).filter(k => !(k.when === 'life' && k.target === id)).map(k => (k.target === id ? {...k, target: ''} : k))} : l));
    return {...effect, layers, main: effect.main === id ? layers[0].id : effect.main};
};

export const duplicateLayer = (effect: Effect, id: string, name: string): {effect: Effect; id: string} | null => {
    const src = layerOf(effect, id);
    if (!src || effect.layers.length >= LIMITS.layers) {
        return null;
    }
    const copyId = uniqueId(`${id}_copy`, effect.layers.map(l => l.id));
    return {effect: addLayer(effect, {...clone(src), id: copyId, name}, id), id: copyId};
};

/** 把 id 挪到 before 前面（before 为空 = 最后）。 */
export const reorderLayer = (effect: Effect, id: string, before: string): Effect => {
    if (id === before) {
        return effect;
    }
    const moving = layerOf(effect, id);
    const rest = effect.layers.filter(l => l.id !== id);
    const at = before ? rest.findIndex(l => l.id === before) : rest.length;
    if (!moving || at < 0) {
        return effect;
    }
    rest.splice(at, 0, moving);
    return {...effect, layers: rest};
};

export const shiftLayer = (effect: Effect, id: string, by: number): Effect => {
    const i = effect.layers.findIndex(l => l.id === id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= effect.layers.length) {
        return effect;
    }
    const layers = [...effect.layers];
    [layers[i], layers[j]] = [layers[j], layers[i]];
    return {...effect, layers};
};

/** 被生出来的那一层刚建时的样子：自己不发，一小撮往四周散、越飞越小越淡。 */
export const childLayer = (id: string, name: string, at: {x: number; y: number}, blank: Record<string, unknown>): Layer => ({
    ...clone(blank), id, name, x: at.x, y: at.y, rate: 0, burst: 0, eventOnly: true,
    life: [0.4, 0.8], speed: [40, 90], spread: 360, size: [4, 7],
    curves: {...clone((blank.curves as Any) ?? {}), alpha: [[0, 1], [1, 0]], size: [[0, 1], [1, 0.2]]}
});

export const newKid = (id: string, when: KidWhen, target: string): Kid => ({
    id, on: true, when, target, count: when === 'life' ? 1 : 8, probability: 1, every: when === 'distance' ? 20 : 0.5,
    at: 0.7, unit: 'life', become: when === 'life',
    inheritVelocity: when === 'death' ? 0.3 : when === 'life' ? 0.5 : 0, inheritColor: false, inheritSize: false, inheritVars: true, notify: ''
});

/**
 * 给一层加一种子粒子：新建一层挂在它下面，再加一条指向它的事件。返回新效果、那一条和那一层的 id。
 */
export const addKid = (effect: Effect, parentId: string, when: KidWhen, names: {layer: string}, blank: Record<string, unknown>):
{effect: Effect; kidId: string; layerId: string} | null => {
    const parent = layerOf(effect, parentId);
    if (!parent || effect.layers.length >= LIMITS.layers || kidsOf(parent).length >= LIMITS.kids) {
        return null;
    }
    const layerId = uniqueId('layer', effect.layers.map(l => l.id));
    // 「变成」一层只有一条，引擎里它的 id 是固定的（补字段回来也是这个 id，展开着的那一项才不会合上）
    if (when === 'life' && kidsOf(parent).some(k => k.when === 'life')) {
        return null;
    }
    const kidId = when === 'life' ? 'become' : uniqueId(`kid${kidsOf(parent).length + 1}`, kidsOf(parent).map(k => k.id));
    const layer = childLayer(layerId, names.layer, {x: Number(parent.x) || 0, y: Number(parent.y) || 0}, blank);
    const kid = newKid(kidId, when, layerId);
    let next = addLayer(effect, layer, parentId);
    next = patchLayer(next, parentId, {events: [...kidsOf(parent), kid]});
    return {effect: next, kidId, layerId};
};

/* ---- 一个数从哪来 -------------------------------------------------------------- */

/** 能写式子 / 随发射器时间变的那 16 项（引擎的 EXPR_PATHS / MODULATE_PATHS）。 */
export const SOURCE_PATHS = ['rate', 'speed', 'life', 'size', 'direction', 'spread', 'rotation', 'spin', 'motion.gravityX', 'motion.gravityY',
    'motion.windX', 'motion.windY', 'motion.drag', 'motion.noise', 'shape.width', 'shape.height'];
/** 出生时定下的几项：式子里能用 p（每颗粒子算一次）。 */
export const BIRTH_PATHS = ['life', 'speed', 'size', 'rotation', 'spin'];

export interface Bind {
    param: string;
    scale: number;
}

export interface Modulate {
    path: string;
    keys: [number, number][];
    mode: 'set' | 'mul';
    cycle: number;
    repeat: boolean;
}

export type Source = {kind: 'value'} | {kind: 'param'; bind: Bind} | {kind: 'expr'; expr: string} | {kind: 'time'; mod: Modulate};

export const sourceOf = (layer: Layer, path: string): Source => {
    const expr = (layer.exprs as Record<string, string> | undefined)?.[path];
    if (expr) {
        return {kind: 'expr', expr};
    }
    const bind = (layer.bind as Record<string, Bind> | undefined)?.[path];
    if (bind) {
        return {kind: 'param', bind};
    }
    const mod = ((layer.modulate as Modulate[] | undefined) ?? []).find(m => m.path === path);
    return mod ? {kind: 'time', mod} : {kind: 'value'};
};

/** 换来源：三种互斥（式子、参数、随时间），传 null 就回到一个数。 */
export const setSource = (layer: Layer, path: string, next: Source): Layer => {
    const bind = {...((layer.bind as Record<string, Bind>) ?? {})};
    const exprs = {...((layer.exprs as Record<string, string>) ?? {})};
    let modulate = ((layer.modulate as Modulate[]) ?? []).filter(m => m.path !== path);
    delete bind[path];
    delete exprs[path];
    if (next.kind === 'param') {
        bind[path] = next.bind;
    } else if (next.kind === 'expr') {
        exprs[path] = next.expr;
    } else if (next.kind === 'time') {
        modulate = [...modulate, next.mod];
    }
    return {...layer, bind, exprs, modulate};
};

/*
 * 参数的名字。积木按名字找参数（同名 = 同一个旋钮），所以一个效果里不许重名；发射器上本来就有的那五项
 * 和「粒子数」在积木的同一个下拉里，参数也不许叫这些。
 */
const RESERVED_NAMES = ['数量', '大小', '颜色', '方向', '不透明度', '粒子数', 'amount', 'size', 'color', 'direction', 'opacity', 'count']; // @i18n-ignore 拿来比的，不是给人看的
/** 一行的名字正好撞了保留字时，自动起名换成这个。 */
const NAME_ALIAS: Record<string, string> = {大小: '粒子大小', 颜色: '主色', 方向: '发射方向', 数量: '发射量', 不透明度: '浓淡'}; // @i18n-ignore 参数的名字是作品里的数据

export const paramNameProblem = (effect: Effect, name: string, selfId?: string): 'empty' | 'reserved' | 'taken' | null => {
    const clean = name.trim();
    if (!clean) {
        return 'empty';
    }
    if (RESERVED_NAMES.includes(clean.toLowerCase())) {
        return 'reserved';
    }
    return effect.params.some(p => p.id !== selfId && p.name === clean) ? 'taken' : null;
};

/** 给新参数起一个能用的名字：避开保留字和已有的。 */
export const freeParamName = (effect: Effect, base: string): string => {
    const stem = (NAME_ALIAS[base] ?? base).trim() || 'p';
    let name = stem;
    // 保留字不分大小写（英文界面下行名是 Size，积木里那一项是 size）
    for (let n = 2; paramNameProblem(effect, name) !== null; n++) {
        name = `${stem} ${n}`;
    }
    return name;
};

/** 一个参数挂在哪些格子上。 */
export const usesOfParam = (effect: Effect, paramId: string): {layer: Layer; path: string; bind: Bind}[] =>
    effect.layers.flatMap(layer => Object.entries((layer.bind as Record<string, Bind>) ?? {})
        .filter(([, b]) => b.param === paramId).map(([path, bind]) => ({layer, path, bind})));

export const removeParam = (effect: Effect, paramId: string): Effect => ({
    ...effect,
    params: effect.params.filter(p => p.id !== paramId),
    layers: effect.layers.map(l => {
        const bind = Object.fromEntries(Object.entries((l.bind as Record<string, Bind>) ?? {}).filter(([, b]) => b.param !== paramId));
        return {...l, bind};
    })
});

/* ---- 小图标：这一层的一颗粒子，放大了画 ------------------------------------------ */

/** 给缩略图用的一个临时效果：只放一颗、不动、不变，样子和颜色是这一层的。 */
export const iconEffect = (layer: Partial<Layer>): Effect => {
    const look = clone((layer.appearance as Any) ?? {});
    look.shader = {on: false, code: ''};
    look.orient = 'fixed';
    const stops = ((layer.curves as Any)?.color ?? WHITE) as [number, string][];
    const mid = stops[Math.min(stops.length - 1, Math.max(0, Math.round((stops.length - 1) * 0.35)))][1];
    const big = look.source ? 56 : 46;
    return {
        id: `icon-${look.primitive ?? ''}-${look.source ? String(look.source).slice(-24) : ''}-${look.aspect ?? 1}-${mid}`, name: 'icon', rev: 0, params: [], vars: [], code: {}, main: 'i',
        layers: [{id: 'i', name: 'i', x: 0, y: 0, rate: 0, burst: 1, loop: false, life: [30, 30], speed: [0, 0], spread: 0, direction: 0,
            size: [big, big], rotation: [0, 0], spin: [0, 0], maximum: 4, appearance: look,
            curves: {alpha: FLAT, size: FLAT, speed: FLAT, rotation: [[0, 0], [1, 0]], color: [[0, mid], [1, mid]]}, lighting: {emission: 0, illuminate: 0}}]
    };
};

/* ---- 渐变 ---------------------------------------------------------------------- */

export const gradientCss = (stops: [number, string][]): string => (stops.length > 1 ?
    `linear-gradient(90deg, ${stops.map(([at, c]) => `${c} ${Math.round(at * 100)}%`).join(', ')})` :
    `linear-gradient(90deg, ${stops[0]?.[1] ?? '#ffffff'}, ${stops[0]?.[1] ?? '#ffffff'})`);

/** 「每颗随机」的那条变化（出生时、颜色、在渐变里随机取）。 */
export const randomColourSetter = (layer: Layer): Any | undefined =>
    ((layer.setters as Any[] | undefined) ?? []).find(s => s.stage === 'init' && s.target === 'color' && s.source?.mode === 'gradient' && s.source?.over === 'random');
