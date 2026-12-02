import {getImageResources} from '@gandi-engine/fx-core/src/image-resources.js';
import {watchContext} from '@gandi-engine/fx-core/src/context-state.js';
import {withGLState} from '@gandi-engine/fx-core/src/gl-state.js';
import {RopeGeometry} from './rope-geometry.js';

export class RopeRenderer {
    constructor(controller) {
        this.controller = controller;
        this.renderer = controller.runtime.renderer;
        this.gl = this.renderer?._gl;
        this.entries = new Map();
        this.error = controller.softRenderer.error;
        if (this.error) return;
        this.images = getImageResources(controller.runtime);
        this.bridge = controller.softRenderer.bridge;
        this.before = this.bridge.before(() => this.sync());
        this.context = watchContext(controller.runtime, {
            priority: 27,
            lost: () => {
                this.lost = true;
            },
            restored: () => {
                this.lost = false;
                for (const e of this.entries.values()) {
                    const old = e.white;
                    this.makeWhite(e);
                    e.render.restoreSkin = this.renderer._allSkins[e.white];
                    if (e.wrapper.texture?.ready) this.setSource(e.wrapper);
                    else controller.softRenderer.setSource(e.render, this.renderer._allSkins[e.white]);
                    this.renderer.destroySkin(old);
                }
                controller.requestDraw();
            }
        });
    }
    makeWhite(e) {
        e.white = withGLState(this.gl, () =>
            this.renderer.createBitmapSkin(new ImageData(new Uint8ClampedArray([255, 255, 255, 255]), 1, 1), 1)
        );
    }
    async load(source, target) {
        if (!source) return null;
        if (this.error) throw Error(this.error);
        const resource = this.images.acquire(source, target);
        try {
            const result = await resource.promise;
            if (!result.ok || !resource.ready) throw Error(resource.error || '软绳纹理尚未可用');
            return resource;
        } catch (error) {
            this.images.release(resource);
            throw error;
        }
    }
    source(e) {
        const resource = e.wrapper.texture;
        return resource?.ready ? this.renderer._allSkins[resource.skinId] : this.renderer._allSkins[e.white];
    }
    setSource(wrapper) {
        const e = this.entries.get(wrapper.key);
        if (e?.render) {
            const skin = this.source(e);
            if (skin) this.controller.softRenderer.setSource(e.render, skin);
        }
    }
    style(e) {
        const a = e.wrapper.record.config.appearance;
        if (e.color !== a.color) {
            e.color = a.color;
            e.rgb = [1, 3, 5].map(i => parseInt(a.color.slice(i, i + 2), 16) / 255);
        }
        return {
            rgb: e.rgb,
            alpha: a.visible ? a.alpha : 0,
            repeat: a.textureMode === 'repeat',
            glow: e.wrapper.record.config.lighting.glow
        };
    }
    sample(e, u, v, out) {
        const pixels = e.wrapper.texture?.ready && e.wrapper.texture.pixels;
        if (!pixels) {
            out.fill(255);
            return out;
        }
        const {width: w, height: h, data} = pixels,
            x = u * w - 0.5,
            y = v * h - 0.5,
            x0 = Math.floor(x),
            y0 = Math.floor(y),
            fx = x - x0,
            fy = y - y0,
            repeat = e.wrapper.record.config.appearance.textureMode === 'repeat';
        out.fill(0);
        const result = (e.colorSample ||= new Float64Array(4));
        result.fill(0);
        for (let j = 0; j < 2; j++)
            for (let i = 0; i < 2; i++) {
                const xx = repeat ? (((x0 + i) % w) + w) % w : Math.max(0, Math.min(w - 1, x0 + i)),
                    yy = Math.max(0, Math.min(h - 1, y0 + j)),
                    offset = (yy * w + xx) * 4,
                    weight = (i ? fx : 1 - fx) * (j ? fy : 1 - fy),
                    alpha = data[offset + 3] / 255;
                for (let k = 0; k < 3; k++) result[k] += data[offset + k] * alpha * weight;
                result[3] += data[offset + 3] * weight;
            }
        out.set(result);
        return out;
    }
    sync() {
        if (this.error || this.lost || this.controller.disposed) return;
        this.controller.ropes.sync();
        const expected = new Set();
        for (const wrapper of this.controller.ropes.entries.values()) {
            const {key, world, record} = wrapper;
            expected.add(key);
            let e = this.entries.get(key);
            if (e?.wrapper !== wrapper) {
                if (e) this.remove(key);
                e = null;
            }
            if (!e) {
                e = {key, wrapper, geometry: new RopeGeometry(world, record)};
                try {
                    this.makeWhite(e);
                    e.drawableID = this.renderer.createDrawable('sprite');
                    this.renderer.updateDrawableSkinId(e.drawableID, e.white);
                    e.render = this.controller.softRenderer.bind(
                        world,
                        record,
                        {drawableID: e.drawableID},
                        this.source(e),
                        {
                            geometry: () => e.geometry.prepare(),
                            style: () => this.style(e),
                            sampleTexture: (u, v, out) => this.sample(e, u, v, out)
                        }
                    );
                    this.entries.set(key, e);
                } catch (error) {
                    if (e.drawableID !== undefined) this.renderer.destroyDrawable(e.drawableID, 'sprite');
                    if (e.white !== undefined) this.renderer.destroySkin(e.white);
                    wrapper.error = error.message;
                    if (this.lastError !== error.message) this.controller.error(error);
                    this.lastError = error.message;
                    continue;
                }
            }
            const a = record.config.appearance;
            this.renderer.updateDrawableVisible(
                e.drawableID,
                this.controller.state.enabled && record.config.enabled && a.visible && a.alpha > 0
            );
            this.setSource(wrapper);
            const signature = JSON.stringify([
                a.color,
                a.alpha,
                a.textureMode,
                record.config.lighting,
                wrapper.texture?.ready,
                wrapper.texture?.skinId
            ]);
            if (e.signature !== signature) {
                e.signature = signature;
                e.render.altered();
            }
        }
        for (const key of this.entries.keys()) if (!expected.has(key)) this.remove(key);
    }
    surfaces() {
        if (this.error || this.lost || this.context?.state?.blocked) return [];
        this.sync();
        return [...this.entries.values()].flatMap(e => {
            const {world, record} = e.wrapper,
                c = record.config;
            if (!c.enabled || !c.appearance.visible || !c.appearance.alpha || !this.controller.state.enabled) return [];
            if (
                world.config.space === 'screen' &&
                this.controller.registry.getCapability('lighting')?.fxScreenSurfacesVersion !== 1
            )
                return [];
            const target = (e.surfaceTarget ||= {
                id: 'physics-rope:' + e.key,
                isStage: false,
                isOriginal: true,
                visible: true,
                drawableID: e.drawableID,
                effects: {},
                sprite: {name: c.name},
                getName: () => e.wrapper.record.config.name
            });
            target.currentCostume = [
                e.geometry.prepare().revision,
                e.render.sourceRevision,
                ...(world.config.space === 'screen' ? this.renderer._projection : [])
            ].join(':');
            target.fxSurface = {
                revision: target.currentCostume,
                material: {
                    enabled: c.lighting.occlude,
                    participatesInLighting: c.lighting.receive,
                    affectsLayers: c.lighting.affectsLayers,
                    transmission: c.lighting.transmission / 100,
                    staticOccluder: false
                },
                textureLight: {
                    enabled: c.lighting.glow > 0,
                    intensity: c.lighting.glow,
                    coreVisibility: 1,
                    layer: c.lighting.layer
                },
                prepareFallback: () => e.render.sampling.prepare(),
                normal: false
            };
            return [target];
        });
    }
    remove(key) {
        const e = this.entries.get(key);
        if (!e) return;
        this.entries.delete(key);
        this.controller.softRenderer.remove(e.drawableID);
        this.renderer.destroyDrawable(e.drawableID, 'sprite');
        this.renderer.destroySkin(e.white);
    }
    inspect() {
        return {
            available: !this.error,
            error: this.error,
            objects: [...this.entries.values()].map(e => ({
                id: e.key,
                drawable: e.drawableID,
                geometryBuilds: e.geometry.builds,
                vertices: e.geometry.data?.mesh.nodes.length || 0,
                error: e.wrapper.error
            }))
        };
    }
    dispose() {
        this.before?.();
        this.context?.release();
        for (const key of this.entries.keys()) this.remove(key);
    }
}
