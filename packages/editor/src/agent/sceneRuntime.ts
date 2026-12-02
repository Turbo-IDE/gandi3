/**
 * 运行时场景控制（scene_runtime 工具）：只改运行器里的场景进程，不改作品文件。
 *
 * 动作 → VM 动词：
 *   start  startScene（默认后台，脚本照跑没有画面；background:false 顺带换前台）
 *   stop   stopScene（后台场景收回休眠；前台场景只停脚本）
 *   show   showScene（换前台，老前台继续在后台跑；目标必须已在场）
 *   pause / resume   pauseScene / resumeScene（只对在场的场景）
 *   set_input   setSceneReceivesInput（后台场景是否收键盘；enabled 缺省 true）
 *   switch   停旧场景 + 起新场景 + 换前台（可带 params，到了那边用「场景参数」取）
 *   restart  重开前台场景（给了后台场景就停了再起）；可带 params
 *   load / unload / unload_idle   装载 / 卸载 / 卸载全部闲置场景
 * VM 的拒绝原因一律映射成结构化错误码，不吞：
 *   E_SCENE_UNLOAD_FOREGROUND（前台场景）、E_SCENE_UNLOAD_ENTRY（入口场景）、E_SCENE_UNLOAD_EDITING（编辑器正在编辑它，
 *   只有 host-stage 会遇到；后台运行器里没人在编辑，会先把编辑场景挪到前台再卸）、E_SCENE_LOADING（正在加载）、
 *   E_SCENE_NOT_RUNNING（show / pause / resume 要求场景在场）、E_SCENE_LOAD_FAILED、E_SCENE_UNLOAD_FAILED、E_SCENE_PARAMS。
 * 每个动作返回动作后的 scenes 状态表。运行器此刻是暂停的：动作只改状态，帧要用 run（greenFlag:false）往前走。
 */
import {FileError} from './virtualFiles';
import {ensureSceneLoaded, foregroundScene, resolveScene, sceneBrief, sceneInfos, sceneTable, scenesSupported,
    type SceneInfo} from './sceneScope';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export const SCENE_ACTIONS = ['start', 'stop', 'show', 'pause', 'resume', 'set_input', 'switch', 'restart', 'load',
    'unload', 'unload_idle'] as const;
export type SceneAction = typeof SCENE_ACTIONS[number];

export interface SceneRuntimeArgs {
    action: SceneAction;
    scene?: string;
    /** start：true（缺省）= 后台起；false = 起来并换前台 */
    background?: boolean;
    /** switch / restart：随行场景参数（标量） */
    params?: Record<string, string | number | boolean>;
    /** set_input：后台场景是否收键盘（缺省 true） */
    enabled?: boolean;
}

const brief = (info: SceneInfo) => ({id: info.id, name: info.name});

/**
 * 临时把一个场景换成前台，跑完 `run`（截图）再原样还原：后台场景在场就 showScene；休眠的先进场（不发 hat）；已卸载的先装回来。
 * 还原 = 前台换回去、临时进场的收回休眠、临时装载的重新卸载，脚本、变量、线程都不动。
 * 换前台会清掉画笔层（全作品共享的一张），所以返回里 penLayerCleared 如实说明。换不过去 → E_SCENE_NOT_VISIBLE。
 */
export const withSceneForeground = async <T>(vm: Any, ref: string, run: () => Promise<T>): Promise<{value: T;
    scene: {id: string; name: string}; temporarilyShown: boolean; penLayerCleared?: boolean; backgroundScene?: boolean}> => {
    const info = resolveScene(vm, ref);
    const scene = brief(info);
    if (info.foreground) return {value: await run(), scene, temporarilyShown: false};
    const previous = foregroundScene(vm);
    const notVisible = (why: string): FileError => new FileError('E_SCENE_NOT_VISIBLE',
        `Scene ${JSON.stringify(info.name)} cannot be shown: ${why}`, undefined, {scene: {...scene, state: info.state}});
    let loaded = false;
    let entered = false;
    try {
        if (info.state === 'unloaded' || info.state === 'loading') {
            await ensureSceneLoaded(vm, info);
            loaded = true;
        }
        const now = sceneInfos(vm).find(item => item.id === info.id);
        if (!now) throw notVisible('it no longer exists');
        if (now.state === 'live') {
            if (!vm.showScene(info.id)) throw notVisible('showScene was refused');
        } else {
            vm.startScene(info.id, {background: false, fireHats: false});
            entered = true;
        }
        if (foregroundScene(vm)?.id !== info.id) throw notVisible('it did not become the foreground scene');
        const penUsed = (vm.runtime.ext_pen?._penSkinId ?? -1) >= 0;
        const value = await run();
        return {value, scene, temporarilyShown: true, ...(penUsed ? {penLayerCleared: true} : {}),
            ...(info.state === 'live' ? {backgroundScene: true} : {})};
    } finally {
        if (previous && foregroundScene(vm)?.id !== previous.id) vm.showScene(previous.id);
        if (entered) vm.stopScene(info.id);
        if (loaded) { try { vm.unloadScene(info.id); } catch { /* 留着装载状态也无妨 */ } }
    }
};

export const runSceneAction = async (vm: Any, args: SceneRuntimeArgs, options: {hostStage?: boolean} = {}):
Promise<Record<string, unknown>> => {
    const action = args.action;
    if (!SCENE_ACTIONS.includes(action)) throw new FileError('E_ARGS', `Unknown scene action ${JSON.stringify(action)}; ` +
        `use one of ${SCENE_ACTIONS.join(', ')}`);
    if (!scenesSupported(vm) || !sceneInfos(vm).length) throw new FileError('E_UNKNOWN_SCENE', 'This runner has no scenes');
    const needsScene = action !== 'unload_idle' && action !== 'restart';
    if (needsScene && args.scene === undefined) throw new FileError('E_ARGS', `Action ${action} needs scene`);
    if (args.params !== undefined && action !== 'switch' && action !== 'restart') {
        throw new FileError('E_SCENE_PARAMS', 'params only apply to switch and restart: a background start carries no ' +
            'parameters (the scene starts with an empty parameter object)');
    }
    const scenes = vm.runtime.scenes;
    const info = args.scene !== undefined ? resolveScene(vm, args.scene) : null;
    let changed = false;
    let reason: string | undefined;
    const extra: Record<string, unknown> = {};
    const setParams = (): void => {
        scenes.clearPendingParams();
        for (const [key, value] of Object.entries(args.params ?? {})) {
            if (!['string', 'number', 'boolean'].includes(typeof value)) {
                throw new FileError('E_SCENE_PARAMS', `Scene parameter ${JSON.stringify(key)} must be a string, number or boolean`);
            }
            scenes.setParam(key, String(value));
        }
    };
    const needLive = (scene: SceneInfo): void => {
        if (scene.state !== 'live') throw new FileError('E_SCENE_NOT_RUNNING', `Scene ${JSON.stringify(scene.name)} is ` +
            `${scene.state}, not running; ${action} needs a running scene (start it first${action === 'show' ? ', or use switch' : ''})`,
        undefined, {scene: {...brief(scene), state: scene.state}});
    };
    const refresh = (): SceneInfo => sceneInfos(vm).find(item => item.id === info!.id)!;

    switch (action) {
    case 'start': {
        await ensureSceneLoaded(vm, info!);
        const background = args.background !== false;
        const wasLive = refresh().state === 'live';
        vm.startScene(info!.id, {background});
        changed = true;
        if (wasLive) reason = 'already-running: only the "when scene starts" hats were fired again';
        break;
    }
    case 'stop': {
        if (info!.state !== 'live') { reason = 'not-running'; break; }
        changed = !!vm.stopScene(info!.id);
        break;
    }
    case 'show': {
        needLive(info!);
        if (info!.foreground) { reason = 'already-foreground'; break; }
        changed = !!vm.showScene(info!.id);
        break;
    }
    case 'pause': {
        needLive(info!);
        changed = !!vm.pauseScene(info!.id);
        if (!changed) reason = 'already-paused';
        break;
    }
    case 'resume': {
        needLive(info!);
        changed = !!vm.resumeScene(info!.id);
        if (!changed) reason = 'not-paused';
        break;
    }
    case 'set_input': {
        const enabled = args.enabled !== false;
        changed = !!vm.setSceneReceivesInput(info!.id, enabled);
        if (!changed) reason = info!.foreground ? 'the foreground scene always receives input' : 'unchanged';
        extra.receivesInput = refresh().receivesInput;
        break;
    }
    case 'switch': {
        if (info!.foreground) { reason = 'already-foreground (use restart to start it over)'; break; }
        await ensureSceneLoaded(vm, info!);
        setParams();
        const ok = !!scenes.switchTo(info!.id, {source: 'script', fireHats: true});
        if (!ok) scenes.clearPendingParams();
        changed = ok && foregroundScene(vm)?.id === info!.id;
        if (ok && !changed) reason = 'switch queued; it lands on the next frame';
        break;
    }
    case 'restart': {
        const target = info ?? foregroundScene(vm);
        if (!target) throw new FileError('E_UNKNOWN_SCENE', 'There is no foreground scene to restart');
        if (target.foreground) {
            setParams();
            changed = !!vm.restartScene();
            if (!changed) scenes.clearPendingParams();
        } else {
            if (args.params !== undefined) throw new FileError('E_SCENE_PARAMS',
                'params only apply when restarting the foreground scene');
            await ensureSceneLoaded(vm, target);
            if (target.state === 'live') vm.stopScene(target.id);
            vm.startScene(target.id);
            changed = true;
        }
        extra.scene = brief(target);
        break;
    }
    case 'load': {
        const was = info!.state;
        await ensureSceneLoaded(vm, info!);
        changed = was === 'unloaded' || was === 'loading';
        if (!changed) reason = 'already-loaded';
        break;
    }
    case 'unload': {
        if (info!.state === 'unloaded') { reason = 'already-unloaded'; break; }
        // 与 SceneManager.unloadScene 的拒绝条件同一个顺序，先自己判，错误码才稳定（VM 抛的是中文 Error）
        if (info!.state === 'loading') throw new FileError('E_SCENE_LOADING', `Scene ${JSON.stringify(info!.name)} is still ` +
            'loading; wait for it to finish before unloading', undefined, {scene: brief(info!)});
        if (info!.foreground) throw new FileError('E_SCENE_UNLOAD_FOREGROUND', `Scene ${JSON.stringify(info!.name)} is the ` +
            'foreground scene and cannot be unloaded; switch to another scene first', undefined, {scene: brief(info!)});
        // VM 的顺序是 加载中 → 前台 → 编辑 → 入口；后台运行器里没人在编辑，编辑只是被挪走，所以入口要在挪之前判
        if (info!.editing && options.hostStage) throw new FileError('E_SCENE_UNLOAD_EDITING', `Scene ${JSON.stringify(info!.name)} is the ` +
            'scene open in the editor and cannot be unloaded; switch the editor to another scene first', undefined,
        {scene: brief(info!)});
        if (info!.isEntry) throw new FileError('E_SCENE_UNLOAD_ENTRY', `Scene ${JSON.stringify(info!.name)} is the entry scene ` +
            'and can never be unloaded', undefined, {scene: brief(info!)});
        if (info!.editing) {
            // 后台运行器里没人在编辑：把「编辑场景」挪到前台，只是运行器自己的状态
            vm.followStageScene();
            extra.editingSceneMoved = true;
        }
        let ok: boolean;
        try { ok = !!vm.unloadScene(info!.id); } catch (error) {
            throw new FileError('E_SCENE_UNLOAD_FAILED', `Scene ${JSON.stringify(info!.name)} was not unloaded: ` +
                String((error as Error)?.message ?? error), undefined, {scene: brief(info!)});
        }
        if (!ok) throw new FileError('E_SCENE_UNLOAD_FAILED', `Scene ${JSON.stringify(info!.name)} was not unloaded ` +
            '(its snapshot failed, so it was left loaded)', undefined, {scene: brief(info!)});
        changed = true;
        break;
    }
    case 'unload_idle': {
        const count = vm.unloadIdleScenes();
        extra.unloaded = count;
        changed = count > 0;
        if (!changed) reason = 'no idle scene to unload (a scene is idle when it is dormant, has no threads, and is neither foreground, entry nor being edited)';
        break;
    }
    default: break;
    }
    return {action, ...(info && !extra.scene ? {scene: brief(info)} : {}), changed, ...(reason ? {reason} : {}), ...extra,
        foregroundScene: sceneBrief(foregroundScene(vm)), scenes: sceneTable(vm), runnerPaused: !!vm.runtime._paused,
        note: 'Scene actions change runner state only; frames advance with run (greenFlag:false).'};
};

/** 把 withSceneForeground 的说明字段从截图结果里挑出来，放进 view 的 describes。 */
export const pickSceneView = (shot: object): Record<string, unknown> => {
    const source = shot as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of ['scene', 'temporarilyShown', 'penLayerCleared', 'backgroundScene']) if (source[key] !== undefined) out[key] = source[key];
    return out;
};

/** scene_runtime 在 host-stage（用户眼前的编辑器舞台）上默认不开放：调用方必须明说 confirmHostStage:true。 */
export const requireHostStageConfirmation = (confirmHostStage: unknown): void => {
    if (confirmHostStage !== true) throw new FileError('E_SCENE_HOST_STAGE',
        'scene_runtime on runner "host-stage" changes the stage the user is looking at; use the background runner, ' +
        'or pass confirmHostStage:true to do it on purpose');
};
