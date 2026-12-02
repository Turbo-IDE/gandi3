import {installModule, uninstallPlugin} from '@/plugins/loader';
import type {PluginModule} from '@/plugins/types';
import * as objects from './objects';
import {installCollisionEditor} from './pages/collision/register.js';
import {installFxRigPage} from './pages/fx/register';
import {installEffectsRigPage} from '@/particles/rigPage';
import {installAnimationRigPage} from '@/animation/register';
import {openRigPage} from './rigSession';
import {stats} from './stats';
import {engine} from '@/vm/engine';
import {addMessages, getLocale, te} from '@/i18n';

/**
 * 给 VM 装进来的扩展一个把编辑器那半边也装上的口子。
 *
 * 引擎扩展是一个文件两边装：VM 的脚本加载器捡 `globalThis.tempExt` 拿积木；同一
 * 段脚本跑到最后会看一眼 `window.__gandi3Engine`，有就把面板、检查器分节这些
 * 交过来。脚本先于编辑器跑完的情况（理论上不会，但别赌）也接住：放进队列，
 * 编辑器起来了再装。
 *
 * 装进来的模块走的是插件系统同一条路（installModule），所以卸载、注册表、
 * 「装上了什么」那张卡全是现成的。url 记成 `engine:<id>`，不进「记住的插件」
 * 名单 —— 它跟着作品里的扩展走，不跟着浏览器走。
 */

/**
 * 探针和引擎运行时从这里读：撤销栈深度、版本号、计数器，以及绕过界面直接改数据的口子。
 * `version` 挂在顶层，host.js 的读缓存拿它当键。
 */
const debug = {
    undoDepth: objects.undoDepth,
    redoDepth: objects.redoDepth,
    undoLabel: objects.undoLabel,
    redoLabel: objects.redoLabel,
    history: objects.history,
    undo: objects.undoEngine,
    redo: objects.redoEngine,
    version: objects.version,
    storeVersion: objects.storeVersion,
    versionOf: objects.versionOf,
    listObjects: objects.listObjects,
    objectById: objects.objectById,
    currentObject: objects.currentObject,
    currentCostume: objects.currentCostume,
    pickObject: objects.pickObject,
    transaction: objects.transaction,
    beginBatch: objects.beginBatch,
    endBatch: objects.endBatch,
    cancelBatch: objects.cancelBatch,
    onChange: objects.onChange,
    runtimeObjectItems: objects.runtimeObjectItems,
    // 双粒度（造型覆盖组）：碰撞页和探针要用
    resolveItems: objects.resolveItems,
    peekResolved: objects.peekResolved,
    duplicateIds: objects.duplicateIds,
    ownCount: objects.ownCount,
    layerOfItem: objects.layerOfItem,
    rowOfItem: objects.rowOfItem,
    clearOwnItems: objects.clearOwnItems,
    moveItemToLayer: objects.moveItemToLayer,
    costumeScope: objects.costumeScope,
    runtimeObjectData: objects.runtimeObjectData,
    runtimeAnchor: objects.runtimeAnchor,
    /** 绕过写路径直接改了存档之后叫一声，编辑器才知道要重读。 */
    notify: objects.notifyExternal,
    reset: objects.reset,
    stats
};

interface EngineHook {
    install: (mod: PluginModule) => void;
    uninstall: (id: string) => void;
    ready: true;
    version: () => number;
    /** 扩展交自己界面上的字的译文（中文原文 → 译文）。 */
    addMessages: (locale: string, table: Record<string, string>) => void;
    /** 扩展自己拼出来的字（摘要、提示）在显示前问一句：现在这门语言怎么说。 */
    t: (text: string, params?: Record<string, string | number | null | undefined>) => string;
    locale: () => string;
    debug: typeof debug;
}

const w = window as unknown as {
    __gandi3Engine?: EngineHook;
    __gandi3EngineQueue?: PluginModule[];
    __gandi3EngineNotify?: (spriteId?: string) => void;
    __gandi3OpenRigPage?: (pluginId: string) => void;
};

/** 经这里装上的编辑器部分，按扩展 id 记着：扩展从作品里删掉时一起卸。 */
const engineModules = new Set<string>();

/** 模块上带着的译文表（`messages: {en: {…}}`）：先收下，它的界面画出来时才查得到。 */
const takeMessages = (mod: PluginModule): void => {
    const tables = (mod as {messages?: Record<string, Record<string, string>>}).messages;
    for (const code of Object.keys(tables ?? {})) {
        if (tables![code] && typeof tables![code] === 'object') {
            addMessages(code, tables![code]);
        }
    }
};

const install = (mod: PluginModule): void => {
    try {
        takeMessages(mod);
        installModule(mod, `engine:${mod.id}`, false);
        engineModules.add(mod.id);
    } catch (err) {
        console.error('[engine] 扩展的编辑器部分装载失败', mod.id, err);
    }
};

export const mountEngineHook = (): (() => void) => {
    w.__gandi3Engine = {
        install,
        uninstall: id => {
            engineModules.delete(id);
            uninstallPlugin(id, false);
        },
        ready: true,
        version: objects.version,
        addMessages,
        t: te,
        locale: getLocale,
        debug
    };
    w.__gandi3EngineNotify = objects.notifyExternal;
    // 扩展要装配编辑器翻到它那一页（积木栏的按钮、场景设置里的入口）
    w.__gandi3OpenRigPage = openRigPage;
    /*
     * 碰撞箱编辑器是**内置**的，不跟着扩展走：判定本来就在 VM 里，画碰撞箱也不该先让
     * 作者去装一个扩展。物理扩展只负责让这些形状动起来（刚体、关节、液体）。
     */
    const offCollision = installCollisionEditor();
    // 光照和粒子的装配分页合成宿主内置的「光与粒子」一页（它们注册时写 host: 'lighting' / 'particles'）
    const offFx = installFxRigPage();
    // 粒子编辑器在装配里单独一页「粒子效果」（粒子扩展装了才有）
    const offEffects = installEffectsRigPage();
    // 动画页是内置的（动画是 VM 的内置功能，同瓦片地图）
    const offAnimation = installAnimationRigPage();
    // 编辑器起来之前就跑过的脚本排在队里
    const queued = w.__gandi3EngineQueue ?? [];
    delete w.__gandi3EngineQueue;
    for (const mod of queued) {
        install(mod);
    }
    /*
     * 扩展从作品里删掉：它在 setup 里注册的面板、检查器分节、调试卡一起撤掉。
     * VM 发的是这个扩展的分类信息，id 就是扩展 id —— 编辑器部分约定用同一个 id 装。
     */
    const onDeleted = (info: {id?: string} | string): void => {
        const id = typeof info === 'string' ? info : info?.id;
        if (id && engineModules.delete(id)) {
            uninstallPlugin(id, false);
        }
    };
    engine.vm.on('EXTENSION_DELETED', onDeleted);
    return () => {
        engine.vm.off('EXTENSION_DELETED', onDeleted);
        offCollision();
        offFx();
        offEffects();
        offAnimation();
        delete w.__gandi3Engine;
        delete w.__gandi3EngineNotify;
        delete w.__gandi3OpenRigPage;
    };
};
