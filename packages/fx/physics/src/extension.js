import {PhysicsController} from './controller.js';
import {ID} from './config.js';
import {icon} from './icon.js';
import {physicsBlocks, physicsMethods} from './blocks.js';
import {createPhysicsRig, createWorldSync} from './rig.js';
import {agentInspectMethods} from './agent-inspect.js';

/* 引擎积木共用一族底色。 */
const ENGINE_COLOURS = {color1: '#0e9f9a', color2: '#0c8b87', color3: '#0a7774'};

/**
 * 物理扩展：VM 那一半。控制器是引擎，rig 把物体上的碰撞体和材质每帧同步进去，
 * 积木接到控制器上，事件从控制器派发成帽子。编辑器那一半在 editor.js。
 */
export class PhysicsExtension {
    constructor(runtime) {
        this.runtime = runtime;
        this.controller = new PhysicsController(runtime);
        // 「射线碰到的 [ ]」同一步里算过的结果
        this.rays = new Map();
        // 「拉一根绳」正在建的那几根：名字 → 两头和段数（同一根不重复建）
        this.placingRopes = new Map();
        // 积木拉出来的绳是照什么拉的：绳的 id → 两头和段数（同名同样再拉一次就不重拉）
        this.placedRopes = new Map();
        this.physicsRig = createPhysicsRig(runtime, this.controller);
        this.worldSync = createWorldSync(runtime, this.controller);
        // 积木建的东西是哪个场景的积木建的：`种类:id` → 场景 id（见 blocks.js 的 sceneSwitched）
        this.madeIn = new Map();
        // 控制器每步把世界事件交给 onEvent（它是一个属性，不是方法），这里翻成帽子
        this.controller.onEvent = event => this.dispatch(event);
        // 切到一个场景、场景从头开始：那个场景里积木留下的东西清掉
        const onSceneSwitched = () => this.sceneSwitched();
        runtime.on?.('SCENE_SWITCHED', onSceneSwitched);
        // 动画机的参数能直接读物理角色的状态（VM 的 engine/animation，参数来源 physics）
        const offAnimation = runtime.animation?.registerProvider?.('physics', target => this.animationState(target)) ?? null;
        const dispose = this.controller.dispose.bind(this.controller);
        this.controller.dispose = () => {
            runtime.off?.('SCENE_SWITCHED', onSceneSwitched);
            offAnimation?.();
            this.physicsRig.dispose();
            this.worldSync.dispose();
            dispose();
        };
    }

    /**
     * 给动画机的一只角色的状态。键和动画模板里参数的 `source.key` 一一对应，上线后只加不改。
     * 不是物理对象（还没建好、没开物理）返回 null，动画那边退回按位移算的读数。
     * @param {object} target 角色或克隆体
     * @returns {?object} 状态
     */
    animationState(target) {
        try {
            const e = this.controller.targets.get(target?.id);
            if (!e) return null;
            if (e.record?.config?.type === 'character') {
                const c = this.controller.characters,
                    s = c.state(e.id),
                    v = key => c.value(e.id, key);
                return {
                    grounded: Boolean(v('grounded')),
                    moving: Boolean(v('moving')),
                    // 速度和朝向相反：刹车、被推着往后滑
                    // 俯视角看朝向 x；平台跳跃的朝向 x 不更新，看 facing（跟着输入方向，±1）
                    reversing: s.vx * (s.faceX || s.facing || 0) < -1,
                    vx: s.vx,
                    vy: s.vy,
                    facing: s.facing,
                    face4: v('face4'),
                    faceX: s.faceX || 0,
                    faceY: s.faceY || 0,
                    inWater: Boolean(s.inWater),
                    climbing: Boolean(s.climb),
                    wallSliding: Boolean(s.wallSliding),
                    ceiling: Boolean(s.ceiling)
                };
            }
            return {grounded: Boolean(e.world?.onGround?.(e.id))};
        } catch {
            return null;
        }
    }

    getInfo() {
        const {blocks, menus} = physicsBlocks(this);
        return {
            id: ID,
            // 积木栏里的分类名；扩展库卡片上的全名在 index.js 的 l10n 里
            name: this.t('物理'),
            ...ENGINE_COLOURS,
            menuIconURI: icon,
            blockIconURI: icon,
            blocks,
            menus
        };
    }
}

Object.assign(PhysicsExtension.prototype, physicsMethods, agentInspectMethods);
