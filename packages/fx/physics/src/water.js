// 水面：湖、河、大海。不是一滴一滴的点，是一条会起伏的水面线，线下面全是水。
//
// 液体（point-system）适合水从管子里流出来、灌进容器这种「水本身在动」的玩法，点数决定规模，铺不成大海。
// 水面反过来：水待在原地，只有表面在动，多宽都是一样的开销。表面的高度 = 一直在起伏的波浪（几个正弦，
// 和着色器算的是同一个式子）+ 涟漪（一维波动方程，东西落水、游过去时激起来）。
//
// 水面是「角色变的」：它在哪一层、画在谁前面就是这个角色的图层，要藏在地形后面、盖住主角都用原来的图层积木。
// 和积木建的别的东西一样不进作品，停止时撤掉。
import {UNIT_SCALE} from './config.js';
import {FlowGrid, FLOW_MAX_CELLS} from './water-flow.js';

export const WATER_CELL = 4; // 涟漪一格多宽（舞台单位）
export const WATER_COLUMNS = 1024; // 涟漪的格子数：是个环，再宽的海也只记镜头附近这一段，够用
const TENSION = 4; // 涟漪往平静回的力
const SETTLED = 0.02; // 所有格子都小于它就算平静了，不用算也不用传
const SPLASH_LIMIT = 40; // 一格的涟漪最高多少（舞台单位）

export const WATER_DEFAULTS = {
    color: '#1f86d0',
    deepColor: '#0a2f5c',
    alpha: 0.45, // 水面处的不透明度，越往下越不透
    clarity: 50, // 清澈度 0–100：光和视线能进多深
    wave: 3, // 波浪高度（舞台单位）
    waveSpeed: 1,
    refraction: 5, // 折射：水下的东西晃多少像素
    caustics: 40, // 焦散：水底晃动的光斑 0–100
    rays: 35, // 光柱 0–100
    reflection: 35, // 贴近水面的倒影 0–100
    density: 1, // 和液体一样：按「质量 ÷ 面积」比，比它小的浮着
    damping: 0.8, // 涟漪消失得多快
    rippleSpeed: 160, // 涟漪传得多快（舞台单位/秒）
    pixelSize: 0, // 像素风：多大一个像素（舞台单位），0 是平滑的
    colorSteps: 0, // 像素风：深浅分几档，0 是连续的
    textureScale: 64, // 纹理一张铺多大（舞台单位）
    textureStrength: 100, // 纹理有多明显 0–100
    textureScrollX: 0, // 纹理每秒往右挪多少（舞台单位）
    textureScrollY: 0,
    droplets: 100 // 水花 0–100
};
export const WATER_LIMITS = {
    alpha: [0, 1],
    clarity: [0, 100],
    wave: [0, 200],
    waveSpeed: [0, 20],
    refraction: [0, 60],
    caustics: [0, 100],
    rays: [0, 100],
    reflection: [0, 100],
    density: [0, 100],
    damping: [0, 50],
    rippleSpeed: [10, 400],
    pixelSize: [0, 64],
    colorSteps: [0, 32],
    textureScale: [1, 4096],
    textureStrength: [0, 100],
    textureScrollX: [-4096, 4096],
    textureScrollY: [-4096, 4096],
    droplets: [0, 100]
};
const MAX_DROPLETS = 400;
const FLOW_PASSES = 8;

/** 一直在起伏的波浪。改这里要同时改 water-renderer.js 里的 swell。 */
export const waterSwell = (x, time, height, speed) => {
    if (!height) return 0;
    const t = time * speed;
    return (
        height *
        (0.5 * Math.sin(x * 0.021 + t * 1.1) +
            0.3 * Math.sin(x * 0.047 - t * 1.7 + 1.3) +
            0.2 * Math.sin(x * 0.093 + t * 2.3 + 4.1))
    );
};
const columnOf = x => ((Math.floor(x / WATER_CELL) % WATER_COLUMNS) + WATER_COLUMNS) % WATER_COLUMNS;

/** 浮力最多是重力的几倍。 */
const MAX_FLOAT_G = 2.5;
/** 泡在水里的软体节点，向上的加速度是重力的几倍（比 1 大才浮得起来）。 */
const SOFT_FLOAT = 1.5;

export class WaterBodies {
    constructor(controller) {
        this.controller = controller;
        this.bodies = new Map();
        this.revision = 0;
        this.massData = {mass: 0, center: {x: 0, y: 0}, I: 0};
    }
    /** 这个角色变成水面。同一个角色再变一次只是改名字和大小，涟漪留着。 */
    make(target, name, width, height) {
        if (!target || target.isStage) throw Error('请在角色上使用「把我变成水面」');
        let water = this.bodies.get(target.id);
        if (!water) {
            water = {
                id: 'water:' + target.id,
                target,
                config: {...WATER_DEFAULTS},
                height: new Float32Array(WATER_COLUMNS),
                velocity: new Float32Array(WATER_COLUMNS),
                calm: true,
                uploaded: -1,
                frame: 0,
                crossing: new Map(),
                droplets: [],
                code: '',
                params: [0, 0, 0, 0],
                textures: {}
            };
            this.bodies.set(target.id, water);
        }
        water.name = String(name);
        water.width = Math.max(1, Number(width) || 1);
        water.depth = Math.max(1, Number(height) || 1);
        this.revision++;
        this.controller.requestDraw();
        return water;
    }
    /** 会流动的水：这块地方切成格子，水按地形流。 */
    makeFlow(world, target, name, width, height, cell) {
        const water = this.make(target, name, width, height),
            size = Math.max(2, Number(cell) || 8),
            cols = Math.max(2, Math.ceil(water.width / size)),
            rows = Math.max(2, Math.ceil(water.depth / size));
        if (cols * rows > FLOW_MAX_CELLS) throw Error(`流动的水最多 ${FLOW_MAX_CELLS} 格，请把格子调大或把区域调小`);
        const grid = water.grid;
        if (!grid || grid.cols !== cols || grid.rows !== rows || grid.cell !== size) {
            water.grid = new FlowGrid(this.left(water), this.level(water), cols, rows, size);
            water.grid.solidKey = '';
            water.gridUploaded = -1;
        }
        // 流动的水没有一直起伏的波浪：它自己就在动
        water.config.wave = 0;
        water.grid.resolid(world);
        return water;
    }
    /** 往流动的水里倒水。amount 是每格加多少，负数是抽水。 */
    pour(water, x, y, amount, radius) {
        if (!water.grid) throw Error('「倒水」只能用在流动的水上');
        const added = water.grid.pour(x, y, amount, radius);
        this.controller.requestDraw();
        return added;
    }
    /** 用表面算的几样，流动的水按格子算。 */
    named(name) {
        const text = String(name),
            out = [];
        for (const water of this.bodies.values()) if (water.name === text) out.push(water);
        return out;
    }
    configure(water, key, value) {
        const range = WATER_LIMITS[key];
        water.config[key] = range ? Math.max(range[0], Math.min(range[1], value)) : value;
        this.revision++;
        this.controller.requestDraw();
    }
    remove(water) {
        if (this.bodies.get(water.target.id) !== water) return;
        this.bodies.delete(water.target.id);
        this.revision++;
        this.controller.requestDraw();
    }
    removeTarget(target) {
        const water = this.bodies.get(target?.id);
        if (water) this.remove(water);
    }
    clear() {
        if (!this.bodies.size) return;
        this.bodies.clear();
        this.revision++;
        this.controller.requestDraw();
    }
    time() {
        return this.controller.worlds.get('default')?.time ?? 0;
    }
    /** 水平静时的水面高度。 */
    level(water) {
        return water.target.y + water.depth / 2;
    }
    bottom(water) {
        return water.target.y - water.depth / 2;
    }
    left(water) {
        return water.target.x - water.width / 2;
    }
    right(water) {
        return water.target.x + water.width / 2;
    }
    /** x 处此刻的水面高度（波浪 + 涟漪）。 */
    surfaceAt(water, x, y = Infinity) {
        if (water.grid) return water.grid.surfaceAbove(x, Math.min(y, water.grid.top));
        const c = water.config,
            ripple = water.height[columnOf(x)];
        return this.level(water) + waterSwell(x, this.time(), c.wave, c.waveSpeed) + ripple;
    }
    contains(water, x, y) {
        if (water.grid) return water.grid.contains(x, y);
        return (
            x >= this.left(water) &&
            x <= this.right(water) &&
            y >= this.bottom(water) &&
            y <= this.surfaceAt(water, x)
        );
    }
    /** 这个包围盒有多大一部分泡在水里，0 到 1。 */
    immersion(water, box) {
        if (water.grid) return water.grid.immersion(box);
        const left = Math.max(box.left, this.left(water)),
            right = Math.min(box.right, this.right(water));
        if (!(right > left) || !(box.top > box.bottom)) return 0;
        const across = (right - left) / (box.right - box.left),
            x = (left + right) / 2,
            top = Math.min(box.top, this.surfaceAt(water, x)),
            bottom = Math.max(box.bottom, this.bottom(water));
        return (Math.max(0, top - bottom) / (box.top - box.bottom)) * across;
    }
    /** 在 x 处激起涟漪：power 大于 0 向上，小于 0 向下。范围 radius 里按余弦收边，不然是一道折线。 */
    splash(water, x, power, radius = 16) {
        const r = Math.max(WATER_CELL, radius),
            cells = Math.ceil(r / WATER_CELL);
        for (let k = -cells; k <= cells; k++) {
            const px = x + k * WATER_CELL;
            if (px < this.left(water) || px > this.right(water)) continue;
            water.velocity[columnOf(px)] += power * (0.5 + 0.5 * Math.cos((Math.PI * k) / cells));
        }
        water.calm = false;
        this.spray(water, x, power, r);
        this.controller.requestDraw();
    }
    /** 水花：力气够大才溅得起来，飞一段落回水里。一滴一滴的，只是好看，不参与碰撞。 */
    spray(water, x, power, radius) {
        const strength = water.config.droplets / 100,
            force = Math.abs(power);
        if (!strength || force < 60) return;
        const count = Math.min(40, Math.round((force / 18) * strength));
        for (let k = 0; k < count && water.droplets.length < MAX_DROPLETS; k++) {
            const side = Math.random() * 2 - 1,
                at = x + side * radius,
                up = (0.35 + Math.random() * 0.75) * Math.min(420, force * 0.9);
            water.droplets.push({
                x: at,
                y: this.surfaceAt(water, at),
                vx: side * up * 0.45 + (Math.random() - 0.5) * 30,
                vy: up,
                size: 1 + Math.random() * 2.2,
                age: 0
            });
        }
    }
    stepDroplets(world, water, dt) {
        const list = water.droplets;
        if (!list.length) return;
        const g = world.gravity().y || -980;
        let keep = 0;
        for (const d of list) {
            d.vy += g * dt;
            d.x += d.vx * dt;
            d.y += d.vy * dt;
            d.age += dt;
            const fell = d.vy < 0 && (d.age > 3 || this.contains(water, d.x, d.y) || d.y < this.bottom(water));
            if (!fell) list[keep++] = d;
        }
        list.length = keep;
        this.controller.requestDraw();
    }
    /* ---------------- 每一步 ---------------- */
    step(world, dt) {
        if (!this.bodies.size || world.id !== 'default') return;
        for (const water of this.bodies.values()) {
            if (water.grid) {
                water.grid.resolid(world);
                // 一步流好几遍：水一遍只走一格，遍数少了看起来像在流蜂蜜
                const moving = !water.grid.settled;
                for (let pass = 0; pass < FLOW_PASSES; pass++) water.grid.step();
                this.interact(world, water, dt);
                if (moving) this.controller.requestDraw();
            } else {
                this.interact(world, water, dt);
                this.ripple(water, dt);
                if (water.config.wave > 0 || !water.calm) this.controller.requestDraw();
            }
            this.stepDroplets(world, water, dt);
        }
    }
    /** 一维波动方程。半隐式欧拉，波速超过一格一步就不稳，所以夹一下。 */
    ripple(water, dt) {
        if (water.calm) return;
        const h = water.height,
            v = water.velocity,
            c = water.config,
            n = WATER_COLUMNS,
            speed = Math.min(c.rippleSpeed, (0.9 * WATER_CELL) / dt),
            k = (speed * speed) / (WATER_CELL * WATER_CELL),
            keep = Math.exp(-c.damping * dt);
        // 比一圈窄的水面两头是岸：涟漪碰到要弹回来。比一圈宽的（大海）就是环，不用管
        const narrow = water.width < n * WATER_CELL,
            first = narrow ? Math.floor(this.left(water) / WATER_CELL) : 0,
            count = narrow ? Math.ceil(water.width / WATER_CELL) : n;
        let most = 0;
        for (let j = 0; j < count; j++) {
            const i = ((first + j) % n + n) % n,
                l = narrow && j === 0 ? i : (i + n - 1) % n,
                r = narrow && j === count - 1 ? i : (i + 1) % n;
            v[i] = (v[i] + (k * (h[l] + h[r] - 2 * h[i]) - TENSION * h[i]) * dt) * keep;
        }
        for (let j = 0; j < count; j++) {
            const i = ((first + j) % n + n) % n;
            h[i] = Math.max(-SPLASH_LIMIT, Math.min(SPLASH_LIMIT, h[i] + v[i] * dt));
            most = Math.max(most, Math.abs(h[i]), Math.abs(v[i]) * dt);
        }
        water.frame++;
        if (most < SETTLED) {
            h.fill(0);
            v.fill(0);
            water.calm = true;
            water.frame++;
        }
    }
    /** 水和泡在里面的东西：动态物体受浮力和水的阻力；所有东西穿过水面、贴着水面走都激起涟漪。 */
    interact(world, water, dt) {
        const characters = this.controller.characters,
            seen = new Set();
        for (const record of world.bodies.values()) {
            const type = record.config.type;
            if ((type !== 'dynamic' && type !== 'character') || record.config.sensor) continue;
            const b = record.native;
            if (!b.isActive()) continue;
            const p = b.getPosition(),
                box = characters.bounds(record, p.x, p.y);
            if (box.right < this.left(water) || box.left > this.right(water) || box.bottom > this.level(water) + 60)
                continue;
            if (water.grid && water.grid.settled && !water.crossing.has(record.id) && !b.isAwake()) continue;
            const ratio = this.immersion(water, box);
            if (ratio <= 0) continue;
            seen.add(record.id);
            const v = b.getLinearVelocity(),
                vx = v.x * UNIT_SCALE,
                vy = v.y * UNIT_SCALE,
                was = water.crossing.get(record.id);
            water.crossing.set(record.id, ratio);
            this.disturb(water, box, vx, vy, was === undefined);
            if (type === 'dynamic') {
                this.float(world, water, record, box, dt);
                if (water.grid) b.setAwake(true);
            }
        }
        for (const id of water.crossing.keys()) if (!seen.has(id)) water.crossing.delete(id);
        if (world._softBodies?.entries.size) this.floatSoft(world, water, dt);
    }
    /**
     * 软体泡在水里：每个没钉住的节点受浮力和水的阻力，整团东西浮起来、晃一晃停下。软体没有密度可言（节点质量是
     * 作者随手填的），按「比水轻」算：泡在水里的节点向上的加速度是重力的 SOFT_FLOAT 倍，静止时大约三分之二沉在水下。
     * 绳、布不算：吊桥垂进水里不该被托起来。
     */
    floatSoft(world, water, dt) {
        const points = world._points,
            p = points?.pool;
        if (!p) return;
        const g = world.gravity(),
            drag = Math.exp(-3 * dt);
        for (const record of world._softBodies.entries.values()) {
            if (record.config.kind !== 'soft') continue;
            let submerged = 0;
            for (const i of record.indices) {
                if (i < 0 || p.fixed[i] || !this.contains(water, p.x[i], p.y[i])) continue;
                submerged++;
                p.vx[i] = (p.vx[i] - g.x * SOFT_FLOAT * dt) * drag;
                p.vy[i] = (p.vy[i] - g.y * SOFT_FLOAT * dt) * drag;
            }
            // 水涨上来（流水）、刚掉进水里：点系统可能已经睡了，睡着的点不积分，加上去的速度会攒着，醒来时一下子弹飞
            const was = record.waterSubmerged ?? 0;
            record.waterSubmerged = submerged;
            if (submerged !== was) points.stillSteps = 0;
        }
    }
    disturb(water, box, vx, vy, entering) {
        const x = (box.left + box.right) / 2,
            half = (box.right - box.left) / 2,
            surface = this.surfaceAt(water, x, box.top);
        if (water.grid) {
            // 格子水没有涟漪，落水只有水花
            if (entering && vy < -60) this.spray(water, x, vy * 0.9, half + 6);
            return;
        }
        // 完全在水下了：水面看不出来
        if (box.top < surface - 12) return;
        if (entering && vy < -20) this.splash(water, x, Math.max(-500, vy * 0.9), half + 20);
        else if (Math.abs(vy) > 20) this.splash(water, x, vy * 0.03, half + 8);
        if (Math.abs(vx) > 20) {
            const front = x + Math.sign(vx) * (half + 6);
            this.splash(water, front, Math.abs(vx) * 0.05, 10);
            this.splash(water, x - Math.sign(vx) * (half + 6), -Math.abs(vx) * 0.03, 10);
        }
    }
    /** 浮力：分左右两半算，两边泡得不一样深就会翻，所以东西会跟着波浪摇。 */
    float(world, water, record, box, dt) {
        const b = record.native,
            g = world.engine.getGravity(),
            area = this.areaOf(record),
            density = water.config.density,
            mid = (box.left + box.right) / 2;
        let total = 0;
        for (const [left, right] of [
            [box.left, mid],
            [mid, box.right]
        ]) {
            const half = {left, right, bottom: box.bottom, top: box.top},
                ratio = this.immersion(water, half);
            if (ratio <= 0) continue;
            total += ratio / 2;
            const x = (left + right) / 2,
                y = (box.bottom + Math.min(box.top, this.surfaceAt(water, x, box.top))) / 2,
                // 又大又轻的东西（质量写死 1 的大箱子、果冻）照面积算浮力会比重力大十几倍，一碰水就飞出去
                force = Math.min((density * area * ratio) / 2, (MAX_FLOAT_G * b.getMass() * ratio) / 2);
            b.applyForce(
                {x: -g.x * force, y: -g.y * force},
                {x: x / UNIT_SCALE, y: y / UNIT_SCALE},
                water.config.wave > 0 || !water.calm
            );
        }
        if (total <= 0 || !b.isAwake()) return;
        // 水的阻力：不然落水的东西会一直上下弹。越轻的东西浮力相对越猛，阻力要跟着大
        const keep = Math.exp(-(2.5 + (2 * density * area) / Math.max(b.getMass(), 1e-3)) * total * dt),
            v = b.getLinearVelocity();
        b.setLinearVelocity({x: v.x * keep, y: v.y * keep});
        b.setAngularVelocity(b.getAngularVelocity() * Math.exp(-3 * total * dt));
    }
    /** 身体的面积（平方米），每个形状算一次质量（密度取 1）就是面积。 */
    areaOf(record) {
        if (record.waterArea !== undefined && record.waterAreaOf === record.fixtures) return record.waterArea;
        let area = 0;
        for (const f of record.fixtures) {
            if (f.isSensor() || f.getUserData()?.volume) continue;
            f.getShape().computeMass(this.massData, 1);
            area += this.massData.mass;
        }
        record.waterArea = area;
        record.waterAreaOf = record.fixtures;
        return area;
    }
}
