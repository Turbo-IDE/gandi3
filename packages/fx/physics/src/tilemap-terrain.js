/*
 * 瓦片地图 → 物理世界里的静止地形。
 *
 * 地图是引擎的原生功能（scratch-vm 的 runtime.tilemaps），实心瓦片在哪儿它最清楚：它把参与碰撞
 * 的层上的实心瓦片并成矩形（半格、斜坡各自一个多边形）交出来，这里照着建一个静止物体。静止物体
 * 的多边形块在 world.prepare 里会求并集、外轮廓建成链形状，所以刚体滑过一排地砖碰到的是一条
 * 连着的线，不会被砖缝绊一下。
 *
 * 带「平台」标签的瓦片是单向平台：只挡从上面落下来的，从下面跳上去、从侧面走过去都能穿。地图把
 * 每一行里连着的平台格并成一段顶边交出来（tilemaps.platformRuns），这里每段建一条贴着顶边的薄片，
 * 另放在一个打开了「单向平台」的静止物体里（单向是整个物体的性质，不能和实心的混在一个物体里）。
 * 这样同一块平台瓦片，用地图自己的「沿地图移动」走和用物理走是一个行为。
 *
 * 地形的摩擦和弹性取地图角色自己装配里的物理属性（不用打开「物理」：打开了它还会照造型的
 * 轮廓另建一个身体）；没设过就是默认值。
 *
 * 只在瓦片、形状、地图角色的大小或方向变了的时候重建（地图给的 solidKey：层的内容、瓦片的标签和
 * 形状都在这个键里，平台格变了它也变）；地图角色只是挪了位置，就只挪物体。
 * 这些物体不进作品存档：它们是从地图算出来的，重开作品时再算一遍。
 */

/** 地图角色在装配里设的摩擦、弹性；没设是 null。 */
const surfaceOf = target => {
    const own = target.extensionStorage?.['gandi3.engine']?.objects?.['']?.data?.physics;
    const pick = key => (own && own[key] !== undefined && Number.isFinite(Number(own[key])) ? Number(own[key]) : null);
    return {friction: pick('friction'), restitution: pick('restitution')};
};

/** 一个物体里最多放多少块（世界的 fixture 预算是 512，外轮廓的链还要占一些）。 */
const SHAPES_PER_BODY = 240;
/** 单向平台那条薄片有多厚（舞台单位）：只要有面积就行，薄一点从下面穿上来时不会在里面待太久。 */
const PLATFORM_THICKNESS = 4;

/** 一段平台的顶边 [x0, y0, x1, y1]（舞台坐标）→ 贴着它往下长的一条薄片；太短的不要。 */
const platformSlab = (run, ox, oy) => {
    const [x0, y0, x1, y1] = run,
        length = Math.hypot(x1 - x0, y1 - y0);
    if (!(length > 0.01)) return null;
    // 顶边的右手边；地图左右翻着摆时这一侧朝上，换到朝下的那一侧
    let nx = ((y1 - y0) / length) * PLATFORM_THICKNESS,
        ny = (-(x1 - x0) / length) * PLATFORM_THICKNESS;
    if (ny > 0) {
        nx = -nx;
        ny = -ny;
    }
    // 相对地图角色的位置：之后地图只是平移的话，挪物体就行
    return [
        [x0 - ox, y0 - oy],
        [x1 - ox, y1 - oy],
        [x1 + nx - ox, y1 + ny - oy],
        [x0 + nx - ox, y0 + ny - oy]
    ];
};

export class TilemapTerrain {
    constructor(controller) {
        this.controller = controller;
        /** 地图角色 id → {key, ids, x, y}。 */
        this.entries = new Map();
    }

    /** 每帧在物理步进之前叫一次。 */
    sync() {
        const c = this.controller;
        const tm = c.runtime.tilemaps;
        if (!tm || typeof tm.solidPolygons !== 'function') return;
        const seen = new Set();
        for (const target of tm.attachedTargets()) {
            const map = tm.mapOf(target);
            if (!map) continue;
            let key = tm.solidKey(target, map);
            if (key === '') continue;
            const surface = surfaceOf(target);
            key += `|${surface.friction},${surface.restitution}`;
            seen.add(target.id);
            let entry = this.entries.get(target.id);
            // 别处把物体清掉了（重新读作品、绿旗恢复初始状态）：当成没建过
            if (entry && entry.ids.some(id => !c.objects.has(id))) {
                this.remove(target.id);
                entry = null;
            }
            if (!entry || entry.key !== key) {
                this.remove(target.id);
                this.entries.set(target.id, this.build(target, map, key));
            } else if (entry.x !== target.x || entry.y !== target.y) {
                entry.x = target.x;
                entry.y = target.y;
                for (const id of entry.ids) {
                    try {
                        c.updateBody(id, {x: target.x, y: target.y}, {persist: false, rebase: false});
                    } catch (error) {
                        c.error(error);
                    }
                }
            }
        }
        for (const id of [...this.entries.keys()]) if (!seen.has(id)) this.remove(id);
    }

    build(target, map, key) {
        const c = this.controller;
        const tm = c.runtime.tilemaps;
        const surface = surfaceOf(target);
        const extra = {};
        if (surface.friction !== null) extra.friction = surface.friction;
        if (surface.restitution !== null) extra.restitution = surface.restitution;
        const name = target.getName?.() || '地图';
        const ids = [];
        /** 一批形状建成几个静止物体（一个放不下就分几个）。 */
        const make = (shapes, prefix, more) => {
            for (let from = 0, part = 0; from < shapes.length; from += SHAPES_PER_BODY, part++) {
                const id = `tilemap:${target.id}:${prefix}${part}`;
                try {
                    const made = c.createBody(
                        {
                            id,
                            name,
                            type: 'static',
                            x: target.x,
                            y: target.y,
                            shapes: shapes.slice(from, from + SHAPES_PER_BODY),
                            ...extra,
                            ...more
                        },
                        {persist: false}
                    );
                    const mark = entry => {
                        // 不进存档、不算作者摆的场景物体
                        entry.transient = true;
                        entry.source = 'tilemap';
                    };
                    if (made?.then) made.then(mark, error => c.error(error));
                    else mark(made);
                    ids.push(id);
                } catch (error) {
                    c.error(error);
                }
            }
        };

        // 实心的
        const solids = [];
        const polygons = tm.solidPolygons(target, map);
        for (let i = 0; i < polygons.length; i++) {
            const flat = polygons[i];
            const vertices = [];
            for (let k = 0; k < flat.length; k += 2) vertices.push([flat[k] - target.x, flat[k + 1] - target.y]);
            solids.push({id: 't' + i, type: 'polygon', vertices});
        }
        make(solids, '', {});

        // 单向平台（地图引擎给了这个口子才有；老的地图引擎里「平台」标签在物理里不起作用）
        const platforms = [];
        const runs = typeof tm.platformRuns === 'function' ? tm.platformRuns(target, map) || [] : [];
        for (let i = 0; i < runs.length; i++) {
            const vertices = platformSlab(runs[i], target.x, target.y);
            if (vertices) platforms.push({id: 'p' + i, type: 'polygon', vertices});
        }
        make(platforms, 'p', {oneWay: true});

        return {key, ids, x: target.x, y: target.y};
    }

    remove(targetId) {
        const entry = this.entries.get(targetId);
        if (!entry) return;
        this.entries.delete(targetId);
        for (const id of entry.ids) {
            try {
                this.controller.removeBody(id, false);
            } catch (error) {
                this.controller.error(error);
            }
        }
    }

    dispose() {
        for (const id of [...this.entries.keys()]) this.remove(id);
    }
}
