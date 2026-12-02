import {validatePatch} from './schema.js';
import {resolveCostume, costumeReference} from '@gandi-engine/fx-core/src/costume-sources.js';
import {normalizeShape} from './config.js';
import {shapePieces, inPolygon} from './geometry.js';

const finite = (v, label) => {
    const n = Number(v);
    if (v === '' || !Number.isFinite(n)) throw Error(label + '需要有限数值');
    return n;
};
export class PointGroups {
    constructor(controller) {
        this.controller = controller;
    }
    get(world, id) {
        return this.controller.world(world).points.require(id);
    }
    create(world, config = {}) {
        const e = this.controller
            .world(world)
            .points.createGroup({...config, id: config.id || 'points:' + globalThis.crypto.randomUUID()});
        this.controller.markRuntime(e);
        this.controller.changed();
        return e;
    }
    /*
     * 液体只从积木来（灌、注入、清空），积木不写进作品：这里不把现在的点记成「作品里的初始状态」。
     * 老作品里存着的液体，绿旗恢复到的还是它存着的那一份。
     */
    changed() {
        this.controller.changed();
    }
    update(world, id, patch, target = null) {
        const c = this.controller;
        if (this.get(world, id).config.mode === 'fluid') validatePatch('liquid', patch);
        if (patch.appearance?.texture?.startsWith('costume:')) {
            const ref = resolveCostume(c.runtime, patch.appearance.texture, target);
            patch = {...patch, appearance: {...patch.appearance, texture: costumeReference(ref.target, ref.costume)}};
        }
        c.noteAuthored(this.get(world, id));
        const e = c.world(world).points.updateGroup(id, patch);
        c.changed();
        return e;
    }
    remove(world, id) {
        const w = this.controller.world(world),
            e = w.points.require(id);
        if (!e.runtime && !e.external && !e.structure)
            this.controller.retire(w, 'pointGroups', {config: e.authored || e.config, points: e.initial});
        w.points.removeGroup(id);
        this.controller.scripts.releaseTarget(w, 'liquid', id);
        this.changed(world);
    }
    clear(world, id) {
        this.controller.world(world).points.clear(id);
        this.changed(world, id);
    }
    /** 矩形、圆这些当场就有结果，同步返回；只有造型轮廓要等，才返回 Promise。 */
    region(input, target) {
        const shape = normalizeShape(input);
        if (shape.type === 'edge') throw Error('填充区域需要有面积的形状');
        const prepared = this.controller.cache.prepare({shapes: [shape]}, target);
        return prepared?.then ? prepared.then(c => this.regionOf(shape, c)) : this.regionOf(shape, prepared);
    }
    regionOf(shape, contours) {
        const pieces = shapePieces(shape, {scaleX: 1, scaleY: 1}, contours[shape.id]);
        if (!pieces.length) throw Error('填充区域为空');
        const points = pieces.flatMap(p =>
            p.kind === 'circle'
                ? [
                      [p.center[0] - p.radius, p.center[1] - p.radius],
                      [p.center[0] + p.radius, p.center[1] + p.radius]
                  ]
                : p.vertices
        );
        return {
            bounds: points.reduce(
                (b, p) => [Math.min(b[0], p[0]), Math.max(b[1], p[0]), Math.min(b[2], p[1]), Math.max(b[3], p[1])],
                [Infinity, -Infinity, Infinity, -Infinity]
            ),
            contains: (x, y) =>
                pieces.some(p =>
                    p.kind === 'circle'
                        ? Math.hypot(x - p.center[0], y - p.center[1]) <= p.radius
                        : inPolygon([x, y], p.vertices)
                )
        };
    }
    async fill(world, id, input, spacing, target) {
        const w = this.controller.world(world),
            system = w.points,
            e = system.require(id),
            region = await this.region(input, target);
        if (this.controller.disposed || this.controller.worlds.get(world) !== w || system.groups.get(id) !== e)
            throw Error('液体填充已取消，对象发生变化');
        spacing = finite(spacing ?? e.config.spacing, '填充间距');
        if (spacing <= 0) throw Error('填充间距必须大于零');
        const [x0, x1, y0, y1] = region.bounds,
            columns = Math.ceil((x1 - x0) / spacing),
            rows = Math.ceil((y1 - y0) / spacing);
        if (!Number.isSafeInteger(columns * rows) || columns * rows > 250000) throw Error('填充区域采样超过预算');
        const available = Math.min(e.config.maximum - e.count, system.pool.freeCount),
            points = [];
        for (let row = 0; row < rows; row++)
            for (let col = 0; col < columns; col++) {
                const x = x0 + (col + 0.5) * spacing,
                    y = y0 + (row + 0.5) * spacing;
                if (x > x1 || y > y1 || !region.contains(x, y)) continue;
                if (points.length >= available) throw Error('填充数量超过物理点预算，未添加液体');
                points.push({x, y});
            }
        for (const point of points) system.add(id, point);
        this.changed(world, id);
        return points.length;
    }
    inject(world, id, {count = 1, x = 0, y = 0, vx = 0, vy = 0} = {}) {
        const system = this.controller.world(world).points,
            e = system.require(id);
        count = finite(count, '数量');
        if (count < 0 || !Number.isInteger(count)) throw Error('注入数量需要非负整数');
        if (count > Math.min(e.config.maximum - e.count, system.pool.freeCount)) throw Error('注入数量超过物理点预算');
        [x, y, vx, vy] = [x, y, vx, vy].map(v => finite(v, '坐标或速度'));
        const columns = Math.ceil(Math.sqrt(count)),
            rows = Math.ceil(count / (columns || 1));
        for (let n = 0; n < count; n++)
            system.add(id, {
                x: x + ((n % columns) - (columns - 1) / 2) * e.config.spacing,
                y: y + (Math.floor(n / columns) - (rows - 1) / 2) * e.config.spacing,
                vx,
                vy
            });
        this.changed(world, id);
        return count;
    }
    async removeRegion(world, id, input, target) {
        const w = this.controller.world(world),
            system = w.points,
            e = system.require(id),
            region = await this.region(input, target);
        if (this.controller.disposed || this.controller.worlds.get(world) !== w || system.groups.get(id) !== e)
            throw Error('液体区域操作已取消');
        let count = 0;
        const p = system.pool;
        for (let n = p.count - 1; n >= 0; n--) {
            const i = p.alive[n];
            if (p.group[i] === e.index && region.contains(p.x[i], p.y[i])) {
                system.remove(p.handle(i));
                count++;
            }
        }
        for (const owner of e.members) count += owner.removeUnmapped?.(region) || 0;
        this.changed(world, id);
        return count;
    }
    contains(world, id, x, y) {
        return this.controller.liquidQueries.contains(this.controller.world(world).points, id, x, y);
    }
    immersion(world, id, object) {
        const w = this.controller.world(world),
            entry = this.controller.body(object);
        return entry.world === w
            ? this.controller.liquidQueries.immersion(w.points, id, entry.record)
            : {ratio: 0, samples: 0, estimated: true};
    }
}
