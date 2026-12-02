import {resolveCostume, costumeReference} from '@gandi-engine/fx-core/src/costume-sources.js';
import {ropeMesh, normalizeSoftConfig} from './soft-config.js';
import {validatePatch} from './schema.js';
import {merge, pathPatch} from './config.js';

export class SoftRopes {
    constructor(controller) {
        this.controller = controller;
        this.entries = new Map();
        this.requests = new Map();
    }
    key(world, id) {
        return JSON.stringify([world.id, id]);
    }
    get(world, record) {
        if (record.config.kind !== 'rope') throw Error('请选择软绳');
        const key = this.key(world, record.id);
        let e = this.entries.get(key);
        if (e?.record !== record) {
            if (e) this.release(e);
            e = {world, record, target: null, key, texture: null, sourceKey: '', request: 0, error: ''};
            this.entries.set(key, e);
        }
        return e;
    }
    valid(e) {
        return (
            !this.controller.disposed &&
            this.controller.worlds.get(e.world.id) === e.world &&
            e.world._softBodies?.entries.get(e.record.id) === e.record
        );
    }
    source(value, target) {
        if (value.startsWith('costume:')) {
            const ref = resolveCostume(this.controller.runtime, value, target);
            return costumeReference(ref.target, ref.costume);
        }
        return value;
    }
    async create(worldId, name, geometry = {}, input = {}, target) {
        const c = this.controller,
            world = c.world(worldId),
            id = input.id || 'rope:' + globalThis.crypto.randomUUID(),
            mesh = ropeMesh(geometry),
            config = normalizeSoftConfig({...input, id, name, kind: 'rope'});
        config.appearance.texture = this.source(config.appearance.texture, target);
        world.softBodies.prepare({config, mesh});
        if (world.softBodies.entries.has(id)) throw Error('软绳 ID 已存在');
        const key = this.key(world, id),
            request = {};
        this.requests.set(key, request);
        let resource;
        try {
            resource = await c.ropeRenderer.load(config.appearance.texture, target);
            if (c.disposed || c.worlds.get(worldId) !== world || this.requests.get(key) !== request)
                throw Error('软绳创建已取消');
            const record = c.markRuntime(world.softBodies.create({config, mesh})),
                e = this.get(world, record);
            // 吊桥：两端钉在世界上。建出来的同一刻钉，中间不跑物理，端点不会先坠下去
            if (geometry.pinEnds) {
                const last = mesh.nodes.length - 1;
                world.softBodies.setPins(record.id, [
                    {node: 0, body: '@world', x: mesh.nodes[0].x, y: mesh.nodes[0].y},
                    {node: last, body: '@world', x: mesh.nodes[last].x, y: mesh.nodes[last].y}
                ]);
            }
            this.adopt(e, resource);
            resource = null;
            c.changed();
            c.ropeRenderer.sync();
            return e;
        } finally {
            if (resource) c.ropeRenderer.images.release(resource);
            if (this.requests.get(key) === request) this.requests.delete(key);
        }
    }
    adopt(e, resource) {
        const old = e.texture;
        e.texture = resource;
        e.sourceKey = resource?.key || '';
        e.pendingKey = null;
        e.failedKey = null;
        e.error = '';
        this.controller.ropeRenderer.setSource(e);
        if (old) this.controller.ropeRenderer.images.release(old);
    }
    async update(e, patch, target) {
        if (!this.valid(e)) throw Error('软绳已被删除或替换');
        validatePatch('rope', patch);
        const next = normalizeSoftConfig(merge(e.record.config, patch));
        next.appearance.texture = this.source(next.appearance.texture, target);
        const renderer = this.controller.ropeRenderer,
            textureChanged = next.appearance.texture !== e.record.config.appearance.texture,
            request = textureChanged ? ++e.request : e.request,
            serial = (e.patchSerial = (e.patchSerial || 0) + 1);
        let resource;
        try {
            if (textureChanged) {
                e.apiLoading = request;
                e.pendingKey = null;
                e.failedKey = null;
                resource = await renderer.load(next.appearance.texture, target);
            }
            if (!this.valid(e) || request !== e.request) throw Error('软绳修改已取消');
            // A pending decode must not overwrite newer, independent color or
            // material edits made while it was loading.
            const resolved = Object.hasOwn(patch.appearance || {}, 'texture')
                ? merge(patch, {appearance: {texture: next.appearance.texture}})
                : patch;
            const leaves = Object.entries(resolved).flatMap(([key, value]) =>
                ['appearance', 'lighting'].includes(key)
                    ? Object.entries(value).map(([name, value]) => [key + '.' + name, value])
                    : [[key, value]]
            );
            e.propertyVersions ||= new Map();
            let committed = {};
            for (const [key, value] of leaves)
                if ((e.propertyVersions.get(key) || 0) <= serial) committed = merge(committed, pathPatch(key, value));
            e.world.softBodies.update(e.record.id, committed);
            for (const [key] of leaves)
                if ((e.propertyVersions.get(key) || 0) <= serial) e.propertyVersions.set(key, serial);
            if (resource !== undefined) {
                this.adopt(e, resource);
                resource = null;
            }
            if (!e.record.config.appearance.texture || e.texture?.ready) e.error = '';
            this.controller.changed();
            renderer.sync();
            return e;
        } catch (error) {
            if (this.valid(e) && request === e.request && !error.message.includes('取消')) {
                e.error = error.message;
                this.controller.requestDraw();
            }
            throw error;
        } finally {
            if (resource) renderer.images.release(resource);
            if (textureChanged && e.apiLoading === request) e.apiLoading = null;
        }
    }
    async loadTexture(e) {
        const renderer = this.controller.ropeRenderer,
            source = e.record.config.appearance.texture;
        let descriptor;
        if (e.apiLoading) return;
        try {
            descriptor = source ? renderer.images.describe(source) : {key: ''};
        } catch (error) {
            if (e.error !== error.message) this.controller.error(error);
            e.error = error.message;
            return;
        }
        if (e.sourceKey === descriptor.key || e.pendingKey === descriptor.key || e.failedKey === descriptor.key) return;
        const request = ++e.request;
        e.pendingKey = descriptor.key;
        let resource;
        try {
            resource = await renderer.load(source);
            if (!this.valid(e) || request !== e.request) return;
            this.adopt(e, resource);
            resource = null;
            this.controller.requestDraw();
        } catch (error) {
            if (this.valid(e) && request === e.request) {
                e.failedKey = descriptor.key;
                e.error = error.message;
                this.controller.error(error);
            }
        } finally {
            if (resource) renderer.images.release(resource);
            if (request === e.request) e.pendingKey = null;
        }
    }
    reset(e) {
        if (!this.valid(e)) throw Error('软绳已被删除或替换');
        const saved = e.world.softBodies.definition(e.record, false),
            record = e.world.softBodies.replace(e.record.id, saved),
            next = this.get(e.world, record);
        this.controller.changed();
        this.controller.ropeRenderer.sync();
        return next;
    }
    sync() {
        const expected = new Set();
        for (const world of this.controller.worlds.values())
            for (const record of world._softBodies?.entries.values() || [])
                if (record.config.kind === 'rope') {
                    const e = this.get(world, record);
                    expected.add(e.key);
                    if (this.controller.ropeRenderer.images) this.loadTexture(e);
                }
        for (const [key, e] of this.entries)
            if (!expected.has(key)) {
                this.release(e);
                this.entries.delete(key);
            }
    }
    release(e) {
        e.request++;
        this.controller.ropeRenderer.remove(e.key);
        if (e.texture) this.controller.ropeRenderer.images?.release(e.texture);
        e.texture = null;
    }
    recordRemoved(world, record) {
        const key = this.key(world, record.id),
            e = this.entries.get(key);
        if (e?.record === record) {
            this.release(e);
            this.entries.delete(key);
        }
    }
    clear() {
        this.requests.clear();
        for (const e of this.entries.values()) this.release(e);
        this.entries.clear();
    }
    inspect() {
        return [...this.entries.values()].map(e => ({
            id: e.key,
            name: e.record.config.name,
            textureReady: !e.record.config.appearance.texture || !!e.texture?.ready,
            error: e.error,
            pending: !!e.pendingKey
        }));
    }
}
