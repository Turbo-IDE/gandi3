// A private, GPU-compatible sampling view over a host skin. Host CPU sampling
// uses uv*(size-1), whereas WebGL uses uv*size-.5 texel centres for filtering.
// Leave shared skins and silhouettes intact, including their premultiplication.
export class SoftImageSampling {
    constructor(skin) {
        this.source = skin;
        this.nearest = true;
        this.corner = new Uint8ClampedArray(4);
        this.sum = new Float64Array(4);
        const view = (this.view = Object.create(skin)),
            silhouette = Object.create(skin._silhouette);
        view._silhouette = silhouette;
        silhouette.colorAtNearest = (uv, out) => this.sample(uv, out);
        for (const method of [
            'addListener',
            'removeListener',
            'updateSilhouette',
            'getUniforms',
            'getTexture',
            'useNearest'
        ])
            view[method] = skin[method].bind(skin);
    }
    sample(uv, out) {
        const s = this.source._silhouette,
            w = s._width,
            h = s._height;
        if (!s._colorData || !w || !h) return out.fill(0);
        if (this.nearest) return s._getColor(s, Math.floor(uv[0] * w), Math.floor(uv[1] * h), out);
        const x = uv[0] * w - 0.5,
            y = uv[1] * h - 0.5,
            x0 = Math.floor(x),
            y0 = Math.floor(y),
            fx = x - x0,
            fy = y - y0,
            rgba = this.corner,
            sum = this.sum;
        sum.fill(0);
        for (let j = 0; j < 2; j++)
            for (let i = 0; i < 2; i++) {
                s._getColor(s, x0 + i, y0 + j, rgba);
                const weight = (i ? fx : 1 - fx) * (j ? fy : 1 - fy);
                for (let k = 0; k < 4; k++) sum[k] += rgba[k] * weight;
            }
        out.set(sum);
        return out;
    }
}
