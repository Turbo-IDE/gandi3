import {cameraSignature, screenWorldMatrix} from '@gandi-engine/fx-core/src/script/coordinates.js';
import {PointGrid} from './point-pool.js';

const smooth = (a, b, x) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};
const fract = x => x - Math.floor(x);

// CPU optical queries sample the same continuous field as the liquid shader.
// The private proxy skin has no raster: building a grid is proportional to the
// native points, and each sample visits only nearby cells. No framebuffer read
// or stage-sized image is needed for a moving liquid's shadow or glow contour.
export class PointSurface {
    constructor(owner, entry) {
        this.owner = owner;
        this.entry = entry;
        this.grid = null;
        this.bounds = null;
        this.size = [1, 1];
        this.builds = 0;
        this.samples = 0;
        this.visits = 0;
        this.color = new Uint8ClampedArray(4);
        this.tex = new Float64Array(4);
        this.install();
    }
    install() {
        const {owner, entry} = this,
            renderer = owner.renderer,
            drawable = renderer._allDrawables[entry.drawableID],
            skin = renderer._allSkins[entry.skinId];
        this.skin = skin;
        Object.defineProperty(skin, 'size', {configurable: true, get: () => this.size});
        // Exclude the bitmap fast path: it would read the transparent placeholder
        // instead of invoking this procedural silhouette.
        const silhouette = skin._silhouette;
        silhouette._colorData = null;
        const sample = (uv, out) => this.sampleUV(uv, out);
        silhouette.colorAtNearest = sample;
        silhouette.colorAtLinear = sample;
        silhouette.isTouchingNearest = uv => sample(uv, this.color)[3] > 0;
        silhouette.isTouchingLinear = silhouette.isTouchingNearest;
        if (!this.originals) {
            this.originals = {};
            for (const method of ['updateCPURenderAttributes', 'getFastBounds']) {
                const original = drawable[method];
                this.originals[method] = original;
                const surface = this;
                drawable[method] = function (...args) {
                    surface.prepare();
                    return original.apply(this, args);
                };
            }
        }
        this.key = null;
    }
    prepare() {
        const {owner, entry} = this,
            system = entry.world.points,
            group = system.groups.get(entry.group),
            c = group?.config;
        const screen = entry.world.config.space === 'screen',
            camera = screen ? cameraSignature(owner.renderer) : '';
        const key = system.positionRevision + ':' + (c?.appearance.radius || 0) + ':' + camera;
        this.config = c;
        this.image = entry.image?.ready ? entry.image.pixels : null;
        if (c && this.colorKey !== c.appearance.color) {
            this.colorKey = c.appearance.color;
            this.rgb = [1, 3, 5].map(i => parseInt(this.colorKey.slice(i, i + 2), 16));
        }
        this.enabled = !!(
            c?.enabled &&
            group.nativeCount &&
            owner.controller.state.enabled &&
            !owner.lost &&
            !owner.context?.state?.blocked
        );
        if (!this.enabled) {
            this.bounds = null;
            this.key = null;
            return;
        }
        if (this.key === key && this.pool === system.pool && this.group === group.index) return;
        this.pool = system.pool;
        this.group = group.index;
        const p = this.pool,
            radius = c.appearance.radius;
        this.grid ||= new PointGrid(p.maximum);
        if (this.grid.capacity < p.maximum) this.grid = new PointGrid(p.maximum);
        let left = Infinity,
            right = -Infinity,
            bottom = Infinity,
            top = -Infinity,
            count = 0;
        this.indices?.length >= group.nativeCount ||
            (this.indices = new Uint32Array(Math.max(group.nativeCount, this.indices?.length * 2 || 32)));
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (p.group[i] !== group.index || p.owner[i]) continue;
            this.indices[count++] = i;
            left = Math.min(left, p.x[i] - radius);
            right = Math.max(right, p.x[i] + radius);
            bottom = Math.min(bottom, p.y[i] - radius);
            top = Math.max(top, p.y[i] + radius);
        }
        this.grid.build({count, alive: this.indices, x: p.x, y: p.y}, radius);
        this.toSource = null;
        if (screen) {
            const m = screenWorldMatrix(owner.renderer);
            if (!m) {
                this.bounds = null;
                this.key = null;
                return;
            }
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
            left = Math.min(...corners.map(p => p[0]));
            right = Math.max(...corners.map(p => p[0]));
            bottom = Math.min(...corners.map(p => p[1]));
            top = Math.max(...corners.map(p => p[1]));
        }
        this.bounds = {left, right, bottom, top};
        this.size[0] = right - left;
        this.size[1] = top - bottom;
        this.skin._rotationCenter[0] = this.size[0] / 2;
        this.skin._rotationCenter[1] = this.size[1] / 2;
        this.skin._silhouette._width = Math.max(1, Math.ceil(this.size[0]));
        this.skin._silhouette._height = Math.max(1, Math.ceil(this.size[1]));
        owner.renderer.updateDrawablePosition(entry.drawableID, [(left + right) / 2, (bottom + top) / 2]);
        owner.renderer.updateDrawableDirectionScale(entry.drawableID, 90, [100, 100]);
        this.skin.emit('WasAltered');
        this.key = key;
        this.builds++;
    }
    sampleUV(uv, out) {
        const b = this.bounds;
        if (!this.enabled || !b || uv[0] < 0 || uv[0] > 1 || uv[1] < 0 || uv[1] > 1) return out.fill(0);
        return this.sample(b.left + uv[0] * this.size[0], b.top - uv[1] * this.size[1], out);
    }
    sample(x, y, out) {
        out.fill(0);
        if (!this.enabled || !this.bounds || !Number.isFinite(x) || !Number.isFinite(y)) return out;
        const m = this.toSource;
        if (m) {
            const sx = m[0] * x + m[2] * y + m[4];
            y = m[1] * x + m[3] * y + m[5];
            x = sx;
        }
        const a = this.config.appearance,
            p = this.pool,
            r = a.radius,
            rr = r * r;
        let field = 0,
            remaining = 1;
        const texture = this.texture(x, y),
            opacity = a.alpha * texture[3];
        this.grid.visits = 0;
        this.grid.each(x, y, r, i => {
            const dx = p.x[i] - x,
                dy = p.y[i] - y,
                r2 = (dx * dx + dy * dy) / rr;
            if (r2 >= 1) return;
            if (a.mode === 'surface') {
                const v = 1 - r2;
                field += v * v;
            } else remaining *= 1 - (1 - smooth(0.9, 1, Math.sqrt(r2))) * opacity;
        });
        const alpha =
            a.mode === 'surface'
                ? smooth(0.7 - a.smoothness, 0.7 + a.smoothness, Math.min(1, field)) * opacity
                : 1 - remaining;
        for (let k = 0; k < 3; k++) out[k] = this.rgb[k] * texture[k] * alpha;
        out[3] = 255 * alpha;
        this.samples++;
        this.visits += this.grid.visits;
        return out;
    }
    texture(x, y) {
        const image = this.image,
            out = this.tex;
        if (!image) {
            out.fill(1);
            return out;
        }
        const {width: w, height: h, data} = image,
            scale = this.config.appearance.textureScale;
        const u = fract(x / scale) * w - 0.5,
            v = fract(-y / scale) * h - 0.5,
            x0 = Math.floor(u),
            y0 = Math.floor(v),
            fx = u - x0,
            fy = v - y0;
        out.fill(0);
        // Match the shared image's LINEAR + CLAMP_TO_EDGE texture, including
        // premultiplied interpolation around transparent texels.
        for (let j = 0; j < 2; j++)
            for (let i = 0; i < 2; i++) {
                const offset = (Math.max(0, Math.min(h - 1, y0 + j)) * w + Math.max(0, Math.min(w - 1, x0 + i))) * 4,
                    weight = (i ? fx : 1 - fx) * (j ? fy : 1 - fy),
                    alpha = data[offset + 3] / 255;
                for (let k = 0; k < 3; k++) out[k] += (data[offset + k] / 255) * alpha * weight;
                out[3] += alpha * weight;
            }
        if (out[3] > 0) for (let k = 0; k < 3; k++) out[k] /= out[3];
        return out;
    }
    inspect() {
        return {builds: this.builds, samples: this.samples, neighborVisits: this.visits};
    }
    dispose() {
        const d = this.owner.renderer._allDrawables[this.entry.drawableID];
        if (d) for (const [method, original] of Object.entries(this.originals || {})) d[method] = original;
        this.grid = null;
        this.indices = null;
    }
}
