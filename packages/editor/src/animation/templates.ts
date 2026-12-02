/**
 * 动画机模板：按片段名把常见的几种角色一键接好（比 Godot / Unity 省掉的那一步）。
 *
 * 每个模板列出它要的「角色」（站、跑、跳……），每个角色有一组同义名；片段名对上哪个就用哪个。
 * 必需的角色缺了，模板不能用；可选的缺了，那个状态和连到它的转移一起省掉。
 */

import {tm} from '@/i18n';
import {ROLE_NAMES} from './names';
import {newId, type Clip, type Cond, type Machine, type Param, type State, type Transition} from './model';

export interface Role {
    key: string;
    label: string;
    names: string[];
    required: boolean;
}

export interface Template {
    id: string;
    title: string;
    summary: string;
    roles: Role[];
    /** 第三期才有的（混合空间），界面上标「即将支持」。 */
    later?: boolean;
    build?: (clips: Record<string, string>) => Machine;
}

const role = (key: string, label: string, names: string[], required = false): Role => ({key, label, names, required});

const STAND = role('stand', tm('站'), ROLE_NAMES.stand, true);
const RUN = role('run', tm('跑'), ROLE_NAMES.run, true);
const JUMP = role('jump', tm('跳'), ROLE_NAMES.jump, true);
const FALL = role('fall', tm('落'), ROLE_NAMES.fall);
const SKID = role('skid', tm('刹'), ROLE_NAMES.skid);
const CROUCH = role('crouch', tm('蹲'), ROLE_NAMES.crouch);
const HURT = role('hurt', tm('受伤'), ROLE_NAMES.hurt);
const DIE = role('die', tm('死'), ROLE_NAMES.die);

/** 片段名对模板角色：先整名，再前缀。 */
export const matchRoles = (tpl: Template, clips: Clip[]): Record<string, string> => {
    const out: Record<string, string> = {};
    const used = new Set<string>();
    for (const r of tpl.roles) {
        const names = r.names.map(n => n.toLowerCase());
        const exact = clips.find(c => !used.has(c.name) && names.includes(c.name.toLowerCase()));
        const loose = exact ?? clips.find(c => !used.has(c.name) && names.some(n => c.name.toLowerCase().startsWith(n)));
        if (loose) {
            out[r.key] = loose.name;
            used.add(loose.name);
        }
    }
    return out;
};

export const missingRoles = (tpl: Template, matched: Record<string, string>): Role[] =>
    tpl.roles.filter(r => r.required && !matched[r.key]);

/* ---------------- 平台跳跃 ---------------- */

const P = {
    grounded: {id: 'p_ground', name: tm('在地面上'), type: 'bool', source: {kind: 'physics', key: 'grounded'}},
    moving: {id: 'p_moving', name: tm('在走'), type: 'bool', source: {kind: 'physics', key: 'moving'}},
    reversing: {id: 'p_reverse', name: tm('逆着走'), type: 'bool', source: {kind: 'physics', key: 'reversing'}},
    vx: {id: 'p_vx', name: tm('x 速度'), type: 'number', source: {kind: 'physics', key: 'vx'}},
    vy: {id: 'p_vy', name: tm('y 速度'), type: 'number', source: {kind: 'physics', key: 'vy'}},
    crouch: {id: 'p_crouch', name: tm('蹲'), type: 'bool', source: {kind: 'blocks'}},
    hurt: {id: 'p_hurt', name: tm('受伤'), type: 'trigger', source: {kind: 'blocks'}},
    die: {id: 'p_die', name: tm('死'), type: 'trigger', source: {kind: 'blocks'}}
} satisfies Record<string, Param>;

const is = (p: Param, value: boolean): Cond => ({param: p.id, op: '=', value});
const tr = (from: string | null, to: string, when: Cond[], extra: Partial<Transition> = {}): Transition =>
    ({id: newId('t'), from, to, when, timing: 'now', start: 'begin', interrupt: true, ...extra});

const platformer = (clips: Record<string, string>): Machine => {
    const has = (k: string): boolean => Boolean(clips[k]);
    const states: State[] = [];
    const st = (key: string, x: number, y: number, extra: Partial<State> = {}): void => {
        if (has(key)) {
            states.push({id: `s_${key}`, name: clips[key], clip: clips[key], x, y, ...extra});
        }
    };
    st('stand', 260, 240);
    st('run', 560, 240, {speedParam: P.vx.id, speedScale: 0.67});
    st('skid', 860, 240);
    st('crouch', 260, 440);
    st('jump', 410, 60);
    st('fall', 710, 60);
    st('hurt', 860, 440);
    st('die', 1060, 440);
    const S = (k: string): string => `s_${k}`;
    const ground = ['stand', 'run', 'skid', 'crouch'].filter(has);
    const air = ['jump', 'fall'].filter(has);
    const t: Transition[] = [];
    if (has('die')) {
        t.push(tr(null, S('die'), [{param: P.die.id, op: '=', value: true}]));
    }
    if (has('hurt')) {
        t.push(tr(null, S('hurt'), [{param: P.hurt.id, op: '=', value: true}]));
    }
    for (const g of ground) {
        t.push(tr(S(g), S('jump'), [is(P.grounded, false)]));
    }
    if (has('fall')) {
        t.push(tr(S('jump'), S('fall'), [{param: P.vy.id, op: '≤', value: 0}]));
    }
    for (const a of air) {
        t.push(tr(S(a), S('run'), [is(P.grounded, true), is(P.moving, true)]));
        t.push(tr(S(a), S('stand'), [is(P.grounded, true)]));
    }
    if (has('crouch')) {
        t.push(tr(S('stand'), S('crouch'), [is(P.crouch, true)]));
        t.push(tr(S('run'), S('crouch'), [is(P.crouch, true)]));
        t.push(tr(S('crouch'), S('stand'), [is(P.crouch, false)]));
    }
    t.push(tr(S('stand'), S('run'), [is(P.moving, true)]));
    if (has('skid')) {
        t.push(tr(S('run'), S('skid'), [is(P.reversing, true)]));
        t.push(tr(S('skid'), S('run'), [is(P.reversing, false), is(P.moving, true)], {start: 'carry'}));
        t.push(tr(S('skid'), S('stand'), [is(P.moving, false)]));
    }
    t.push(tr(S('run'), S('stand'), [is(P.moving, false)]));
    if (has('hurt')) {
        t.push(tr(S('hurt'), S('stand'), [], {timing: 'end'}));
    }
    const used = new Set(t.flatMap(x => x.when.map(c => c.param)).concat(states.flatMap(s => (s.speedParam ? [s.speedParam] : []))));
    return {
        template: 'platformer',
        entry: S('stand'),
        states,
        transitions: t,
        params: Object.values(P).filter(p => used.has(p.id))
    };
};

/* ---------------- 俯视角 ---------------- */

const TOPDOWN_ROLES = [
    role('idleDown', tm('待机·下'), ROLE_NAMES.idleDown, true),
    role('idleUp', tm('待机·上'), ROLE_NAMES.idleUp, true),
    role('idleSide', tm('待机·侧'), ROLE_NAMES.idleSide, true),
    role('walkDown', tm('走·下'), ROLE_NAMES.walkDown, true),
    role('walkUp', tm('走·上'), ROLE_NAMES.walkUp, true),
    role('walkSide', tm('走·侧'), ROLE_NAMES.walkSide, true)
];
const DIAGONAL_ROLES = [
    role('idleDownSide', tm('待机·斜下'), ROLE_NAMES.idleDownSide),
    role('idleUpSide', tm('待机·斜上'), ROLE_NAMES.idleUpSide),
    role('walkDownSide', tm('走·斜下'), ROLE_NAMES.walkDownSide),
    role('walkUpSide', tm('走·斜上'), ROLE_NAMES.walkUpSide)
];

const T = {
    moving: {id: 'p_moving', name: tm('在走'), type: 'bool', source: {kind: 'physics', key: 'moving'}},
    faceX: {id: 'p_fx', name: tm('朝向 x'), type: 'number', source: {kind: 'physics', key: 'faceX'}},
    faceY: {id: 'p_fy', name: tm('朝向 y'), type: 'number', source: {kind: 'physics', key: 'faceY'}}
} satisfies Record<string, Param>;

/**
 * 俯视角：待机、走两个状态，各是一个二维混合空间，按朝向（x、y）挑最近的片段。朝向是最近一次移动的方向，
 * 停下来以后待机还朝着那边。参数读物理角色；没装物理时 VM 按角色的位移算（manager.js 的 _fallback）。
 * 左右用同一个侧面片段：舞台上的翻转交给角色的旋转方式（左右翻转）。
 */
const topdown = (clips: Record<string, string>, diagonal: boolean): Machine => {
    const pts = (kind: 'idle' | 'walk') => {
        const c = (k: string): string => clips[`${kind}${k}`];
        const list = [
            {x: 0, y: -1, clip: c('Down')},
            {x: 0, y: 1, clip: c('Up')},
            {x: 1, y: 0, clip: c('Side')},
            {x: -1, y: 0, clip: c('Side')}
        ];
        if (diagonal) {
            const d = 0.7071;
            if (c('DownSide')) {
                list.push({x: d, y: -d, clip: c('DownSide')}, {x: -d, y: -d, clip: c('DownSide')});
            }
            if (c('UpSide')) {
                list.push({x: d, y: d, clip: c('UpSide')}, {x: -d, y: d, clip: c('UpSide')});
            }
        }
        return list.filter(p => p.clip);
    };
    const states: State[] = [
        {id: 's_idle', name: tm('待机'), kind: 'blend2d', clip: clips.idleDown, x: 300, y: 200,
            blend: {x: T.faceX.id, y: T.faceY.id, points: pts('idle')}},
        {id: 's_walk', name: tm('走'), kind: 'blend2d', clip: clips.walkDown, x: 600, y: 200,
            blend: {x: T.faceX.id, y: T.faceY.id, points: pts('walk')}}
    ];
    return {
        template: diagonal ? 'topdown8' : 'topdown4',
        entry: 's_idle',
        states,
        transitions: [
            tr('s_idle', 's_walk', [is(T.moving, true)]),
            tr('s_walk', 's_idle', [is(T.moving, false)])
        ],
        params: [T.moving, T.faceX, T.faceY]
    };
};

export const TEMPLATES: Template[] = [
    {
        id: 'platformer',
        title: tm('平台跳跃角色'),
        summary: tm('站、跑、跳，可选落、刹、蹲、受伤、死。条件直接读物理角色的状态。'),
        roles: [STAND, RUN, JUMP, FALL, SKID, CROUCH, HURT, DIE],
        build: platformer
    },
    {
        id: 'topdown4',
        title: tm('俯视角四方向'),
        summary: tm('待机和行走各四个方向，按朝向自动选。左右共用侧面的片段，角色的旋转方式设为左右翻转。'),
        roles: TOPDOWN_ROLES,
        build: clips => topdown(clips, false)
    },
    {
        id: 'topdown8',
        title: tm('俯视角八方向'),
        summary: tm('在四方向之上加斜向的片段（右上、右下），没有的斜向用最近的方向。'),
        roles: [...TOPDOWN_ROLES, ...DIAGONAL_ROLES],
        build: clips => topdown(clips, true)
    },
    {
        id: 'enemy',
        title: tm('巡逻的敌人'),
        summary: tm('走，可选受伤、死。'),
        roles: [RUN, HURT, DIE],
        build: clips => {
            const m = platformer({stand: clips.run, run: clips.run, hurt: clips.hurt, die: clips.die});
            return {...m, template: 'enemy', states: m.states.filter(s => s.id !== 's_stand'), entry: 's_run',
                transitions: m.transitions.filter(x => x.to !== 's_stand' && x.from !== 's_stand')
                    .map(x => (x.from === 's_hurt' ? {...x, to: 's_run'} : x))};
        }
    }
];
