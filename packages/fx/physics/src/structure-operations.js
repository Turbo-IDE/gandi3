import {validatePatch} from './schema.js';
import {normalizeBody, merge, normalizeJoint} from './config.js';
import {normalizeField} from './fields.js';
import {normalizePointGroup} from './point-system.js';

export const STRUCTURE_OPERATIONS = [
    'body.create',
    'body.update',
    'body.remove',
    'joint.create',
    'joint.update',
    'joint.remove',
    'field.create',
    'field.update',
    'field.remove',
    'liquid.create',
    'liquid.update',
    'liquid.inject',
    'liquid.clear',
    'liquid.remove',
    'soft.create',
    'soft.update',
    'soft.remove'
];
const omit = (v, keys) => Object.fromEntries(Object.entries(v).filter(([k]) => !keys.includes(k)));
const object = v => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('命令配置需要对象');
    return v;
};
const validate = (kind, value, create = false) => {
    object(value);
    const special = kind === 'body' ? ['shapes'] : kind === 'field' ? ['shape'] : [];
    if (create) special.push('id');
    validatePatch(kind, omit(value, special));
    if (value.shapes) {
        if (!Array.isArray(value.shapes) || !value.shapes.length) throw Error('需要至少一个碰撞形状');
        for (const shape of value.shapes) validatePatch('shape', omit(object(shape), ['id']));
    }
    if (value.shape) validatePatch('shape', omit(object(value.shape), ['id']));
};
const stable = (get, record, config = record?.config) => {
    const signature = JSON.stringify(config);
    return () => {
        if (get() !== record || (config && JSON.stringify(record.config) !== signature))
            throw Error('命令准备期间目标已被删除或修改');
    };
};
const geometry = (c, shapes, target, commit, guard) => {
    const signature = () =>
            shapes
                .filter(s => s.type === 'costume')
                .map(s => s.id + ':' + c.cache.source(s, target).key)
                .join('|'),
        before = signature();
    const ready = contours => ({
        guard() {
            guard?.();
            if (signature() !== before) throw Error('命令准备期间造型资源已改变');
        },
        apply: () => commit(contours)
    });
    const prepared = c.cache.prepare({shapes}, target);
    return prepared?.then ? prepared.then(ready) : ready(prepared);
};
export function prepareStructureOperation(c, w, request) {
    const {op, id} = request,
        [kind, action] = op.split('.'),
        config = request.config || {};
    const result = fn => ({
        apply: () => {
            const value = fn();
            if (value?.then) throw Error('结构命令提交不能异步执行');
            c.changed();
            return {id: value?.id ?? id ?? '', count: typeof value === 'number' ? value : undefined};
        }
    });
    if (kind === 'body') {
        if (action === 'create') {
            validate('body', config, true);
            if (config.world !== undefined && config.world !== w.id) throw Error('命令不能跨物理世界');
            const normalized = normalizeBody({...config, id, world: w.id});
            return geometry(
                c,
                normalized.shapes,
                null,
                contours => {
                    w.prepare(normalized, contours);
                    const e = c.createBody(normalized, {contours});
                    return {id: e.id};
                },
                () => {
                    if (c.objects.has(id)) throw Error('物理对象 ID 已存在');
                }
            );
        }
        const entry = c.body(id);
        if (entry.world !== w) throw Error('物理对象不属于当前世界');
        if (action === 'remove')
            return {
                ...result(() => c.removeBody(id)),
                guard: () => {
                    if (c.objects.get(id) !== entry) throw Error('物理对象已改变');
                }
            };
        validate('body', config);
        if (config.world !== undefined && config.world !== w.id) throw Error('脚本命令不能迁移到其他世界');
        const normalized = normalizeBody(merge(entry.record.config, config)),
            record = entry.record,
            signature = JSON.stringify(record.config),
            guard = () => {
                if (
                    c.objects.get(id) !== entry ||
                    entry.record !== record ||
                    JSON.stringify(record.config) !== signature
                )
                    throw Error('命令准备期间刚体已改变');
            };
        if (!Object.hasOwn(config, 'shapes')) return {guard, apply: () => ({id: c.updateBody(id, config).id})};
        return geometry(
            c,
            normalized.shapes,
            entry.target,
            contours => {
                w.prepare(normalized, contours);
                return {id: c.updateBody(id, config, {contours}).id};
            },
            guard
        );
    }
    if (kind === 'joint') {
        if (action === 'remove') {
            const e = w.joints.get(id);
            if (!e) throw Error('关节不存在');
            return {...result(() => w.removeJoint(id)), guard: stable(() => w.joints.get(id), e)};
        }
        validate('joint', config, action === 'create');
        const current = action === 'update' ? w.joints.get(id) : null;
        if (action === 'update' && !current) throw Error('关节不存在');
        const normalized = normalizeJoint({...merge(current?.config || {}, config), id});
        return {
            ...result(() => (action === 'create' ? w.createJoint(normalized) : w.updateJoint(id, config))),
            ...(current ? {guard: stable(() => w.joints.get(id), current)} : {})
        };
    }
    if (kind === 'field') {
        const current = action === 'create' ? null : w.fields.require(id),
            guard = current
                ? stable(() => w.fields.entries.get(id), current)
                : () => {
                      if (w.fields.entries.has(id)) throw Error('作用区域 ID 已存在');
                  };
        if (action === 'remove') return {...result(() => w.fields.remove(id)), guard};
        validate('field', config, action === 'create');
        const normalized = normalizeField({...merge(current?.config || {}, config), id});
        const apply = contours => ({
            id: (action === 'create'
                ? c.createField(w.id, normalized, {contours})
                : c.updateField(w.id, id, config, null, {contours})
            ).id
        });
        if (current && !Object.hasOwn(config, 'shape')) return {guard, apply: () => apply(current.contours)};
        return geometry(c, [normalized.shape], null, apply, guard);
    }
    if (kind === 'liquid') {
        if (action === 'create') {
            validate('liquid', config, true);
            const normalized = normalizePointGroup({...config, id, mode: 'fluid'});
            return result(() => c.pointGroups.create(w.id, normalized));
        }
        const group = w.points.require(id);
        if (group.config.mode !== 'fluid' || group.external || group.structure) throw Error('请选择独立液体组');
        const guard = stable(() => w.points.groups.get(id), group);
        if (action === 'remove') return {...result(() => c.pointGroups.remove(w.id, id)), guard};
        if (action === 'clear') return {...result(() => c.pointGroups.clear(w.id, id)), guard};
        if (action === 'inject') {
            object(config);
            for (const k of Object.keys(config))
                if (!['count', 'x', 'y', 'vx', 'vy'].includes(k)) throw Error('未知液体注入参数：' + k);
            return {...result(() => c.pointGroups.inject(w.id, id, config)), guard};
        }
        validate('liquid', config);
        return {...result(() => c.pointGroups.update(w.id, id, config)), guard};
    }
    if (kind === 'soft') {
        if (action === 'create') {
            validate('soft', config, true);
            const input = {config: {...config, id}, mesh: request.mesh, pins: request.pins || []},
                prepared = w.softBodies.prepare(input);
            return result(() => w.softBodies.create(prepared));
        }
        const current = w.softBodies.require(id),
            guard = stable(() => w.softBodies.entries.get(id), current);
        if (action === 'remove') return {...result(() => w.softBodies.remove(id)), guard};
        validate('soft', config);
        return {...result(() => w.softBodies.update(id, config)), guard};
    }
    throw Error('不支持的结构命令');
}
