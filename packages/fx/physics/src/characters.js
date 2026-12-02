// 角色：物体类型选「角色」的物体由这里驱动，游戏里的主角、敌人、会走的道具都用它。
//
// 刚体物理追求真实：撞了会弹、被推会动、落地会抖。游戏角色要的是另一回事：每一下按键都有确定的
// 结果。所以角色在 planck 里是运动学物体（不受力、不被推），每一步由这里算好位移：先横着走、再竖着
// 走，每一段都用形状扫掠找最先碰到的东西，停在它前面，碰到的方向上速度清零 —— 不会弹，也不会被
// 挤进墙里。平台跳跃的手感（加减速、土狼时间、起跳缓冲、按住跳得高、下落更快、顶点悬停）、
// 顶头时的角落修正、上下小台阶、贴着坡走、站在移动平台上被带着走、站在绳桥和果冻上都在这里。
// 俯视角模式没有重力，上下左右都按加减速走，撞到墙角差一点就能过去的会被引着绕过去；格子模式
// （宝可梦那种）一格一格地走，轻点方向键只转身。模式默认「自动」：横版世界按平台跳跃，俯视、斜俯视
// 世界按俯视角。
//
// 角色之间默认不互相挡，而是产生事件：谁踩到谁、谁顶到谁、谁从侧面撞到谁。踩敌人、顶问号砖块、
// 被敌人碰到掉血，都由这些事件接到脚本上。
import {AABB, Transform, Vec2, Distance, DistanceInput, DistanceOutput, SimplexCache} from 'planck';
import {UNIT_SCALE} from './config.js';
import {CHARACTER_REST_GAP as REST_GAP} from './world.js';

export const CHARACTER_DEFAULTS = {
    mode: 'auto', // auto 跟着世界的视角 / platformer 平台跳跃 / topdown 俯视角 / grid 按格子走
    maxSpeed: 240,
    acceleration: 2400,
    deceleration: 3200,
    airAcceleration: 1600,
    airDeceleration: 500,
    jumpHeight: 120,
    jumpCut: 0.45,
    coyoteTime: 0.1,
    jumpBuffer: 0.12,
    fallGravity: 1.8,
    apexGravity: 0.5,
    apexSpeed: 80,
    maxFallSpeed: 900,
    stepHeight: 6, // 走路能直接迈上去的台阶高度
    cornerCorrection: 6, // 起跳时头顶只擦到砖块边角这么多，就把人挪开让他过去
    snapDistance: 6, // 下坡、下小台阶时贴着地面走
    bounce: 0, // 落地时弹起的速度（火球、弹球用）；0 不弹
    swimGravity: 0.3, // 在水里：重力倍数
    swimStroke: 220, // 在水里按跳：向上划一下的速度
    swimMaxFall: 140,
    swimSpeed: 0.6, // 在水里的最高速度倍数
    gridSize: 24, // 格子模式：一格多大（舞台单位）
    gridOffsetX: 0, // 格子模式：格子中心对齐到 offset + n × gridSize
    gridOffsetY: 0,
    turnDelay: 0.08, // 格子模式：朝新方向按住这么久（秒）才开始走，轻点只转身
    maxSlope: 50, // 能站住、能走上去的最陡的坡（度），再陡就滑下来
    uphillSpeed: 100, // 上坡时的横向速度（百分比）
    downhillSpeed: 100, // 下坡时的横向速度（百分比）
    wallSlide: 0, // 贴着墙下落时最快多快；0 不滑墙
    wallJumpX: 0, // 蹬墙跳：离开墙的速度
    wallJumpY: 0, // 蹬墙跳：向上的速度；0 不能蹬墙跳
    climbSpeed: 120, // 「按爬梯走」上下的速度
    pushPower: 2 // 推动态物体的力气，按质量算：推质量和它一样的东西，走路速度减半；0 推不动
};
export const CHARACTER_LIMITS = {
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
    maxFallSpeed: [0, 100000],
    stepHeight: [0, 200],
    cornerCorrection: [0, 50],
    snapDistance: [0, 100],
    bounce: [0, 5000],
    swimGravity: [0, 10],
    swimStroke: [0, 5000],
    swimMaxFall: [0, 100000],
    swimSpeed: [0, 10],
    gridSize: [1, 1000],
    gridOffsetX: [-100000, 100000],
    gridOffsetY: [-100000, 100000],
    turnDelay: [0, 2],
    maxSlope: [0, 80],
    uphillSpeed: [0, 1000],
    downhillSpeed: [0, 1000],
    wallSlide: [0, 5000],
    wallJumpX: [0, 5000],
    wallJumpY: [0, 5000],
    climbSpeed: [0, 5000],
    pushPower: [0, 100000]
};
export const CHARACTER_MODES = ['auto', 'platformer', 'topdown', 'grid'];
/*
 * 四方向朝向：积木读到的是原版「方向」那个数（0 上、90 右、180 下、-90 左），不是字。
 * 换了界面语言读到的还是同一个数；能直接放进「面向 ( ) 方向」，也能拿来比、拿来拼造型名。
 */
const FACE_DIRECTIONS = {up: 0, right: 90, down: 180, left: -90};
// 事件：主语这一侧 → 对方那一侧
export const CHARACTER_EVENTS = {stomp: 'stomped', head: 'headed', side: 'sided', interact: 'interacted'};
const SKIN = 0.2 / UNIT_SCALE; // 离障碍留 0.2 像素，下一步不会一开始就贴死
const WALKABLE = 0.65; // 迈台阶时算不算「撞到了立面」，和手感的「最大坡度」无关
const WALL_GRACE = 0.1; // 离开墙这么久（秒）以内还能蹬墙跳
const WALL_LOCK = 0.15; // 蹬墙跳之后这么久（秒）左右键不起作用，不然按着墙的方向会马上被拉回去
const CLIMB_IDLE = 0.1; // 这么久（秒）没收到「按爬梯走」就算松手了
const SNAP_GRACE = 0.05; // 走过坡顶、接缝时离开地面的这么久（秒）里还接着往下找地面，也还算站着

const approach = (value, target, step) =>
    value < target ? Math.min(value + step, target) : Math.max(value - step, target);

/** 装配里来的那一份：数夹进各自的范围，模式不认识的当「自动」。 */
const clamped = config => {
    const out = {};
    for (const key in config || {}) {
        if (key === 'mode') out.mode = CHARACTER_MODES.includes(config.mode) ? config.mode : 'auto';
        else if (CHARACTER_LIMITS[key] && Number.isFinite(Number(config[key])))
            out[key] = Math.max(CHARACTER_LIMITS[key][0], Math.min(CHARACTER_LIMITS[key][1], Number(config[key])));
    }
    return out;
};

export class Characters {
    constructor(controller) {
        this.controller = controller;
        this.states = new Map();
        // 装配里配的模式和手感：按身体记着。停止时状态清掉重来，这张表不清 —— 下一次运行从它起步
        this.bases = new Map();
    }
    /**
     * 装配里配的那一份（null = 撤掉）。积木在运行中改过的项（`own`）照旧盖在它上面。
     */
    base(id, config) {
        const had = this.bases.get(id);
        if (config) this.bases.set(id, config);
        else this.bases.delete(id);
        const s = this.states.get(id);
        if (!s || (!had && !config)) return;
        const mode = s.config.mode;
        s.config = {...CHARACTER_DEFAULTS, ...clamped(config), ...s.own};
        if (s.config.mode !== mode) s.grid = null;
    }
    state(id) {
        let s = this.states.get(id);
        if (!s) {
            s = {
                config: {...CHARACTER_DEFAULTS, ...clamped(this.bases.get(id))},
                // 积木在这次运行里改过的项
                own: {},
                input: {x: 0, y: 0, jump: false},
                lastJump: false,
                vx: 0,
                vy: 0,
                written: null,
                grounded: false,
                snapGrace: 0,
                ground: null,
                wall: 0,
                ceiling: false,
                coyote: 0,
                buffer: 0,
                rising: false,
                facing: 1,
                // 俯视：最后一次按的方向（格子模式也用），四方向朝向
                faceX: 0,
                faceY: -1,
                face4: 'down',
                grid: null,
                patrol: null,
                inWater: false,
                touching: new Map(),
                overlaps: new Set(),
                idle: 0,
                groundNormal: null,
                climb: null,
                wallTime: 0,
                wallSide: 0,
                wallLock: 0,
                wallSliding: false,
                crushed: false
            };
            this.states.set(id, s);
        }
        return s;
    }
    /** 积木每帧调一次：x、y 在 -1 到 1 之间（平台跳跃只看 x），jump 是跳键按着没有。 */
    input(id, x, y, jump) {
        const s = this.state(id);
        s.input.x = Math.max(-1, Math.min(1, Number(x) || 0));
        s.input.y = Math.max(-1, Math.min(1, Number(y) || 0));
        s.input.jump = !!jump;
        if (s.input.jump && !s.lastJump) s.buffer = s.config.jumpBuffer;
        s.lastJump = s.input.jump;
        s.patrol = null;
        s.idle = 0;
    }
    /** 爬梯：积木每帧调一次，dir 在 -1 到 1 之间。这期间不受重力、穿得过单向平台；左右照常走。 */
    climb(id, dir) {
        const s = this.state(id);
        s.climb = {dir: Math.max(-1, Math.min(1, Number(dir) || 0)), time: CLIMB_IDLE};
        s.idle = 0;
    }
    /** 巡逻：一直朝着一个方向走，碰墙掉头；ledge 为真时走到平台边缘也掉头。 */
    patrol(id, speed, ledge) {
        const s = this.state(id);
        s.patrol = {speed: Math.abs(Number(speed) || 0), ledge: !!ledge};
        if (!s.facing) s.facing = speed < 0 ? -1 : 1;
        s.idle = 0;
    }
    turn(id, direction) {
        const s = this.state(id);
        s.facing = direction < 0 ? -1 : 1;
        this.face(s, s.facing, 0);
    }
    /** 俯视角转向（上下左右或斜向）：记下朝向，四方向取分量大的那个轴，一样大算左右。 */
    face(s, x, y) {
        if (!x && !y) return;
        s.faceX = Math.sign(x);
        s.faceY = Math.sign(y);
        s.face4 = Math.abs(x) >= Math.abs(y) ? (x < 0 ? 'left' : 'right') : y < 0 ? 'down' : 'up';
        if (x) s.facing = x < 0 ? -1 : 1;
    }
    /** 这个角色实际按哪种模式走。 */
    modeOf(world, s) {
        const m = s.config.mode;
        if (m !== 'auto') return m;
        return world.config.view === 'side' ? 'platformer' : 'topdown';
    }
    configure(id, key, value) {
        const s = this.state(id);
        if (key === 'mode') {
            if (!CHARACTER_MODES.includes(value)) throw Error('角色模式只有 auto、platformer、topdown、grid');
            s.config.mode = s.own.mode = value;
            s.grid = null;
            return;
        }
        const range = CHARACTER_LIMITS[key];
        if (!range) throw Error('未知的角色参数：' + key);
        const n = Number(value);
        if (!Number.isFinite(n)) throw Error('角色参数需要数字');
        s.config[key] = s.own[key] = Math.max(range[0], Math.min(range[1], n));
    }
    value(id, key) {
        const s = this.state(id);
        switch (key) {
            case 'grounded':
                return s.grounded || s.snapGrace > 0;
            case 'wall':
                return s.wall;
            case 'ceiling':
                return s.ceiling;
            case 'inWater':
                return s.inWater;
            case 'vx':
                return s.vx;
            case 'vy':
                return s.vy;
            case 'facing':
                return s.facing;
            case 'face4':
                return FACE_DIRECTIONS[s.face4] ?? 180;
            case 'faceX':
                return s.faceX;
            case 'faceY':
                return s.faceY;
            case 'moving':
                return Math.hypot(s.vx, s.vy) > 1;
            case 'slopeAngle':
                return s.grounded && s.groundNormal
                    ? (Math.atan2(Math.abs(s.groundNormal.x), s.groundNormal.y) * 180) / Math.PI
                    : 0;
            case 'groundNormalX':
                return s.grounded && s.groundNormal ? s.groundNormal.x : 0;
            case 'groundNormalY':
                return s.grounded && s.groundNormal ? s.groundNormal.y : 0;
            case 'climbing':
                return !!s.climb;
            case 'wallSliding':
                return s.wallSliding;
            default:
                return s.config[key] ?? '';
        }
    }
    setVelocity(id, vx, vy) {
        const s = this.state(id);
        if (vx !== null) s.vx = vx;
        if (vy !== null) {
            s.vy = vy;
            if (vy > 0) {
                s.grounded = false;
                s.coyote = 0;
                s.rising = false;
            }
        }
    }

    /* ---------------- 每一步 ---------------- */

    step(world, dt) {
        const list = [];
        for (const record of world.bodies.values()) if (record.config.type === 'character') list.push(record);
        if (!list.length) return;
        this.fluid = null;
        for (const record of list) this.move(world, record, dt);
        // 隐藏时停用（whenHidden off）或不碰撞（noCollision，过滤位清零）的角色不算重叠：克隆模板藏起来以后，
        // 主角走到它最后待的地方不该「碰到」它
        this.overlapEvents(world, list.filter(record => record.native.isActive() &&
            !(record.fixtures?.length && record.fixtures.every(f => f.getFilterMaskBits() === 0))));
        for (const id of this.states.keys())
            if (!this.controller.objects.has(id) && !world.bodies.has(id)) this.states.delete(id);
        for (const id of this.bases.keys()) if (!this.controller.objects.has(id)) this.bases.delete(id);
    }
    /** 别的积木（设速度、加速度、冲量）改了刚体速度：接过来当作角色的速度。 */
    adoptExternal(s, b) {
        if (!s.written) return;
        const v = b.getLinearVelocity();
        if (Math.abs(v.x - s.written.x) > 1e-6) s.vx = v.x * UNIT_SCALE;
        if (Math.abs(v.y - s.written.y) > 1e-6) {
            s.vy = v.y * UNIT_SCALE;
            if (s.vy > 0) {
                s.grounded = false;
                s.coyote = 0;
                s.rising = false;
            }
        }
    }
    move(world, record, dt) {
        const s = this.state(record.id),
            b = record.native,
            c = s.config;
        if (!b.isActive()) return;
        this.adoptExternal(s, b);
        s.idle += dt;
        // 没人喂输入的角色（没写脚本、或者停了）照样受重力、落地，只是不走
        if (s.idle > 0.25 && !s.patrol) {
            s.input.x = s.input.y = 0;
            s.input.jump = false;
        }
        const g = world.gravity().y * (record.config.gravityScale ?? 1),
            mode = this.modeOf(world, s);
        if (mode === 'grid') return this.moveGrid(world, record, s, dt);
        const topdown = mode === 'topdown';
        const wasInWater = s.inWater;
        s.inWater = !topdown && this.inFluid(world, record, s.inWater);
        // 出水：划水的速度只够在水里用，冲出水面只窜一小下，开阔水面上不能当跳台。
        // 只有贴着岸往上爬（s.wall 还是上一步的）时给一次跳，不然比水面高一点的岸都上不去
        if (wasInWater && !s.inWater && s.vy > 0) {
            s.vy = Math.min(s.vy, c.swimStroke * 0.6);
            if (s.wall) s.coyote = Math.max(c.coyoteTime, 0.3);
        }
        const hits = [];

        /* ---- 速度 ---- */
        let dir = s.input.x;
        if (s.patrol) dir = s.facing;
        if (dir) s.facing = dir < 0 ? -1 : 1;
        if (topdown && !s.patrol) this.face(s, s.input.x, s.input.y);
        const speedScale = s.inWater ? c.swimSpeed : 1,
            maxSpeed = (s.patrol ? s.patrol.speed : c.maxSpeed) * speedScale;
        const rate = (value, target, grounded) => {
            const ground = grounded || topdown,
                accel = ground ? c.acceleration : c.airAcceleration,
                decel = ground ? c.deceleration : c.airDeceleration;
            // 反着按是主动往回使劲，取起步和刹车里大的那个：刹车调小（松手滑一段）的时候也能马上掉头
            if (value * target < 0) return Math.max(accel, decel);
            const braking = !target || Math.abs(value) > Math.abs(target);
            if (ground) return braking ? decel : accel;
            return braking && !target ? decel : accel;
        };
        if (topdown) {
            // 按速度向量整体加减速：斜着走和横着走一样快、一样跟手（两个轴各算各的会让斜向起步快、
            // 转弯时拐出一道折线）。松手按刹车的快慢停；往回按取起步和刹车里大的那个，转身利落
            let tx = s.patrol ? s.faceX : s.input.x,
                ty = s.patrol ? s.faceY : s.input.y;
            const len = Math.hypot(tx, ty);
            if (len > 1) {
                tx /= len;
                ty /= len;
            }
            const wantX = tx * maxSpeed,
                wantY = ty * maxSpeed,
                speeding = len > 0.01 && wantX * s.vx + wantY * s.vy >= 0,
                ex = wantX - s.vx,
                ey = wantY - s.vy,
                gap = Math.hypot(ex, ey),
                step = (speeding ? c.acceleration : len > 0.01 ? Math.max(c.acceleration, c.deceleration) : c.deceleration) * dt;
            if (gap <= step) {
                s.vx = wantX;
                s.vy = wantY;
            } else {
                s.vx += (ex / gap) * step;
                s.vy += (ey / gap) * step;
            }
        } else {
            const target = dir * maxSpeed;
            // 蹬墙跳刚离开墙的一小会儿听不到左右键
            if (s.wallLock > 0) s.wallLock -= dt;
            else s.vx = approach(s.vx, target, rate(s.vx, target, s.grounded) * dt);
            if (s.wall) {
                s.wallTime = WALL_GRACE;
                s.wallSide = s.wall;
            } else s.wallTime = Math.max(0, s.wallTime - dt);
            s.wallSliding = false;
            if (s.climb && (s.climb.time -= dt) <= 0) s.climb = null;
            if (s.grounded) s.coyote = c.coyoteTime;
            else s.coyote = Math.max(0, s.coyote - dt);
            if (s.climb) {
                // 爬梯：不受重力，按跳就是从梯子上跳开
                if (s.buffer > 0 && g < 0) {
                    s.vy = Math.sqrt(2 * -g * c.jumpHeight);
                    s.buffer = 0;
                    s.rising = true;
                    s.jumped = true;
                    s.climb = null;
                } else s.vy = s.climb.dir * c.climbSpeed;
            } else if (s.inWater) {
                // 水里：每按一下跳向上划一下，重力小、下沉慢
                if (s.buffer > 0) {
                    s.vy = c.swimStroke;
                    s.buffer = 0;
                    s.rising = false;
                }
                s.vy += g * c.swimGravity * dt;
                if (s.vy < -c.swimMaxFall) s.vy = Math.max(s.vy + -g * 2 * dt, -c.swimMaxFall);
            } else {
                // 站在单向平台上按住 ↓ 再按跳：从平台上掉下去，不起跳
                if (s.buffer > 0 && s.grounded && s.input.y < -0.5 && world.bodies.get(s.ground)?.config.oneWay) {
                    s.buffer = 0;
                    s.dropTime = 0.25;
                    s.grounded = false;
                }
                if (s.buffer > 0 && s.coyote > 0 && g < 0) {
                    s.vy = Math.sqrt(2 * -g * c.jumpHeight);
                    s.buffer = s.coyote = 0;
                    s.rising = true;
                    s.grounded = false;
                    s.jumped = true;
                }
                if (s.buffer > 0 && !s.grounded && s.wallTime > 0 && c.wallJumpY > 0 && g < 0) {
                    s.vy = c.wallJumpY;
                    s.vx = -s.wallSide * c.wallJumpX;
                    s.facing = -s.wallSide;
                    s.wallLock = WALL_LOCK;
                    s.wallTime = s.buffer = 0;
                    s.rising = true;
                    s.jumped = true;
                }
                if (s.rising && !s.input.jump && s.vy > 0) {
                    s.vy *= c.jumpCut;
                    s.rising = false;
                }
                if (s.vy <= 0) s.rising = false;
                if (!s.grounded) {
                    const scale =
                        s.vy < 0 ? c.fallGravity : s.input.jump && Math.abs(s.vy) < c.apexSpeed ? c.apexGravity : 1;
                    s.vy += g * scale * dt;
                }
                if (s.vy < -c.maxFallSpeed) s.vy = -c.maxFallSpeed;
                // 贴着墙、还按着朝墙的方向才滑：s.wall 是上一步撞出来的
                if (c.wallSlide > 0 && !s.grounded && s.wall && dir * s.wall > 0 && s.vy < -c.wallSlide) {
                    s.vy = -c.wallSlide;
                    s.wallSliding = true;
                }
            }
            s.buffer = Math.max(0, s.buffer - dt);
        }

        /* ---- 位移 ---- */
        const start = b.getPosition(),
            angle = b.getAngle();
        let x = start.x,
            y = start.y;
        // 卡在墙里、地里：先挪出来
        const walkable = (this.walkable = Math.cos((c.maxSlope * Math.PI) / 180));
        this.stuckIn = null;
        y += this.unstuck(world, record, x, y, angle);
        // 被会动的东西挤进去了（下压的天花板、托着人顶到墙上的电梯）：报一次，还是会被挤出来
        const crushing = this.stuckIn && (world.bodies.get(this.stuckIn)?.native.getType() !== 'static' || s.carry);
        if (crushing && !s.crushed) this.emit(world, 'crushed', record.id, this.stuckIn);
        s.crushed = !!crushing;
        // 站在会动的东西上：跟着它走
        if (s.grounded && s.ground) {
            const other = world.bodies.get(s.ground)?.native;
            if (other && other.getType() !== 'static') {
                const v = other.getLinearVelocityFromWorldPoint(b.getWorldCenter());
                s.carry = {x: v.x * dt, y: v.y * dt};
            } else s.carry = null;
        } else s.carry = null;
        const blocks = (fixture, body) => {
            const r = world.bodies.get(fixture.getUserData()?.bodyId);
            // 别的角色不挡路（它们之间用事件）。动态物体和墙一样挡着：能推多快由 pushBody 定，
            // 角色只跟着它走。不能让运动学的身体硬顶过去：那样力气无限大，箱子会被挤进墙里
            if (r?.config.type === 'character') return false;
            return true;
        };
        const cast = (px, py, rx, ry, oneWay = true) =>
            world.castBody(record, px, py, angle, rx, ry, blocks, {oneWay, grazing: false, floor: walkable});
        const drop = s.dropTime > 0 || !!s.climb;
        s.dropTime = Math.max(0, (s.dropTime || 0) - dt);
        s.wall = 0;
        s.ceiling = false;

        // 横向
        const slopeRate =
                !topdown && s.grounded && s.groundNormal?.x
                    ? (s.groundNormal.x * s.vx < 0 ? c.uphillSpeed : c.downhillSpeed) / 100
                    : 1,
            // 脚下是传送带：跟着它走
            belt = !topdown && s.grounded ? world.bodies.get(s.ground)?.config.surfaceSpeed || 0 : 0,
            dx = ((s.vx * slopeRate + belt) * dt) / UNIT_SCALE + (s.carry?.x || 0);
        this.castingVertical = false;
        const startX = x;
        if (dx) {
            // 地上走：迈小台阶；空中往下落时撞到平台边：差几像素就够上去的，抬上去（不然差一点点就摔下去）
            const stepUp = topdown ? 0 : s.grounded ? c.stepHeight : s.vy <= 0 ? c.cornerCorrection : 0;
            // 横向走多少不因为坡变：碰到能站的面就顺着它接着走剩下的，一步里可能换好几个面（坡脚、坡顶）
            let restX = dx,
                slope = 0;
            for (let turn = 0; turn < 4 && restX; turn++) {
                const ry = restX * slope,
                    hit = cast(x, y, restX, ry);
                if (!hit) {
                    x += restX;
                    y += ry;
                    break;
                }
                const t = Math.max(0, hit.lambda - SKIN / Math.hypot(restX, ry));
                x += restX * t;
                y += ry * t;
                restX *= 1 - t;
                if (!topdown && hit.normal.y > walkable) {
                    slope = -hit.normal.x / hit.normal.y;
                    continue;
                }
                // 撞上动态物体：把它往前推，角色的速度降到它能被推动的速度。它顶到墙就走不动，角色也停下
                if (hit.fixture.getBody().getType() === 'dynamic' && !s.patrol) {
                    this.pushBody(s, c, hit.fixture.getBody(), restX > 0 ? 1 : -1, c.maxSpeed * Math.abs(s.input.x));
                    s.pushing = true;
                    break;
                }
                if (stepUp > 0 && Math.abs(hit.normal.x) > WALKABLE) {
                    // 迈台阶：抬起来、走过去、再放下
                    // 多抬 2 像素：planck 的多边形带着 1 像素的外皮，只抬台阶那么高会擦着台阶边过不去
                    const up = (stepUp + 2) / UNIT_SCALE,
                        lift = cast(x, y, 0, up),
                        h = lift ? Math.max(0, lift.lambda * up - SKIN) : up;
                    if (h > 0 && !cast(x, y + h, restX, 0)) {
                        const down = cast(x + restX, y + h, 0, -h - SKIN * 2);
                        if (down && down.normal.y > walkable) {
                            x += restX;
                            y += h - Math.max(0, down.lambda * (h + SKIN * 2) - SKIN);
                            break;
                        }
                    }
                }
                // 俯视：差一点就能从墙角旁边过去的，往旁边引过去（只在基本横着走的时候）
                const around =
                    topdown && !s.patrol && Math.abs(s.input.y) < 0.3
                        ? this.slideAround(cast, x, y, restX, 0, c.cornerCorrection)
                        : 0;
                if (around) y += around;
                else {
                    s.wall = dx > 0 ? 1 : -1;
                    if (s.vx * dx > 0) s.vx = 0;
                    hits.push({fixture: hit.fixture, kind: 'side'});
                    if (s.patrol) {
                        s.facing = -s.facing;
                        if (topdown) this.face(s, -s.faceX, s.faceY);
                    }
                }
                break;
            }
        }

        // 巡逻走到平台边缘掉头：往前方脚下探一下，底下空的就回头
        if (s.patrol?.ledge && s.grounded && !topdown) {
            const box = this.bounds(record, x, y),
                ax = s.facing > 0 ? box.right + 2 : box.left - 2,
                below = world
                    .raycast(ax, box.bottom + 2, ax, box.bottom - c.stepHeight - 8)
                    .filter(h => h.object !== record.id && world.bodies.get(h.object)?.config.type !== 'character');
            if (!below.length) s.facing = -s.facing;
        }

        // 纵向
        const wasGrounded = s.grounded;
        s.grounded = false;
        s.groundHit = null;
        const dy = (s.vy * dt) / UNIT_SCALE + (s.carry?.y || 0);
        this.castingVertical = true;
        if (dy) {
            let hit = cast(x, y, 0, dy, !drop);
            if (hit && dy > 0 && !topdown && c.cornerCorrection > 0) {
                // 角落修正：头只擦到边角，往旁边挪一点就能过去
                const reach = c.cornerCorrection / UNIT_SCALE;
                for (const side of [1, -1]) {
                    const shift = this.freeShift(cast, x, y, dy, side, reach);
                    if (shift !== null) {
                        x += shift;
                        hit = null;
                        break;
                    }
                }
            }
            if (hit) {
                const t = Math.max(0, hit.lambda - SKIN / Math.abs(dy));
                y += dy * t;
                if (topdown) {
                    const around =
                        !s.patrol && Math.abs(s.input.x) < 0.3
                            ? this.slideAround(cast, x, y, 0, dy, c.cornerCorrection)
                            : 0;
                    if (around) x += around;
                    else {
                        if (s.vy * dy > 0) s.vy = 0;
                        hits.push({fixture: hit.fixture, kind: 'side'});
                        if (s.patrol && s.faceY) this.face(s, s.faceX, -s.faceY);
                    }
                } else if (dy < 0 && hit.normal.y > walkable) {
                    this.land(world, s, hit, hits, c);
                } else if (dy > 0) {
                    s.ceiling = true;
                    s.vy = Math.min(0, s.vy);
                    s.rising = false;
                    hits.push({fixture: hit.fixture, kind: 'head'});
                } else {
                    // 陡坡站不住：顺着坡面往下滑，竖直速度只留顺着坡面的那一份
                    const ny = hit.normal.y;
                    if (dy < 0 && ny > 0.01) {
                        const rest = dy * (1 - t),
                            nx = hit.normal.x,
                            sx = -rest * nx * ny,
                            sy = rest * (1 - ny * ny);
                        const stop = cast(x, y, sx, sy, !drop),
                            k = stop ? Math.max(0, stop.lambda - SKIN / Math.hypot(sx, sy)) : 1;
                        x += sx * k;
                        y += sy * k;
                        if (s.vy < 0) s.vy *= 1 - ny * ny;
                    }
                }
            } else y += dy;
        }
        // 站在上升的东西上：这一步已经跟着它抬上去了，它这一步才动，往下探会探回原来的高度
        if (!topdown && s.carry?.y > 0 && s.vy <= 0 && !s.ceiling) s.grounded = true;
        s.snapGrace = s.vy > 0 || topdown ? 0 : wasGrounded ? SNAP_GRACE : Math.max(0, s.snapGrace - dt);
        if (!topdown && !s.grounded && s.vy <= 0 && !s.climb) {
            // 贴地：刚才还站着、这一步没往上跳，就往下探一小段，下坡和下小台阶不会飘起来
            // 这一步走得越远，坡面落下去得越多：能站的最陡的坡也要贴得住，和物理频率无关
            const probe =
                s.snapGrace > 0 && !s.jumped
                    ? c.snapDistance / UNIT_SCALE + Math.abs(x - startX) * Math.tan((c.maxSlope * Math.PI) / 180)
                    : 0.5 / UNIT_SCALE;
            const hit = cast(x, y, 0, -probe, !drop);
            if (hit && hit.normal.y > walkable) {
                y -= Math.max(0, hit.lambda * probe - SKIN);
                this.land(world, s, hit, hits, c, true);
            }
        }
        if (s.grounded) s.snapGrace = 0;
        // 站稳时把脚底和地面之间的缝校正成固定的一层：缝的大小本来随地面形状在 0.8～1.2 像素之间变，
        // 世界里角色形状上移的量（CHARACTER_REST_GAP）按这层缝算，画出来的脚正好贴地
        if (!topdown && s.grounded && s.groundHit) y += this.settle(record, x, y, b.getAngle(), s.groundHit);
        s.jumped = false;
        // 站在绳桥、果冻、沙堆上
        if (!topdown && !s.grounded && s.vy <= 0 && !s.climb)
            y += this.pointSupport(world, record, s, x, y, dt, start.y, wasGrounded ? c.stepHeight : 2);
        else s.pointRide = false;

        // 位移交给 planck：运动学物体按速度走到这里，路上推开动态物体
        const vx = (x - start.x) / dt,
            vy = (y - start.y) / dt;
        b.setLinearVelocity({x: vx, y: vy});
        b.setAngularVelocity(0);
        b.setAwake(true);
        s.written = {x: vx, y: vy};
        this.touchEvents(world, record, s, hits);
    }
    /** 推一个动态物体：质量越大推得越慢。只把它加速到该有的速度，已经更快了不管（别刹住滑着的箱子）。 */
    pushBody(s, c, body, side, walk) {
        const want = Math.max(Math.abs(s.vx), walk) * (s.inWater ? c.swimSpeed : 1),
            speed = (want * c.pushPower) / (c.pushPower + Math.max(body.getMass(), 0.001)) / UNIT_SCALE,
            v = body.getLinearVelocity();
        if (v.x * side < speed) {
            body.setLinearVelocity({x: side * speed, y: v.y});
            body.setAwake(true);
        }
        const moving = Math.max(0, body.getLinearVelocity().x * side) * UNIT_SCALE;
        if (s.vx * side > moving) s.vx = side * moving;
    }
    /**
     * 卡在实心东西里（生成时地面还没建好先掉了下去、被移动平台挤进墙里）：往上找第一个不重叠的位置，
     * 最多 48 像素。扫掠从物体内部出发是找不到出路的，不处理角色会一直卡在里面。
     * 地形合并成轮廓链以后，里面的实心部分由「体积块」表示，重叠检测看它们，不看链。
     */
    unstuck(world, record, x, y, angle) {
        const overlaps = (px, py) => {
            const xf = Transform(Vec2(px, py), angle);
            for (const f of record.fixtures) {
                if (f.isSensor()) continue;
                const shape = f.getShape(),
                    box = this.queryBox || (this.queryBox = new AABB());
                shape.computeAABB(box, xf, 0);
                let hit = false;
                world.engine.queryAABB(box, other => {
                    const body = other.getBody();
                    if (body === record.native || other.isSensor()) return true;
                    const type = other.getShape().getType();
                    if (type === 'chain' || type === 'edge') return true;
                    const r = world.bodies.get(other.getUserData()?.bodyId);
                    if (!r || r.config.type === 'character' || r.config.oneWay || body.getType() === 'dynamic')
                        return true;
                    // 只看形状的内核（不算 planck 多边形 1 像素的外皮）：贴着墙站着不算卡住，
                    // 不然贴墙走的角色每一步被往上挪一点，会顺着墙爬上去
                    const input = this.distanceInput || (this.distanceInput = new DistanceInput()),
                        output = this.distanceOutput || (this.distanceOutput = new DistanceOutput());
                    input.proxyA.set(shape, 0);
                    input.proxyB.set(other.getShape(), 0);
                    input.transformA.set(xf);
                    input.transformB.set(body.getTransform());
                    input.useRadii = false;
                    Distance(output, new SimplexCache(), input);
                    if (output.distance < 1e-4) {
                        this.stuckIn = other.getUserData()?.bodyId ?? null;
                        hit = true;
                        return false;
                    }
                    return true;
                });
                if (hit) return true;
            }
            return false;
        };
        if (!overlaps(x, y)) return 0;
        for (let lift = 2; lift <= 48; lift += 2) if (!overlaps(x, y + lift / UNIT_SCALE)) return lift / UNIT_SCALE;
        return 0;
    }
    land(world, s, hit, hits, c, snapped = false) {
        s.grounded = true;
        s.groundHit = hit;
        s.groundNormal = {x: hit.normal.x, y: hit.normal.y};
        s.ground = hit.fixture.getBody().getUserData()?.id || null;
        if (!snapped && c.bounce > 0 && s.vy < -1) {
            s.vy = c.bounce;
            s.grounded = false;
        } else s.vy = 0;
        s.rising = false;
        hits.push({fixture: hit.fixture, kind: 'stomp'});
    }
    /** 脚底（形状内核，不算圆角外皮）离地面还差多少才是 REST_GAP：返回往上挪多少（米），量不出来返回 0。 */
    settle(record, x, y, angle, hit) {
        const other = hit.fixture,
            shape = other.getShape(),
            child = hit.child ?? 0;
        if (child >= shape.getChildCount() || !(hit.normal.y > this.walkable)) return 0;
        const input = this.distanceInput || (this.distanceInput = new DistanceInput()),
            output = this.distanceOutput || (this.distanceOutput = new DistanceOutput()),
            xf = Transform(Vec2(x, y), angle);
        let d = Infinity;
        for (const f of record.fixtures) {
            if (f.isSensor()) continue;
            const mine = f.getShape();
            for (let k = 0; k < mine.getChildCount(); k++) {
                input.proxyA.set(mine, k);
                input.proxyB.set(shape, child);
                input.transformA.set(xf);
                input.transformB.set(other.getBody().getTransform());
                input.useRadii = false;
                Distance(output, new SimplexCache(), input);
                d = Math.min(d, output.distance);
            }
        }
        const gap = REST_GAP / UNIT_SCALE;
        // 差得太多（悬在台阶边上、斜着量到了侧面）不动
        if (!Number.isFinite(d) || Math.abs(d - gap) > 2 / UNIT_SCALE) return 0;
        return (gap - d) / hit.normal.y;
    }
    /**
     * 俯视撞墙：往前 (rx, ry) 被挡住，在垂直方向 correction 像素以内找一个能直接往前走的位置，返回这一步
     * 往那边挪多少（米）。最多挪这一步本来要走的距离，所以是顺滑地引过去，不是瞬移；找不到返回 0。
     */
    slideAround(cast, x, y, rx, ry, correction) {
        if (!(correction > 0)) return 0;
        const len = Math.hypot(rx, ry),
            px = -ry / len,
            py = rx / len,
            reach = correction / UNIT_SCALE,
            steps = 6;
        let best = 0;
        for (const side of [1, -1])
            for (let k = 1; k <= steps; k++) {
                const off = (side * reach * k) / steps;
                if (cast(x, y, px * off, py * off)) break;
                if (!cast(x + px * off, y + py * off, rx, ry)) {
                    if (!best || Math.abs(off) < Math.abs(best)) best = off;
                    break;
                }
            }
        if (!best) return 0;
        // 只沿着一个轴走时才会调这里：垂直方向就是另一个轴，返回在那个轴上挪多少
        return (px || py) * Math.sign(best) * Math.min(Math.abs(best), len);
    }
    /**
     * 格子模式（宝可梦）：停在格子中心；按住方向键往那边走一整格，走到了还按着就接着走下一格，中间不停。
     * 从站着朝新方向按下去先只转身，按住超过 turnDelay 才迈步；前面那格被挡住就原地转向（报一次撞到）。
     */
    moveGrid(world, record, s, dt) {
        const b = record.native,
            c = s.config,
            angle = b.getAngle(),
            G = c.gridSize / UNIT_SCALE,
            ox = c.gridOffsetX / UNIT_SCALE,
            oy = c.gridOffsetY / UNIT_SCALE,
            snap = (v, o) => o + Math.round((v - o) / G) * G;
        const start = b.getPosition();
        let x = start.x,
            y = start.y;
        const hits = [];
        s.wall = 0;
        s.ceiling = false;
        s.grounded = true;
        const blocks = (fixture, body) =>
            world.bodies.get(fixture.getUserData()?.bodyId)?.config.type !== 'character' &&
            body.getType() !== 'dynamic';
        const cast = (px, py, rx, ry) => world.castBody(record, px, py, angle, rx, ry, blocks, {grazing: false});
        const g = (s.grid ||= {tx: snap(x, ox), ty: snap(y, oy), moving: false, hold: 0, dx: 0, dy: 0});
        // 这一步想往哪走（只走一个轴）：正在走的方向还按着就接着走；不然取按得重的轴，一样重取横向
        const pick = () => {
            const ix = s.patrol ? s.faceX : s.input.x,
                iy = s.patrol ? s.faceY : s.input.y;
            if (g.dx && Math.sign(ix) === g.dx && Math.abs(ix) > 0.3) return [g.dx, 0];
            if (g.dy && Math.sign(iy) === g.dy && Math.abs(iy) > 0.3) return [0, g.dy];
            if (Math.abs(ix) > 0.3 && Math.abs(ix) >= Math.abs(iy)) return [Math.sign(ix), 0];
            if (Math.abs(iy) > 0.3) return [0, Math.sign(iy)];
            return null;
        };
        let budget = (c.maxSpeed * dt) / UNIT_SCALE;
        for (let guard = 0; guard < 4 && budget > 1e-9; guard++) {
            if (!g.moving) {
                const want = pick();
                if (!want) {
                    g.hold = 0;
                    g.dx = g.dy = 0;
                    g.bumped = false;
                    break;
                }
                const [wx, wy] = want,
                    standing = !g.dx && !g.dy,
                    turned = s.face4 !== (wx ? (wx < 0 ? 'left' : 'right') : wy < 0 ? 'down' : 'up');
                this.face(s, wx, wy);
                if (standing) {
                    // 站着按下去：朝新方向的先只转身，按住一会儿才迈步；本来就朝着这边的直接走
                    if (turned) g.hold = 0;
                    else g.hold += dt;
                    if (turned || (g.turning && g.hold < c.turnDelay)) {
                        g.turning = true;
                        break;
                    }
                }
                g.turning = false;
                const tx = g.tx + wx * G,
                    ty = g.ty + wy * G,
                    hit = cast(x, y, tx - x, ty - y);
                if (hit) {
                    s.wall = wx;
                    g.dx = g.dy = 0;
                    if (!g.bumped) hits.push({fixture: hit.fixture, kind: 'side'});
                    g.bumped = true;
                    if (s.patrol) this.face(s, -wx, -wy);
                    break;
                }
                g.bumped = false;
                g.tx = tx;
                g.ty = ty;
                g.dx = wx;
                g.dy = wy;
                g.moving = true;
            }
            const ex = g.tx - x,
                ey = g.ty - y,
                d = Math.hypot(ex, ey);
            if (d <= budget) {
                x = g.tx;
                y = g.ty;
                budget -= d;
                g.moving = false;
                // 走到了还按着同一个方向：下一圈接着走，不停顿
                const again = pick();
                if (!again || again[0] !== g.dx || again[1] !== g.dy) {
                    g.dx = g.dy = 0;
                    break;
                }
            } else {
                x += (ex / d) * budget;
                y += (ey / d) * budget;
                budget = 0;
            }
        }
        const vx = (x - start.x) / dt,
            vy = (y - start.y) / dt;
        s.vx = vx * UNIT_SCALE;
        s.vy = vy * UNIT_SCALE;
        b.setLinearVelocity({x: vx, y: vy});
        b.setAngularVelocity(0);
        b.setAwake(true);
        s.written = {x: vx, y: vy};
        this.touchEvents(world, record, s, hits);
    }
    /** 往 side 边挪 0～reach 米，找一个头顶能过去的位置；返回挪多少，没有返回 null。 */
    freeShift(cast, x, y, dy, side, reach) {
        const steps = 4;
        for (let k = 1; k <= steps; k++) {
            const shift = (side * reach * k) / steps;
            if (cast(x, y, shift, 0)) return null;
            if (!cast(x + shift, y, 0, dy)) return shift;
        }
        return null;
    }
    /** 身体底下托着的物理点（绳、软体、颗粒；液体不算）：站上去，把它们往下压。 */
    pointSupport(world, record, s, x, y, dt, startY, rise = 2) {
        const points = world._points;
        const was = s.pointRide;
        s.pointRide = false;
        if (!points?.pool.count) return 0;
        const p = points.pool,
            box = this.bounds(record, x, y),
            // 这一步开始时的脚底：只有那时在脚下的点才算踩着。从下面撞上来的绳子不算，
            // 不然身体把绳子往上顶、绳子再把人往上托，会一直升上去。本来就站着的角色可以高出
            // rise（迈台阶的高度）：吊桥靠岸那段往上斜，跑过去时前面的节点会比脚底高一截
            before = this.bounds(record, x, startY).bottom,
            // 上一步站在点上：桥面往下沉时跟着往下走（最多 follow 像素），不是等重力一点点追上去
            follow = was ? 16 : 0,
            below = 3 + follow,
            mid = (box.left + box.right) / 2,
            // 脚下的点按离身体中心的远近加权：中心最重，到身体边外 reach 为 0。只取最高的那个点的话，
            // 走动时脚下换一个点高度就跳一下，人和桥一起抖
            reach = (box.right - box.left) / 2 + 8;
        let sum = 0,
            weight = 0;
        const under = [],
            weights = [];
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (!p.active[i]) continue;
            const group = points.byIndex.get(p.group[i]);
            if (!group || group.config.mode === 'fluid' || !group.config.enabled) continue;
            const w = 1 - Math.abs(p.x[i] - mid) / reach;
            if (w <= 0) continue;
            const surface = p.y[i] + p.radius[i];
            if (surface < box.bottom - below || surface > before + rise) continue;
            under.push(i);
            weights.push(w);
            sum += surface * w;
            weight += w;
        }
        if (!under.length) return 0;
        const top = sum / weight;
        s.grounded = true;
        s.ground = null;
        s.vy = 0;
        s.rising = false;
        s.pointRide = true;
        // 体重压下去：按同样的权重分给脚下的点。点很轻（绳节点 0.01），整份体重压在一两个点上
        // 一步就是上万的速度，约束再把它拽回来，整座桥跟着抽。每个点每步最多多加 maxPush 倍重力
        const mass = record.config.mass || 1,
            g = Math.abs(world.gravity().y),
            maxPush = 8 * g * dt;
        for (let k = 0; k < under.length; k++) {
            const i = under[k];
            if (p.fixed[i]) continue;
            p.vy[i] -= Math.min((mass * g * dt * weights[k]) / weight / p.mass[i], maxPush);
        }
        // 返回身体要挪多少（米）：低了往上托，跟着下沉时往下带
        return (top - box.bottom) / UNIT_SCALE;
    }
    bounds(record, x, y) {
        const b = record.native,
            angle = b.getAngle();
        let left = Infinity,
            right = -Infinity,
            bottom = Infinity,
            top = -Infinity;
        const transform = {p: {x, y}, q: {s: Math.sin(angle), c: Math.cos(angle)}},
            box = this.box || (this.box = new AABB());
        for (const f of record.fixtures) {
            if (f.isSensor()) continue;
            const shape = f.getShape();
            for (let k = 0; k < shape.getChildCount(); k++) {
                shape.computeAABB(box, transform, k);
                left = Math.min(left, box.lowerBound.x);
                bottom = Math.min(bottom, box.lowerBound.y);
                right = Math.max(right, box.upperBound.x);
                top = Math.max(top, box.upperBound.y);
            }
        }
        return {left: left * UNIT_SCALE, right: right * UNIT_SCALE, bottom: bottom * UNIT_SCALE, top: top * UNIT_SCALE};
    }
    /**
     * 身体下半截泡在液体里没有。角色会把身体里的水挤开，所以数身体周围一圈。进水和出水用两道门槛：
     * 进水要外扩 10 像素里有 3 个水点，已经在水里的要外扩 20 像素里一个都没有才算出水 ——
     * 不然身边的水被挤得时多时少，游泳和走路两套手感来回切，贴着池壁就爬不上去。
     */
    inFluid(world, record, already = false) {
        const waters = this.controller.waters;
        if (waters?.bodies.size) {
            const p = record.native.getPosition(),
                box = this.bounds(record, p.x, p.y),
                x = (box.left + box.right) / 2,
                // 和液体一样两道门槛：胸口没过水面才算下水，脚离开水面才算上岸
                y = already ? box.bottom : (box.bottom + box.top) / 2;
            for (const water of waters.bodies.values()) if (waters.contains(water, x, y)) return true;
        }
        const points = world._points;
        if (!points?.pool.count) return false;
        const p = points.pool;
        if (!this.fluid) {
            this.fluid = [];
            for (let n = 0; n < p.count; n++) {
                const i = p.alive[n];
                if (p.active[i] && points.byIndex.get(p.group[i])?.config.mode === 'fluid') this.fluid.push(i);
            }
        }
        if (!this.fluid.length) return false;
        const pos = record.native.getPosition(),
            box = this.bounds(record, pos.x, pos.y),
            mid = (box.bottom + box.top) / 2,
            pad = already ? 20 : 10,
            need = already ? 1 : 3;
        let count = 0;
        for (const i of this.fluid)
            if (
                p.x[i] > box.left - pad &&
                p.x[i] < box.right + pad &&
                p.y[i] > box.bottom - pad &&
                p.y[i] < mid + (already ? pad : 0) &&
                ++count >= need
            )
                return true;
        return false;
    }

    /* ---------------- 事件 ---------------- */

    /**
     * 面前 distance 像素以内的物体（不算自己，传感器也算：门口、告示牌的触发区）。返回物体 id，没有返回 null。
     * 俯视按四方向朝向，平台跳跃按左右。
     *
     * 先看正前方、和身体一样宽的那一条：里面有东西就取往前最近的那个。这一条里没有，才往两侧各放宽
     * distance 的一半再找（斜俯视里人和树都只有脚底一截碰撞，要求正对着才算太苛刻），这时侧向偏得越多越靠后。
     * 只按直线距离挑的话，贴着身体侧面的墙、树林会比正前方的树干还近，砍树砍到了墙上。
     */
    inFront(world, record, distance) {
        const s = this.state(record.id),
            p = record.native.getPosition(),
            box = this.bounds(record, p.x, p.y),
            d = Math.max(0, Number(distance) || 0),
            side = d / 2,
            face = this.modeOf(world, s) === 'platformer' ? (s.facing < 0 ? 'left' : 'right') : s.face4,
            vertical = face === 'up' || face === 'down';
        const probe = {
            right: [box.right, box.bottom - side, box.right + d, box.top + side],
            left: [box.left - d, box.bottom - side, box.left, box.top + side],
            up: [box.left - side, box.top, box.right + side, box.top + d],
            down: [box.left - side, box.bottom - d, box.right + side, box.bottom]
        }[face];
        const query = new AABB(
                {x: probe[0] / UNIT_SCALE, y: probe[1] / UNIT_SCALE},
                {x: probe[2] / UNIT_SCALE, y: probe[3] / UNIT_SCALE}
            ),
            area = new AABB();
        // 身体在侧向上占的范围。两边各收 2 像素：包围盒带着形状的圆角外皮，贴着身体侧面的墙会和它重叠一两像素
        const [spanLo, spanHi] = vertical ? [box.left + 2, box.right - 2] : [box.bottom + 2, box.top - 2];
        let best = null,
            bestScore = Infinity;
        world.engine.queryAABB(query, fixture => {
            const body = fixture.getBody(),
                id = body.getUserData()?.id;
            if (!id || id === record.id || !world.bodies.has(id)) return true;
            const shape = fixture.getShape();
            for (let k = 0; k < shape.getChildCount(); k++) {
                shape.computeAABB(area, body.getTransform(), k);
                const left = area.lowerBound.x * UNIT_SCALE,
                    right = area.upperBound.x * UNIT_SCALE,
                    bottom = area.lowerBound.y * UNIT_SCALE,
                    top = area.upperBound.y * UNIT_SCALE;
                if (right < probe[0] || left > probe[2] || top < probe[1] || bottom > probe[3]) continue;
                // 往前有多远（已经挨着、叠着算 0）；侧向偏出身体多少（在身体宽度以内算 0）
                const ahead = Math.max(
                    0,
                    {up: bottom - box.top, down: box.bottom - top, right: left - box.right, left: box.left - right}[
                        face
                    ]
                );
                const [lo, hi] = vertical ? [left, right] : [bottom, top],
                    off = Math.max(0, lo - spanHi, spanLo - hi),
                    score = off > 0 ? 1e6 + ahead + off : ahead;
                if (score < bestScore) {
                    bestScore = score;
                    best = id;
                }
            }
            return true;
        });
        return best;
    }
    emit(world, kind, a, b) {
        world.events.push({type: 'character', kind, a, b, time: world.time});
    }
    /** 撞到地形、箱子、砖块：同一个东西同一个方向，碰上的那一步发一次。 */
    touchEvents(world, record, s, hits) {
        const now = new Map();
        for (const {fixture, kind} of hits) {
            const other = fixture.getBody().getUserData()?.id;
            if (!other || other === record.id) continue;
            const key = other + '|' + kind;
            now.set(key, {other, kind});
        }
        for (const [key, {other, kind}] of now) if (!s.touching.has(key)) this.emit(world, kind, record.id, other);
        s.touching = now;
    }
    /** 角色和角色：不互相挡，按重叠开始时的相对位置分成踩、顶、撞。 */
    overlapEvents(world, list) {
        if (list.length < 2) return;
        const boxes = list.map(r => {
            const p = r.native.getPosition(),
                v = r.native.getLinearVelocity();
            // 这一步结束时的位置（速度已经写好，planck 还没走）
            const now = this.bounds(r, p.x + v.x * world.clock.step, p.y + v.y * world.clock.step),
                before = this.bounds(r, p.x, p.y);
            return {r, now, before, vy: v.y};
        });
        // 按左边排序，只比左右范围叠着的：几百个角色逐对比太贵（敌人、子弹都是角色）
        boxes.sort((a, b) => a.now.left - b.now.left);
        const seen = new Set();
        for (let i = 0; i < boxes.length; i++) {
            const A = boxes[i];
            for (let j = i + 1; j < boxes.length && boxes[j].now.left < A.now.right; j++) {
                const B = boxes[j];
                if (!(A.now.bottom < B.now.top && A.now.top > B.now.bottom)) continue;
                const key = A.r.id < B.r.id ? A.r.id + '|' + B.r.id : B.r.id + '|' + A.r.id,
                    sa = this.state(A.r.id);
                seen.add(key);
                if (sa.overlaps.has(key)) continue;
                sa.overlaps.add(key);
                this.state(B.r.id).overlaps.add(key);
                const tolerance = 6;
                // 俯视、斜俯视里没有上下之分：只有撞到
                const flat =
                    this.modeOf(world, sa) !== 'platformer' || this.modeOf(world, this.state(B.r.id)) !== 'platformer';
                if (flat) this.emit(world, 'side', A.r.id, B.r.id);
                else if (A.before.bottom >= B.before.top - tolerance && A.vy < B.vy)
                    this.emit(world, 'stomp', A.r.id, B.r.id);
                else if (B.before.bottom >= A.before.top - tolerance && B.vy < A.vy)
                    this.emit(world, 'stomp', B.r.id, A.r.id);
                else this.emit(world, 'side', A.r.id, B.r.id);
            }
        }
        for (const {r} of boxes) {
            const {overlaps} = this.state(r.id);
            if (overlaps.size) for (const key of overlaps) if (!seen.has(key)) overlaps.delete(key);
        }
    }
    clear() {
        this.states.clear();
    }
}
