// 角色和刚体的行为验收：每项写明期望，失败打实际值
import {PhysicsWorld} from '@gandi-engine/physics/src/world.js';
import {normalizeWorld, normalizeBody, UNIT_SCALE as SC} from '@gandi-engine/physics/src/config.js';
import {Characters} from '@gandi-engine/physics/src/characters.js';
import {Platformer} from '@gandi-engine/physics/src/platformer.js';
import {WaterBodies} from '@gandi-engine/physics/src/water.js';
import {FlowGrid} from '@gandi-engine/physics/src/water-flow.js';
import {gridMesh, ropeMesh} from '@gandi-engine/physics/src/soft-config.js';
import {lintUserShader} from '@gandi-engine/fx-core/src/shader-check.js';
const T = 32;
const box = (l, b, r, t) => [[l, b], [r, b], [r, t], [l, t]];
const poly = (id, l, b, r, t) => ({id, type: 'polygon', vertices: box(l, b, r, t)});
const ground = () => poly('g', -2000, -64, 4000, 0);
const SHAPES = {
    rect: {id: 'm', type: 'rectangle', width: 24, height: 32},
    capsule: {id: 'm', type: 'capsule', width: 24, height: 32},
    circle: {id: 'm', type: 'circle', width: 24, height: 24}
};
let pass = 0, failN = 0;
const ok = (n, c, x = '') => { c ? pass++ : (failN++, console.log('失败', n, x)); };
const mk = (shapes, {x = -100, y = 20, shape = 'rect', hz = 60, cfg = {}, view = 'side', extra = []} = {}) => {
    const world = new PhysicsWorld(normalizeWorld({id: 'default', hz, view}));
    world.setStageSize(480, 360);
    const objs = new Map([['hero', {}], ['map', {}]]);
    const ch = new Characters({objects: objs}), pf = new Platformer({objects: objs});
    if (shapes.length) world.createBody(normalizeBody({id: 'map', type: 'static', shapes}), {});
    for (const e of extra) { objs.set(e.id, {}); world.createBody(normalizeBody(e), {}); }
    const body = world.createBody(normalizeBody({id: 'hero', type: 'character', x, y, shapes: [SHAPES[shape]]}), {});
    for (const k in cfg) ch.configure('hero', k, cfg[k]);
    world.beforeStep = dt => { pf.step(world, dt); ch.step(world, dt); };
    const dt = 1 / hz;
    const S = {
        world, ch, body, hz,
        pos() { const p = body.native.getPosition(); return {x: p.x * SC, y: p.y * SC}; },
        run(sec, dir = 0, jump = false, y2 = 0, cb) {
            for (let i = 0; i < Math.round(sec * hz); i++) {
                ch.input('hero', dir, y2, typeof jump === 'function' ? jump(i) : jump);
                world.advance(dt, {single: true});
                cb && cb(S.pos(), i);
            }
            return S.pos();
        }
    };
    return S;
};
const J = JSON.stringify;
for (const hz of [30, 60, 120]) for (const shape of ['rect', 'capsule', 'circle']) {
    const t = `${shape}/${hz}Hz`, o = {shape, hz};
    // 平地：匀速、不抖、接缝不卡
    {
        const seams = [];
        for (let i = -20; i < 40; i++) seams.push(poly('t' + i, i * T, -32, (i + 1) * T, 0));
        const s = mk(seams, {...o, x: -300, y: 20});
        s.run(.5);
        let minV = 1e9, dy = 0, y0 = s.pos().y, lx = s.pos().x, skip = hz * .3 | 0;
        s.run(2, 1, false, 0, (p, i) => { if (i > skip) minV = Math.min(minV, (p.x - lx) * hz); lx = p.x; dy = Math.max(dy, Math.abs(p.y - y0)); });
        ok('平地接缝匀速/' + t, minV > 235 && dy < .5, `minV=${minV.toFixed(0)} dy=${dy.toFixed(2)}`);
    }
    // 小台阶能迈、大台阶挡
    {
        const s = mk([ground(), poly('st', 0, 0, 300, 5)], o);
        s.run(.3);
        const p = s.run(1.5, 1);
        ok('5px台阶能迈/' + t, p.x > 100 && p.y > 18, J(p));
        const b = mk([ground(), poly('w', 0, 0, 300, 40)], o);
        b.run(.3);
        const q = b.run(1.5, 1);
        ok('40px墙挡住/' + t, q.x < 0 && b.ch.value('hero', 'wall') === 1, J(q));
        const stairs = [ground()];
        for (let i = 0; i < 8; i++) stairs.push(poly('s' + i, i * 20, 0, 3000, (i + 1) * 5));
        const c = mk(stairs, o);
        c.run(.3);
        const top = c.run(2, 1);
        ok('连续5px楼梯能上/' + t, top.y > 38 && top.x > 160, J(top));
    }
    // 贴墙跳不被挂、不爬墙
    {
        const s = mk([ground(), poly('w', 0, 0, 50, 400)], o);
        s.run(.3); s.run(.6, 1);
        const x0 = s.pos().x;
        let top = 0;
        s.run(1, 1, i => i < hz * .5, 0, p => top = Math.max(top, p.y));
        s.run(1.5, 1);
        const e = s.pos();
        ok('贴墙跳不挂墙/' + t, top < 200 && e.y < 25 && Math.abs(e.x - x0) < 3, `top=${top.toFixed(0)} e=${J(e)}`);
        let cl = 0;
        const w = mk([ground(), poly('w', 0, 0, 50, 400)], o);
        w.run(.3); w.run(.6, 1);
        const h0 = w.pos().y;
        w.run(3, 1, false, 0, p => cl = Math.max(cl, p.y));
        ok('贴墙走不往上爬/' + t, cl <= h0 + .5, `${cl} vs ${h0}`);
    }
    // 跳高 ≈ jumpHeight，松手截短，顶头不穿
    {
        const s = mk([ground()], o);
        s.run(.3);
        const y0 = s.pos().y;
        let top = 0;
        s.run(1.2, 0, true, 0, p => top = Math.max(top, p.y));
        const h = top - y0;
        ok('跳高≈120/' + t, h > 105 && h < 140, h.toFixed(1));
        let t2 = 0;
        const a = mk([ground()], o);
        a.run(.3);
        a.run(1, 0, i => i < hz * .05, 0, p => t2 = Math.max(t2, p.y));
        ok('轻按跳得低/' + t, t2 - y0 < 80, (t2 - y0).toFixed(1));
        let t3 = 0;
        const c = mk([ground(), poly('c', -300, 70, 100, 100)], {...o, x: -100});
        c.run(.3);
        c.run(1, 0, true, 0, p => t3 = Math.max(t3, p.y));
        ok('顶头不穿/' + t, t3 < 70 - 10, t3.toFixed(1));
        const e = mk([ground()], o);
        e.run(.3); e.run(.3, 0, true); e.run(.8, 0, false);
        ok('跳完落回地面/' + t, e.ch.value('hero', 'grounded') && Math.abs(e.pos().y - y0) < .6, J(e.pos()));
    }
    // 边缘土狼跳、缓冲跳
    {
        const s = mk([poly('g', -500, -64, 0, 0)], o);
        s.run(.3);
        let walked = 0, air = 0;
        while (s.ch.value('hero', 'grounded') && walked++ < hz * 3) s.run(1 / hz, 1);
        const y0 = s.pos().y;
        let top = 0;
        s.run(.5, 1, true, 0, p => top = Math.max(top, p.y));
        ok('土狼时间能跳/' + t, top > y0 + 50, `${top} ${y0}`);
        const b = mk([ground()], {...o, x: 0, y: 60});
        let fired = false, reb = 0;
        for (let i = 0; i < hz * 1.5; i++) {
            const y = b.pos().y, press = !fired && y < 16 + 22 && y > 16.5;
            if (press) fired = true;
            b.run(1 / hz, 0, press);
            if (fired) reb = Math.max(reb, b.pos().y - 16);
        }
        ok('落地前缓冲能跳/' + t, fired && reb > 15, `${fired} ${reb}`);
    }
    // 陡坡（63°）站不住：走不上去、不粘住，滑到底
    {
        const v = [[0, 0], [100, 200], [100, 0]];
        const s = mk([ground(), {id: 'st', type: 'polygon', vertices: v}], o);
        s.run(.3);
        let top = 0, maxUp = 0, ly = s.pos().y;
        s.run(1.5, 1, false, 0, p => { top = Math.max(top, p.y); maxUp = Math.max(maxUp, (p.y - ly) * hz); ly = p.y; });
        ok('陡坡走不上去/' + t, top < 45 && maxUp < 500, `top=${top.toFixed(1)} up=${maxUp.toFixed(0)}`);
        const f = mk([ground(), {id: 'st', type: 'polygon', vertices: v}], {...o, x: 50, y: 150});
        const e = f.run(2.5);
        ok('陡坡上滑到底/' + t, e.y < 22, J(e));
    }
    // 单向平台
    {
        const pl = {id: 'pl', type: 'static', oneWay: true, shapes: [{id: 'p', type: 'rectangle', width: 400, height: 8}], x: 0, y: 60};
        const s = mk([ground()], {...o, x: 0, extra: [pl]});
        s.run(.3); s.run(.5, 0, true); s.run(1);
        const on = s.pos().y;
        ok('单向平台跳上去站住/' + t, on > 65 && s.ch.value('hero', 'grounded'), `${on}`);
        s.run(.1, 0, false, -1); s.run(.1, 0, true, -1); s.run(.5, 0, false, -1);
        ok('下加跳落下去/' + t, s.pos().y < 30, J(s.pos()));
    }
    // 高速不穿墙不穿地
    {
        const s = mk([ground(), poly('w', 300, 0, 308, 300)], {...o, x: 0, cfg: {maxSpeed: 5000, acceleration: 100000}});
        s.run(.3);
        const p = s.run(1, 1);
        ok('5000速不穿8px墙/' + t, p.x < 300, J(p));
        const f = mk([poly('th', -500, -8, 500, 0)], {...o, x: 0, y: 3000, cfg: {maxFallSpeed: 100000}});
        const e = f.run(4);
        ok('高处落下不穿8px地/' + t, e.y > 0, J(e));
    }
    // 站在移动平台上被带着走
    {
        const mp = {id: 'mp', type: 'kinematic', shapes: [{id: 'p', type: 'rectangle', width: 200, height: 16}], x: 0, y: 0};
        const s = mk([], {...o, x: 0, y: 30, extra: [mp]});
        const pb = s.world.bodies.get('mp').native;
        s.run(.5);
        pb.setLinearVelocity({x: 80 / SC, y: 0});
        s.run(.1);
        const a = s.pos(), pa = pb.getPosition().x * SC;
        s.run(1);
        const b = s.pos(), pc = pb.getPosition().x * SC;
        ok('水平移动平台带着走/' + t, Math.abs((b.x - a.x) - (pc - pa)) < 2 && s.ch.value('hero', 'grounded'), `hero ${(b.x - a.x).toFixed(1)} plat ${(pc - pa).toFixed(1)}`);
        const u = mk([], {...o, x: 0, y: 30, extra: [mp]});
        const ub = u.world.bodies.get('mp').native;
        u.run(.4);
        ub.setLinearVelocity({x: 0, y: 60 / SC});
        u.run(1);
        const d = u.pos().y - ub.getPosition().y * SC;
        ok('上升平台托着走/' + t, d > 12 && d < 30, `差 ${d.toFixed(1)}`);
        const v = mk([], {...o, x: 0, y: 30, extra: [mp]});
        const vb = v.world.bodies.get('mp').native;
        v.run(.4);
        vb.setLinearVelocity({x: 0, y: -60 / SC});
        let air = 0;
        v.run(1, 0, false, 0, () => { if (!v.ch.value('hero', 'grounded')) air++; });
        const dd = v.pos().y - vb.getPosition().y * SC;
        ok('下降平台不离地/' + t, dd > 12 && dd < 30 && air <= 2, `差 ${dd.toFixed(1)} air=${air}`);
    }
    // 巡逻
    {
        const s = mk([poly('g', -200, -64, 200, 0)], {...o, x: 0});
        s.run(.3);
        s.ch.patrol('hero', 100, true);
        s.ch.turn('hero', 1);
        let min = 1e9, max = -1e9;
        for (let i = 0; i < hz * 10; i++) { s.world.advance(1 / hz, {single: true}); const p = s.pos(); min = Math.min(min, p.x); max = Math.max(max, p.x); }
        ok('巡逻到边缘掉头/' + t, s.pos().y > 0 && max < 215 && min > -215 && max > 100 && min < -100, `${min.toFixed(0)}..${max.toFixed(0)} y=${s.pos().y.toFixed(0)}`);
    }
    // 俯视：斜着不快、撞墙
    {
        const s = mk([poly('w', 200, -200, 240, 100)], {...o, x: 0, y: 0, view: 'topdown'});
        s.run(.05);
        let lx = s.pos(), m = 0;
        s.run(.6, 1, false, 1, (p, i) => { if (i > hz * .2) m = Math.max(m, Math.hypot(p.x - lx.x, p.y - lx.y) * hz); lx = p; });
        ok('俯视斜走不超速/' + t, m < 250, m.toFixed(0));
        const a = mk([poly('w', 200, -200, 240, 100)], {...o, x: 0, y: 50, view: 'topdown'});
        const e = a.run(2, 1);
        ok('俯视被墙挡/' + t, e.x < 200, J(e));
    }
    // 刹车调得比加速度小：松手照样滑一段，往回按要按加速度掉头（反馈：按了反方向键还一直往前滑）
    {
        const cfg = {acceleration: 2400, deceleration: 300};
        // 走到全速后，记下从这一刻起往前又走了多远、多久速度变成负的
        const turnOf = (s, y2, back, release) => {
            const axis = y2 ? 'y' : 'x';
            s.run(.6, y2 ? 0 : 1, false, y2);
            let last = s.pos()[axis], stopAt = -1;
            const start = last;
            s.run(1.5, release ? 0 : back * (y2 ? 0 : 1), false, release ? 0 : back * y2, (p, i) => {
                if (stopAt < 0 && p[axis] - last <= 0) stopAt = i / hz;
                last = p[axis];
            });
            return {stopAt, slide: last - start};
        };
        const td = turnOf(mk([], {...o, x: 0, y: 0, view: 'topdown', cfg}), 1, -1);
        ok('俯视刹车小也能马上掉头/' + t, td.stopAt >= 0 && td.stopAt < .2, J(td));
        const tr = turnOf(mk([], {...o, x: 0, y: 0, view: 'topdown', cfg}), 1, -1, true);
        ok('俯视刹车小松手滑一段/' + t, tr.stopAt < 0 || tr.stopAt > .6, J(tr));
        const pd = turnOf(mk([ground()], {...o, x: -300, y: 20, cfg}), 0, -1);
        ok('平台刹车小也能马上掉头/' + t, pd.stopAt >= 0 && pd.stopAt < .2, J(pd));
    }
}
// 手感和机关：坡度读数、最大坡度、上下坡速度、滑墙、蹬墙跳、爬梯、传送带、被压住、形状投射
const hillOf = (rise = 1, n = 4) => {
    const out = [ground()];
    for (let i = 0; i < n; i++) {
        out.push({id: 'r' + i, type: 'polygon', vertices: [[i * T, i * T * rise], [(i + 1) * T, i * T * rise], [(i + 1) * T, (i + 1) * T * rise]]});
        if (i) out.push({id: 'k' + i, type: 'polygon', vertices: box(i * T, 0, (i + 1) * T, i * T * rise)});
    }
    return out;
};
for (const hz of [30, 60, 120]) for (const shape of ['rect', 'capsule', 'circle']) {
    const t = `${shape}/${hz}Hz`, o = {shape, hz};
    {
        const s = mk(hillOf(), o);
        s.run(.3);
        ok('平地坡度是 0/' + t, Math.abs(s.ch.value('hero', 'slopeAngle')) < 2, s.ch.value('hero', 'slopeAngle'));
        let on = 0;
        s.run(.9, 1, false, 0, p => { if (p.x > 10 && p.x < 60) on = Math.max(on, s.ch.value('hero', 'slopeAngle')); });
        ok('45° 坡读到 45/' + t, Math.abs(on - 45) < 3, on);
        const low = mk(hillOf(), {...o, cfg: {maxSlope: 30}});
        low.run(.3);
        const e = low.run(1.5, 1);
        ok('最大坡度 30 走不上 45° 坡/' + t, e.y < 30, J(e));
        const steep = mk(hillOf(2, 2), {...o, cfg: {maxSlope: 70}});
        steep.run(.3);
        let highest = 0;
        steep.run(2, 1, false, 0, p => highest = Math.max(highest, p.y));
        ok('最大坡度 70 走得上 63° 坡/' + t, highest > 100, highest);
        const slow = mk(hillOf(), {...o, cfg: {uphillSpeed: 50}});
        slow.run(.3);
        let xs = [];
        slow.run(1.2, 1, false, 0, p => { if (p.x > 10 && p.x < 60) xs.push(p.x); });
        const v = xs.length > 2 ? (xs.at(-1) - xs[0]) / (xs.length - 1) * hz : 0;
        ok('上坡速度 50% 减半/' + t, v > 100 && v < 140, v.toFixed(0));
    }
    {
        const wall = [ground(), poly('w', 0, 0, 40, 600)];
        const s = mk(wall, {...o, y: 300, x: -30, cfg: {wallSlide: 60}});
        s.run(.15, 1);
        let most = 0, slid = false, ly = s.pos().y;
        s.run(1, 1, false, 0, p => { most = Math.max(most, (ly - p.y) * hz); ly = p.y; slid ||= s.ch.value('hero', 'wallSliding'); });
        ok('滑墙限速/' + t, slid && most < 90, `${slid} ${most.toFixed(0)}`);
        const off = mk(wall, {...o, y: 300, x: -30});
        off.run(.3, 1);
        let most2 = 0, l2 = off.pos().y;
        off.run(.4, 1, false, 0, p => { most2 = Math.max(most2, (l2 - p.y) * hz); l2 = p.y; });
        ok('默认不滑墙/' + t, most2 > 200, most2.toFixed(0));
        const j = mk(wall, {...o, y: 300, x: -30, cfg: {wallSlide: 60, wallJumpX: 200, wallJumpY: 350}});
        j.run(.3, 1);
        const a = j.pos();
        const k = j.run(.25, 1, true);
        ok('蹬墙跳离开墙、往上/' + t, k.x < a.x - 15 && k.y > a.y + 15, `${J(a)} ${J(k)}`);
        const n = mk(wall, {...o, y: 300, x: -30});
        n.run(.3, 1);
        const b = n.pos(), m = n.run(.25, 1, true);
        ok('默认不能蹬墙跳/' + t, m.y < b.y, `${J(b)} ${J(m)}`);
    }
    {
        const pl = {id: 'pl', type: 'static', oneWay: true, shapes: [{id: 'p', type: 'rectangle', width: 200, height: 8}], x: 0, y: 80};
        const s = mk([ground()], {...o, x: 0, extra: [pl]});
        s.run(.3);
        const step = (sec, dir) => { for (let i = 0; i < sec * hz; i++) { s.ch.climb('hero', dir); s.world.advance(1 / hz, {single: true}); } return s.pos(); };
        const up = step(1, 1);
        ok('爬梯往上 120/s，穿过单向平台/' + t, up.y > 120 && s.ch.value('hero', 'climbing'), J(up));
        const hold = step(.5, 0);
        ok('爬梯不动时悬着/' + t, Math.abs(hold.y - up.y) < .5, J(hold));
        s.run(.05);
        s.run(.8);
        ok('松开梯子落下来，站到平台上/' + t, s.ch.value('hero', 'grounded') && s.pos().y > 80 && !s.ch.value('hero', 'climbing'), J(s.pos()));
    }
    {
        const belt = {id: 'belt', type: 'static', surfaceSpeed: 100, shapes: [{id: 'p', type: 'rectangle', width: 2000, height: 16}], x: 0, y: -8};
        const s = mk([], {...o, x: 0, y: 30, extra: [belt]});
        s.run(.4);
        const a = s.pos().x, b = s.run(1).x;
        ok('角色被传送带带着走/' + t, Math.abs(b - a - 100) < 8, (b - a).toFixed(1));
        ok('读到脚下的物体/' + t, s.ch.state('hero').ground === 'belt', s.ch.state('hero').ground);
    }
    {
        const ceil = {id: 'ceil', type: 'kinematic', shapes: [{id: 'p', type: 'rectangle', width: 300, height: 16}], x: 0, y: 70};
        const s = mk([ground()], {...o, x: 0, extra: [ceil]});
        const seen = [];
        s.world.events.onPush = e => { if (e.kind === 'crushed') seen.push(e.b); };
        s.run(.3);
        ok('没压到时不发/' + t, !seen.length, J(seen));
        s.world.bodies.get('ceil').native.setLinearVelocity({x: 0, y: -60 / SC});
        s.run(1.5);
        ok('被压住发事件/' + t, seen.includes('ceil'), J(seen));
        const free = mk([ground(), poly('cc', -300, 40, 300, 60)], o);
        const quiet = [];
        free.world.events.onPush = e => { if (e.kind === 'crushed') quiet.push(e.b); };
        free.run(1, 1);
        ok('钻不进的静止矮顶不算被压/' + t, !quiet.length, J(quiet));
    }
}
// 动态刚体：堆箱、推箱、不穿地、休眠
{
    const hz = 60;
    const w = new PhysicsWorld(normalizeWorld({id: 'default', hz}));
    w.setStageSize(480, 360);
    w.createBody(normalizeBody({id: 'map', type: 'static', shapes: [ground()]}), {});
    const bs = [];
    for (let i = 0; i < 10; i++) bs.push(w.createBody(normalizeBody({id: 'b' + i, type: 'dynamic', x: 0, y: 16 + i * 33, friction: .6, restitution: 0, shapes: [{id: 'm', type: 'rectangle', width: 32, height: 32}]}), {}));
    for (let i = 0; i < hz * 5; i++) w.advance(1 / hz, {single: true});
    const drift = Math.max(...bs.map(b => Math.abs(b.native.getPosition().x * SC))), tp = Math.max(...bs.map(b => b.native.getPosition().y * SC));
    ok('10箱堆叠不塌', drift < 4 && tp > 280, `drift=${drift.toFixed(1)} top=${tp.toFixed(0)}`);
    const asleep = bs.filter(b => !b.native.isAwake()).length;
    ok('堆叠能休眠', asleep >= 8, `asleep=${asleep}`);
    const crate = {id: 'crate', type: 'dynamic', x: 0, y: 17, friction: .3, shapes: [{id: 'm', type: 'rectangle', width: 32, height: 32}]};
    const s = mk([ground()], {x: -80, y: 20, extra: [crate]});
    s.run(.3); s.run(1.5, 1);
    const c = s.world.bodies.get('crate').native.getPosition();
    ok('角色能推动箱子', c.x * SC > 30, (c.x * SC).toFixed(1));
    // 推箱子：越重越慢；顶到墙就推不动，箱子不会被挤进墙里，角色也过不去
    const pushed = mass => {
        const box = {...crate, massMode: 'mass', mass};
        const t = mk([ground()], {x: -80, y: 20, extra: [box]});
        t.run(.3); t.run(.8, 1);
        return t.world.bodies.get('crate').native.getPosition().x * SC;
    };
    const light = pushed(1), heavy = pushed(30);
    ok('重的箱子推得慢', heavy < light * .4, `${light.toFixed(1)} / ${heavy.toFixed(1)}`);
    const wall = {id: 'wall', type: 'static', x: 0, y: 0, shapes: [poly('wall', 60, -32, 80, 300)]};
    const v = mk([ground()], {x: -80, y: 20, extra: [crate, wall]});
    v.run(.3); v.run(4, 1);
    const held = v.world.bodies.get('crate').native.getPosition().x * SC;
    ok('箱子顶到墙不会穿过去', held + 16 <= 62, held.toFixed(1));
    ok('角色被箱子挡住', v.pos().x < held - 15, `${v.pos().x.toFixed(1)} / ${held.toFixed(1)}`);
    const j = mk([ground()], {x: 0, y: 80, extra: [crate]});
    j.run(1);
    ok('角色能站在箱子上', j.pos().y > 45 && j.ch.value('hero', 'grounded'), J(j.pos()));
    const q = new PhysicsWorld(normalizeWorld({id: 'default', hz}));
    q.setStageSize(480, 360);
    q.createBody(normalizeBody({id: 'w', type: 'static', shapes: [poly('w', 300, -200, 310, 200)]}), {});
    const bu = q.createBody(normalizeBody({id: 'b', type: 'dynamic', bullet: true, x: 0, y: 0, gravityScale: 0, vx: 6000, shapes: [{id: 'm', type: 'circle', width: 6, height: 6}]}), {});
    for (let i = 0; i < 60; i++) q.advance(1 / hz, {single: true});
    ok('高速子弹不穿墙', bu.native.getPosition().x * SC < 310, (bu.native.getPosition().x * SC).toFixed(0));
    // 角色之间：踩、撞各报一次，分开后再碰还报；排序之后不漏不重
    {
        const s = mk([ground()], {x: 0, y: 20, extra: [{id: 'foe', type: 'character', x: 60, y: 20, shapes: [SHAPES.rect]}]});
        const seen = [];
        s.world.events.onPush = e => { if (e.type === 'character' && ['side', 'stomp'].includes(e.kind) && [e.a, e.b].includes('foe') && [e.a, e.b].includes('hero')) seen.push(e.kind); };
        s.run(.3);
        s.run(.5, 1);
        ok('角色相撞只报一次', seen.length === 1 && seen[0] === 'side', J(seen));
        s.run(.1, 1);
        ok('叠着不重复报', seen.length === 1, J(seen));
        s.run(1, -1);
        s.run(.6, 1);
        ok('穿过去再折回来，每次重新碰上各报一次', seen.length === 3, J(seen));
        const j = mk([ground()], {x: 0, y: 120, extra: [{id: 'foe', type: 'character', x: 0, y: 20, shapes: [SHAPES.rect]}]});
        const seen2 = [];
        j.world.events.onPush = e => { if (e.type === 'character' && e.kind === 'stomp' && e.b === 'foe') seen2.push(e.a); };
        j.run(1);
        ok('从上面落下算踩', seen2[0] === 'hero', J(seen2));
        // 停用的角色（克隆模板藏起来、whenHidden off）、过滤位清零的（noCollision）不算重叠
        for (const mode of ['inactive', 'noCollision']) {
            const h = mk([ground()], {x: 0, y: 20, extra: [{id: 'foe', type: 'character', x: 60, y: 20, shapes: [SHAPES.rect]}]});
            const foe = h.world.bodies.get('foe');
            if (mode === 'inactive') foe.native.setActive(false);
            else for (const f of foe.fixtures) f.setFilterMaskBits(0);
            const seen3 = [];
            h.world.events.onPush = e => { if (e.type === 'character' && [e.a, e.b].includes('foe')) seen3.push(e.kind); };
            h.run(.3);
            h.run(.6, 1);
            ok(`${mode === 'inactive' ? '停用' : '不碰撞'}的角色不算碰到`, !seen3.length && !h.ch.state('hero').overlaps.size, J(seen3));
        }
    }
    // 动态物体在传送带上被带着走，正数向右，传送带在接触的哪一边都一样
    for (const speed of [100, -100]) {
        const w2 = new PhysicsWorld(normalizeWorld({id: 'default', hz}));
        w2.setStageSize(480, 360);
        w2.createBody(normalizeBody({id: 'belt', type: 'static', surfaceSpeed: speed, friction: 1, shapes: [{id: 'p', type: 'rectangle', width: 4000, height: 16}], x: 0, y: -8}), {});
        const c2 = w2.createBody(normalizeBody({id: 'c', type: 'dynamic', friction: 1, x: 0, y: 20, shapes: [{id: 'm', type: 'rectangle', width: 32, height: 32}]}), {});
        for (let i = 0; i < hz; i++) w2.advance(1 / hz, {single: true});
        const a = c2.native.getPosition().x * SC;
        for (let i = 0; i < hz; i++) w2.advance(1 / hz, {single: true});
        const v = c2.native.getPosition().x * SC - a;
        ok('动态物体上传送带 ' + speed, Math.abs(v - speed) < 15, v.toFixed(1));
    }
    // 形状投射
    {
        const s = mk([ground(), poly('w', 100, 0, 140, 300)], {x: 0, y: 20});
        s.run(.3);
        const hit = s.world.sweep(s.body, 300, 0);
        ok('形状投射碰到墙：停在身体贴上墙的地方', hit.object === 'map' && Math.abs(hit.x - 88) < 2 && hit.nx < -.9, J(hit));
        const miss = s.world.sweep(s.body, -50, 0);
        ok('形状投射没碰到：走到底', miss.object === '' && Math.abs(miss.distance - 50) < .01, J(miss));
        const zero = s.world.sweep(s.body, 0, 0);
        ok('形状投射 0 距离不报错', zero.object === '' && zero.distance === 0, J(zero));
    }
    // 动态刚体 + 「按平台角色走」走坡，也不该超速
    const r = new PhysicsWorld(normalizeWorld({id: 'default', hz}));
    r.setStageSize(480, 360);
    const objs = new Map([['hero', {}], ['map', {}]]);
    const pf = new Platformer({objects: objs});
    const shapes = [ground()];
    for (let i = 0; i < 3; i++) shapes.push({id: 's' + i, type: 'polygon', vertices: [[i * T, i * T], [(i + 1) * T, i * T], [(i + 1) * T, (i + 1) * T]]});
    r.createBody(normalizeBody({id: 'map', type: 'static', shapes}), {});
    const hero = r.createBody(normalizeBody({id: 'hero', type: 'dynamic', x: -100, y: 18, friction: .3, shapes: [SHAPES.rect]}), {});
    r.beforeStep = dt => pf.step(r, dt);
    let mv = 0, lx = -100;
    for (let i = 0; i < hz * 2; i++) { pf.input('hero', 1, false); r.advance(1 / hz, {single: true}); const x = hero.native.getPosition().x * SC; mv = Math.max(mv, (x - lx) * hz); lx = x; }
    ok('动态刚体走坡不超速', mv < 260, mv.toFixed(0));
}
// 水面：波浪、涟漪、浮力、游泳
{
    const waterWorld = () => {
        const hz = 60, world = new PhysicsWorld(normalizeWorld({id: 'default', hz}));
        world.setStageSize(480, 360);
        const objects = new Map([['hero', {}]]);
        const controller = {objects, worlds: new Map([['default', world]]), requestDraw() {}};
        const ch = new Characters(controller);
        controller.characters = ch;
        const waters = new WaterBodies(controller);
        controller.waters = waters;
        world.createBody(normalizeBody({id: 'floor', type: 'static', shapes: [poly('f', -1000, -200, 1000, -100)]}), {});
        world.beforeStep = dt => { ch.step(world, dt); waters.step(world, dt); };
        const target = {id: 't', x: 0, y: -50};
        const water = waters.make(target, '湖', 1000, 100);
        water.config.wave = 0;
        return {world, ch, waters, water, run: (sec, cb) => { for (let i = 0; i < sec * hz; i++) { cb && cb(i); world.advance(1 / hz, {single: true}); } }};
    };
    {
        const w = waterWorld();
        ok('水面高度', w.waters.level(w.water) === 0 && w.waters.surfaceAt(w.water, 10) === 0);
        ok('水里 / 水上', w.waters.contains(w.water, 0, -10) && !w.waters.contains(w.water, 0, 10) && !w.waters.contains(w.water, 900, -10));
        ok('包围盒浸没比例', Math.abs(w.waters.immersion(w.water, {left: -10, right: 10, bottom: -10, top: 10}) - .5) < .01);
        w.water.config.wave = 5;
        w.run(.5);
        const samples = [0, 100, 300].map(x => w.waters.surfaceAt(w.water, x));
        ok('波浪起伏且有界', samples.some(v => v !== 0) && samples.every(v => Math.abs(v) <= 5));
        w.water.config.wave = 0;
        w.waters.splash(w.water, 0, 200, 24);
        let top = 0, far = 0;
        w.run(2, () => { top = Math.max(top, Math.abs(w.water.height[0])); far = Math.max(far, Math.abs(w.waters.surfaceAt(w.water, 160))); });
        ok('涟漪激起并传开', top > 1 && far > .05, `${top} ${far}`);
        w.run(14);
        ok('涟漪会平静', w.water.calm, Math.max(...w.water.height));
        ok('涟漪不发散', !w.water.height.some(v => !Number.isFinite(v)));
    }
    const box2 = (id, y, mass) => ({id, type: 'dynamic', x: 0, y, mass, massMode: 'mass', friction: .3, restitution: 0, shapes: [{id: 'm', type: 'rectangle', width: 60, height: 60}]});
    {
        const w = waterWorld();
        const light = w.world.createBody(normalizeBody(box2('light', 60, .1)), {});
        w.run(8);
        const y = light.native.getPosition().y * SC;
        ok('轻的浮在水面，一部分露出来', y > -30 && y < 30, y);
        let low = Infinity, high = -Infinity;
        w.run(3, () => { const at = light.native.getPosition().y * SC; low = Math.min(low, at); high = Math.max(high, at); });
        ok('浮着会稳下来，只轻轻晃', high - low < 6, high - low);
    }
    {
        // 软体（果冻）泡在水里浮起来，静下来时一部分露出水面；绳不受浮力（吊桥垂进水里不该被托起）
        const w = waterWorld();
        const jelly = w.world.softBodies.create({id: 'jelly', kind: 'soft', mesh: gridMesh({x: 0, y: -60, width: 60, height: 40, columns: 6, rows: 4})});
        const centre = () => { const p = w.world.points.pool; let y = 0; for (const i of jelly.indices) y += p.y[i]; return y / jelly.indices.length; };
        const start = centre();
        w.run(6);
        const top = () => { const p = w.world.points.pool; let y = -Infinity; for (const i of jelly.indices) y = Math.max(y, p.y[i]); return y; };
        ok('软体在水里浮起来', centre() > start + 20 && top() > 0, `${start.toFixed(1)} -> ${centre().toFixed(1)} top ${top().toFixed(1)}`);
        let low = Infinity, high = -Infinity;
        w.run(2, () => { const y = centre(); low = Math.min(low, y); high = Math.max(high, y); });
        ok('浮着的软体会稳下来', high - low < 8, (high - low).toFixed(2));
        const rope = w.world.softBodies.create({id: 'rope', kind: 'rope', mesh: ropeMesh({x1: 200, y1: -50, x2: 300, y2: -50, segments: 8})});
        const ropeY = () => { const p = w.world.points.pool; let y = 0; for (const i of rope.indices) y += p.y[i]; return y / rope.indices.length; };
        w.run(3);
        ok('绳不受水的浮力', ropeY() < -60, ropeY().toFixed(1));
    }
    {
        const w = waterWorld();
        const heavy = w.world.createBody(normalizeBody(box2('heavy', 60, 5)), {});
        w.run(8);
        const y = heavy.native.getPosition().y * SC;
        ok('重的沉到底', y < -60, y);
    }
    {
        const w = waterWorld();
        w.world.createBody(normalizeBody(box2('light', 150, .1)), {});
        let splashed = 0;
        w.run(1.5, () => { splashed = Math.max(splashed, ...Array.from(w.water.height, Math.abs)); });
        ok('落水溅起涟漪', splashed > 2, splashed);
    }
    {
        const w = waterWorld();
        w.world.createBody(normalizeBody({id: 'hero', type: 'character', x: 0, y: 40, shapes: [SHAPES.rect]}), {});
        w.run(1.2, () => w.ch.input('hero', 0, 0, false));
        ok('角色进水变游泳', w.ch.value('hero', 'inWater'));
        w.water.target.y = -600;
        w.run(.2, () => w.ch.input('hero', 0, 0, false));
        ok('水退了就不算在水里', !w.ch.value('hero', 'inWater'));
    }
}
// 流动的水：往下流、铺开、连通器、不穿墙、水量守恒、会停、地形变了接着流
{
    // 16 列 12 行，cell 10，地面在第 11 行；buildWall 把一列设成实心
    const grid = () => new FlowGrid(0, 120, 16, 12, 10);
    const ground = g => { for (let c = 0; c < 16; c++) g.solid[11 * 16 + c] = 1; };
    const columnSum = (g, c) => { let s = 0; for (let r = 0; r < 12; r++) s += g.mass[r * 16 + c]; return s; };
    const run = (g, n) => { for (let i = 0; i < n && !g.settled; i++) g.step(); };
    {
        const g = grid();
        ground(g);
        g.pour(75, 95, 1, 0);
        const before = g.total();
        run(g, 3000);
        ok('流动水：水量守恒', Math.abs(g.total() - before) < .02, `${before} ${g.total()}`);
        const bottom = columnSum(g, 7) + columnSum(g, 8) + columnSum(g, 6);
        ok('流动水：往下流到地面', g.mass[0 * 16 + 7] === 0 && g.mass[10 * 16 + 7] >= 0 && bottom > 0, bottom);
        ok('流动水：会停下来', g.settled);
    }
    {
        const g = grid();
        ground(g);
        for (let r = 0; r < 8; r++) g.pour(25, 115 - r * 10, 1, 0);
        const before = g.total();
        run(g, 5000);
        const levels = [];
        for (let c = 0; c < 16; c++) levels.push(columnSum(g, c));
        const spread = Math.max(...levels) - Math.min(...levels);
        ok('流动水：一柱水铺平', spread < .25 && Math.abs(g.total() - before) < .05, `${spread} ${levels.map(v => v.toFixed(2)).join(' ')}`);
    }
    {
        const g = grid();
        ground(g);
        for (let r = 0; r < 12; r++) g.solid[r * 16 + 8] = 1;
        for (let r = 0; r < 8; r++) g.pour(35, 115 - r * 10, 1, 0);
        run(g, 3000);
        let right = 0;
        for (let c = 9; c < 16; c++) right += columnSum(g, c);
        ok('流动水：不穿墙', right === 0, right);
        const left = columnSum(g, 2);
        g.solid[5 * 16 + 8] = g.solid[6 * 16 + 8] = g.solid[7 * 16 + 8] = g.solid[8 * 16 + 8] = g.solid[9 * 16 + 8] = g.solid[10 * 16 + 8] = 0;
        g.settled = false;
        run(g, 6000);
        let after = 0;
        for (let c = 9; c < 16; c++) after += columnSum(g, c);
        ok('流动水：挖开堤坝水流过去', after > .5 && columnSum(g, 2) < left, `${after} ${left}`);
    }
    {
        // 连通器：U 形管，一边灌水，另一边水位也上来
        const g = grid();
        ground(g);
        for (let r = 0; r < 9; r++) g.solid[r * 16 + 8] = 1;
        for (let r = 0; r < 12; r++) { g.solid[r * 16 + 4] = 1; g.solid[r * 16 + 12] = 1; }
        g.solid[9 * 16 + 4] = g.solid[10 * 16 + 4] = 1;
        for (let k = 0; k < 16; k++) g.pour(65, 115, 1, 0);
        run(g, 12000);
        const a = columnSum(g, 6), b = columnSum(g, 10);
        ok('流动水：连通器两边水位拉平', Math.abs(a - b) < .6 && b > 1, `${a} ${b}`);
    }
    {
        const g = grid();
        ground(g);
        for (let c = 0; c < 16; c++) g.pour(c * 10 + 5, 15, 1, 0);
        run(g, 200);
        ok('流动水：水里的点算在水里', g.contains(80, 15), g.mass[10 * 16 + 8]);
        ok('流动水：上面不算', !g.contains(80, 90));
        ok('流动水：浸没比例', g.immersion({left: 70, right: 90, bottom: 10, top: 20}) > .3);
        ok('流动水：水面高度', Math.abs(g.surfaceAbove(80, 50) - 20) < 6, g.surfaceAbove(80, 50));
        const out = new Float32Array(16 * 12 * 2);
        g.pack(out);
        ok('流动水：打包不出 NaN', !out.some(Number.isNaN));
    }
    {
        // 铺开要够快：一大片水 3 秒（8 遍一步，60 步一秒）内拉平
        const g = new FlowGrid(0, 368, 60, 46, 8);
        for (let c = 0; c < 60; c++) g.solid[45 * 60 + c] = 1;
        for (let r = 5; r < 45; r++) for (let c = 2; c < 10; c++) g.mass[r * 60 + c] = 1;
        const before = g.total();
        let passes = 0, flat = -1;
        const levels = () => { const out = []; for (let c = 0; c < 60; c += 4) { let s = 0; for (let r = 0; r < 46; r++) s += g.mass[r * 60 + c]; out.push(s); } return out; };
        for (; passes < 8 * 60 * 6; passes++) { g.step(); if (passes % 20 === 0) { const l = levels(); if (Math.max(...l) - Math.min(...l) < .4) { flat = passes; break; } } }
        ok('流动水：一大片水 3 秒内拉平', flat >= 0 && flat <= 8 * 60 * 3, `${flat} ${levels().map(v => v.toFixed(1)).join(' ')}`);
        ok('流动水：大片水也守恒', Math.abs(g.total() - before) < 1, `${before} ${g.total()}`);
    }
    ok('着色器检查：缺入口报错', lintUserShader('void x(){}', /\bvec4\s+water\s*\(/, 'vec4 water(Water w)')?.message.includes('water'));
    ok('着色器检查：不许 uniform', Boolean(lintUserShader('uniform float a; vec4 water(Water w){return w.result;}', /\bvec4\s+water\s*\(/, 'x')));
    ok('着色器检查：不许 while', Boolean(lintUserShader('vec4 water(Water w){while(true){} return w.result;}', /\bvec4\s+water\s*\(/, 'x')));
    ok('着色器检查：合法的通过', lintUserShader('vec4 water(Water w){for (int i = 0; i < 4; i++){} return w.result;}', /\bvec4\s+water\s*\(/, 'x') === null);
}
console.log(`通过 ${pass}，失败 ${failN}`);
process.exit(failN ? 1 : 0);
