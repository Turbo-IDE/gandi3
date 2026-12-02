import {engine} from '@/vm/engine';
import {DEFAULT_BACKDROP} from '@/vm/builtin';
import {STAGE_DEFAULT_FOLDERS} from '@/vm/tree';
import {toast} from '@/ui/toast';
import {pushUndoBarrier} from '@/blocks/undoBarrier';
import {getScenesSnapshot, setScenePending, type SceneSummary} from './useScenes';
import {copyThumbnail, refreshCurrentThumbnail} from './thumbnails';
import './menuLabels';
import {t, tm} from '@/i18n';
import {rememberSprite} from '@/trash/bin';
import {allowTakeOut} from '@/client/sourcePolicy';

/**
 * 场景的增删改切，给面板、顶栏切换器和快捷键共用。
 *
 * 薄薄一层，但编辑器对「新建一个场景」的定义写在这里：VM 只收一份完整的舞台
 * JSON，不收「请给我一个空场景」。出错一律 toast，调用方不必各自接。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const messageOf = (err: unknown): string =>
    (err instanceof Error ? err.message : String(err));

const fail = (err: unknown): void => {
    toast.error(messageOf(err));
};

export const listScenes = (): SceneSummary[] => getScenesSnapshot().scenes;

const sceneById = (id: string): SceneSummary | null =>
    listScenes().find(s => s.id === id) ?? null;

/**
 * 头一个场景的名字，VM 起的（scratch-vm 的 `DEFAULT_SCENE_NAME`）。
 *
 * 作品里没写 scenes 时 VM 就当它有这么一个场景，名字是写死的中文。它是**作品里的
 * 数据**，不是界面文案 —— 存进 .sb3、积木里「切换到场景」也按名字找它，所以不能改。
 * 但一个英文界面的用户新建作品就看见「主场景」也不对。
 *
 * 折中：**只有名字正好是这一个值时**，显示成译文（见 {@link sceneLabel}）。用户自己
 * 起的名字一个字都不动 —— 那才是真正危险的地方（有人把场景叫「删除」，套一层 t()
 * 就会显示成 Delete）。
 */
const VM_DEFAULT_SCENE_NAME = tm('主场景');

/**
 * 场景名显示出来的样子。
 *
 * 除了上面那一个特例，原样返回。
 */
export const sceneLabel = (name: string): string =>
    (name === VM_DEFAULT_SCENE_NAME ? t(VM_DEFAULT_SCENE_NAME) : name);

/** 第一个没被占用的「场景N」。N 从 2 起：隐式的第一个场景叫「主场景」。 */
const freeName = (stem: string): string => {
    const taken = new Set(listScenes().map(s => s.name));
    for (let n = 2; ; n++) {
        const name = `${stem}${n}`;
        if (!taken.has(name)) {
            return name;
        }
    }
};

/**
 * 新场景的舞台：跟新作品的一样空。
 *
 * 舞台级的四个设置（节奏、摄像头、语音语言）每个场景一份，照当前舞台抄 ——
 * 在一个开着摄像头的作品里新建场景，摄像头不该悄悄关掉。变量留空：全局变量是
 * 所有舞台共用的一张表，由 VM 在装入时接上。默认文件夹不照抄当前舞台：新场景就是新的。
 */
export const blankStage = (): Record<string, unknown> => {
    const stage: Any = engine.vm.runtime.getTargetForStage?.() ?? null;
    return {
        isStage: true,
        name: 'Stage',
        variables: {},
        lists: {},
        broadcasts: {},
        blocks: {},
        comments: {},
        currentCostume: 0,
        // 和新建作品的舞台一样：默认背景放在「背景」里；「声音」等第一次加声音时再建。
        gandi: {folders: [STAGE_DEFAULT_FOLDERS[0]], autoFolders: ['sound']},
        costumes: [{...DEFAULT_BACKDROP, folder: STAGE_DEFAULT_FOLDERS[0]}],
        sounds: [],
        volume: 100,
        layerOrder: 0,
        tempo: stage?.tempo ?? 60,
        videoTransparency: stage?.videoTransparency ?? 50,
        videoState: stage?.videoState ?? 'on',
        textToSpeechLanguage: stage?.textToSpeechLanguage ?? null
    };
};

/** 新建一个空场景并切过去；返回它的 id，失败返回 null。 */
export const addScene = async (): Promise<string | null> => {
    try {
        const id: string = await engine.vm.addScene(freeName(t('场景')), blankStage());
        engine.vm.switchScene(id);
        // 场景的增删改一律不进撤销栈，见 blocks/undoBarrier
        pushUndoBarrier(t('新建场景'));
        return id;
    } catch (err) {
        fail(err);
        return null;
    }
};

/** 入口场景；没有标记时就是第一个（VM 装载时也是这么兜的）。 */
const entryScene = (): SceneSummary | null => {
    const scenes = listScenes();
    return scenes.find(s => s.isEntry) ?? scenes[0] ?? null;
};

/**
 * 存成 .sb3 之前问一句：这个文件在别的编辑器里会缺东西。
 *
 * 场景挂在 project.json 的三个**非标准顶层键**上（`scenes` / `entryScene` /
 * `currentScene`）。sb3 的 schema 没有 `additionalProperties: false`，所以原版
 * Scratch 校验这个文件是**通过**的 —— 它不报错、不提示，就当成一个普通的单场景作品
 * 打开，只看得见入口场景；而它保存时是从零重写 project.json 的，那三个键从来没进过
 * 它的内存，连非入口场景独占的造型和声音都会被一起剪掉。
 *
 * 也就是说：**用户拿这个文件去别处转一圈再存回来，作品就只剩一个场景了，全程没有
 * 任何一个字提示过他。** 删一个场景我们都要确认（见 deleteScene），这一步丢得更多，
 * 更该问。
 *
 * 单场景作品一个字都不多说。
 * @return 用户要不要继续保存。
 */
export const confirmSaveLosesScenes = (): boolean => {
    const scenes = listScenes();
    if (scenes.length <= 1) {
        return true;
    }
    const entry = entryScene();
    const others = scenes.filter(s => s !== entry);
    // 场景多的时候只点名前三个，剩下的说个数 —— 一个对话框不该是一张名单
    const named = others.slice(0, 3).map(s => `「${s.name}」`).join('、');
    const list = others.length > 3 ? t('{named} 等', {named}) : named;
    // eslint-disable-next-line no-alert
    return window.confirm(
        t('这个作品有 {length} 个场景。不支持场景的编辑器（如 Scratch）打开后仅显示入口场景', {length: scenes.length}) +
        `「${entry?.name ?? ''}」，在那里保存会丢掉另外 ${others.length} 个：${list}。

继续保存？`
    );
};

/**
 * 把一个场景导出成 .sb3 存到本地。
 *
 * 导出的是一个标准 sb3：这个场景的舞台当作品舞台。所以它既能从这里导回来，也能直接
 * 丢进 Scratch 打开 —— 一个场景本来就是一个小作品。跨场景角色不在里面，它们属于整个
 * 作品，跟着走会在对面变成多余的副本。
 * @param id 场景 id
 * @param name 场景名，用来起文件名
 */
export const exportScene = async (id: string, name: string): Promise<void> => {
    if (!allowTakeOut()) {
        return;
    }
    try {
        const blob: Blob = await engine.vm.exportSceneSb3(id);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${(name || t('场景')).replace(/[\\/:*?"<>|]/g, '_')}.sb3`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        // 立刻 revoke 会让下载在某些浏览器上取不到内容，等一会儿再放
        window.setTimeout(() => URL.revokeObjectURL(url), 20000);
        toast.success(t('已导出「{name}」', {name}));
    } catch (err) {
        fail(err);
    }
};

/**
 * 从一个 .sb3 文件导入。
 *
 * `replaceId` 给了就换掉那个场景的内容（名字、顺序、入口身份都留着），不给就新建一个。
 * @param file 用户选的文件
 * @param replaceId 要被替换的场景；不给就新建
 * @returns 场景 id，失败返回 null
 */
export const importScene = async (file: File, replaceId?: string): Promise<string | null> => {
    try {
        const buffer = await file.arrayBuffer();
        const name = file.name.replace(/\.sb3$/i, '') || t('导入的场景');
        const id: string = await engine.vm.importSceneSb3(buffer, replaceId ? {replaceId} : {name});
        engine.vm.switchScene(id);
        // 内容换了，卡片上那张旧缩略图得重照一张；等一帧画出来再照。
        window.setTimeout(() => refreshCurrentThumbnail(), 400);
        toast.success(replaceId ? t('已替换为「{name}」的内容', {name}) : t('已导入「{name}」', {name}));
        pushUndoBarrier(replaceId ? t('替换场景内容') : t('导入场景'));
        return id;
    } catch (err) {
        fail(err);
        return null;
    }
};

/** 复制一个场景并切到副本；返回副本的 id，失败返回 null。 */
export const duplicateScene = async (id: string): Promise<string | null> => {
    try {
        const newId: string = await engine.vm.duplicateScene(id);
        copyThumbnail(id, newId);
        engine.vm.switchScene(newId);
        pushUndoBarrier(t('复制场景'));
        return newId;
    } catch (err) {
        fail(err);
        return null;
    }
};

/**
 * 问过用户之后删。
 *
 * `beforeRemove` 是给面板留的：确认之后、真删之前先让卡片退场，动画放完再叫
 * VM，列表更新时卡片已经不在了。
 */
export const deleteScene = async (
    id: string, beforeRemove?: () => Promise<void> | void, guard?: () => void
): Promise<boolean> => {
    guard?.();
    const scene = sceneById(id);
    if (!scene) {
        return false;
    }
    if (listScenes().length <= 1) {
        toast.warn('至少要保留一个场景');
        return false;
    }
    const n = scene.spriteCount;
    // eslint-disable-next-line no-alert
    if (!window.confirm(n > 0 ?
        t('删除场景「{name}」及其 {n} 个角色？此操作无法撤销。', {name: scene.name, n}) :
        t('删除场景「{name}」？此操作无法撤销。', {name: scene.name}))) {
        return false;
    }
    try {
        await beforeRemove?.();
        /*
         * 场景里的角色先收进回收站。
         *
         * 场景本身没法整个还原（它不只是一堆角色，还有场景变量、入口标记、顺序），
         * 但角色是删场景时真正丢掉的东西 —— 一个场景里可能攒着几十块脚本。收下来
         * 之后至少能一个一个捡回当前场景，不会因为点错一个 × 就全没了。
         */
        const rt = engine.vm.runtime as Any;
        const inside: Any[] = rt.scenes?.targetsOfScene?.(rt.scenes?.get?.(id)) ?? [];
        await Promise.all(inside
            .filter(target => target && !target.isStage)
            .map(target => rememberSprite(target.id)));
        guard?.();
        engine.vm.deleteScene(id);
        pushUndoBarrier(t('删除场景「{name}」', {name: scene.name}));
        return true;
    } catch (err) {
        fail(err);
        return false;
    }
};

/** 改名。空名不改；VM 拒绝重名时把它的话原样 toast 出来。 */
export const renameScene = (id: string, name: string): boolean => {
    const wanted = name.trim();
    if (!wanted) {
        return false;
    }
    if (sceneById(id)?.name === wanted) {
        return true;
    }
    try {
        engine.vm.renameScene(id, wanted);
        return true;
    } catch (err) {
        fail(err);
        return false;
    }
};

export const setEntryScene = (id: string): void => {
    try {
        engine.vm.setEntryScene(id);
    } catch (err) {
        fail(err);
    }
};

/**
 * 切到某个场景：舞台演它，编辑器也去它那儿。
 *
 * 用户明确说「我要去那儿」的那个动作（卡片、顶栏胶囊、菜单里的「切换到此场景」）才走这里。
 * 只想换一边的用 `editScene`（只换编辑）或 `showSceneOnly`（只换舞台）。
 */
export const switchScene = (id: string): void => {
    const snapshot = getScenesSnapshot();
    if (snapshot.currentId === id && snapshot.editingId === id) {
        return;
    }
    /*
     * 卸载态的场景要先装回来。
     *
     * 不先装的话「编辑器这一半」会被 VM 挡下来（编辑一个连 target 都没有的场景没有意义），
     * 弹一句用户看不懂的错。装载要几秒，期间卡片上的按钮转圈。
     */
    const scene = snapshot.scenes.find(s => s.id === id) ?? null;
    if (scene && !scene.loaded) {
        void loadAndSwitchScene(id);
        return;
    }
    try {
        // 舞台已经在演它了，那就只差编辑器这一半（积木刚把舞台切过去的情况）
        if (snapshot.currentId === id) {
            editScene(id);
            return;
        }
        engine.vm.switchScene(id);
        // 老 VM 没有编辑场景这个概念，switchScene 就已经把两边都带过去了
        editScene(id);
    } catch (err) {
        fail(err);
    }
};

/** 只换编辑器看的那个场景，舞台在演什么一点不动。 */
export const editScene = (id: string): void => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vm: any = engine.vm;
    if (typeof vm.setEditingScene !== 'function') {
        return;
    }
    try {
        vm.setEditingScene(id);
    } catch (err) {
        fail(err);
    }
};

/**
 * 只把舞台画面换成这个场景，不重开它、也不动编辑器。
 * 目标场景必须已经在场（先「运行（后台）」），否则 VM 什么都不做。
 */
export const showSceneOnly = (id: string): boolean => call('showScene', id);

/** 「跟过去」：把编辑器对齐到舞台正在演的那个场景。 */
export const followStage = (): void => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vm: any = engine.vm;
    try {
        if (typeof vm.followStageScene === 'function') {
            vm.followStageScene();
            return;
        }
        const {currentId} = getScenesSnapshot();
        if (currentId) {
            editScene(currentId);
        }
    } catch (err) {
        fail(err);
    }
};

/** 把场景放到列表里的第 newIndex 位（拿出来之后再数的下标）。 */
export const reorderScene = (id: string, newIndex: number): void => {
    const scenes = listScenes();
    const from = scenes.findIndex(s => s.id === id);
    const to = Math.max(0, Math.min(newIndex, scenes.length - 1));
    if (from < 0 || from === to) {
        return;
    }
    try {
        engine.vm.reorderScene(id, to);
    } catch (err) {
        fail(err);
    }
};

/** 往前或往后挪一位。 */
export const moveScene = (id: string, delta: 1 | -1): void => {
    const from = listScenes().findIndex(s => s.id === id);
    if (from < 0) {
        return;
    }
    reorderScene(id, from + delta);
};

/**
 * 从某个场景开始运行：切过去，然后按不回入口的绿旗。
 *
 * 先停再切：作品还在跑的时候切换会顺带触发「当场景开始」，而紧接着的绿旗又
 * 把一切停掉重来，那一下是白跑的，还可能闪一帧。
 */
export const runFromScene = (id: string): void => {
    try {
        engine.stopAll();
        if (getScenesSnapshot().currentId !== id) {
            engine.vm.switchScene(id);
        }
        engine.greenFlag({fromEntry: false});
    } catch (err) {
        fail(err);
    }
};

/* --- 进程：运行 / 暂停 / 停止 / 卸载 -------------------------------------- */

/*
 * 卡片上的小键和右键菜单是同一套动作，走的就是下面这几个函数。
 *
 * 每个动作都可能抛（卸载前台、卸载入口、场景不存在、正在切换），一律接住变成一句
 * 中文 toast，谁都不必再接一遍，也别让异常冒到控制台。
 */

/**
 * VM 上的进程方法，没有就退到 `runtime.scenes` 上找。
 *
 * `loadScene` / `unloadScene` / `unloadIdleScenes` 由另一轮实现，SceneManager 里已经
 * 有了，`vm.` 上那层转发还没补齐 —— 两处都没有就返回 null，调用方把那组按钮禁掉，
 * 不抛异常也不白屏。等那层补上了这里自动走 `vm.`。
 */
const sceneFn = (name: string): ((...args: Any[]) => Any) | null => {
    const vm: Any = engine.vm;
    if (typeof vm?.[name] === 'function') {
        return vm[name].bind(vm);
    }
    const manager: Any = vm?.runtime?.scenes;
    if (typeof manager?.[name] === 'function') {
        return manager[name].bind(manager);
    }
    return null;
};

/** 这个版本的引擎支不支持卸载那一组。 */
export const supportsUnload = (): boolean =>
    sceneFn('unloadScene') !== null && sceneFn('loadScene') !== null;

const call = (name: string, ...args: Any[]): boolean => {
    const fn = sceneFn(name);
    if (!fn) {
        toast.warn('这个版本的引擎还不支持这个动作');
        return false;
    }
    try {
        fn(...args);
        return true;
    } catch (err) {
        fail(err);
        return false;
    }
};

/** 在后台跑起来：脚本照跑、声音照响，但画的还是前台那个场景。 */
export const startSceneInBackground = (id: string): boolean =>
    call('startScene', id, {background: true});

export const pauseScene = (id: string): boolean => call('pauseScene', id);

export const resumeScene = (id: string): boolean => call('resumeScene', id);

/** 停：线程、克隆体、声音、气泡全收掉；不是前台的顺带收回休眠。 */
export const stopScene = (id: string): boolean => call('stopScene', id);

/** 卸载：VM 先快照再释放 target。前台和入口场景会抛，文案原样 toast 出来。 */
export const unloadScene = (id: string): boolean => call('unloadScene', id);

/*
 * 正在装的那几个场景。
 *
 * 按钮的 disabled 是 React 下一次渲染才生效的，而连点三下在同一个 tick 里 —— 光靠
 * 界面挡不住重复点。这里记住在飞的那份 Promise，第二次点直接搭上同一趟车。
 */
const loading = new Map<string, Promise<boolean>>();

/**
 * 装回来。几秒起步（耗时几乎全在资源解码），所以有 pending：期间按钮转圈、点不动。
 * @returns 装好了没有
 */
export const loadScene = (id: string): Promise<boolean> => {
    const inFlight = loading.get(id);
    if (inFlight) {
        return inFlight;
    }
    const fn = sceneFn('loadScene');
    if (!fn) {
        toast.warn('这个版本的引擎还不支持加载场景');
        return Promise.resolve(false);
    }
    setScenePending(id, true);
    const done = Promise.resolve(fn(id)).then(() => true, err => {
        fail(err);
        return false;
    }).finally(() => {
        loading.delete(id);
        setScenePending(id, false);
    });
    loading.set(id, done);
    return done;
};

/** 卸掉所有闲着的场景（不是前台、不是入口、休眠着、一条线程都没有）。 */
export const unloadIdleScenes = (): void => {
    const fn = sceneFn('unloadIdleScenes');
    if (!fn) {
        toast.warn('这个版本的引擎还不支持卸载场景');
        return;
    }
    try {
        const n = Number(fn()) || 0;
        if (n > 0) {
            toast.success(t('卸载了 {n} 个场景', {n}));
        } else {
            toast.info('没有可卸载的场景');
        }
    } catch (err) {
        fail(err);
    }
};

/** 卸载态的场景：先装回来再切过去。装载期间卡片和占位上的按钮都在转圈。 */
export const loadAndSwitchScene = async (id: string): Promise<void> => {
    const scene = sceneById(id);
    if (scene && !scene.loaded && !await loadScene(id)) {
        return;
    }
    switchScene(id);
};

/**
 * 卸载态的场景：先装回来，再**只把编辑器**挪过去。
 *
 * 休眠角色的面板占位走这条 —— 用户点它是想接着改那个角色，不是想动舞台
 * （作品可能正跑着别的场景）。
 */
export const loadAndEditScene = async (id: string): Promise<void> => {
    const scene = sceneById(id);
    if (scene && !scene.loaded && !await loadScene(id)) {
        return;
    }
    editScene(id);
};
