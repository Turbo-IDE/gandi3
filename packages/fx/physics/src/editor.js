import {installEditorSide, sceneViewOf} from '@gandi-engine/fx-core/src/host.js';
import {
    PHYSICS_NS,
    PHYSICS_DEFAULTS,
    WORLD_NS,
    WORLD_VERSION,
    WORLD_DEFAULTS,
    SCENE_NS,
    SCENE_VERSION,
    FEEL_KEYS,
    feelPatch,
    whenHiddenOf
} from './rig.js';
import {CHARACTER_LIMITS} from './characters.js';
import {ID, NAME, VERSION, viewOf} from './config.js';
import {uiText} from '@gandi-engine/fx-core/src/l10n.js';
import {EDITOR_EN} from './editor-en.js';

/**
 * 物理在编辑器里长出来的部分：物体上一节「物理」（身体：类型、质量、摩擦、角色手感……）、
 * 场景设置一节「物理世界」、调试一栏。
 *
 * **碰撞箱不在这里**。画碰撞箱是内置的（`gandi-gui-3.0/src/engine/pages/collision/`）——
 * 判定本来就在 VM 里，不该先让作者装一个扩展才能画。这个扩展只负责让那些形状动起来。
 *
 * 「物理」一节画在碰撞页右栏顶上（`page: 'collision'`），样子归那一页出，这里只说有哪些行：
 * 第一行选类型，下面的行跟着类型换；`more` 的收在「更多」里；`shared` 的不能按造型单独改。
 * 这一节是逐层覆盖的（`layered`）：分组、造型各自只存改过的那几项，没改的跟着上一级。
 *
 * **视角**（横版 / 俯视 / 斜俯视）不是物理自己的设置：一个场景只存一份，在场景公共节
 * `scene.world.view` 里，光照也读它。装了光照时它在「光与粒子」页的场景设置里调，这里不画；
 * 只装了物理时没有那一页，「物理世界」第一行就是它（读写的还是公共节那一份）。
 */

const TINT = '#35d0c4';

/** 碰撞层 1–16：挑要撞的，一个都不挑就是全撞。 */
const LAYERS = Array.from({length: 16}, (_, i) => ({value: String(i + 1), label: String(i + 1)}));

const KINDS = [
    {value: 'off', label: '关'},
    {value: 'static', label: '静止'},
    {value: 'dynamic', label: '动态'},
    {value: 'kinematic', label: '随脚本'},
    {value: 'character', label: '角色'}
];
const KIND_LABEL = Object.fromEntries(KINDS.map(k => [k.value, k.label]));

const isOn = d => d.on === true;
const is = (...types) => d => d.on === true && types.includes(d.type);
const dynamic = is('dynamic');
const character = is('character');
const solid = is('static', 'kinematic', 'dynamic');

/** 手感里的一个数：改了它，「手感」那一行就不再是哪一套现成的了。 */
const feel = (key, label, extra = {}) => ({
    kind: 'number',
    key,
    label,
    min: CHARACTER_LIMITS[key][0],
    max: CHARACTER_LIMITS[key][1],
    patch: v => ({[key]: v, feel: 'custom'}),
    ...extra
});

export function installPhysicsEditor(getController) {
    installEditorSide({
        id: ID,
        name: NAME,
        description: '刚体、关节、液体、软体、绳',
        // 这一半界面上的字的译文：宿主收下，画的时候按界面语言查
        messages: {en: EDITOR_EN},
        setup(ctx) {
            const runtime = ctx.vm?.runtime;
            /** 这个场景现在的视角（旧存档里光照、物理各存的那一份 sceneViewOf 也认）。 */
            const sceneView = () =>
                runtime
                    ? sceneViewOf(runtime)
                    : viewOf(ctx.objects.scene(SCENE_NS)?.view ?? ctx.objects.scene(WORLD_NS)?.view);
            /*
             * 角色的「自动」跟着场景视角：横版按平台跳跃走，俯视、斜俯视没有跳。跳跃那几行只在
             * 用得上的时候出现。
             */
            const sideView = () => sceneView() === 'side';
            const jumps = d =>
                character(d) && (d.charMode === 'platformer' || ((d.charMode || 'auto') === 'auto' && sideView()));
            const grid = d => character(d) && d.charMode === 'grid';

            /* ---- 身体 ---- */
            ctx.registerObjectSection({
                id: PHYSICS_NS,
                title: '物理',
                tint: TINT,
                page: 'collision',
                layered: true,
                // 每一层第一次写的时候带上版本号（碰撞页那边写）
                version: VERSION,
                defaults: PHYSICS_DEFAULTS,
                summary: d => (d.on ? (KIND_LABEL[d.type] ? uiText(KIND_LABEL[d.type]) : d.type) : uiText('关')),
                rows: [
                    {
                        kind: 'seg',
                        key: 'type',
                        keys: ['on', 'type'],
                        wide: true,
                        options: KINDS,
                        value: d => (d.on ? d.type : 'off'),
                        patch: v => (v === 'off' ? {on: false} : {on: true, type: v})
                    },

                    /* 关 */
                    {kind: 'note', text: '没开物理：只参与「碰到」判定，不受力', when: d => !d.on},
                    {
                        kind: 'group',
                        label: '前后遮挡',
                        when: d => !d.on,
                        children: [
                            {kind: 'switch', key: 'sortAlone'},
                            {kind: 'number', key: 'depthOffset', label: '偏移', step: 1, when: d => d.sortAlone}
                        ]
                    },

                    /* 角色 */
                    {
                        kind: 'seg',
                        key: 'charMode',
                        label: '模式',
                        options: [
                            {value: 'auto', label: '自动', title: '横版世界按平台跳跃，俯视、斜俯视世界按俯视角'},
                            {value: 'platformer', label: '平台'},
                            {value: 'topdown', label: '俯视'},
                            {value: 'grid', label: '格子', title: '一格一格地走，轻点方向只转身'}
                        ],
                        when: character
                    },
                    {
                        kind: 'seg',
                        key: 'feel',
                        keys: ['feel', ...FEEL_KEYS],
                        label: '手感',
                        options: [
                            {value: 'default', label: '默认'},
                            {value: 'snappy', label: '灵活', title: '起步、刹车都快，空中也听话'},
                            {value: 'heavy', label: '厚重', title: '起步慢、停不住，跑起来才快'},
                            {value: 'instant', label: '无惯性', title: '按下就是全速，松手就停'}
                        ],
                        patch: v => feelPatch(v),
                        when: character
                    },
                    {
                        kind: 'group',
                        label: '移动',
                        when: character,
                        children: [feel('maxSpeed', '最快'), feel('acceleration', '加速', {step: 10})]
                    },
                    {
                        kind: 'group',
                        label: '跳跃',
                        when: jumps,
                        children: [
                            feel('jumpHeight', '高度'),
                            feel('fallGravity', '下落', {suffix: '×', step: 0.1})
                        ]
                    },
                    {
                        kind: 'group',
                        label: '格子',
                        when: grid,
                        children: [feel('gridSize', '大小'), feel('turnDelay', '转身', {suffix: 's', step: 0.01})]
                    },

                    /* 动态 */
                    {
                        kind: 'group',
                        label: '质量',
                        when: dynamic,
                        children: [
                            {kind: 'number', key: 'mass', suffix: 'kg', min: 0.001, max: 1e6, step: 0.1},
                            {kind: 'number', key: 'gravityScale', label: '重力', suffix: '×', min: -100, max: 100, step: 0.1}
                        ]
                    },

                    /* 静止 / 随脚本 / 动态 */
                    {
                        kind: 'group',
                        label: '材质',
                        when: solid,
                        children: [
                            {kind: 'number', key: 'friction', label: '摩擦', min: 0, max: 10, step: 0.01},
                            {kind: 'number', key: 'restitution', label: '弹性', min: 0, max: 1, step: 0.01}
                        ]
                    },
                    {
                        kind: 'number',
                        key: 'surfaceSpeed',
                        label: '传送带',
                        title: '站在上面的东西被带着走的速度，正数向右',
                        when: is('static', 'kinematic'),
                        step: 10
                    },
                    {kind: 'switch', key: 'fixedRotation', label: '锁转', when: dynamic},
                    {kind: 'switch', key: 'oneWay', label: '单向平台', when: is('static', 'kinematic')},
                    {
                        kind: 'switch',
                        key: 'sensor',
                        label: '只检测',
                        title: '只报碰到了，不挡路',
                        when: solid
                    },

                    /* ---- 更多 ---- */
                    {
                        kind: 'group',
                        label: '刹车',
                        more: true,
                        when: character,
                        children: [
                            feel('deceleration', '地面', {step: 10}),
                            feel('airDeceleration', '空中', {step: 10})
                        ]
                    },
                    {
                        kind: 'group',
                        label: '空中',
                        more: true,
                        when: jumps,
                        children: [
                            feel('airAcceleration', '加速', {step: 10}),
                            feel('maxFallSpeed', '下落', {step: 10, title: '下落最快到多少'})
                        ]
                    },
                    {
                        kind: 'group',
                        label: '跳得准',
                        more: true,
                        when: jumps,
                        children: [
                            feel('coyoteTime', '离边', {suffix: 's', step: 0.01, title: '走出平台边缘之后这么久以内还能起跳'}),
                            feel('jumpBuffer', '预按', {suffix: 's', step: 0.01, title: '落地前这么久以内按的跳，落地就跳'})
                        ]
                    },
                    {
                        kind: 'group',
                        label: '跳得高',
                        more: true,
                        when: jumps,
                        children: [
                            feel('jumpCut', '松手', {step: 0.05, title: '提前松开跳键时保留多少上升速度：越小，轻点跳得越矮'}),
                            feel('bounce', '落地弹', {step: 10, title: '落地时弹起的速度，0 不弹'})
                        ]
                    },
                    {
                        kind: 'group',
                        label: '顶点',
                        more: true,
                        when: jumps,
                        children: [
                            feel('apexGravity', '重力', {suffix: '×', step: 0.1, title: '跳到最高点附近重力变成几倍：小于 1 会悬停一下'}),
                            feel('apexSpeed', '范围', {title: '上下速度在这个数以内算「最高点附近」'})
                        ]
                    },
                    {
                        kind: 'group',
                        label: '坡',
                        more: true,
                        when: jumps,
                        children: [
                            feel('maxSlope', '最陡', {suffix: '°', title: '能站住、能走上去的最陡的坡，再陡就滑下来'}),
                            feel('pushPower', '推力', {title: '推动态物体的力气，按质量算。推质量相同的东西速度减半，0 是推不动'}),
                            feel('uphillSpeed', '上坡', {suffix: '%', title: '上坡时的横向速度'}),
                            feel('downhillSpeed', '下坡', {suffix: '%', title: '下坡时的横向速度'})
                        ]
                    },
                    {
                        kind: 'group',
                        label: '墙',
                        more: true,
                        when: jumps,
                        children: [
                            feel('wallSlide', '下滑', {step: 10, title: '贴着墙下落时最快多快，0 是不滑墙'}),
                            feel('wallJumpX', '蹬开', {step: 10, title: '蹬墙跳时离开墙的速度'}),
                            feel('wallJumpY', '蹬高', {step: 10, title: '蹬墙跳时向上的速度，0 是不能蹬墙跳'})
                        ]
                    },
                    {
                        kind: 'group',
                        label: '爬梯',
                        more: true,
                        when: jumps,
                        children: [feel('climbSpeed', '速度', {step: 10, title: '「按爬梯走」上下的速度'})]
                    },
                    {
                        kind: 'group',
                        label: '台阶',
                        more: true,
                        when: jumps,
                        children: [
                            feel('stepHeight', '高', {title: '走路能直接迈上去的台阶高度'}),
                            feel('snapDistance', '贴地', {title: '下坡、下小台阶时贴着地面走的距离'})
                        ]
                    },
                    {
                        kind: 'group',
                        label: '擦角',
                        more: true,
                        when: d => character(d) && !grid(d),
                        children: [feel('cornerCorrection', '让开', {title: '只擦到墙角、砖块边角这么多时，就挪开让他过去（横版是起跳时的头顶，俯视是走路时的身子）'})]
                    },
                    {
                        kind: 'group',
                        label: '水里',
                        more: true,
                        when: jumps,
                        children: [
                            feel('swimGravity', '重力', {suffix: '×', step: 0.1}),
                            feel('swimSpeed', '速度', {suffix: '×', step: 0.1})
                        ]
                    },
                    {
                        kind: 'group',
                        label: '划水',
                        more: true,
                        when: jumps,
                        children: [feel('swimStroke', '向上', {step: 10}), feel('swimMaxFall', '下沉', {step: 10, title: '在水里下沉最快到多少'})]
                    },
                    {
                        kind: 'group',
                        label: '格子偏移',
                        more: true,
                        when: grid,
                        children: [feel('gridOffsetX', 'x'), feel('gridOffsetY', 'y')]
                    },
                    {
                        kind: 'group',
                        label: '阻尼',
                        more: true,
                        when: dynamic,
                        children: [
                            {kind: 'number', key: 'linearDamping', label: '移动', min: 0, max: 100, step: 0.01},
                            {kind: 'number', key: 'angularDamping', label: '转动', min: 0, max: 100, step: 0.01}
                        ]
                    },
                    {
                        kind: 'seg',
                        key: 'scriptMove',
                        label: '脚本移动',
                        more: true,
                        options: [
                            {value: 'slide', label: '会碰撞'},
                            {value: 'teleport', label: '直接穿过'}
                        ],
                        when: dynamic
                    },
                    {kind: 'switch', key: 'bullet', label: '高速', title: '快东西不穿墙', more: true, when: dynamic},
                    {kind: 'number', key: 'layer', label: '碰撞层', min: 1, max: 16, step: 1, more: true, when: isOn},
                    {
                        kind: 'tags',
                        key: 'collidesWith',
                        label: '撞哪些',
                        options: LAYERS,
                        more: true,
                        when: isOn,
                        hint: d =>
                            !Array.isArray(d.collidesWith) || d.collidesWith.length === 0 ? '不选就是全撞' : null
                    },
                    {
                        kind: 'number',
                        key: 'footprint',
                        label: '脚底碰撞',
                        min: 0,
                        max: 10000,
                        step: 1,
                        more: true,
                        when: isOn,
                        title: '只有最底下这么高挡路，0 是整个都挡'
                    },
                    {
                        kind: 'group',
                        label: '前后遮挡',
                        more: true,
                        when: isOn,
                        children: [
                            {kind: 'switch', key: 'depthSort'},
                            {kind: 'number', key: 'depthOffset', label: '偏移', step: 1, when: d => d.depthSort !== false}
                        ]
                    },
                    {
                        kind: 'seg',
                        key: 'whenHidden',
                        // 旧数据里这一项叫 hiddenMode：显示时认它，改的时候顺手把旧键拿掉
                        keys: ['whenHidden', 'hiddenMode'],
                        value: whenHiddenOf,
                        patch: v => ({whenHidden: v, hiddenMode: undefined}),
                        label: '隐藏时',
                        more: true,
                        options: [
                            {value: 'keep', label: '照常'},
                            {value: 'off', label: '暂停'},
                            {value: 'noCollision', label: '不碰撞'}
                        ],
                        when: isOn
                    }
                ]
            });

            /* ---- 场景设置 ---- */

            /** 装了光照就有「光与粒子」页，视角在那一页的场景设置里调。 */
            const hasLighting = () => Boolean(runtime?.ext_gandiLighting);
            const VIEW_OPTIONS = [
                {value: 'side', label: '横版'},
                {value: 'topdown', label: '俯视'},
                {value: 'oblique', label: '斜俯视'}
            ];
            /*
             * 「视角」那一行。它读写的不是「物理世界」这一节，而是场景公共节（scene.world），所以不能用
             * 现成的分段行（那种行只会写自己这一节），自己画：两列和别的行对齐，长相就是一行普通的分段。
             */
            const React = ctx.react;
            const ViewRow = () =>
                React.createElement(
                    'div',
                    {className: 'eng-rows', style: {padding: 0}},
                    React.createElement('div', {className: 'eng-row-label'}, uiText('视角')),
                    React.createElement(
                        'div',
                        {className: 'eng-row-ctl'},
                        React.createElement(ctx.ui.Segmented, {
                            value: sceneView(),
                            options: VIEW_OPTIONS.map(o => ({...o, label: uiText(o.label)})),
                            onChange: view =>
                                ctx.objects.setScene(SCENE_NS, {v: SCENE_VERSION, view}, {label: uiText('改视角'), key: 'scene:view'})
                        })
                    )
                );
            /*
             * 这一节有哪几行跟着两样东西变：视角（横版出重力、俯视和斜俯视出地面摩擦）、装没装光照
             * （没装才画「视角」那一行）。宿主只在「物理世界」自己的数据变了时重画这一节，所以这两样
             * 一变就把这一节重新登记一次（同一个 id，原地换掉），它就照新的样子重画了。
             */
            const registerWorld = () =>
                ctx.registerSceneSection({
                    id: WORLD_NS,
                    title: '物理世界',
                    tint: TINT,
                    // 这一节头一回写的时候，宿主把 `v` 一起写进去
                    version: WORLD_VERSION,
                    defaults: WORLD_DEFAULTS,
                    summary: d => ({side: uiText('重力 {n}', {n: d.gravityY}), topdown: uiText('俯视'), oblique: uiText('斜俯视')})[sceneView()],
                    rows: [
                        {kind: 'component', of: ViewRow, when: () => !hasLighting()},
                        {
                            kind: 'number',
                            key: 'groundFriction',
                            label: '地面摩擦',
                            min: 0,
                            max: 100,
                            step: 0.5,
                            when: () => !sideView()
                        },
                        {
                            kind: 'group',
                            label: '重力',
                            when: sideView,
                            children: [
                                {kind: 'number', key: 'gravityX', label: 'x', min: -10000, max: 10000},
                                {kind: 'number', key: 'gravityY', label: 'y', min: -10000, max: 10000}
                            ]
                        },
                        {kind: 'number', key: 'timeScale', label: '时间倍率', min: 0, max: 8, step: 0.1},
                        {kind: 'switch', key: 'interpolate', label: '画面插值'},
                        {
                            kind: 'seg',
                            key: 'clock',
                            label: '时钟',
                            options: [
                                {value: 'realtime', label: '真实时间'},
                                {value: 'frame', label: '按帧'}
                            ]
                        },
                        {
                            kind: 'seg',
                            key: 'mouseDrag',
                            label: '鼠标拖拽',
                            options: [
                                {value: 'editor', label: '编辑器里'},
                                {value: 'always', label: '总是'},
                                {value: 'off', label: '关'}
                            ]
                        },
                        {
                            kind: 'select',
                            key: 'boundary',
                            label: '边界',
                            options: [
                                {value: 'none', label: '无'},
                                {value: 'floor', label: '地板'},
                                {value: 'box', label: '四面墙'}
                            ]
                        }
                    ]
                });
            registerWorld();
            // 上一次登记时这一节是照什么画的；变了才重新登记
            let drawnFor = `${sceneView()}|${hasLighting()}`;
            const redrawWorld = () => {
                const now = `${sceneView()}|${hasLighting()}`;
                if (now !== drawnFor) {
                    drawnFor = now;
                    registerWorld();
                }
            };
            // 场景数据变了（这里点的、撤销的、「光与粒子」页改的）、换了作品、换了场景：都可能换了视角
            const offScene = ctx.objects.onChange(
                c => c.kind === 'reset' || c.kind === 'targets' || (c.kind === 'change' && c.addr.kind === 'scene'),
                redrawWorld
            );
            // 光照扩展后装上：登记完成之后再看（事件发出来时它可能还没挂到运行时上）
            const onExtension = () => setTimeout(redrawWorld, 0);
            runtime?.on?.('EXTENSION_ADDED', onExtension);

            ctx.registerDebugRow({
                id: 'physics',
                label: '物理',
                tint: TINT,
                sample: () => {
                    const c = getController();
                    if (!c) {
                        return {ms: 0, note: uiText('未启动')};
                    }
                    let bodies = 0;
                    for (const w of c.worlds.values()) {
                        bodies += w.bodyCount?.() ?? w.bodies?.size ?? 0;
                    }
                    const perf = c.debug?.performance?.() || {};
                    return {
                        ms: Number(perf.stepMs ?? perf.ms ?? 0),
                        note: uiText('{worlds} 个世界 · {bodies} 个刚体', {worlds: c.worlds.size, bodies: bodies || c.objects.size})
                    };
                }
            });

            ctx.registerBlockCategory({id: ID, label: '物理', tint: TINT, group: 'engine'});

            // 卸载时：登记的那些宿主自己会撤，这两处订阅要自己摘
            return () => {
                offScene?.();
                runtime?.off?.('EXTENSION_ADDED', onExtension);
            };
        }
    });
}
