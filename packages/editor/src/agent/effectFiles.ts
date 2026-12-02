/**
 * 粒子效果拆成文件，给 CLI 读写（发射器挂在哪儿是装配文件的事，见 rigFiles 的 粒子.json）。
 *
 *   /粒子效果/<名字>~<id>/效果.json          层、参数、变量（不含代码；层里只列和空白层不同的字段）
 *   /粒子效果/<名字>~<id>/着色器/<层 id>.glsl  这一层的外观着色器：vec4 look(Particle p)
 *   /粒子效果/<名字>~<id>/代码/<模块 id>.js    运动代码模块：onSpawn / onUpdate / onCollision / onDeath
 *   /粒子效果/模板.json                        能复制的内置效果和示例（新建时写 {"from": id}）
 *   /粒子效果/着色器模板/<id>.glsl             着色器的起手模板（只读）
 *
 * 新建：写一份 /粒子效果/<新名字>/效果.json（可以只写 {"from": "fire"}），落在 <新名字>~<id> 下。
 * 写着色器、代码之前先过扩展自己的检查（着色器在离屏 WebGL 上真编一次），有错整份不写，错误带行号。
 * 写入走粒子控制器的效果接口（updateEffect）：版本号加一，用它的发射器下一帧按新的重建。
 */
import {FileError, type FileSource, type CommitGuard} from './virtualFiles';
import {segment} from './scenePaths';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export const EFFECTS_ROOT = '/粒子效果'; // @i18n-ignore virtual path
const DOC_FILE = '效果.json'; // @i18n-ignore virtual path
const SHADER_DIR = '着色器'; // @i18n-ignore virtual path
const CODE_DIR = '代码'; // @i18n-ignore virtual path
const TEMPLATES_FILE = `${EFFECTS_ROOT}/模板.json`; // @i18n-ignore virtual path
const SHADER_TEMPLATE_DIR = `${EFFECTS_ROOT}/着色器模板`; // @i18n-ignore virtual path
const MODULE_ID = /^[A-Za-z0-9_-]{1,40}$/;
const LAYER_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** 效果文档顶层能写的键（effect-doc.js 的形状）；id、rev、v 由控制器管。 */
const DOC_KEYS = ['name', 'folder', 'description', 'tags', 'thumbTime', 'params', 'vars', 'main', 'layers'];

/** 粒子控制器（没装粒子扩展就是 null）。和 rigFiles 一样就地取，不依赖 particles/store。 */
const controller = (): Any | null => {
    try {
        const c = (window as Any).__engine?.vm?.runtime?.[Symbol.for('gandi.fx.v1')]?.getCapability?.('particles') ?? null;
        return c && typeof c.updateEffect === 'function' && typeof c.listEffects === 'function' ? c : null;
    } catch {
        return null;
    }
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const plain = (value: unknown): value is Record<string, Any> =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const dirOf = (doc: Any): string => `${EFFECTS_ROOT}/${segment(String(doc.name || doc.id))}~${doc.id}`;

/** 空白层：读的时候只列和它不同的字段，写的时候没写的字段用它。 */
const blankLayer = (c: Any): Record<string, Any> => {
    try {
        const {id: _id, name: _name, ...rest} = c.newLayer() as Record<string, Any>;
        return rest;
    } catch {
        return {};
    }
};

/** 层写进 效果.json 的样子：着色器的源码去 .glsl，只留开关；和空白层相同的字段不列。 */
const layerView = (layer: Record<string, Any>, blank: Record<string, Any>): Record<string, Any> => {
    const out: Record<string, Any> = {};
    for (const [key, value] of Object.entries(layer)) {
        if (key !== 'id' && key !== 'name' && same(value, blank[key])) continue;
        out[key] = value;
    }
    const appearance = layer.appearance;
    if (plain(appearance)) {
        const shader = plain(appearance.shader) ? appearance.shader : {on: false, code: ''};
        const view: Record<string, Any> = {};
        for (const [key, value] of Object.entries(appearance)) {
            if (key === 'shader') continue;
            if (!same(value, blank.appearance?.[key])) view[key] = value;
        }
        if (shader.on || shader.code) view.shader = {on: Boolean(shader.on)};
        if (Object.keys(view).length) out.appearance = view;
        else delete out.appearance;
    }
    return out;
};

const docView = (c: Any, doc: Any): Record<string, Any> => {
    const blank = blankLayer(c);
    const value: Record<string, Any> = {id: doc.id, name: doc.name};
    for (const key of DOC_KEYS) {
        if (key === 'name' || key === 'layers') continue;
        const v = doc[key];
        if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
        value[key] = v;
    }
    value.layers = (doc.layers ?? []).map((layer: Any) => layerView(layer, blank));
    return value;
};

const HELP = [
    'A particle effect. layers: up to 16, each one emitter config (fields not listed keep the blank-layer default; read a template with from to see real values).',
    `Shader code is not in this file: ${SHADER_DIR}/<layer id>.glsl next to it (write that file to add or replace a layer's shader; appearance.shader.on turns it on or off).`,
    `Motion code modules are ${CODE_DIR}/<module id>.js; a layer runs one with "script": {"id": "<module id>", "on": true}.`,
    'Attach the effect to a sprite in <sprite>/装配/<object>/粒子.json (effect: this id), or place it in the scene in <stage>/场景设置/粒子.json.' // @i18n-ignore virtual path
];

const dumpDoc = (c: Any, doc: Any): string => JSON.stringify({$help: HELP, value: docView(c, doc)}, null, 2) + '\n';

const parseJson = (text: string, path: string): Record<string, Any> => {
    let parsed: Any;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new FileError('E_JSON', 'Effect files are JSON', path);
    }
    if (plain(parsed) && 'value' in parsed) parsed = parsed.value;
    if (!plain(parsed)) throw new FileError('E_EFFECT', 'An effect file is a JSON object', path);
    return parsed;
};

/**
 * 效果.json 的内容 + 现在的文档 → 一份完整的新文档。
 * 着色器源码、代码模块不在 效果.json 里，从现在的文档里按层 id / 模块 id 接过来。
 */
const mergeDoc = (c: Any, current: Any, input: Record<string, Any>, path: string): Any => {
    const errors: string[] = [];
    for (const key of Object.keys(input)) {
        if (key === 'id' || key === 'from' || key === '$help') continue;
        if (!DOC_KEYS.includes(key)) errors.push(`${key}: unknown field (allowed: ${DOC_KEYS.join(', ')})`);
    }
    if (input.id !== undefined && input.id !== current.id) errors.push(`id: is ${current.id}; the id comes from the folder and cannot change`);
    const layersIn = input.layers === undefined ? null : input.layers;
    if (layersIn !== null && (!Array.isArray(layersIn) || !layersIn.length || layersIn.length > 16)) {
        errors.push('layers: 1–16 layers');
    }
    const ids = new Set<string>();
    if (Array.isArray(layersIn)) {
        layersIn.forEach((layer: Any, i: number) => {
            if (!plain(layer)) { errors.push(`layers[${i}]: must be an object`); return; }
            if (layer.id !== undefined && (typeof layer.id !== 'string' || !LAYER_ID.test(layer.id))) {
                errors.push(`layers[${i}].id: letters, digits, _ and -, at most 40`);
            }
            if (typeof layer.id === 'string') {
                if (ids.has(layer.id)) errors.push(`layers[${i}].id: "${layer.id}" is used twice`);
                ids.add(layer.id);
            }
            const script = layer.script;
            if (script !== undefined && !(plain(script) && typeof (script.id ?? '') === 'string')) {
                errors.push(`layers[${i}].script: {"id": "<module id>", "on": true}`);
            } else if (plain(script) && script.id && !(current.code ?? {})[script.id]) {
                errors.push(`layers[${i}].script.id: no module "${script.id}"; write ${CODE_DIR}/${script.id}.js first`);
            }
        });
    }
    if (errors.length) throw new FileError('E_EFFECT', errors.slice(0, 12).join('\n'), path);

    const blank = blankLayer(c);
    const next: Any = {...clone(current)};
    for (const key of DOC_KEYS) {
        if (key === 'layers') continue;
        if (key in input) next[key] = clone(input[key]);
    }
    if (Array.isArray(layersIn)) {
        const before = new Map<string, Any>((current.layers ?? []).map((l: Any) => [l.id, l]));
        next.layers = layersIn.map((layer: Any, i: number) => {
            const id = typeof layer.id === 'string' ? layer.id : i === 0 ? 'main' : `layer${i + 1}`;
            const old = before.get(id);
            const merged: Any = {...clone(blank), ...clone(layer), id, name: layer.name ?? old?.name ?? id};
            const oldShader = old?.appearance?.shader;
            const shaderIn = layer.appearance?.shader;
            merged.appearance = {...clone(blank.appearance ?? {}), ...clone(layer.appearance ?? {})};
            merged.appearance.shader = {
                on: plain(shaderIn) && 'on' in shaderIn ? Boolean(shaderIn.on) : Boolean(oldShader?.on),
                code: String(oldShader?.code ?? '')
            };
            return merged;
        });
        if (!next.layers.some((l: Any) => l.id === next.main)) next.main = next.layers[0].id;
    }
    return next;
};

/** 写回控制器之前：规范化，再报出被扔掉 / 夹过的字段，免得 AI 以为写进去了。 */
const commitDoc = (c: Any, id: string, next: Any, path: string, commitGuard?: CommitGuard): Any => {
    let normalized: Any;
    try {
        normalized = c.normalizeEffect({...next, id});
    } catch (error) {
        throw new FileError('E_EFFECT', String((error as Error)?.message ?? error), path);
    }
    commitGuard?.();
    try {
        c.updateEffect(id, normalized);
    } catch (error) {
        throw new FileError('E_EFFECT', String((error as Error)?.message ?? error), path);
    }
    commitGuard?.committed();
    return normalized;
};

/** 着色器：先在离屏 WebGL 上编一次，编不过整份不写。 */
const checkShader = (c: Any, code: string, path: string): void => {
    if (code.length > 8192) throw new FileError('E_SHADER', 'Shader source is at most 8 KB', path);
    const result = c.checkShader?.(code);
    if (result && result.ok === false) {
        const lines = (result.problems ?? []).slice(0, 10).map((p: Any) => `line ${p.line ?? '?'}: ${p.message ?? p}`);
        throw new FileError('E_SHADER', lines.join('\n') || 'Shader does not compile', path, {problems: result.problems});
    }
    if (result?.quarantined) {
        throw new FileError('E_SHADER', 'This exact shader was disabled on this device before (GPU error or too slow); change it and write again', path);
    }
};

const checkModule = (c: Any, id: string, code: string, path: string): void => {
    if (code.length > 32768) throw new FileError('E_SCRIPT', 'Code is at most 32768 characters', path);
    const result = c.checkModule?.({id, name: id, code});
    if (result && result.ok === false) {
        throw new FileError('E_SCRIPT', `line ${result.line ?? 1}, column ${result.column ?? 1}: ${result.error}`, path,
            {line: result.line, column: result.column});
    }
};

const effectOf = (c: Any, id: string, path: string): Any => {
    const doc = c.effect(id);
    if (!doc || doc.builtin) throw new FileError('E_NOT_FOUND', `No effect ${id} in this project`, path);
    return doc;
};

/** 作品里的效果、模板清单、着色器模板。guard 检查能不能写（协作权限、正在进入协作）。 */
export const effectSources = (guard: () => void): FileSource[] => {
    const c = controller();
    if (!c) return [];
    const sources: FileSource[] = [];
    sources.push({id: 'effects:templates', path: TEMPLATES_FILE, kind: 'effect', canWrite: () => false,
        get: () => JSON.stringify({
            $help: `Copy one into a new effect: write ${EFFECTS_ROOT}/<new name>/${DOC_FILE} as {"from": "<id>", "name": "…"}.`,
            builtin: (c.builtinEffects?.() ?? []).map((d: Any) => ({id: d.id, name: d.name, ...(d.description ? {description: d.description} : {})})),
            examples: (c.exampleEffects?.() ?? []).map((d: Any) => ({id: d.id, name: d.name, ...(d.description ? {description: d.description} : {})}))
        }, null, 2) + '\n',
        stamp: () => 'templates'});
    for (const t of c.shaderTemplates?.() ?? []) {
        sources.push({id: `effects:shader-template:${t.id}`, path: `${SHADER_TEMPLATE_DIR}/${t.id}.glsl`, kind: 'effect',
            canWrite: () => false, get: () => `// ${t.name}: ${t.description}${t.blend ? ` (blend: ${t.blend})` : ''}\n${t.code}`,
            stamp: () => `shader-template:${t.id}`});
    }
    for (const doc of c.listEffects() as Any[]) {
        const id = String(doc.id);
        const dir = dirOf(doc);
        const docPath = `${dir}/${DOC_FILE}`;
        sources.push({id: `effect:${id}`, path: docPath, kind: 'effect',
            get: () => dumpDoc(c, effectOf(c, id, docPath)),
            stamp: () => JSON.stringify(c.effect(id) ?? null),
            put: (value, commitGuard) => {
                guard();
                const current = effectOf(c, id, docPath);
                commitDoc(c, id, mergeDoc(c, current, parseJson(String(value), docPath), docPath), docPath, commitGuard);
            },
            remove: commitGuard => {
                guard();
                effectOf(c, id, docPath);
                const usage = c.effectUsage?.(id) ?? {};
                commitGuard?.();
                c.deleteEffect(id);
                commitGuard?.committed();
                const used = (usage.sprites?.length ?? 0) + (usage.scene ?? 0) + (usage.blocks?.length ?? 0);
                if (used) return {warnings: [`Effect ${id} was still used (${JSON.stringify(usage)}); those emitters now emit nothing`]} as Any;
                return undefined;
            }});
        for (const layer of doc.layers ?? []) {
            const shader = layer.appearance?.shader;
            if (!shader?.on && !shader?.code) continue;
            const layerId = String(layer.id);
            const path = `${dir}/${SHADER_DIR}/${layerId}.glsl`;
            sources.push({id: `effect:${id}:shader:${layerId}`, path, kind: 'effect',
                get: () => String(effectOf(c, id, path).layers.find((l: Any) => l.id === layerId)?.appearance?.shader?.code ?? ''),
                stamp: () => JSON.stringify(c.effect(id)?.layers?.find((l: Any) => l.id === layerId)?.appearance?.shader ?? null),
                put: (value, commitGuard) => {
                    guard();
                    writeShader(c, id, layerId, String(value), path, commitGuard);
                },
                remove: commitGuard => {
                    guard();
                    const current = effectOf(c, id, path);
                    const next = clone(current);
                    const target = next.layers.find((l: Any) => l.id === layerId);
                    if (target) target.appearance = {...target.appearance, shader: {on: false, code: ''}};
                    commitDoc(c, id, next, path, commitGuard);
                }});
        }
        for (const [moduleId, module] of Object.entries((doc.code ?? {}) as Record<string, Any>)) {
            const path = `${dir}/${CODE_DIR}/${moduleId}.js`;
            sources.push({id: `effect:${id}:code:${moduleId}`, path, kind: 'effect',
                get: () => String((effectOf(c, id, path).code ?? {})[moduleId]?.code ?? module?.code ?? ''),
                stamp: () => JSON.stringify((c.effect(id)?.code ?? {})[moduleId] ?? null),
                put: (value, commitGuard) => {
                    guard();
                    writeModule(c, id, moduleId, String(value), path, commitGuard);
                },
                remove: commitGuard => {
                    guard();
                    const next = clone(effectOf(c, id, path));
                    delete next.code[moduleId];
                    // 还引用着它的层把代码关掉，免得指向一个不存在的模块
                    for (const l of next.layers) if (l.script?.id === moduleId) l.script = {id: '', on: false};
                    commitDoc(c, id, next, path, commitGuard);
                }});
        }
    }
    return sources;
};

const writeShader = (c: Any, id: string, layerId: string, code: string, path: string, commitGuard?: CommitGuard): void => {
    const current = effectOf(c, id, path);
    const next = clone(current);
    const target = next.layers.find((l: Any) => l.id === layerId);
    if (!target) {
        throw new FileError('E_EFFECT', `Effect ${id} has no layer "${layerId}" (layers: ${next.layers.map((l: Any) => l.id).join(', ')})`, path);
    }
    checkShader(c, code, path);
    target.appearance = {...target.appearance, shader: {on: true, code}};
    commitDoc(c, id, next, path, commitGuard);
};

const writeModule = (c: Any, id: string, moduleId: string, code: string, path: string, commitGuard?: CommitGuard): void => {
    if (!MODULE_ID.test(moduleId)) throw new FileError('E_SCRIPT', 'Module ids are letters, digits, _ and -, at most 40', path);
    const current = effectOf(c, id, path);
    checkModule(c, moduleId, code, path);
    const next = clone(current);
    next.code = {...(next.code ?? {}), [moduleId]: {name: next.code?.[moduleId]?.name ?? moduleId, code}};
    commitDoc(c, id, next, path, commitGuard);
};

/** 这个路径是不是效果文件（给建文件的入口分流）。 */
export const isEffectPath = (path: string): boolean => path.startsWith(`${EFFECTS_ROOT}/`);

/**
 * 新建效果文件：
 *   /粒子效果/<名字>/效果.json          新效果（{"from": 模板 id} 从模板复制；其余字段照 效果.json 写）
 *   /粒子效果/<名字>~<id>/着色器/<层>.glsl  给已有的层加着色器
 *   /粒子效果/<名字>~<id>/代码/<模块>.js    新代码模块（层上用 script.id 引用）
 * 返回建好的文件路径。
 */
export const createEffectFile = (path: string, content: string, guard: () => void, commitGuard?: CommitGuard): string => {
    const c = controller();
    if (!c) throw new FileError('E_EXTENSION', 'The particles extension is not in this project; add it first (add_extension gandiParticles)', path);
    guard();
    const rest = path.slice(EFFECTS_ROOT.length + 1).split('/');
    const [folder, ...inner] = rest;
    const tilde = folder.lastIndexOf('~');
    const existingId = tilde > 0 ? folder.slice(tilde + 1) : '';
    const existing = existingId ? c.effect(existingId) : null;
    if (existing && !existing.builtin) {
        if (inner.length === 2 && inner[0] === SHADER_DIR && inner[1].endsWith('.glsl')) {
            writeShader(c, existingId, inner[1].slice(0, -'.glsl'.length), content, path, commitGuard);
            return `${dirOf(c.effect(existingId))}/${SHADER_DIR}/${inner[1]}`;
        }
        if (inner.length === 2 && inner[0] === CODE_DIR && inner[1].endsWith('.js')) {
            writeModule(c, existingId, inner[1].slice(0, -'.js'.length), content, path, commitGuard);
            return `${dirOf(c.effect(existingId))}/${CODE_DIR}/${inner[1]}`;
        }
        throw new FileError('E_PATH', `Inside an effect you can add ${SHADER_DIR}/<layer id>.glsl or ${CODE_DIR}/<module id>.js`, path);
    }
    if (inner.length !== 1 || inner[0] !== DOC_FILE) {
        throw new FileError('E_PATH', `A new effect starts with ${EFFECTS_ROOT}/<name>/${DOC_FILE}`, path);
    }
    const input = parseJson(content, path);
    const name = String(input.name ?? decodeURIComponent(existingId ? folder.slice(0, tilde) : folder)).trim();
    if (!name) throw new FileError('E_EFFECT', 'The effect needs a name', path);
    const from = typeof input.from === 'string' ? input.from : '';
    if (from && !c.effect(from)) {
        throw new FileError('E_EFFECT', `No effect or template "${from}"; see ${TEMPLATES_FILE}`, path);
    }
    commitGuard?.();
    let id: string;
    try {
        id = c.createEffect({from, name});
    } catch (error) {
        throw new FileError('E_EFFECT', String((error as Error)?.message ?? error), path);
    }
    commitGuard?.committed();
    const fields = Object.keys(input).filter(key => !['from', 'name', 'id', '$help'].includes(key));
    if (fields.length) {
        try {
            const current = c.effect(id);
            commitDoc(c, id, mergeDoc(c, current, {...input, name: current.name}, path), path);
        } catch (error) {
            // 内容不对就不留半份：刚建的那个删掉
            c.deleteEffect(id);
            throw error;
        }
    }
    return `${dirOf(c.effect(id))}/${DOC_FILE}`;
};
