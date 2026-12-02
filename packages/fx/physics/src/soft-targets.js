import {contourMesh} from './soft-mesh.js';
import {costumeReference, costumeIs} from '@gandi-engine/fx-core/src/costume-sources.js';
import {normalizeSoftSource, createSoftBinding, rawTargetScale, captureSoftTarget} from './soft-binding.js';
import {
    softTargetPose,
    poseMatrix,
    transformPoint,
    inverseMatrix,
    transformSoft,
    fitSoftPose,
    multiply
} from './soft-transform.js';
import {cameraMismatch} from './target-camera.js';
import {copy} from './config.js';
import {resolveSoftTarget, rebaseBoundCostume, targetPersistentId, ensureTargetReference} from './target-reference.js';

const writable = (object, key) => {
    for (let at = object; at; at = Object.getPrototypeOf(at)) {
        const d = Object.getOwnPropertyDescriptor(at, key);
        if (d) return 'value' in d ? d.writable !== false : Boolean(d.set);
    }
    return Object.isExtensible(object);
};
const samePose = (a, b) => ['x', 'y', 'direction', 'scaleX', 'scaleY'].every(k => Math.abs(a[k] - b[k]) < 1e-10);
const uid = () =>
    globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);

export class SoftTargets {
    constructor(controller) {
        this.controller = controller;
        this.entries = new Map();
        this.cloneHooks = new Map();
        this.writing = 0;
        this.cloneSource = null;
        this.cloneCounter = 0;
    }
    descriptor(source, target) {
        return this.controller.cache.source(
            {...source, source: source.followCostume ? 'costume:current' : source.source},
            target
        );
    }
    async geometry(source, target) {
        const shape = {...source, source: source.followCostume ? 'costume:current' : source.source},
            descriptor = this.controller.cache.source(shape, target);
        const contours = await this.controller.cache.contours(shape, target),
            skin = descriptor.skin;
        if (!skin) throw Error('软体造型尚未载入渲染器');
        const [width, height] = skin.size,
            [cx, cy] = skin.rotationCenter,
            mesh = contourMesh(contours, {
                spacing: source.spacing,
                uvBounds: {left: -cx, right: width - cx, bottom: cy - height, top: cy}
            });
        return {
            descriptor,
            skin,
            mesh,
            source: {...source, source: costumeReference(descriptor.target, descriptor.costume)}
        };
    }
    async enable(target, input = {}) {
        const c = this.controller,
            existing = this.entries.get(target?.id);
        c.foreignPose.assertAvailable(target);
        if (!target || target.isStage) throw Error('请在角色或克隆体上启用软体');
        if (c.targets.has(target.id)) throw Error('请先解除角色的刚体属性');
        if (existing) {
            if (input.world && input.world !== existing.world.id) throw Error('请先解除软体后再选择其他物理世界');
            return this.rebuild(existing, input);
        }
        const source = normalizeSoftSource(input),
            world = c.world(input.world || 'default'),
            request = {kind: 'soft', world};
        c.pending.set(target.id, request);
        try {
            let geometry;
            do {
                geometry = await this.geometry(source, target);
                if (!this.current(request, target)) throw Error('软体创建已取消');
            } while (this.descriptor(source, target).key !== geometry.descriptor.key);
            const pose = softTargetPose(target),
                matrix = poseMatrix(pose),
                mesh = {...geometry.mesh, nodes: geometry.mesh.nodes.map(n => transformPoint(matrix, n))};
            const record = world.softBodies.create({
                ...input,
                id: input.id || 'soft:' + uid(),
                name: input.name || target.getName?.(),
                kind: input.kind || 'soft',
                mesh,
                binding: createSoftBinding(target, geometry.source, c.runtime)
            });
            c.pending.delete(target.id);
            try {
                const e = this.bind(world, record, target, geometry.skin);
                e.signature = geometry.descriptor.key;
                c.changed();
                return e;
            } catch (error) {
                world.softBodies.remove(record.id);
                throw error;
            }
        } finally {
            if (c.pending.get(target.id) === request) c.pending.delete(target.id);
        }
    }
    current(request, target) {
        const c = this.controller;
        return (
            !c.disposed &&
            c.pending.get(target.id) === request &&
            c.worlds.get(request.world.id) === request.world &&
            (c.runtime.targets || []).includes(target)
        );
    }
    async rebuild(e, patch = {}) {
        if (!e.record.binding) throw Error('此软体没有可重建的造型来源');
        const c = this.controller,
            target = e.target,
            source = normalizeSoftSource({...e.record.binding, ...patch}),
            request = {kind: 'soft', world: e.world};
        c.pending.set(target.id, request);
        try {
            let g;
            do {
                g = await this.geometry(source, target);
                if (!this.current(request, target) || this.entries.get(target.id) !== e) throw Error('软体重建已取消');
            } while (this.descriptor(source, target).key !== g.descriptor.key);
            const pose = softTargetPose(target),
                matrix = poseMatrix(pose),
                mesh = {...g.mesh, nodes: g.mesh.nodes.map(n => transformPoint(matrix, n))};
            // Rebuilding a shape starts its undeformed geometry at the current
            // pose. Preserve its mean linear and angular motion; node anchors are
            // remapped only when their exact source UV still exists.
            const p = e.world.points.pool;
            let vx = 0,
                vy = 0,
                cx = 0,
                cy = 0,
                mass = 0;
            for (const i of e.record.indices) {
                vx += p.vx[i] * p.mass[i];
                vy += p.vy[i] * p.mass[i];
                cx += p.x[i] * p.mass[i];
                cy += p.y[i] * p.mass[i];
                mass += p.mass[i];
            }
            vx /= mass;
            vy /= mass;
            cx /= mass;
            cy /= mass;
            let spin = 0,
                inertia = 0;
            for (const i of e.record.indices) {
                const x = p.x[i] - cx,
                    y = p.y[i] - cy;
                spin += p.mass[i] * (x * (p.vy[i] - vy) - y * (p.vx[i] - vx));
                inertia += p.mass[i] * (x * x + y * y);
            }
            const omega = inertia > 1e-12 ? spin / inertia : 0;
            const nx = mesh.nodes.reduce((sum, n) => sum + n.x, 0) / mesh.nodes.length,
                ny = mesh.nodes.reduce((sum, n) => sum + n.y, 0) / mesh.nodes.length;
            const uvIndex = new Map(mesh.nodes.map((n, i) => [n.uv.join(':'), i])),
                pins = [];
            for (const pin of e.record.pins) {
                const uv = e.record.mesh.nodes[pin.node].uv,
                    node = uv && uvIndex.get(uv.join(':'));
                if (node === undefined) throw Error('新造型不包含原固定节点，请先解除这些节点的固定');
                pins.push({...pin, node, record: undefined});
            }
            const input = {
                config: {...e.record.config, ...patch, id: e.record.id},
                mesh,
                pins,
                initial: mesh.nodes.map(n => ({...n, vx: vx - omega * (n.y - ny), vy: vy + omega * (n.x - nx)})),
                binding: createSoftBinding(target, g.source, this.controller.runtime)
            };
            if (e.render.drawable.enabledExtraEffect) throw Error('软体暂不支持角色的九宫格、平铺等额外渲染效果');
            const backup = e.world.softBodies.definition(e.record, true),
                oldSkin = e.render.sourceSkin;
            let record;
            try {
                record = e.world.softBodies.replace(e.record.id, input, {preserveInitial: !c.stopped && !c.paused});
            } catch (error) {
                if (error.restoredRecord) {
                    this.remove(target, {removeStructure: false, cancelPending: false});
                    this.bind(e.world, error.restoredRecord, target, e.render.sourceSkin);
                }
                throw error;
            }
            this.remove(target, {removeStructure: false, cancelPending: false});
            c.pending.delete(target.id);
            try {
                const next = this.bind(e.world, record, target, g.skin);
                next.signature = g.descriptor.key;
                c.changed();
                return next;
            } catch (error) {
                const restored = e.world.softBodies.replace(record.id, backup);
                try {
                    this.bind(e.world, restored, target, oldSkin);
                } catch (restoreError) {
                    e.world.softBodies.suspend(restored.id, restoreError.message);
                    restored.bindingError = restoreError.message;
                }
                throw error;
            }
        } finally {
            if (c.pending.get(target.id) === request) c.pending.delete(target.id);
        }
    }
    bind(world, record, target, skin, {pendingClone = false} = {}) {
        const c = this.controller;
        c.foreignPose.assertAvailable(target);
        if (!target || target.isStage || this.entries.has(target.id) || c.targets.has(target.id))
            throw Error('角色不能同时绑定多个物理对象');
        for (const method of ['setXY', 'setDirection', 'setSize'])
            if (typeof target[method] !== 'function' || !writable(target, method))
                throw Error('宿主不允许同步软体角色变换');
        const pose = softTargetPose(target),
            inverse = inverseMatrix(poseMatrix(record.binding?.referencePose || pose));
        const e = {
            world,
            record,
            target,
            lastPose: pose,
            localRest: (record.binding ? record.mesh.nodes : record.restNodes).map(p => transformPoint(inverse, p)),
            hooks: [],
            rawDirection: target.direction,
            rawScale: rawTargetScale(target),
            cameraPending: pendingClone
        };
        record.localRest = e.localRest;
        try {
            e.render = c.softRenderer.bind(world, record, target, skin);
            this.entries.set(target.id, e);
            for (const method of [
                'setXY',
                'setDirection',
                'setSize',
                'setRotationStyle',
                'setCostume',
                'setVisible',
                'updateAllDrawableProperties',
                'makeClone',
                'isTouchingPoint'
            ]) {
                if (typeof target[method] !== 'function' || !writable(target, method)) continue;
                const original = target[method],
                    own = Object.hasOwn(target, method),
                    owner = this;
                const wrapper = function (...args) {
                    const inherited = !own && Object.getPrototypeOf(target)?.[method],
                        invoke = typeof inherited === 'function' && inherited !== wrapper ? inherited : original;
                    if (method === 'isTouchingPoint') {
                        if (world.config.space !== 'screen') return invoke.apply(this, args);
                        // G camera already chooses logical screen coordinates
                        // for HUD mouse sensing. Optical/sprite queries still
                        // use scene coordinates through Drawable.sampleColor4b.
                        const bounds = owner.controller.runtime.renderer.clientSpaceToScratchBounds(args[0], args[1]),
                            point = (e.mousePoint ||= new Float64Array(3)),
                            color = (e.mouseColor ||= new Uint8ClampedArray(4));
                        for (point[1] = bounds.bottom; point[1] <= bounds.top; point[1]++)
                            for (point[0] = bounds.left; point[0] <= bounds.right; point[0]++)
                                if (e.render.sampling.sample(point, color, ~64, true)[3] > 0) return true;
                        return false;
                    }
                    if (method === 'makeClone') {
                        const previous = owner.cloneSource;
                        owner.cloneSource = e;
                        try {
                            const result = invoke.apply(this, args),
                                entry = result && owner.entries.get(result.id);
                            if (entry) {
                                entry.cameraPending = false;
                                owner.syncCamera(entry);
                            }
                            return result;
                        } finally {
                            owner.cloneSource = previous;
                        }
                    }
                    const result = invoke.apply(this, args);
                    if (!owner.writing && owner.entries.get(target.id) === e) {
                        if (method === 'setCostume') owner.costumeChanged(e);
                        else owner.changed(e, method);
                    }
                    return result;
                };
                target[method] = wrapper;
                e.hooks.push({method, original, own, wrapper});
            }
            let descriptor = Object.getOwnPropertyDescriptor(target, 'size2d'),
                inherited = descriptor;
            for (let at = Object.getPrototypeOf(target); !inherited && at; at = Object.getPrototypeOf(at))
                inherited = Object.getOwnPropertyDescriptor(at, 'size2d');
            if (inherited?.set && (!descriptor || descriptor.configurable)) {
                const owner = this,
                    wrapper = function (value) {
                        inherited.set.call(this, value);
                        if (!owner.writing && owner.entries.get(target.id) === e) owner.changed(e);
                    };
                Object.defineProperty(target, 'size2d', {
                    configurable: true,
                    enumerable: inherited.enumerable,
                    get: inherited.get,
                    set: wrapper
                });
                e.scaleHook = {descriptor, wrapper};
            }
            this.syncCamera(e);
            this.updateBinding(e);
            return e;
        } catch (error) {
            this.remove(target, {removeStructure: false});
            throw error;
        }
    }
    changed(e, method = '') {
        if (this.writing || this.controller.disposed) return;
        if (e.world._softBodies?.entries.get(e.record.id) !== e.record) {
            this.remove(e.target, {removeStructure: false});
            return;
        }
        try {
            if (!this.syncCamera(e)) return;
            const pose = softTargetPose(e.target);
            const moved = !samePose(pose, e.lastPose),
                restore = e.render.drawable.skin === e.render.restoreSkin;
            if (moved) transformSoft(e.world.softBodies, e.record, e.lastPose, pose, e.localRest);
            e.lastPose = pose;
            e.rawDirection = e.target.direction;
            e.rawScale = rawTargetScale(e.target);
            if (restore) e.render.drawable.skin = e.render.proxy;
            this.updateBinding(e);
            if (!e.controlError && moved && e.record.binding && (this.controller.stopped || this.controller.paused))
                this.recordInitial(e);
            else if (
                !e.controlError &&
                e.record.binding &&
                ['setVisible', 'setDirection', 'setRotationStyle'].includes(method) &&
                (this.controller.stopped || this.controller.paused)
            ) {
                e.record.binding.initialTarget = captureSoftTarget(e.target);
                if (!e.record.binding.transient) this.controller.changed();
            }
            if (moved || restore) this.controller.requestDraw();
        } catch (error) {
            this.write(e, e.lastPose, true);
            this.controller.error(error);
        }
    }
    updateBinding(e) {
        const b = e.record.binding;
        if (!b) return;
        b.pose = {...e.lastPose};
        b.targetState = captureSoftTarget(e.target);
        for (const binding of [b, e.record.initialDefinition?.binding].filter(Boolean)) {
            const name = e.target.getName?.() || e.target.sprite?.name,
                renamed = binding.targetName !== name;
            binding.targetName = name;
            binding.targetId = e.target.id;
            if (renamed)
                try {
                    const d = this.controller.cache.source(binding, e.target);
                    binding.source = costumeReference(d.target, d.costume);
                } catch {}
        }
    }
    recordInitial(e) {
        const record = e.record,
            b = record.binding;
        if (!b) return;
        record.mesh = {...record.mesh, nodes: e.localRest.map(n => transformPoint(poseMatrix(e.lastPose), n))};
        record.initial = e.world.softBodies.states(record);
        record.initialDefinition = null;
        b.referencePose = {...e.lastPose};
        b.initialTarget = captureSoftTarget(e.target);
        if (!b.transient) this.controller.changed();
    }
    syncCamera(e) {
        const error = cameraMismatch(this.controller.runtime, e),
            previous = e.cameraError || '';
        e.cameraError = error;
        const control = this.controller.foreignPose.error(e.target),
            oldControl = e.controlError || '';
        e.controlError = control;
        this.controller.softRenderer.setForeignSuspended(e.render, !!control);
        if (oldControl && control !== oldControl && e.controlDiagnostic && !e.controlDiagnostic.supersededBy)
            e.controlDiagnostic.supersededBy = Date.now();
        if (oldControl && !control && !error && !e.sourceError) {
            const pose = softTargetPose(e.target);
            if (!samePose(pose, e.lastPose)) transformSoft(e.world.softBodies, e.record, e.lastPose, pose, e.localRest);
            e.lastPose = pose;
            e.rawDirection = e.target.direction;
            e.rawScale = rawTargetScale(e.target);
            this.updateBinding(e);
        }
        e.world.softBodies.suspend(e.record.id, error || control || e.sourceError);
        if (error && error !== previous) this.controller.error(Error(error));
        if (control && control !== oldControl) {
            this.controller.error(Error(control));
            e.controlDiagnostic = this.controller.errors.at(-1);
        }
        if (control !== oldControl) {
            this.controller.revision++;
            this.controller.requestDraw();
        }
        return !error && !control;
    }
    costumeChanged(e) {
        if (!e.record.binding) {
            this.remove(e.target);
            return;
        }
        if (e.render.drawable.skin !== e.render.proxy) e.render.restoreSkin = e.render.drawable.skin;
        e.render.drawable.skin = e.render.proxy;
        this.changed(e);
        if (e.record.binding.followCostume) this.queueRebuild(e);
        else if (this.controller.stopped || this.controller.paused) {
            e.record.binding.initialTarget = captureSoftTarget(e.target);
            this.controller.changed();
        }
    }
    queueRebuild(e) {
        if (e.shapePending) return e.shapePending;
        let signature;
        try {
            const descriptor = this.descriptor(e.record.binding, e.target);
            signature = descriptor.key;
            const stamp = descriptor.target.getName?.() + ':' + descriptor.costume.name;
            if (e.referenceStamp !== stamp) {
                e.referenceStamp = stamp;
                for (const binding of [e.record.binding, e.record.initialDefinition?.binding].filter(Boolean))
                    try {
                        const d = this.controller.cache.source(binding, e.target);
                        binding.source = costumeReference(d.target, d.costume);
                    } catch {}
            }
            e.sourceError = '';
            this.syncCamera(e);
        } catch (error) {
            if (e.error !== error.message) this.controller.error(error);
            e.error = e.sourceError = error.message;
            this.syncCamera(e);
            return;
        }
        if (signature === e.signature || signature === e.failedSignature) return;
        const promise = this.rebuild(e)
            .catch(error => {
                if (this.entries.get(e.target.id) === e && !error.message.includes('取消')) {
                    e.failedSignature = signature;
                    e.error = error.message;
                    this.controller.error(error);
                }
            })
            .finally(() => {
                e.shapePending = null;
            });
        e.shapePending = promise;
        return promise;
    }
    write(e, pose, restoreScale = false) {
        if (!this.syncCamera(e)) return;
        const t = e.target,
            runtime = this.controller.runtime,
            options = runtime.runtimeOptions,
            oldFence = options?.fencing;
        const oldLimit = t.__limitedByBoundary,
            ownLimit = Object.hasOwn(t, '__limitedByBoundary'),
            camera =
                !!(runtime.ext_GandiKamera || Object.getPrototypeOf(t)?.GandiKamera_origFun?.setXY) &&
                writable(t, '__limitedByBoundary');
        this.writing++;
        try {
            if (options) options.fencing = false;
            if (camera) t.__limitedByBoundary = false;
            if (restoreScale) {
                if ('size2d' in t) t.size2d = [...e.rawScale];
                else t.setSize(e.rawScale[0]);
                t.setDirection(e.rawDirection);
            }
            t.setXY(pose.x, pose.y, true);
            if (!t.rotationStyle || t.rotationStyle === 'all around') t.setDirection(pose.direction);
            e.lastPose = softTargetPose(t);
            e.rawDirection = t.direction;
            e.rawScale = rawTargetScale(t);
            this.updateBinding(e);
        } finally {
            if (options) options.fencing = oldFence;
            if (camera) {
                if (ownLimit) t.__limitedByBoundary = oldLimit;
                else delete t.__limitedByBoundary;
            }
            this.writing--;
        }
    }
    sync(world) {
        for (const e of [...this.entries.values()]) {
            if (world && e.world !== world) continue;
            const c = this.controller,
                r = c.runtime.renderer;
            if (
                c.worlds.get(e.world.id) !== e.world ||
                e.world._softBodies?.entries.get(e.record.id) !== e.record ||
                (!e.cameraPending && !c.isLive(e.target)) ||
                r._allDrawables[e.target.drawableID] !== e.render.drawable
            ) {
                this.remove(e.target);
                continue;
            }
            if (e.render.drawable.skin !== e.render.proxy && e.render.drawable.skin !== e.render.restoreSkin) {
                this.costumeChanged(e);
                continue;
            }
            this.changed(e);
            if (e.record.binding) this.queueRebuild(e);
        }
    }
    afterStep(world) {
        for (const e of this.entries.values())
            if (e.world === world && e.record.config.enabled && !e.record.suspended) {
                const rotate = !e.target.rotationStyle || e.target.rotationStyle === 'all around';
                this.write(e, fitSoftPose(world.softBodies, e.record, e.localRest, e.lastPose, rotate));
            }
    }
    remove(target, {removeStructure = true, cancelPending = true} = {}) {
        if (cancelPending) this.controller.pending.delete(target.id);
        this.restoreCloneHook(target);
        const e = this.entries.get(target.id);
        if (!e) return false;
        this.entries.delete(target.id);
        for (const {method, original, own, wrapper} of e.hooks)
            if (target[method] === wrapper) {
                if (own) target[method] = original;
                else delete target[method];
            }
        if (e.scaleHook && Object.getOwnPropertyDescriptor(target, 'size2d')?.set === e.scaleHook.wrapper) {
            if (e.scaleHook.descriptor) Object.defineProperty(target, 'size2d', e.scaleHook.descriptor);
            else delete target.size2d;
        }
        this.controller.softRenderer.remove(e.render.drawableID);
        if (removeStructure && e.world._softBodies?.entries.get(e.record.id) === e.record)
            e.world.softBodies.remove(e.record.id);
        return true;
    }
    recordRemoved(world, record) {
        const e = [...this.entries.values()].find(e => e.world === world && e.record === record);
        if (e) this.remove(e.target, {removeStructure: false});
    }
    update(e, patch) {
        if (e.record.config.kind === 'rope') return this.controller.ropes.update(e, patch);
        if (['source', 'followCostume', 'spacing', 'threshold', 'precision', 'kind'].some(k => Object.hasOwn(patch, k)))
            return this.rebuild(e, patch);
        e.world.softBodies.update(e.record.id, patch);
        if (e.target) this.syncCamera(e);
        this.controller.changed();
        return e;
    }
    resetOne(e) {
        const saved = e.world.softBodies.definition(e.record, false);
        if (!e.target || !saved.binding) throw Error('软体角色尚未绑定');
        const descriptor = this.controller.cache.source(saved.binding, e.target);
        if (!descriptor.skin) throw Error('软体造型尚未载入渲染器');
        this.controller.pending.delete(e.target.id);
        const next = e.world.softBodies.replace(e.record.id, saved);
        this.remove(e.target, {removeStructure: false});
        this.reset(e.world);
        this.controller.changed();
        return this.entries.get(e.target.id) || {world: e.world, record: next};
    }
    status(e) {
        const system = e.world.points,
            p = system.pool,
            record = e.record;
        let stats = record.stats;
        if (!stats || stats.revision !== system.revision) {
            let mass = 0,
                x = 0,
                y = 0,
                vx = 0,
                vy = 0;
            for (const i of record.indices) {
                mass += p.mass[i];
                x += p.mass[i] * p.x[i];
                y += p.mass[i] * p.y[i];
                vx += p.mass[i] * p.vx[i];
                vy += p.mass[i] * p.vy[i];
            }
            stats = record.stats = {
                revision: system.revision,
                centerX: x / mass,
                centerY: y / mass,
                vx: vx / mass,
                vy: vy / mass,
                totalMass: mass
            };
        }
        return {
            ...copy(record.config),
            id: JSON.stringify([e.world.id, record.id]),
            world: e.world.id,
            ...(record.binding ? normalizeSoftSource(record.binding) : {}),
            nodes: record.indices.length,
            connections: record.edges.length,
            pins: record.pins.length,
            ...stats,
            isClone: !!record.binding?.transient,
            cameraError: e.cameraError || '',
            controlError: e.controlError || '',
            error: e.controlError || e.error || record.bindingError || record.tearError || '',
            bound: !!e.target
        };
    }
    cancelWorld(world) {
        for (const [id, request] of this.controller.pending)
            if (request.kind === 'soft' && request.world === world) this.controller.pending.delete(id);
    }
    savedDefinition(input) {
        const saved = copy(input);
        for (const definition of [saved, saved.initialDefinition].filter(Boolean)) {
            const b = definition.binding;
            if (!b) continue;
            let target;
            try {
                target = resolveSoftTarget(this.controller.runtime, b);
            } catch {
                continue;
            }
            b.source = rebaseBoundCostume(b.source, b, target);
            if (!b.transient && targetPersistentId(target)) b.persistentId = targetPersistentId(target);
            b.targetName = target.getName?.() || target.sprite?.name;
            try {
                const source = this.controller.cache.source(b, target);
                b.source = costumeReference(source.target, source.costume);
            } catch {}
        }
        return saved;
    }
    restoreTarget(target, state) {
        const costume =
            target.getCostumes?.().find(c => costumeIs(c, state.costume)) ||
            target.getCostumes?.().find(c => state.costumeAssetId && c.assetId === state.costumeAssetId);
        if (!costume) throw Error('软体角色快照中的造型不存在：' + state.costume);
        const runtime = this.controller.runtime,
            options = runtime.runtimeOptions,
            fence = options?.fencing,
            limit = target.__limitedByBoundary,
            ownLimit = Object.hasOwn(target, '__limitedByBoundary'),
            canLimit = writable(target, '__limitedByBoundary');
        this.writing++;
        try {
            if (options) options.fencing = false;
            if (canLimit) target.__limitedByBoundary = false;
            this.controller.restoreTargetState(target, {...state, costume: costume.name});
            target.setXY(state.x, state.y, true);
        } finally {
            if (options) options.fencing = fence;
            if (canLimit) {
                if (ownLimit) target.__limitedByBoundary = limit;
                else delete target.__limitedByBoundary;
            }
            this.writing--;
        }
    }
    reset(world) {
        for (const e of [...this.entries.values()])
            if (e.world === world && world._softBodies?.entries.get(e.record.id) !== e.record)
                this.remove(e.target, {removeStructure: false});
        for (const record of world._softBodies?.entries.values() || []) {
            const b = record.binding;
            if (!b || [...this.entries.values()].some(e => e.record === record)) continue;
            try {
                const target = resolveSoftTarget(this.controller.runtime, b);
                if (this.entries.has(target.id) || this.controller.targets.has(target.id))
                    throw Error('保存的软体角色已绑定其他物理对象：' + b.targetName);
                for (const binding of [b, record.initialDefinition?.binding].filter(Boolean)) {
                    binding.source = rebaseBoundCostume(binding.source, binding, target);
                    if (!binding.transient) {
                        const id = ensureTargetReference(target, this.controller.runtime).persistentId;
                        if (binding.persistentId !== id) this.controller.targetReferenceMigrationPending = true;
                        binding.persistentId = id;
                    }
                    binding.targetName = target.getName?.() || target.sprite?.name;
                    binding.targetId = target.id;
                }
                const descriptor = this.controller.cache.source({...b, followCostume: false}, target);
                if (!descriptor.skin) throw Error('软体造型尚未载入渲染器');
                b.source = costumeReference(descriptor.target, descriptor.costume);
                if (record.initialDefinition?.binding) {
                    const initial = record.initialDefinition.binding,
                        source = this.controller.cache.source(initial, target);
                    initial.source = costumeReference(source.target, source.costume);
                }
                this.restoreTarget(target, b.targetState);
                const e = this.bind(world, record, target, descriptor.skin);
                e.signature = descriptor.key;
                record.bindingError = '';
            } catch (error) {
                world.softBodies.suspend(record.id, error.message);
                if (record.bindingError !== error.message) this.controller.error(error);
                record.bindingError = error.message;
            }
        }
    }
    cloneCreated(target, source) {
        const parent = this.cloneSource || (source && this.entries.get(source.id));
        if (!parent || !parent.record.binding || !parent.record.config.inheritClones || target.isOriginal !== false)
            return;
        const runtime = this.controller.runtime,
            method = target.initDrawable;
        if (typeof method !== 'function' || !writable(target, 'initDrawable') || !writable(runtime, 'startHats')) {
            this.controller.error(Error('宿主无法在克隆脚本开始前绑定软体'));
            return;
        }
        const own = Object.hasOwn(target, 'initDrawable'),
            owner = this;
        const wrapper = function (...args) {
            owner.restoreCloneHook(target);
            const startHats = runtime.startHats,
                queued = [];
            let active = true;
            const hats = function (...args) {
                if (active && args[0] === 'control_start_as_clone' && args[2] === target) {
                    queued.push(args);
                    return [];
                }
                return startHats.apply(this, args);
            };
            runtime.startHats = hats;
            let result;
            try {
                result = method.apply(this, args);
                target.updateAllDrawableProperties();
                owner.inheritClone(parent, target);
            } catch (error) {
                owner.controller.error(error);
            } finally {
                active = false;
                if (runtime.startHats === hats) runtime.startHats = startHats;
            }
            for (const args of queued) runtime.startHats(...args);
            return result;
        };
        this.cloneHooks.set(target, {original: method, own, wrapper});
        target.initDrawable = wrapper;
    }
    inheritClone(parent, target) {
        if (this.entries.get(parent.target.id) !== parent || this.controller.disposed) return;
        const source = parent.record,
            pose = softTargetPose(target),
            matrix = poseMatrix(pose),
            delta = multiply(matrix, inverseMatrix(poseMatrix(parent.lastPose))),
            p = parent.world.points.pool;
        const mesh = {...copy(source.mesh), nodes: parent.localRest.map(n => transformPoint(matrix, n))};
        const initial = [...source.indices].map(i => {
            const node = transformPoint(delta, {x: p.x[i], y: p.y[i], mass: p.mass[i], radius: p.radius[i]});
            node.vx = delta[0] * p.vx[i] + delta[2] * p.vy[i];
            node.vy = delta[1] * p.vx[i] + delta[3] * p.vy[i];
            return node;
        });
        const binding = createSoftBinding(target, source.binding),
            record = parent.world.softBodies.create({
                config: {
                    ...copy(source.config),
                    id: 'soft-clone:' + uid(),
                    name: target.getName() + ' · 克隆' + ++this.cloneCounter
                },
                mesh,
                initial,
                binding
            });
        // Like rigid-body clone inheritance, external joints/anchors are not
        // copied. Each clone receives independent nodes, velocities and UVs.
        try {
            const e = this.bind(parent.world, record, target, parent.render.sourceSkin, {pendingClone: true});
            e.signature = parent.signature;
            return e;
        } catch (error) {
            parent.world.softBodies.remove(record.id);
            throw error;
        }
    }
    restoreCloneHook(target) {
        const h = this.cloneHooks.get(target);
        if (!h) return;
        if (target.initDrawable === h.wrapper) {
            if (h.own) target.initDrawable = h.original;
            else delete target.initDrawable;
        }
        this.cloneHooks.delete(target);
    }
    clear() {
        for (const [id, request] of this.controller.pending)
            if (request.kind === 'soft') this.controller.pending.delete(id);
        for (const target of this.cloneHooks.keys()) this.restoreCloneHook(target);
        for (const e of [...this.entries.values()]) this.remove(e.target);
    }
    inspect() {
        return {
            bindings: [...this.entries.values()].map(e => ({
                id: e.record.id,
                world: e.world.id,
                target: e.target.id,
                isClone: e.record.binding?.transient || false,
                pose: {...e.lastPose},
                cameraError: e.cameraError || '',
                controlError: e.controlError || '',
                error: e.controlError || e.error || '',
                rebuilding: !!e.shapePending
            }))
        };
    }
}
