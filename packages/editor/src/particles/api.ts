import {engine} from '@/vm/engine';
import {type Any, type Effect, type Layer, endsByItself} from './model';

/**
 * 粒子编辑器和粒子扩展的控制器之间的那一层。
 *
 * 界面只认效果文档（model.ts），控制器上名字带 Effect 的那组接口收发的就是文档（换算在扩展里的 effect-doc.js）。
 * 这里只做两件事：把那组接口收成界面要的样子，把会抛错的调用包起来（缩略图画不出来、扩展还没装好）。
 */

export interface Usage {
    /** 哪些角色身上挂着它。 */
    sprites: {targetId: string; name: string; count: number}[];
    /** 场景里摆了几处。 */
    scene: number;
    /** 哪些角色的积木里用到它。 */
    blocks: {targetId: string; name: string}[];
}

export interface Api {
    mine(): Effect[];
    builtin(): Effect[];
    examples(): Effect[];
    /** 作品里的优先，其次内置模板、示例；没有是 null。拿到的对象是只读的，要改先复制。 */
    get(id: string | null): Effect | null;
    create(opts: {from?: string; name?: string}): string;
    /** 存；返回存好之后的版本号。 */
    update(id: string, doc: Effect): number;
    rename(id: string, name: string): void;
    remove(id: string): void;
    usage(id: string): Usage;
    /** 补齐字段：结构变了（加层、加一项）之后界面拿到的每一层都是完整的。 */
    normalize(doc: Effect): Effect;
    /** 「从零开始」的一层（不带 id 和名字）。 */
    blankLayer(): Record<string, unknown>;
    thumbnail(doc: Effect, size: number): Promise<string | null>;
    /** 这一层的一颗粒子放大了画。layer 可以只有外观和颜色。 */
    layerIcon(layer: Partial<Layer>, size: number): Promise<string | null>;
    /** 这个效果会不会自己结束（每一层都不是一直发）。 */
    endsByItself(doc: Effect): boolean;
    checkExpr(src: string, ctx: {particle: boolean; birth?: boolean; vars: unknown[]; params: unknown[]}): {ok: boolean; error?: string; at?: number};
}

const cache = new WeakMap<object, Api>();

/** 控制器是不是带「效果」那组接口的（旧的粒子包没有：新界面用不了，退回旧界面）。 */
export const speaksEffects = (c: Any): boolean => typeof c?.effect === 'function' && typeof c?.updateEffect === 'function' && typeof c?.newLayer === 'function';

export const apiOf = (c: Any): Api => {
    const hit = cache.get(c);
    if (hit) {
        return hit;
    }
    const api: Api = {
        mine: () => c.listEffects() ?? [],
        builtin: () => c.builtinEffects() ?? [],
        examples: () => c.exampleEffects() ?? [],
        get: id => (id ? c.effect(id) ?? null : null),
        create: opts => c.createEffect(opts),
        update: (id, doc) => c.updateEffect(id, doc)?.rev ?? doc.rev,
        rename: (id, name) => {
            c.renameEffect(id, name);
        },
        remove: id => {
            c.deleteEffect(id);
        },
        usage: id => {
            try {
                const u = c.effectUsage(id) ?? {};
                return {sprites: u.sprites ?? [], scene: Number(u.scene) || 0, blocks: u.blocks ?? []};
            } catch {
                return {sprites: [], scene: 0, blocks: []};
            }
        },
        normalize: doc => c.normalizeEffect(doc),
        blankLayer: () => {
            const {id: _id, name: _name, ...rest} = c.newLayer() as Layer;
            return rest;
        },
        thumbnail: (doc, size) => Promise.resolve().then(() => c.thumbnail(doc, size)).then(u => u ?? null).catch(() => null),
        layerIcon: (layer, size) => Promise.resolve().then(() => c.layerIcon(layer, size)).then(u => u ?? null).catch(() => null),
        endsByItself: doc => {
            try {
                return Boolean(c.isFinite(doc));
            } catch {
                return endsByItself(doc);
            }
        },
        checkExpr: (src, ctx) => {
            try {
                return c.checkExpression(src, ctx) ?? {ok: true};
            } catch (err) {
                return {ok: false, error: (err as Error).message};
            }
        }
    };
    cache.set(c, api);
    return api;
};

/* ---- 物理扩展给的字段表 --------------------------------------------------------- */

export interface PhysicsProp {
    key: string;
    label: string;
    type: 'string' | 'number' | 'boolean' | 'layers';
    default: Any;
    values?: string[];
    min?: number;
    max?: number;
    unit?: string;
    integer?: boolean;
}

/** 「物理」那一行开着时要列的字段，问物理扩展要；没装就是 null。 */
export const physicsProps = (): PhysicsProp[] | null => {
    try {
        const list = (engine.vm as Any)?.runtime?.ext_gandiPhysics?.controller?.particleCoupling?.properties?.();
        return Array.isArray(list) ? list : null;
    } catch {
        return null;
    }
};
