import {cameraSignature, screenWorldMatrix} from '@gandi-engine/fx-core/src/script/coordinates.js';
import {SoftImageSampling} from './soft-image-sampling.js';

const KEY = Symbol.for('gandi.physics.meshSampling.v1');
export function registerMeshSampler(drawable, callback) {
    const ctor = drawable.constructor;
    let bridge = ctor[KEY];
    if (!bridge) {
        const original = ctor.sampleColor4b;
        if (typeof original !== 'function') throw Error('宿主缺少角色颜色采样接口');
        const entries = new WeakMap();
        const wrapper = function (point, object, destination, mask) {
            const sample = entries.get(object);
            return sample ? sample(point, destination, mask) : original.call(this, point, object, destination, mask);
        };
        ctor.sampleColor4b = wrapper;
        if (ctor.sampleColor4b !== wrapper) throw Error('宿主不允许接入变形颜色采样');
        bridge = {entries, original};
        Object.defineProperty(ctor, KEY, {value: bridge});
    }
    bridge.entries.set(drawable, callback);
    return () => {
        if (bridge.entries.get(drawable) === callback) bridge.entries.delete(drawable);
    };
}

// One grid cell stores triangle IDs in draw order, preserving alpha blending
// when a deformed sheet folds across itself. The sampler never advances physics.
export class SoftSampling {
    constructor(entry) {
        this.entry = entry;
        this.cells = new Map();
        this.triangles = [];
        this.builds = 0;
        this.samples = 0;
        this.bounds = null;
    }
    prepare() {
        const e = this.entry,
            system = e.world.points,
            geometry = e.geometry?.(),
            mesh = geometry?.mesh || e.record.mesh,
            key =
                (geometry?.revision ?? system.positionRevision) +
                ':' +
                (e.record.topologyRevision || 0) +
                ':' +
                e.world.config.space +
                ':' +
                (e.world.config.space === 'screen' ? cameraSignature(e.renderer) : '');
        if (this.key === key && this.mesh === mesh) return;
        const p = geometry?.pool || system.pool,
            ids = geometry?.indices || e.record.indices,
            nodes = mesh.nodes;
        this.cells.clear();
        this.triangles = [];
        let left = Infinity,
            right = -Infinity,
            bottom = Infinity,
            top = -Infinity;
        for (const i of ids) {
            left = Math.min(left, p.x[i]);
            right = Math.max(right, p.x[i]);
            bottom = Math.min(bottom, p.y[i]);
            top = Math.max(top, p.y[i]);
        }
        const cell = Math.max(
            4,
            Math.sqrt(Math.max(1, (right - left) * (top - bottom)) / Math.max(1, mesh.triangles.length))
        );
        this.cell = cell;
        let entries = 0;
        for (const [a, b, c] of mesh.triangles) {
            const ia = ids[a],
                ib = ids[b],
                ic = ids[c],
                ax = p.x[ia],
                ay = p.y[ia],
                bx = p.x[ib],
                by = p.y[ib],
                cx = p.x[ic],
                cy = p.y[ic],
                det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
            if (Math.abs(det) < 1e-12) continue;
            const index = this.triangles.length;
            this.triangles.push({
                a,
                b,
                c,
                ax,
                ay,
                bx,
                by,
                cx,
                cy,
                det,
                uvA: nodes[a].uv || [0, 0],
                uvB: nodes[b].uv || [0, 0],
                uvC: nodes[c].uv || [0, 0]
            });
            const x0 = Math.floor(Math.min(ax, bx, cx) / cell),
                x1 = Math.floor(Math.max(ax, bx, cx) / cell),
                y0 = Math.floor(Math.min(ay, by, cy) / cell),
                y1 = Math.floor(Math.max(ay, by, cy) / cell);
            if (
                ![x0, x1, y0, y1].every(Number.isSafeInteger) ||
                (x1 - x0 + 1) * (y1 - y0 + 1) > 200000 ||
                entries + (x1 - x0 + 1) * (y1 - y0 + 1) > 200000
            )
                throw Error('软体采样网格超出预算');
            for (let y = y0; y <= y1; y++)
                for (let x = x0; x <= x1; x++) {
                    const k = x + ',' + y;
                    if (!this.cells.has(k)) this.cells.set(k, []);
                    this.cells.get(k).push(index);
                    entries++;
                }
        }
        this.toSource = null;
        this.bounds = {left, right, bottom, top};
        if (e.world.config.space === 'screen') {
            const m = screenWorldMatrix(e.renderer);
            if (!m) throw Error('软体屏幕坐标投影无效');
            const det = m[0] * m[3] - m[1] * m[2];
            this.toSource = [
                m[3] / det,
                -m[1] / det,
                -m[2] / det,
                m[0] / det,
                (m[2] * m[5] - m[3] * m[4]) / det,
                (m[1] * m[4] - m[0] * m[5]) / det
            ];
            const corners = [
                [left, bottom],
                [left, top],
                [right, bottom],
                [right, top]
            ].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
            this.bounds = {
                left: Math.min(...corners.map(p => p[0])),
                right: Math.max(...corners.map(p => p[0])),
                bottom: Math.min(...corners.map(p => p[1])),
                top: Math.max(...corners.map(p => p[1]))
            };
        }
        this.key = key;
        this.mesh = mesh;
        this.builds++;
    }
    sample(point, out, effectMask, local = false, normalContext = null) {
        this.prepare();
        out.fill(0);
        const e = this.entry;
        if (!e.record.config.enabled || !e.owner.controller.state.enabled || e.owner.context?.state?.blocked)
            return out;
        let x = point[0],
            y = point[1];
        const m = this.toSource;
        if (m && !local) {
            const xx = m[0] * x + m[2] * y + m[4];
            y = m[1] * x + m[3] * y + m[5];
            x = xx;
        }
        const candidates = this.cells.get(Math.floor(x / this.cell) + ',' + Math.floor(y / this.cell));
        if (!candidates) return out;
        const source = e.sourceDrawable,
            d = e.drawable,
            skin = normalContext ? e.sourceSkin : d.skin === e.proxy ? e.sourceSkin : d.skin;
        if (e.samplingSkin?.source !== skin) {
            e.samplingSkin = new SoftImageSampling(skin);
            source.skin = e.samplingSkin.view;
        }
        const scale = (e.sourceScale ||= new Float32Array(2));
        scale[0] = Math.max(0.0001, Math.abs(d._scale[0]));
        scale[1] = Math.max(0.0001, Math.abs(d._scale[1]));
        source.updateScale(scale);
        e.samplingSkin.nearest = skin.useNearest(scale, d);
        source.enabledEffects = d.enabledEffects;
        // Copy only effect uniforms. Model and skin uniforms belong to the
        // original image, especially u_skinSize used by pixelate.
        for (const key of ['u_color', 'u_fisheye', 'u_whirl', 'u_pixelate', 'u_mosaic', 'u_brightness', 'u_ghost'])
            source._uniforms[key] = d._uniforms[key];
        source.updateCPURenderAttributes();
        e.sourceMatrix = source.getUniforms().u_modelMatrix;
        let red = 0,
            green = 0,
            blue = 0,
            alpha = 0,
            edgesTaken;
        const uvPoint = e.samplePoint,
            sample = e.sampleColor,
            style = e.style?.();
        for (const index of candidates) {
            const t = this.triangles[index],
                a = ((t.by - t.cy) * (x - t.cx) + (t.cx - t.bx) * (y - t.cy)) / t.det,
                b = ((t.cy - t.ay) * (x - t.cx) + (t.ax - t.cx) * (y - t.cy)) / t.det,
                c = 1 - a - b;
            if (a < -1e-8 || b < -1e-8 || c < -1e-8) continue;
            // A shared edge belongs to one face; exact edge queries must not
            // double its alpha. Folded interior overlaps still blend normally.
            const za = a < 1e-8,
                zb = b < 1e-8,
                zc = c < 1e-8;
            let edgeKey;
            if ((za ? 1 : 0) + (zb ? 1 : 0) + (zc ? 1 : 0) >= 2)
                edgeKey = 'v:' + (a >= b && a >= c ? t.a : b >= c ? t.b : t.c);
            else if (za || zb || zc) {
                const i = za ? t.b : t.a,
                    j = zc ? t.b : t.c;
                edgeKey = 'e:' + Math.min(i, j) + ':' + Math.max(i, j);
            }
            if (edgeKey) {
                edgesTaken ||= new Set();
                if (edgesTaken.has(edgeKey)) continue;
                edgesTaken.add(edgeKey);
            }
            const u = a * t.uvA[0] + b * t.uvB[0] + c * t.uvC[0],
                v = a * t.uvA[1] + b * t.uvB[1] + c * t.uvC[1],
                sm = e.sourceMatrix,
                lx = 0.5 - u,
                ly = v - 0.5;
            uvPoint[0] = sm[0] * lx + sm[4] * ly + sm[12];
            uvPoint[1] = sm[1] * lx + sm[5] * ly + sm[13];
            if (e.sampleTexture) e.sampleTexture(u, v, sample);
            else source.constructor.sampleColor4b(uvPoint, source, sample, effectMask);
            if (style) {
                for (let k = 0; k < 3; k++) sample[k] *= style.rgb[k] * style.alpha;
                sample[3] *= style.alpha;
            }
            const keep = 1 - sample[3] / 255;
            if (normalContext) {
                const {source: ns, matrix: nm, color: nc, vector: nv} = normalContext;
                uvPoint[0] = nm[0] * lx + nm[4] * ly + nm[12];
                uvPoint[1] = nm[1] * lx + nm[5] * ly + nm[13];
                ns.constructor.sampleColor4b(uvPoint, ns, nc, ~(1 | 32 | 64));
                normalContext.transform(t, nc, nv);
                const weight = (sample[3] * nc[3]) / 255;
                red = (nv[0] * 0.5 + 0.5) * weight + red * keep;
                green = (nv[1] * 0.5 + 0.5) * weight + green * keep;
                blue = (nv[2] * 0.5 + 0.5) * weight + blue * keep;
                alpha = weight + alpha * keep;
            } else {
                red = sample[0] + red * keep;
                green = sample[1] + green * keep;
                blue = sample[2] + blue * keep;
                alpha = sample[3] + alpha * keep;
            }
        }
        out[0] = red;
        out[1] = green;
        out[2] = blue;
        out[3] = alpha;
        this.samples++;
        return out;
    }
}
