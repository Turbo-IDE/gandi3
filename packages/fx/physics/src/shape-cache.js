import {resolveCostume} from '@gandi-engine/fx-core/src/costume-sources.js';
import {getImageResources} from '@gandi-engine/fx-core/src/image-resources.js';
import {alphaContours} from './geometry.js';

export class ShapeCache {
    constructor(runtime) {
        this.runtime = runtime;
        this.entries = new Map();
        this.identities = new WeakMap();
        this.serial = 0;
        this.builds = 0;
        this.hits = 0;
        this.disposed = false;
    }
    identity(value) {
        if (!value || typeof value !== 'object') return String(value);
        if (!this.identities.has(value)) this.identities.set(value, ++this.serial);
        return this.identities.get(value);
    }
    source(shape, target) {
        const found = resolveCostume(this.runtime, shape.source || 'costume:current', target);
        if (!found) throw Error('物理造型需要有效的造型引用');
        const {costume} = found,
            skin = this.runtime.renderer?._allSkins?.[costume.skinId],
            resolution = costume.bitmapResolution || 1;
        return {
            ...found,
            skin,
            key: [
                costume.assetId,
                this.identity(costume.asset),
                costume.rotationCenterX,
                costume.rotationCenterY,
                resolution,
                shape.threshold,
                shape.precision
            ].join(':')
        };
    }
    signature(config, target) {
        return config.shapes
            .filter(s => s.type === 'costume' && s.followCostume)
            .map(s => s.id + ':' + this.source(s, target).key)
            .join('|');
    }
    prepare(config, target) {
        const shapes = config.shapes.filter(s => s.type === 'costume');
        if (!shapes.length) return {};
        return Promise.all(shapes.map(async s => [s.id, await this.contours(s, target)])).then(entries =>
            Object.fromEntries(entries)
        );
    }
    async contours(shape, target) {
        const descriptor = this.source(shape, target),
            {key, costume, skin} = descriptor;
        const existing = this.entries.get(key);
        if (existing) {
            this.hits++;
            return existing;
        }
        const promise = (async () => {
            let pixels, resource, images;
            try {
                // Read the selected ordinary costume, never the sprite's live
                // video skin. No GPU upload or readback is needed when ready.
                skin?.updateSilhouette?.();
                const silhouette = skin?._silhouette;
                if (silhouette?._colorData && silhouette._width > 0)
                    pixels = {data: silhouette._colorData, width: silhouette._width, height: silhouette._height};
                else {
                    images = getImageResources(this.runtime);
                    resource = images.acquire(shape.source || 'costume:current', target);
                    const result = await resource.promise;
                    if (!result.ok) throw Error(resource.error || '造型解码失败');
                    pixels = resource.pixels;
                }
                if (this.disposed) throw Error('碰撞轮廓请求已取消');
                const resolution = costume.bitmapResolution || 1,
                    sourceWidth = skin?.size?.[0] || pixels.width / resolution,
                    sourceHeight = skin?.size?.[1] || pixels.height / resolution;
                const center = skin?.rotationCenter || [
                    Number.isFinite(costume.rotationCenterX) ? costume.rotationCenterX / resolution : sourceWidth / 2,
                    Number.isFinite(costume.rotationCenterY) ? costume.rotationCenterY / resolution : sourceHeight / 2
                ];
                const pixelSize = Math.max(sourceWidth / pixels.width, sourceHeight / pixels.height);
                const groups = alphaContours(pixels, shape.threshold, shape.precision / pixelSize);
                if (!groups.length) throw Error('所选造型没有可用的不透明碰撞区域');
                const transform = loop =>
                    loop.map(([x, y]) =>
                        Object.freeze([
                            (x * sourceWidth) / pixels.width - center[0],
                            center[1] - (y * sourceHeight) / pixels.height
                        ])
                    );
                const result = groups.map(g =>
                    Object.freeze({
                        outer: Object.freeze(transform(g.outer)),
                        holes: Object.freeze(g.holes.map(transform))
                    })
                );
                this.builds++;
                return Object.freeze(result);
            } finally {
                if (resource) images.release(resource);
            }
        })();
        this.entries.set(key, promise);
        promise.catch(() => {
            if (this.entries.get(key) === promise) this.entries.delete(key);
        });
        if (this.entries.size > 128) this.entries.delete(this.entries.keys().next().value);
        return promise;
    }
    inspect() {
        return {entries: this.entries.size, builds: this.builds, hits: this.hits};
    }
    dispose() {
        this.disposed = true;
        this.entries.clear();
    }
}
