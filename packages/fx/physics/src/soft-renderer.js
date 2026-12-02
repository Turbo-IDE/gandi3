import {getDrawBridge} from '@gandi-engine/fx-core/src/draw-bridge.js';
import {watchContext} from '@gandi-engine/fx-core/src/context-state.js';
import {withGLState} from '@gandi-engine/fx-core/src/gl-state.js';
import {SoftSampling, registerMeshSampler} from './soft-sampling.js';
import {SoftNormals} from './soft-normals.js';
import {registerNativeMesh} from './soft-native-draw.js';
import {registerNormalSurface} from '@gandi-engine/fx-core/src/normal-surface.js';
import {screenPassProjection} from '@gandi-engine/fx-core/src/script/coordinates.js';
import {styledMeshShader, normalMeshShader, opticalMeshShader} from './soft-shader.js';
import {normalProjection} from './soft-normal-math.js';

const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const writable = (object, key) => {
    for (let at = object; at; at = Object.getPrototypeOf(at)) {
        const d = Object.getOwnPropertyDescriptor(at, key);
        if (d) return 'value' in d ? d.writable !== false : Boolean(d.set);
    }
    return Object.isExtensible(object);
};
const methods = [
    'updateCPURenderAttributes',
    'isTouching',
    'getFastBounds',
    'getBounds',
    'getAABB',
    'getBoundsForBubble',
    'needsConvexHullPoints'
];

export class SoftRenderer {
    constructor(controller) {
        this.controller = controller;
        this.renderer = controller.runtime.renderer;
        this.gl = this.renderer?._gl;
        this.entries = new Map();
        this.opticalShaders = new Map();
        this.styledShaders = new Map();
        this.normalShaders = new Map();
        this.uploads = 0;
        this.drawCalls = 0;
        this.error = '';
        if (!this.gl?.createVertexArray) {
            this.error = '软体显示需要 WebGL2';
            return;
        }
        this.bridge = getDrawBridge(this.renderer);
        if (!this.bridge.interceptSupported) {
            this.error = '宿主未提供软体绘制入口';
            return;
        }
        this.before = this.bridge.before(() => this.sync());
        this.context = watchContext(controller.runtime, {
            priority: 26,
            lost: () => {
                this.lost = true;
            },
            restored: () => {
                this.lost = false;
                this.opticalShaders.clear();
                this.styledShaders.clear();
                this.normalShaders.clear();
                for (const e of this.entries.values()) {
                    e.buffer = e.sampler = null;
                    e.vaos.clear();
                    e.revision = -1;
                    e.normals?.contextRestored();
                }
                controller.requestDraw();
            }
        });
    }
    bind(world, record, target, sourceSkin, options = {}) {
        if (this.error) throw Error(this.error);
        const r = this.renderer,
            d = r._allDrawables[target?.drawableID];
        const mesh = options.geometry ? options.geometry().mesh : record.mesh;
        if (!d || !sourceSkin || !mesh.triangles.length || mesh.nodes.some(n => !n.uv))
            throw Error('软体显示需要有效角色、纹理和带 UV 的三角形');
        if (this.entries.has(d.id)) throw Error('角色已经绑定软体显示');
        if (d.enabledExtraEffect) throw Error('软体暂不支持角色的九宫格、平铺等额外渲染效果');
        for (const method of methods) if (!writable(d, method)) throw Error('宿主不允许接入软体命中检测：' + method);
        const Rectangle = d.getAABB().constructor;
        const e = {
            owner: this,
            renderer: r,
            world,
            record,
            target,
            drawable: d,
            drawableID: d.id,
            sourceSkin,
            restoreSkin: d.skin,
            hooks: [],
            vaos: new Map(),
            revision: -1,
            samplePoint: new Float64Array(3),
            sampleColor: new Uint8ClampedArray(4),
            touchColor: new Uint8ClampedArray(4),
            ...options
        };
        try {
            // A private silhouette prevents bitmap fast paths from reading the
            // undeformed image. The actual costume skin/texture is never edited.
            e.skinId = withGLState(this.gl, () => r.createBitmapSkin(new ImageData(1, 1), 1));
            e.proxy = r._allSkins[e.skinId];
            for (const key of ['size', 'rotationCenter'])
                Object.defineProperty(e.proxy, key, {configurable: true, get: () => e.sourceSkin[key]});
            for (const method of ['getTexture', 'getUniforms', 'useNearest'])
                e.proxy[method] = (...args) => e.sourceSkin[method](...args);
            e.proxy.updateSilhouette = () => {};
            e.proxy._silhouette._colorData = null;
            e.sourceDrawable = new d.constructor(-1, r);
            e.sourceDrawable.skin = sourceSkin;
            e.sourceDrawable.updateCPURenderAttributes();
            e.sampling = new SoftSampling(e);
            e.normals = new SoftNormals(e);
            const hook = (method, custom) => {
                const own = Object.hasOwn(d, method),
                    original = d[method],
                    wrapper = function (...args) {
                        return e.foreignSuspended ? original.apply(this, args) : custom(...args);
                    };
                d[method] = wrapper;
                e.hooks.push({method, own, original, wrapper});
            };
            const bounds = result => {
                e.sampling.prepare();
                const b = e.sampling.bounds;
                result ||= new Rectangle();
                result.initFromBounds(b.left, b.right, b.bottom, b.top);
                return result;
            };
            hook('updateCPURenderAttributes', () => {
                d.updateMatrix();
                e.sampling.prepare();
            });
            hook('isTouching', point => e.sampling.sample(point, e.touchColor, ~64)[3] > 0);
            for (const method of ['getFastBounds', 'getBounds', 'getAABB', 'getBoundsForBubble']) hook(method, bounds);
            hook('needsConvexHullPoints', () => false);
            this.activateSurface(e);
            e.unregisterDraw = this.bridge.register(d.id, (projection, pass, options) =>
                this.draw(e, projection, pass, options)
            );
            e.unregisterNative = registerNativeMesh(r, this.bridge, d.id, (projection, mode, options) =>
                this.draw(e, projection, mode, options, true)
            );
            e.sourceRevision = 0;
            e.altered = () => {
                e.sourceRevision++;
                e.proxy.emit('WasAltered');
                this.controller.requestDraw();
            };
            sourceSkin.addListener('WasAltered', e.altered);
            Object.defineProperty(e.proxy, '_gandiVideoFrame', {
                get: () =>
                    (e.geometry ? e.geometry().revision : e.world.points.positionRevision) +
                    ':' +
                    (e.record.topologyRevision || 0) +
                    ':' +
                    e.sourceRevision
            });
            d.skin = e.proxy;
            this.entries.set(d.id, e);
            this.controller.requestDraw();
            return e;
        } catch (error) {
            this.release(e);
            throw error;
        }
    }
    activateSurface(e) {
        e.unregisterNormal ||= registerNormalSurface(e.drawable, e.normals);
        e.unregisterSample ||= registerMeshSampler(e.drawable, (point, color, mask) =>
            e.sampling.sample(point, color, mask)
        );
    }
    setForeignSuspended(e, value) {
        value = !!value;
        if (e.foreignSuspended === value) return;
        e.foreignSuspended = value;
        if (value) {
            e.unregisterNormal?.();
            e.unregisterNormal = null;
            e.unregisterSample?.();
            e.unregisterSample = null;
        } else this.activateSurface(e);
        e.proxy.emit('WasAltered');
        this.controller.requestDraw();
    }
    drawSource(e, projection, mode, options) {
        const d = e.drawable,
            skin = d.skin,
            native = this.bridge.physicsNativeDraw?.entries,
            callback = native?.get(d.id);
        if (callback) native.delete(d.id);
        d.skin = e.sourceSkin;
        try {
            return this.bridge.drawOriginal([d.id], mode, projection, {...options, startIndex: 0, endIndex: 1});
        } finally {
            d.skin = skin;
            if (callback && !native.has(d.id)) native.set(d.id, callback);
        }
    }
    sync() {
        if (this.controller.disposed) return;
        for (const [id, e] of this.entries) {
            if (
                this.controller.worlds.get(e.world.id) !== e.world ||
                e.world._softBodies?.entries.get(e.record.id) !== e.record ||
                this.renderer._allDrawables[id] !== e.drawable ||
                e.drawable.skin !== e.proxy
            ) {
                this.remove(id);
                continue;
            }
            // Optical raster caches must observe deformation even when a node
            // moves without changing the sprite's pose or overall bounds.
            const revision =
                (e.geometry ? e.geometry().revision : e.world.points.positionRevision) +
                ':' +
                (e.record.topologyRevision || 0);
            if (e.surfaceRevision !== revision) {
                e.surfaceRevision = revision;
                e.proxy.emit('WasAltered');
            }
        }
    }
    prepare(e) {
        const system = e.world.points,
            geometry = e.geometry?.(),
            mesh = geometry?.mesh || e.record.mesh,
            p = geometry?.pool || system.pool,
            ids = geometry?.indices || e.record.indices,
            key = (geometry?.revision ?? system.positionRevision) + ':' + (e.record.topologyRevision || 0),
            gl = this.gl;
        if (e.buffer && e.revision === key && e.mesh === mesh) return;
        const count = mesh.triangles.length * 3;
        if (!e.data || e.data.length < count * 4) e.data = new Float32Array(count * 4);
        let at = 0;
        for (const face of mesh.triangles)
            for (const n of face) {
                const i = ids[n],
                    uv = mesh.nodes[n].uv;
                e.data[at++] = p.x[i];
                e.data[at++] = p.y[i];
                e.data[at++] = uv[0];
                e.data[at++] = uv[1];
            }
        e.buffer ||= gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, e.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, e.data.subarray(0, at), gl.DYNAMIC_DRAW);
        e.count = count;
        e.revision = key;
        e.mesh = mesh;
        this.uploads++;
    }
    shaderVAO(e, shader) {
        let vao = e.vaos.get(shader.program);
        const gl = this.gl;
        if (!vao) {
            vao = gl.createVertexArray();
            gl.bindVertexArray(vao);
            gl.bindBuffer(gl.ARRAY_BUFFER, e.buffer);
            for (const [name, offset] of [
                ['a_position', 0],
                ['a_texCoord', 8]
            ]) {
                const at = gl.getAttribLocation(shader.program, name);
                if (at < 0) continue;
                gl.enableVertexAttribArray(at);
                gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 16, offset);
            }
            const tangent = gl.getAttribLocation(shader.program, 'a_meshTangents');
            if (tangent >= 0) {
                gl.bindBuffer(gl.ARRAY_BUFFER, e.normals.buffer);
                gl.enableVertexAttribArray(tangent);
                gl.vertexAttribPointer(tangent, 4, gl.FLOAT, false, 16, 0);
            }
            e.vaos.set(shader.program, vao);
        } else gl.bindVertexArray(vao);
    }
    draw(e, projection, pass, options = {}, native = false) {
        if (e.foreignSuspended) return this.drawSource(e, projection, native ? pass : 'default', options);
        if (this.lost || this.context?.state?.blocked || !this.controller.state.enabled || !e.record.config.enabled)
            return;
        const style = e.style?.();
        let mode = native ? pass : 'default';
        if (
            !native &&
            !['color', 'emissionSource', 'coverage', 'receiver', 'normal', ...(style ? ['emission'] : [])].includes(
                pass
            )
        )
            return;
        if (pass === 'emission' && !style?.glow) return;
        if (e.world.config.space === 'screen') {
            projection = screenPassProjection(this.renderer, projection, (e.screenProjection ||= new Float32Array(16)));
            if (!projection) return;
        }
        const gl = this.gl,
            d = e.drawable,
            skin = d.skin === e.proxy ? e.sourceSkin : d.skin;
        try {
            withGLState(
                gl,
                () => {
                    if (d.enabledExtraEffect) throw Error('软体暂不支持角色的九宫格、平铺等额外渲染效果');
                    this.prepare(e);
                    const scale = d.scale;
                    if (options.framebufferWidth && options.framebufferHeight) {
                        scale[0] *= options.framebufferWidth / this.renderer._nativeSize[0];
                        scale[1] *= options.framebufferHeight / this.renderer._nativeSize[1];
                    }
                    const sourceUniforms = skin.getUniforms(scale);
                    if (!sourceUniforms.u_skin) return;
                    const normal = options.fxNormalMap,
                        lit = !!options.lighting && pass === 'color' && mode === 'default' && this.renderer.lighting?.active,
                        manager = this.renderer._shaderManager,
                        litMask = lit ? manager.constructor.EXTRA_EFFECT_INFO?.lit?.mask || 0 : 0,
                        bits = (d.enabledEffects & (options.effectMask ?? d.enabledEffects)) | litMask;
                    // 软体、绳也吃光照：和角色同一版着色器。那一版编不过就退回不带光照的
                    let shader = manager.getShader(mode, bits) || manager.getShader(mode, bits & ~litMask);
                    if (style) {
                        if (!this.styledShaders.has(shader.program))
                            this.styledShaders.set(shader.program, styledMeshShader(gl, shader));
                        shader = this.styledShaders.get(shader.program);
                    }
                    if (normal) {
                        e.normals.prepareGPU();
                        if (!this.normalShaders.has(shader.program))
                            this.normalShaders.set(shader.program, normalMeshShader(gl, shader));
                        shader = this.normalShaders.get(shader.program);
                    } else if (!native && ['coverage', 'receiver', 'normal'].includes(pass)) {
                        if (!this.opticalShaders.has(shader.program))
                            this.opticalShaders.set(shader.program, opticalMeshShader(gl, shader));
                        shader = this.opticalShaders.get(shader.program);
                    }
                    gl.useProgram(shader.program);
                    this.shaderVAO(e, shader);
                    // Native touching-color uses stencil and a disabled color mask.
                    // Preserve those settings, as well as scissor, blend and viewport.
                    gl.disable(gl.CULL_FACE);
                    gl.disable(gl.DEPTH_TEST);
                    gl.activeTexture(gl.TEXTURE0);
                    gl.bindSampler(0, null);
                    gl.bindTexture(gl.TEXTURE_2D, sourceUniforms.u_skin);
                    const filter = skin.useNearest(scale, d) ? gl.NEAREST : gl.LINEAR;
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
                    if (style) {
                        e.sampler ||= gl.createSampler();
                        gl.samplerParameteri(e.sampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                        gl.samplerParameteri(e.sampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                        gl.samplerParameteri(e.sampler, gl.TEXTURE_WRAP_S, style.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
                        gl.samplerParameteri(e.sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                        gl.bindSampler(0, e.sampler);
                    }
                    let normalUniforms = {};
                    if (normal) {
                        const image = normal.skin.getUniforms(scale).u_skin;
                        if (!image) throw Error('软体法线图片尚未就绪');
                        gl.activeTexture(gl.TEXTURE1);
                        gl.bindTexture(gl.TEXTURE_2D, image);
                        e.normals.sampler ||= gl.createSampler();
                        const normalFilter = normal.skin.useNearest(scale, d) ? gl.NEAREST : gl.LINEAR;
                        gl.samplerParameteri(e.normals.sampler, gl.TEXTURE_MIN_FILTER, normalFilter);
                        gl.samplerParameteri(e.normals.sampler, gl.TEXTURE_MAG_FILTER, normalFilter);
                        gl.samplerParameteri(e.normals.sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                        gl.samplerParameteri(e.normals.sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                        gl.bindSampler(1, e.normals.sampler);
                        normalUniforms = {
                            u_meshNormalSkin: image,
                            u_meshNormalProjection: normalProjection(projection, normal.stageSize),
                            u_meshNormalOptions: [normal.strength, normal.strength * (normal.flipY ? -1 : 1)],
                            u_meshNormalWeight: normal.weight ? 1 : 0
                        };
                    }
                    const uniforms = {
                        ...d.getUniforms(),
                        ...sourceUniforms,
                        ...(litMask ? this.renderer.lighting.uniformsFor(d) : null),
                        ...options.extraUniforms,
                        u_modelMatrix: identity,
                        u_projectionMatrix: projection,
                        ...normalUniforms,
                        u_meshPass: pass === 'normal' ? 2 : 1,
                        u_meshMaterial: options.fxMaterial || [1, 0, 0, 1],
                        u_meshTint: style
                            ? [
                                  ...style.rgb.map(v => v * style.alpha * (pass === 'emission' ? style.glow : 1)),
                                  style.alpha
                              ]
                            : [1, 1, 1, 1]
                    };
                    for (const [key, value] of Object.entries(uniforms)) shader.uniformSetters[key]?.(value);
                    gl.drawArrays(gl.TRIANGLES, 0, e.count);
                    this.drawCalls++;
                    e.error = '';
                },
                options.fxGLState
            );
        } catch (error) {
            if (e.error !== error.message) this.controller.error(error);
            e.error = error.message;
        }
    }
    release(e) {
        e.unregisterNormal?.();
        e.normals?.dispose();
        e.unregisterNative?.();
        e.unregisterDraw?.();
        e.unregisterSample?.();
        if (e.altered) e.sourceSkin.removeListener('WasAltered', e.altered);
        for (const {method, own, original, wrapper} of e.hooks)
            if (e.drawable[method] === wrapper) {
                if (own) e.drawable[method] = original;
                else delete e.drawable[method];
            }
        if (e.drawable.skin === e.proxy) e.drawable.skin = e.restoreSkin;
        e.sourceDrawable?.dispose();
        for (const vao of e.vaos.values()) this.gl.deleteVertexArray(vao);
        if (e.buffer) this.gl.deleteBuffer(e.buffer);
        if (e.sampler) this.gl.deleteSampler(e.sampler);
        if (e.skinId !== undefined) this.renderer.destroySkin(e.skinId);
        // Restore the native alpha-test function, which is set per instance.
        if (this.renderer._allDrawables[e.drawableID] === e.drawable) e.drawable.updateCPURenderAttributes();
    }
    remove(id) {
        const e = this.entries.get(id);
        if (!e) return false;
        this.entries.delete(id);
        this.release(e);
        this.controller.requestDraw();
        return true;
    }
    setSource(e, skin) {
        if (e.sourceSkin === skin) return;
        e.sourceSkin.removeListener('WasAltered', e.altered);
        e.sourceSkin = skin;
        skin.addListener('WasAltered', e.altered);
        e.sourceDrawable.skin = skin;
        e.altered();
    }
    inspect() {
        return {
            available: !!this.bridge && !this.error,
            error: this.error,
            drawCalls: this.drawCalls,
            uploads: this.uploads,
            objects: [...this.entries.values()].map(e => ({
                id: e.record.id,
                drawable: e.drawableID,
                triangles: e.count / 3 || 0,
                error: e.error || '',
                samplingBuilds: e.sampling.builds
            }))
        };
    }
    dispose() {
        this.before?.();
        for (const id of this.entries.keys()) this.remove(id);
        this.context?.release();
        for (const shader of [
            ...this.opticalShaders.values(),
            ...this.styledShaders.values(),
            ...this.normalShaders.values()
        ])
            this.gl.deleteProgram(shader.program);
        this.opticalShaders.clear();
        this.styledShaders.clear();
        this.normalShaders.clear();
    }
}
