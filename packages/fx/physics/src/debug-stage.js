import {watchContext} from '@gandi-engine/fx-core/src/context-state.js';
import {getDrawBridge} from '@gandi-engine/fx-core/src/draw-bridge.js';
import {collectPhysicsDebug, DEBUG_LIMITS, drawPhysicsDebug} from './debug-data.js';
import {withGLState, createProgram} from '@gandi-engine/fx-core/src/gl-state.js';

const vertex = `#version 300 es
out vec2 uv;void main(){vec2 p=gl_VertexID==0?vec2(-1.,-1.):gl_VertexID==1?vec2(3.,-1.):vec2(-1.,3.);uv=p*.5+.5;gl_Position=vec4(p,0.,1.);}`;
const fragment = `#version 300 es
precision mediump float;in vec2 uv;uniform sampler2D overlay;out vec4 color;void main(){color=texture(overlay,vec2(uv.x,1.-uv.y));}`;
export class DebugStage {
    constructor(debug) {
        this.debug = debug;
        this.controller = debug.controller;
        this.frames = 0;
        this.last = [];
        this.error = '';
    }
    sync() {
        const enabled = this.debug.stageWorlds().length > 0,
            r = this.controller.runtime.renderer;
        if (!enabled) {
            this.detach();
            return;
        }
        if (this.after || !r?._gl?.createVertexArray || typeof document === 'undefined') return;
        this.renderer = r;
        this.gl = r._gl;
        this.canvas = document.createElement('canvas');
        this.ctx = this.canvas.getContext('2d');
        this.context = watchContext(this.controller.runtime, {
            lost: () => {
                this.texture = this.program = this.vao = null;
            },
            restored: () => {
                this.controller.requestDraw();
            }
        });
        this.after = getDrawBridge(r).after(() => this.draw(), 1000000);
    }
    draw() {
        const r = this.renderer,
            gl = this.gl;
        if (!this.debug.stageWorlds().length || this.context?.state?.blocked) return;
        try {
            const scale = Math.min(1, 2048 / Math.max(gl.drawingBufferWidth, gl.drawingBufferHeight)),
                width = Math.max(1, Math.round(gl.drawingBufferWidth * scale)),
                height = Math.max(1, Math.round(gl.drawingBufferHeight * scale));
            if (this.canvas.width !== width || this.canvas.height !== height) {
                this.canvas.width = width;
                this.canvas.height = height;
            }
            const ctx = this.ctx;
            ctx.clearRect(0, 0, width, height);
            const size = r.getNativeSize(),
                projection = r._projection,
                ratio = Math.max(0.5, width / size[0]);
            let markers = 0,
                visits = 0;
            this.last = [];
            for (const w of this.debug.stageWorlds()) {
                const options = this.debug.options(w),
                    data = collectPhysicsDebug(w, options, {
                        markers: DEBUG_LIMITS.markers - markers,
                        visits: DEBUG_LIMITS.visits - visits
                    });
                markers += data.markers;
                visits += data.visits;
                this.last.push(data);
                const screen =
                    w.config.space === 'screen'
                        ? (x, y) => [(0.5 + x / size[0]) * width, (0.5 - y / size[1]) * height]
                        : (x, y) => [
                              ((1 + projection[0] * x + projection[4] * y + projection[12]) * width) / 2,
                              ((1 - projection[1] * x - projection[5] * y - projection[13]) * height) / 2
                          ];
                drawPhysicsDebug(ctx, data, options, screen, ratio);
                if (data.limited) break;
            }
            if (scale < 1) {
                ctx.fillStyle = '#ffd186';
                ctx.font = `${11 * ratio}px sans-serif`;
                ctx.fillText('舞台调试分辨率上限 2048 像素', 12 * ratio, height - 12 * ratio);
            }
            const draw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING),
                read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
                viewport = gl.getParameter(gl.VIEWPORT),
                scissor = gl.isEnabled(gl.SCISSOR_TEST);
            r._doExitDrawRegion?.();
            try {
                withGLState(gl, () => {
                    if (!this.program) {
                        this.program = createProgram(gl, vertex, fragment);
                        this.vao = gl.createVertexArray();
                        this.texture = gl.createTexture();
                        this.textureWidth = this.textureHeight = 0;
                        this.sampler = gl.getUniformLocation(this.program, 'overlay');
                    }
                    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
                    gl.disable(gl.SCISSOR_TEST);
                    gl.disable(gl.DEPTH_TEST);
                    gl.disable(gl.CULL_FACE);
                    gl.disable(gl.STENCIL_TEST);
                    gl.colorMask(true, true, true, true);
                    gl.useProgram(this.program);
                    gl.bindVertexArray(this.vao);
                    gl.activeTexture(gl.TEXTURE0);
                    gl.bindSampler(0, null);
                    gl.bindTexture(gl.TEXTURE_2D, this.texture);
                    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                    if (this.textureWidth !== width || this.textureHeight !== height) {
                        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.canvas);
                        this.textureWidth = width;
                        this.textureHeight = height;
                    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.canvas);
                    gl.uniform1i(this.sampler, 0);
                    gl.enable(gl.BLEND);
                    gl.blendEquation(gl.FUNC_ADD);
                    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
                    gl.drawArrays(gl.TRIANGLES, 0, 3);
                });
            } finally {
                gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw);
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
                gl.viewport(...viewport);
                gl[scissor ? 'enable' : 'disable'](gl.SCISSOR_TEST);
                r._regionId = null;
            }
            this.frames++;
            this.error = '';
        } catch (error) {
            this.error = error.message;
            this.controller.error(error);
            this.detach();
        }
    }
    detach() {
        this.after?.();
        this.after = null;
        this.context?.release();
        this.context = null;
        if (this.gl) {
            this.gl.deleteTexture(this.texture);
            this.gl.deleteProgram(this.program);
            this.gl.deleteVertexArray(this.vao);
        }
        this.texture = this.program = this.vao = null;
        if (this.canvas) this.canvas.width = this.canvas.height = 0;
        this.canvas = this.ctx = null;
        this.last = [];
    }
    dispose() {
        this.detach();
    }
}
