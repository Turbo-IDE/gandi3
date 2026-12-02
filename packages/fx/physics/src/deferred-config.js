import {copy} from './config.js';

const arrays = ['worlds', 'bodies', 'joints', 'fields', 'pointGroups', 'softBodies', 'initials'];
const object = v => v && typeof v === 'object' && !Array.isArray(v);
export function validateSavedShape(state) {
    if (!object(state)) throw Error('物理配置必须是对象');
    if (typeof state.format === 'string' && (state.format.startsWith('gandi.physics.') || state.format.startsWith('witcat.physics.')))
        throw Error('运行快照或存档不能作为物理配置加载，请使用对应恢复入口');
    for (const key of arrays)
        if (state[key] !== undefined && !Array.isArray(state[key])) throw Error('物理配置 ' + key + ' 必须是数组');
    for (const [key, child] of [
        ['pointGroups', 'groups'],
        ['softBodies', 'objects']
    ])
        for (const container of state[key] || [])
            if (!object(container) || !Array.isArray(container[child]))
                throw Error('物理配置 ' + key + '.' + child + ' 必须是数组');
    if (state.scripts !== undefined) {
        if (!object(state.scripts)) throw Error('物理脚本配置必须是对象');
        for (const key of ['modules', 'bindings'])
            if (state.scripts[key] !== undefined && !Array.isArray(state.scripts[key]))
                throw Error('物理脚本 ' + key + ' 必须是数组');
    }
}

// Seed every definition before asynchronous loading begins. Automatic saves
// during loading must include definitions that have not been attempted yet,
// as well as those whose targets or resources are currently unavailable.
export class DeferredConfig {
    constructor() {
        this.records = new Map();
        this.byValue = new Map();
        this.generation = 0;
        this.serial = 0;
        this.revision = 0;
    }
    clear() {
        this.records.clear();
        this.byValue.clear();
        this.generation++;
        this.serial = 0;
        this.revision++;
    }
    seed(state) {
        this.clear();
        const add = (kind, value, world) => {
            const id = `deferred:${this.generation}:${++this.serial}`,
                row = {
                    id,
                    kind,
                    value,
                    world: world ?? value?.world ?? (kind === 'worlds' ? value?.id : 'default'),
                    state: 'loading',
                    error: ''
                };
            this.records.set(id, row);
            if (!this.byValue.has(value)) this.byValue.set(value, []);
            this.byValue.get(value).push(row);
        };
        for (const key of arrays) {
            if (key === 'pointGroups' || key === 'softBodies') continue;
            for (const row of state[key] || []) add(key, row);
        }
        for (const container of state.pointGroups || [])
            for (const row of container.groups) add('pointGroups', row, container.world);
        for (const container of state.softBodies || [])
            for (const row of container.objects) add('softBodies', row, container.world);
        for (const row of state.scripts?.modules || []) add('scriptModules', row, '');
        for (const row of state.scripts?.bindings || []) add('scriptBindings', row);
    }
    rows(kind) {
        return [...this.records.values()].filter(row => row.kind === kind);
    }
    settle(kind, value, error = null, world) {
        const row = this.byValue
            .get(value)
            ?.find(
                row => this.records.has(row.id) && row.kind === kind && (world === undefined || row.world === world)
            );
        if (!row) return;
        if (error) {
            row.state = 'unresolved';
            row.error = String(error.message || error);
        } else this.records.delete(row.id);
        this.revision++;
    }
    finish() {
        for (const row of this.records.values())
            if (row.state === 'loading') {
                row.state = 'unresolved';
                row.error = '配置加载未完成';
            }
        this.byValue.clear();
        this.revision++;
    }
    inspect(limit = Infinity) {
        const items = [];
        for (const row of this.records.values()) {
            if (items.length >= limit) break;
            items.push({
                id: row.id,
                kind: row.kind,
                world: row.world,
                objectId: row.value?.config?.id ?? row.value?.id ?? row.value?.emitter ?? '',
                name:
                    row.value?.config?.name ??
                    row.value?.name ??
                    row.value?.target?.name ??
                    row.value?.binding?.targetName ??
                    row.value?.id ??
                    '',
                state: row.state,
                error: row.error
            });
        }
        return {count: this.records.size, items};
    }
    forget(kind, id, world) {
        let removed = false;
        for (const [key, row] of this.records)
            if (
                row.kind === kind &&
                (row.value?.config?.id ?? row.value?.id) === id &&
                (world === undefined || row.world === world)
            ) {
                this.records.delete(key);
                removed = true;
            }
        return removed;
    }
    removeWorld(id) {
        for (const [key, row] of this.records)
            if (row.world === id || (row.kind === 'worlds' && row.value?.id === id)) this.records.delete(key);
        this.revision++;
    }
    discard(id) {
        const row = this.records.get(id);
        if (!row) throw Error('未加载配置项不存在或已经过期');
        if (row.state === 'loading') throw Error('请等待配置加载完成');
        this.records.delete(id);
        this.revision++;
        return true;
    }
    merge(state) {
        for (const row of this.records.values()) {
            const value = copy(row.value);
            if (row.kind === 'scriptModules' || row.kind === 'scriptBindings') {
                state.scripts[row.kind === 'scriptModules' ? 'modules' : 'bindings'].push(value);
                continue;
            }
            if (row.kind === 'pointGroups' || row.kind === 'softBodies') {
                const field = row.kind === 'pointGroups' ? 'groups' : 'objects';
                let group = state[row.kind].find(group => group.world === row.world);
                if (!group) {
                    group = {world: row.world, [field]: []};
                    state[row.kind].push(group);
                }
                group[field].push(value);
            } else state[row.kind].push(value);
        }
        return state;
    }
}
