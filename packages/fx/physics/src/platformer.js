// 平台角色：「让 [物体] 按平台角色移动」每帧告诉它往哪走、跳键按着没有，手感交给这里。
// 真实的物理只管撞和落；游戏手感要的是另一套：起步和刹车有加速度、离开平台边缘一小会儿还能跳
// （土狼时间）、落地前按的跳也算数（起跳缓冲）、按住跳得高点一下跳得低、下落比上升快、跳到
// 顶点稍微悬停、空中能转向、贴着墙不会被摩擦挂住。每一步物理都算，和帧率无关。
import {UNIT_SCALE} from './config.js';

export const PLATFORMER_DEFAULTS = {
    maxSpeed: 240, // 最高走速（舞台单位/秒）
    acceleration: 2400, // 地面起步加速度
    deceleration: 3200, // 地面松手、转身时的减速度
    airAcceleration: 1600, // 空中加速度
    airDeceleration: 500, // 空中松手时的减速度：空中保留一点惯性
    jumpHeight: 120, // 按住跳键能跳多高
    jumpCut: 0.45, // 上升途中松开跳键，上升速度乘这个数
    coyoteTime: 0.1, // 离开平台后多久之内还能起跳（秒）
    jumpBuffer: 0.12, // 落地前多久按下的跳也算（秒）
    fallGravity: 1.8, // 下落时的重力倍数
    apexGravity: 0.5, // 按住跳键、到顶点附近时的重力倍数
    apexSpeed: 80, // 竖直速度小于它算「顶点附近」
    maxFallSpeed: 900 // 最快下落速度
};
export const PLATFORMER_LIMITS = {
    maxSpeed: [0, 5000],
    acceleration: [0, 100000],
    deceleration: [0, 100000],
    airAcceleration: [0, 100000],
    airDeceleration: [0, 100000],
    jumpHeight: [0, 5000],
    jumpCut: [0, 1],
    coyoteTime: [0, 1],
    jumpBuffer: [0, 1],
    fallGravity: [0, 10],
    apexGravity: [0, 10],
    apexSpeed: [0, 5000],
    maxFallSpeed: [0, 100000]
};
// 这么久没收到「按平台角色移动」就当作不再由它控制（秒）
const IDLE = 0.25;

const approach = (value, target, step) =>
    value < target ? Math.min(value + step, target) : Math.max(value - step, target);

export class Platformer {
    constructor(controller) {
        this.controller = controller;
        this.states = new Map();
    }
    state(id) {
        let s = this.states.get(id);
        if (!s) {
            s = {
                config: {...PLATFORMER_DEFAULTS},
                dir: 0,
                jump: false,
                lastJump: false,
                coyote: 0,
                buffer: 0,
                rising: false,
                idle: Infinity,
                frictions: null
            };
            this.states.set(id, s);
        }
        return s;
    }
    /** 积木每帧调一次：dir 在 -1 到 1 之间，jump 是跳键这一帧按着没有。 */
    input(id, dir, jump) {
        const s = this.state(id);
        s.dir = Math.max(-1, Math.min(1, Number(dir) || 0));
        s.jump = !!jump;
        // 按下的那一下记进缓冲：落地前一小会儿按的也会跳
        if (s.jump && !s.lastJump) s.buffer = s.config.jumpBuffer;
        s.lastJump = s.jump;
        s.idle = 0;
    }
    configure(id, key, value) {
        const range = PLATFORMER_LIMITS[key];
        if (!range) throw Error('未知的平台角色参数：' + key);
        const n = Number(value);
        if (!Number.isFinite(n)) throw Error('平台角色参数需要数字');
        this.state(id).config[key] = Math.max(range[0], Math.min(range[1], n));
    }
    value(id, key) {
        return this.state(id).config[key];
    }
    // 由它控制期间摩擦和弹性都去掉：走和停由加速度管，不然贴墙时摩擦把角色挂在半空；落地弹一下
    // 就又离地了，落地前按的那一跳会被吞掉
    grip(record, s, on) {
        const fixtures = record.fixtures || [];
        if (on && !s.frictions) {
            s.frictions = fixtures.map(f => [f.getFriction(), f.getRestitution()]);
            for (const f of fixtures) {
                f.setFriction(0);
                f.setRestitution(0);
            }
        } else if (!on && s.frictions) {
            fixtures.forEach((f, i) => {
                const [friction, restitution] = s.frictions[i] || [f.getFriction(), f.getRestitution()];
                f.setFriction(friction);
                f.setRestitution(restitution);
            });
            s.frictions = null;
        }
    }
    step(world, dt) {
        if (!this.states.size) return;
        const g = world.gravity().y;
        for (const [id, s] of this.states) {
            const record = world.bodies.get(id);
            if (!record) {
                if (!this.controller.objects.has(id)) this.states.delete(id);
                continue;
            }
            const b = record.native;
            s.idle += dt;
            if (s.idle > IDLE || b.getType() !== 'dynamic') {
                this.grip(record, s, false);
                continue;
            }
            this.grip(record, s, true);
            const c = s.config,
                grounded = world.onGround(id),
                gravity = g * record.config.gravityScale,
                v = b.getLinearVelocity();
            let vx = v.x * UNIT_SCALE,
                vy = v.y * UNIT_SCALE;
            if (grounded && !s.rising) {
                s.coyote = c.coyoteTime;
                s.rising = false;
            } else s.coyote = Math.max(0, s.coyote - dt);
            // 左右：朝目标速度逼近，地上和空中、加速和刹车各一档；转身按刹车算，回头快
            const target = s.dir * c.maxSpeed,
                braking = !s.dir || vx * target < 0 || Math.abs(vx) > Math.abs(target);
            const rate = grounded
                ? braking
                    ? c.deceleration
                    : c.acceleration
                : braking && !s.dir
                  ? c.airDeceleration
                  : c.airAcceleration;
            vx = approach(vx, target, rate * dt);
            // 起跳：缓冲里有按键、脚下有地（或刚离开不久）
            if (s.buffer > 0 && s.coyote > 0 && gravity < 0) {
                vy = Math.sqrt(2 * -gravity * c.jumpHeight);
                s.buffer = s.coyote = 0;
                s.rising = true;
            }
            s.buffer = Math.max(0, s.buffer - dt);
            // 上升途中松开：截短这一跳
            if (s.rising && !s.jump && vy > 0) {
                vy *= c.jumpCut;
                s.rising = false;
            }
            if (vy <= 0) s.rising = false;
            // 重力的额外部分：下落更快、按住跳键到顶点附近更慢。物理本身已经加了一倍的重力
            if (!grounded && gravity < 0) {
                const scale = vy < 0 ? c.fallGravity : s.jump && Math.abs(vy) < c.apexSpeed ? c.apexGravity : 1;
                vy += gravity * (scale - 1) * dt;
            }
            if (vy < -c.maxFallSpeed) vy = -c.maxFallSpeed;
            b.setLinearVelocity({x: vx / UNIT_SCALE, y: vy / UNIT_SCALE});
            b.setAwake(true);
        }
    }
    clear() {
        for (const [id, s] of this.states) {
            const record = this.controller.objects.get(id)?.record;
            if (record) this.grip(record, s, false);
        }
        this.states.clear();
    }
}
