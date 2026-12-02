import {triangleTangents, normalProjection, projectedNormalBasis, decodeMeshNormal} from './soft-normal-math.js';
import {SoftImageSampling} from './soft-image-sampling.js';
import {screenPassProjection} from '@gandi-engine/fx-core/src/script/coordinates.js';

export class SoftNormals {
    constructor(entry) {
        this.entry = entry;
        this.version = 1;
        this.uploads = 0;
        this.color = new Uint8ClampedArray(4);
        this.vector = [0, 0, 1];
    }
    get revision() {
        const e = this.entry;
        return (
            (e.geometry ? e.geometry().revision : e.world.points.positionRevision) +
            ':' +
            e.record.topologyRevision +
            ':' +
            e.sourceRevision
        );
    }
    prepareGPU() {
        const e = this.entry,
            geometry = e.geometry?.(),
            mesh = geometry?.mesh || e.record.mesh,
            rev = (geometry?.revision ?? e.world.points.positionRevision) + ':' + e.record.topologyRevision,
            gl = e.owner.gl;
        if (this.buffer && this.mesh === mesh && this.gpuRevision === rev) return;
        const p = geometry?.pool || e.world.points.pool,
            ids = geometry?.indices || e.record.indices,
            count = mesh.triangles.length * 12;
        if (!this.data || this.data.length < count) this.data = new Float32Array(count);
        let at = 0;
        for (const tri of mesh.triangles) {
            const [a, b, c] = tri.map(n => ids[n]),
                t = triangleTangents(p.x[a], p.y[a], p.x[b], p.y[b], p.x[c], p.y[c], ...tri.map(n => mesh.nodes[n].uv));
            for (let k = 0; k < 3; k++) {
                this.data.set(t, at);
                at += 4;
            }
        }
        this.buffer ||= gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.data.subarray(0, count), gl.DYNAMIC_DRAW);
        this.mesh = mesh;
        this.gpuRevision = rev;
        this.uploads++;
    }
    prepareCPU({normalSkin, config, projection, stageSize}) {
        const e = this.entry,
            d = e.drawable;
        this.drawable ||= new d.constructor(-2, e.renderer);
        const source = this.drawable;
        if (this.samplingSkin?.source !== normalSkin) {
            this.samplingSkin = new SoftImageSampling(normalSkin);
            source.skin = this.samplingSkin.view;
        }
        this.samplingSkin.nearest = normalSkin.useNearest(d._scale, d);
        source.updateScale([Math.abs(d._scale[0]), Math.abs(d._scale[1])]);
        source.enabledEffects = d.enabledEffects & ~(1 | 32 | 64);
        for (const key of ['u_fisheye', 'u_whirl', 'u_pixelate', 'u_mosaic']) source._uniforms[key] = d._uniforms[key];
        source.updateCPURenderAttributes();
        const matrix = source.getUniforms().u_modelMatrix,
            effective =
                e.world.config.space === 'screen'
                    ? screenPassProjection(e.renderer, projection, (this.projectionMatrix ||= new Float32Array(16)))
                    : projection;
        if (!effective) throw Error('软体法线投影无效');
        const projected = normalProjection(effective, stageSize),
            signature = projected.join(':');
        const context = {
            source,
            matrix,
            transform: (triangle, color, out) => {
                triangle.normalTangents ||= triangleTangents(
                    triangle.ax,
                    triangle.ay,
                    triangle.bx,
                    triangle.by,
                    triangle.cx,
                    triangle.cy,
                    triangle.uvA,
                    triangle.uvB,
                    triangle.uvC
                );
                if (triangle.normalProjection !== signature) {
                    triangle.normalProjection = signature;
                    triangle.normalBasis = projectedNormalBasis(triangle.normalTangents, projected);
                }
                return decodeMeshNormal(color, config.strength, config.flipY, triangle.normalBasis, out);
            },
            color: this.color,
            vector: this.vector
        };
        return {sample: (point, out) => e.sampling.sample(point, out, ~(1 | 32), false, context)};
    }
    contextRestored() {
        this.buffer = this.sampler = null;
        this.gpuRevision = null;
    }
    dispose() {
        this.drawable?.dispose();
        const gl = this.entry.owner.gl;
        if (this.buffer) gl.deleteBuffer(this.buffer);
        if (this.sampler) gl.deleteSampler(this.sampler);
    }
}
