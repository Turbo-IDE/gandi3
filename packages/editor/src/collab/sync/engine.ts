/**
 * 同步引擎：VM（本地工作副本）⇄ Y.Doc（协作真相）。设计见 docs/collaboration/design.md §1。
 *
 * **本地 → 文档**：VM 的各种变更事件只当"哪里脏了"的信号，记下角色 id 和哪张表脏了；
 * 下一帧（拖动中则等松手）读 VM 当前状态、规范成记录、和文档比，只写不一样的那几条。
 * 不拦截具体写入口，所以全局积木、查找替换这类直接改 VM 积木表的路径也跑不掉。
 *
 * **文档 → 本地**：文档变了（别人写的）→ 记下受影响的角色和表 → 派生出该有的样子 →
 * 按实体给 VM 打补丁 → 通知面板增量刷新。打完补丁 VM 和文档一致，接下来的"本地 →
 * 文档"比出来是空的，所以没有回声。
 *
 * 两个方向共用一张脏表，同一帧里先应用远程再收集本地：远程先落地，本地的比较才是跟
 * 最新的文档比。
 */
import * as Y from 'yjs';
import {BlockRecord, deriveBlocks, detachedByLastDerive, recordsFromVm, sameRecord, stableJson} from '../model/blocks';
import {readBlocks, removeBlock, writeBlocks} from '../model/blockDoc';
import {ensureTarget, plain, roots, Roots, table, TargetTable, TARGET_TABLES, FORMAT_VERSION} from '../model/doc';
import {TilemapSync} from './tilemap';
import {
    CommentRecord,
    CostumeRecord,
    MOTION_KEYS,
    PropsRecord,
    readCodeFiles,
    readComments,
    readCostumes,
    readExtensionStorage,
    readFrames,
    readMotion,
    readProps,
    readSounds,
    readVariables,
    SoundRecord,
    VariableRecord
} from '../model/targets';
import {reorder, sortByOrder, spread} from '../model/order';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 自检发现、并按文档改回去的一处不一致。只带积木的形状（opcode、挂在哪），不带字段里的内容。 */
export interface DriftReport {
    kind: 'drift' | 'half-attached';
    target: string;
    counts: {onlyLocal: number; onlyDoc: number; differ: number};
    /** 各取前几块，够定位，不把整份积木表发出去 */
    onlyLocal: {id: string; op: unknown; p: unknown; s: unknown}[];
    onlyDoc: {id: string; op: unknown; p: unknown; s: unknown}[];
    differ: {id: string; local: {op: unknown; p: unknown; s: unknown}; doc: {op: unknown; p: unknown; s: unknown}}[];
    halfAttached: boolean;
    /** 距上一次本地收集、上一次远程落地各过了多久（毫秒），看是不是交错出来的 */
    sinceLocal: number | null;
    sinceRemote: number | null;
}

const DRIFT_SAMPLES = 6;
const shapeOf = (r: Any): {op: unknown; p: unknown; s: unknown} => ({op: r?.op, p: r?.p ?? null, s: r?.s ?? null});

/** 收集时遇到的"本地新写进文档的素材"：[角色, md5ext]。 */
type AssetSink = {push: (entry: [Any, string]) => unknown};

/** 本地写入的事务来源。UndoManager 只跟踪它。 */
export const LOCAL = Symbol('collab:local');
/** 同步引擎把远程状态落进 VM 时的标记，面板据此知道"这不是我改的"。 */
export const REMOTE_SOURCE = 'remote';
/**
 * 也是本地写入，但不进撤销栈：瓦片地图有自己的撤销，画的一笔不该被代码区的 Ctrl+Z 撤掉。
 */
export const LOCAL_QUIET = Symbol('collab:local-quiet');

type Part = TargetTable | 'props' | 'motion' | 'codeFiles' | 'ext' | 'tilemap' | 'values';

export interface EngineHooks {
    /** 正在拖积木 / 角色：本地收集要等一等。 */
    busy?: () => boolean;
    canEditSpriteProps?: () => boolean;
    canEditSceneMembership?: () => boolean;
    /** 积木、变量和积木页的编辑权限；造型等其它编辑权不能代替它。 */
    canEditBlocks?: () => boolean;
    /** 远程改动落到 VM 后，通知界面（积木面板增量刷新等）。 */
    afterRemote?: (changed: Map<string, Set<Part>>) => void;
    /** 需要按 md5 取资源（造型、声音）。 */
    loadCostume?: (target: Any, rec: CostumeRecord, id: string) => Promise<Any>;
    loadSound?: (target: Any, rec: SoundRecord, id: string) => Promise<Any>;
    /** 首次进入房间时，逐项报告已处理的造型和声音（含本地已有或无法加载的项）。 */
    onLoadProgress?: (loaded: number, total: number) => void;
    /** 远程要新建角色时，VM 里还没有它：给一个空壳角色。 */
    createTarget?: (id: string, props: PropsRecord) => Promise<Any>;
    deleteTarget?: (target: Any) => void;
    /** 本地新写进文档的资源（md5ext）要先上传。 */
    uploadAsset?: (target: Any, md5ext: string) => Promise<void>;
    /** 订阅本地积木页表的变化（返回退订）。 */
    onCodeFilesChanged?: (fn: () => void) => () => void;
    /** 角色的积木页表被远程换掉了。 */
    afterCodeFiles?: (targetId: string) => void;
    /** 角色的扩展存储被远程整份换掉了。 */
    afterExtensionStorage?: (targetId: string) => void;
    /** 编辑器自带、按 id 就能在本机找到地址的扩展（引擎扩展），返回本机地址。 */
    localExtensionURL?: (id: string) => string | null;
    /** 别人加了非内置扩展（任意 JS），本机装之前问一声。 */
    confirmExtensions?: (list: {id: string; url: string}[]) => Promise<boolean>;
    /**
     * 别人的改动落下来之后，有几串积木因为和别人同时修改接不上、被挪到了旁边（见 deriveBlocks）。
     * ids 是这次新挪出来的每一串的第一块。进房间那一次不报（作品本来就有的不合法结构）。
     */
    onDetached?: (targetId: string, ids: string[]) => void;
    log?: (...args: unknown[]) => void;
    /**
     * 自检把 VM 按文档改回去了（见 audit / repairHalfAttached）。修正让房间继续可用，但它说明同步层有一处
     * 没接住的改动：报给开发者，不能只修不说。
     */
    onDrift?: (report: DriftReport) => void;
}

const EMPTY: Record<string, never> = {};

export class SyncEngine {
    readonly doc: Y.Doc;
    readonly r: Roots;
    private vm: Any;
    private hooks: EngineHooks;
    /** 本地脏：targetId → 哪几部分 */
    private localDirty = new Map<string, Set<Part>>();
    /** 远程落地期间收到的积木事件：落完再判断是不是用户自己的改动 */
    private maybeLocal = new Set<string>();
    private localBlocksDuringApply = new Map<string, Map<string, BlockRecord | null>>();
    private localScenesDuringApply = new Map<string, PropsRecord['scene']>();
    private localTargetsDuringApply = new Set<string>();
    private localDeletedDuringApply = new Set<string>();
    private pendingLocalBlocks = new Map<string, Map<string, BlockRecord | null>>();
    /** 远程脏 */
    private remoteDirty = new Map<string, Set<Part>>();
    private remoteTargetsChanged = false;
    private unloadedSceneTargets = new Map<string, string[]>();
    private restoredSnapshotTargets = new Map<string, string>();
    private frame = 0;
    private applying = 0;
    private disposers: (() => void)[] = [];
    /** 造型 / 声音 / 角色的先后键缓存（VM 里没有地方放）。 */
    private fis = new Map<string, Record<string, string>>();
    private pendingAssets = new Map<string, Promise<void>>();
    private documentValues = new Map<string, Record<string, unknown>>();
    private destroyed = false;
    private initialAssets: {loaded: number; total: number} | null = null;
    readOnly = false;

    constructor (vm: Any, doc: Y.Doc, hooks: EngineHooks = {}) {
        this.vm = vm;
        this.doc = doc;
        this.r = roots(doc);
        this.hooks = hooks;
        this.tilemapSync = new TilemapSync(vm.runtime, id => this.noteTilemap(id));
    }

    private tilemapSync: TilemapSync;

    private get runtime (): Any {
        return this.vm.runtime;
    }

    /** 所有原始角色（含休眠场景）。 */
    allTargets (): Any[] {
        const rt = this.runtime;
        const list = rt.scenes?.allOriginalTargets ? rt.scenes.allOriginalTargets() : rt.targets;
        return list.filter((t: Any) => t.isOriginal !== false);
    }

    targetById (id: string): Any {
        const rt = this.runtime;
        return rt.getTargetById(id) ?? rt.scenes?.getTargetInAnyScene?.(id) ?? null;
    }

    /* ---- 播种：把当前作品写成文档 ---------------------------------------- */

    /**
     * 当前 VM 里的作品 → 一份完整文档。建房间时由所有者调一次。
     * 位置、造型、变量值这些编辑态取**此刻**的值。
     */
    seed (): void {
        this.doc.transact(() => {
            this.r.meta.set('formatVersion', FORMAT_VERSION);
            const targets = this.allTargets();
            const order = spread(targets.length);
            targets.forEach((t, i) => {
                const y = ensureTarget(this.r, t.id);
                const props = readProps(t, true);
                props.fi = order[i];
                y.set('props', props);
                this.writeTables(t, y, true);
            });
            this.writeMonitors();
            this.writeMeta();
        }, LOCAL);
        for (const t of this.allTargets()) {
            this.rebase(t);
            this.tilemapDirty.add(t.id);
        }
        this.collectTilemaps();
        this.rebaseList();
    }

    private writeTables (t: Any, y: Y.Map<Any>, withValues: boolean): void {
        writeBlocks(table(y, 'blocks'), recordsFromVm(t.blocks._blocks));
        this.writeTable(table(y, 'comments'), readComments(t));
        this.writeTable(table(y, 'frames'), readFrames(t));
        this.writeTable(table(y, 'variables'), this.mergeVariables(y, readVariables(t, withValues), withValues));
        this.writeTable(table(y, 'costumes'), readCostumes(t, this.orderFor(t, 'costumes', y)));
        this.writeTable(table(y, 'sounds'), readSounds(t, this.orderFor(t, 'sounds', y)));
        this.writeValue(y, 'codeFiles', readCodeFiles(t));
        this.writeValue(y, 'ext', readExtensionStorage(t));
        this.documentValues.set(t.id, valuesOf(plain<VariableRecord>(table(y, 'variables'))));
    }

    /** 变量值只在显式编辑时写：没带值的读数沿用文档里的旧值。 */
    private mergeVariables (y: Y.Map<Any>, now: Record<string, VariableRecord>, withValues: boolean): Record<string, VariableRecord> {
        if (withValues) {
            return now;
        }
        const old = plain<VariableRecord>(table(y, 'variables'));
        for (const id in now) {
            now[id].value = old[id] ? old[id].value : (this.liveValue(id) ?? null);
        }
        return now;
    }

    private liveValue (varId: string): Any {
        for (const t of this.allTargets()) {
            const v = t.variables?.[varId];
            if (v) {
                return Array.isArray(v.value) ? v.value.slice() : v.value;
            }
        }
        return undefined;
    }

    /** 表按 id 同步：删多余、写不同。 */
    private writeTable (m: Y.Map<Any>, want: Record<string, unknown>): void {
        m.forEach((_, k) => {
            if (!(k in want)) {
                m.delete(k);
            }
        });
        for (const k in want) {
            const cur = m.get(k);
            if (cur === undefined || !sameRecord(cur, want[k])) {
                m.set(k, want[k]);
            }
        }
    }

    private writeValue (y: Y.Map<Any>, key: string, value: unknown): void {
        const cur = y.get(key);
        if (value === null || value === undefined) {
            if (cur !== undefined) {
                y.delete(key);
            }
            return;
        }
        if (cur === undefined || !sameRecord(cur, value)) {
            y.set(key, value);
        }
    }

    private writeMonitors (): void {
        const want: Record<string, Any> = {};
        const state = this.runtime.getMonitorState?.();
        state?.forEach?.((m: Any, id: string) => {
            const rec = m.toJS ? m.toJS() : m;
            want[id] = {
                spriteName: rec.spriteName ?? null,
                targetId: rec.targetId ?? null,
                opcode: rec.opcode,
                params: rec.params ?? {},
                mode: rec.mode,
                visible: !!rec.visible,
                x: rec.x ?? 0,
                y: rec.y ?? 0,
                width: rec.width ?? 0,
                height: rec.height ?? 0,
                sliderMin: rec.sliderMin,
                sliderMax: rec.sliderMax,
                isDiscrete: rec.isDiscrete
            };
        });
        this.writeTable(this.r.monitors, want);
    }

    /**
     * 作品层面的东西：舞台尺寸、用到的扩展（id → 地址）。
     *
     * 扩展只加不减：一个人装了扩展，别人那边跟着装；卸载不同步（卸载要确认作品里没人在用，
     * 各端自己判断更稳）。非内置扩展是任意 JS，装之前要本机确认（评审 2.8），见 hooks.confirmExtensions。
     */
    private readMeta (): Record<string, unknown> {
        const rt = this.runtime;
        const em = rt.extensionManager;
        const urls: Record<string, string> = JSON.parse(JSON.stringify(em?.getExtensionURLs?.() ?? {}));
        const ids: string[] = [...(em?._loadedExtensions?.keys?.() ?? [])].sort();
        const out: Record<string, unknown> = {extensions: ids, extensionURLs: urls};
        out.stageSize = {width: rt.stageWidth, height: rt.stageHeight};
        return out;
    }

    private writeMeta (): void {
        const m = this.r.meta as unknown as Y.Map<Any>;
        const now = this.readMeta();
        for (const k in now) {
            this.writeValue(m, k, now[k]);
        }
    }

    private collectMeta (): void {
        const m = this.r.meta as unknown as Y.Map<Any>;
        const now = this.readMeta();
        const base = (this.getBase('__meta', 'all') ?? {}) as Record<string, unknown>;
        const nowIds = (now.extensions ?? []) as string[];
        const baseIds = new Set((base.extensions ?? []) as string[]);
        const added = nowIds.filter(id => !baseIds.has(id));
        if (added.length) {
            const doc = new Set((m.get('extensions') ?? []) as string[]);
            added.forEach(id => doc.add(id));
            this.writeValue(m, 'extensions', [...doc].sort());
            const urls = {...((m.get('extensionURLs') ?? {}) as Record<string, string>)};
            const nowUrls = now.extensionURLs as Record<string, string>;
            for (const id of added) {
                if (nowUrls[id]) {
                    urls[id] = nowUrls[id];
                }
            }
            this.writeValue(m, 'extensionURLs', urls);
        }
        if (stableJson(now.stageSize ?? null) !== stableJson(base.stageSize ?? null)) {
            this.writeValue(m, 'stageSize', now.stageSize ?? null);
        }
        this.setBase('__meta', 'all', now);
    }

    private async applyMeta (): Promise<void> {
        const m = this.r.meta as unknown as Y.Map<Any>;
        const size = m.get('stageSize');
        if (size && Number.isInteger(size.width) && Number.isInteger(size.height) &&
            size.width > 0 && size.width <= 4096 && size.height > 0 && size.height <= 4096 &&
            (size.width !== this.runtime.stageWidth || size.height !== this.runtime.stageHeight)) {
            this.vm.setStageSize(size.width, size.height);
        }
        const em = this.runtime.extensionManager;
        if (!em) {
            return;
        }
        const ids = (m.get('extensions') ?? []) as string[];
        const urls = {...((m.get('extensionURLs') ?? {}) as Record<string, string>)};
        const missing = ids.filter(id => !em.isExtensionLoaded(id));
        if (!missing.length) {
            return;
        }
        /*
         * 编辑器自带的扩展（光照 / 粒子 / 物理这类随编辑器发的）用本机的地址装：文档里记的是
         * 对方那台机器上的绝对地址（可能是 localhost 或别的部署），照抄会装不上。
         * 这些不是"别人的任意代码"，不用问。
         */
        const local = this.hooks.localExtensionURL;
        for (const id of missing) {
            const mine = local?.(id);
            if (mine) {
                urls[id] = mine;
            }
        }
        const external = missing.filter(id => urls[id] && !em.isBuiltinExtension?.(id) && !local?.(id));
        const allowed = external.length && this.hooks.confirmExtensions
            ? await this.hooks.confirmExtensions(external.map(id => ({id, url: urls[id]})))
            : true;
        for (const id of missing) {
            try {
                if (urls[id] && !em.isBuiltinExtension?.(id)) {
                    if (allowed) {
                        await em.loadExtensionURL(urls[id]);
                    }
                } else if (em.isBuiltinExtension?.(id)) {
                    em.loadExtensionIdSync(id);
                } else {
                    await em.loadExtensionURL(id);
                }
            } catch (e) {
                this.hooks.log?.('[collab] extension', id, e);
            }
        }
    }
    /** 造型 / 声音 / 角色列表的先后键：尽量沿用文档里已有的。 */
    private orderFor (t: Any, kind: 'costumes' | 'sounds', y: Y.Map<Any>): string[] {
        const list: Any[] = kind === 'costumes' ? (t.getCostumes?.() ?? []) : (t.getSounds?.() ?? t.sprite?.sounds ?? []);
        const existing = plain<{fi?: string}>(table(y, kind));
        const current: Record<string, string | undefined> = {};
        for (const item of list) {
            current[item.id] = existing[item.id]?.fi;
        }
        const ids = list.map(item => item.id);
        const changes = reorder(ids, current);
        return ids.map(id => changes[id] ?? current[id]!);
    }

    /* ---- 连接 ------------------------------------------------------------ */

    /**
     * 开始双向同步。文档应已从服务端拿到（`whenSynced`）。
     * 先把文档整份落进 VM，再开始听两边。
     */
    async start (): Promise<void> {
        await this.applyAll();
        const rt = this.runtime;
        if (rt.scenes) {
            const setScenes = this.vm.setSpriteScenes;
            const moveScene = this.vm.moveSpriteToScene;
            const copyScene = this.vm.copySpriteToScene;
            const capture = (id: string): void => {
                if (!this.applying || this.readOnly || (this.hooks.canEditSceneMembership?.() === false &&
                    this.hooks.canEditSpriteProps?.() === false)) return;
                const target = this.targetById(id);
                if (target && !target.isStage) this.localScenesDuringApply.set(id, readProps(target, false).scene);
            };
            this.vm.setSpriteScenes = (id: string, spec: Any): Any => {
                const result = setScenes.call(this.vm, id, spec);
                if (result) capture(id);
                return result;
            };
            this.vm.moveSpriteToScene = (id: string, sceneId: string): Any => {
                const result = moveScene.call(this.vm, id, sceneId);
                capture(id);
                return result;
            };
            this.vm.copySpriteToScene = async (id: string, sceneId: string): Promise<string> => {
                const copiedId = await copyScene.call(this.vm, id, sceneId);
                if (this.applying && !this.readOnly && this.hooks.canEditSpriteProps?.() !== false) {
                    this.localTargetsDuringApply.add(copiedId);
                }
                return copiedId;
            };
            this.disposers.push(() => {
                this.vm.setSpriteScenes = setScenes;
                this.vm.moveSpriteToScene = moveScene;
                this.vm.copySpriteToScene = copyScene;
            });
        }
        const on = (emitter: Any, ev: string, fn: (...a: Any[]) => void): void => {
            emitter.on(ev, fn);
            this.disposers.push(() => emitter.off(ev, fn));
        };
        const loadedScenes = new Set<string>(rt.scenes?.list?.()
            .filter((scene: Any) => scene.loaded).map((scene: Any) => scene.id) ?? []);
        for (const scene of rt.scenes?.scenes ?? []) {
            if (scene.state === 'unloaded' && Array.isArray(scene.targetIds)) {
                this.unloadedSceneTargets.set(scene.id, scene.targetIds.slice());
            }
        }
        if (rt.scenes) {
            const previous = rt.scenes.exportUnloadedScene;
            const previousAssets = rt.scenes.prepareCollaborativeAssets;
            const previousScene = rt.scenes.prepareCollaborativeScene;
            const previousRequired = rt.scenes.requiredCollaborativeAssets;
            const project = (scene: Any, snapshot: Any, serializeTarget: (target: Any, extensions: Set<string>, saveVarId: boolean) => Any,
                extensions: Set<string>): Any => this.exportUnloadedScene(scene, snapshot, serializeTarget, extensions);
            const prepareAssets = (): Promise<void> => this.prepareUnloadedAssets();
            const prepareScene = async (sceneId: string): Promise<void> => {
                await this.prepareUnloadedAssets(sceneId);
                this.syncUnloadedSceneVars();
            };
            const requiredAssets = (): string[] => this.requiredUnloadedAssets();
            rt.scenes.exportUnloadedScene = project;
            rt.scenes.prepareCollaborativeAssets = prepareAssets;
            rt.scenes.prepareCollaborativeScene = prepareScene;
            rt.scenes.requiredCollaborativeAssets = requiredAssets;
            this.disposers.push(() => {
                if (rt.scenes.exportUnloadedScene === project) rt.scenes.exportUnloadedScene = previous;
                if (rt.scenes.prepareCollaborativeAssets === prepareAssets) rt.scenes.prepareCollaborativeAssets = previousAssets;
                if (rt.scenes.prepareCollaborativeScene === prepareScene) rt.scenes.prepareCollaborativeScene = previousScene;
                if (rt.scenes.requiredCollaborativeAssets === requiredAssets) rt.scenes.requiredCollaborativeAssets = previousRequired;
            });
        }
        on(rt, 'SCENE_STATE_UPDATE', () => {
            const now = rt.scenes?.list?.() ?? [];
            const restored = now.some((scene: Any) => scene.loaded && !loadedScenes.has(scene.id));
            const sceneIds = new Set<string>();
            for (const scene of rt.scenes?.scenes ?? []) {
                sceneIds.add(scene.id);
                if (scene.state === 'unloaded' && Array.isArray(scene.targetIds)) {
                    this.unloadedSceneTargets.set(scene.id, scene.targetIds.slice());
                } else if (scene.state !== 'loading' && !loadedScenes.has(scene.id)) {
                    for (const id of this.unloadedSceneTargets.get(scene.id) ?? []) {
                        this.restoredSnapshotTargets.set(id, scene.id);
                    }
                    this.unloadedSceneTargets.delete(scene.id);
                }
            }
            for (const id of this.unloadedSceneTargets.keys()) {
                if (!sceneIds.has(id)) this.unloadedSceneTargets.delete(id);
            }
            loadedScenes.clear();
            now.filter((scene: Any) => scene.loaded).forEach((scene: Any) => loadedScenes.add(scene.id));
            if (restored) {
                this.resyncTargets();
            }
        });
        const mark = (id: string | null | undefined, ...parts: Part[]): void => {
            if (!id) {
                return;
            }
            if (this.applying) {
                /*
                 * 远程落地期间的积木事件多半是落地自己的回声，但落地中间有 await（装造型 / 声音），
                 * 用户这时松手落下的一块也会走到这里。先记着，落完之后拿 VM 和文档一比才知道是哪种
                 * （见 applyRemote 末尾）。
                 */
                if (parts.includes('blocks')) {
                    this.maybeLocal.add(id);
                }
                const otherParts = parts.filter(part => part !== 'blocks');
                if (otherParts.length) {
                    this.markLocal(id, otherParts);
                }
                return;
            }
            this.markLocal(id, parts);
        };
        on(rt, 'TARGET_BLOCKS_CHANGED', (id: string, change: Any) => {
            if (this.hooks.canEditBlocks?.() === false || change?.[0] === REMOTE_SOURCE) {
                return;
            }
            this.blockEventThisTurn = true;
            queueMicrotask(() => { this.blockEventThisTurn = false; });
            if (change?.[0] === 'update' && change[1] && typeof change[1] === 'object') {
                const target = this.targetById(id);
                if (target) {
                    const current = recordsFromVm(target.blocks._blocks);
                    const snapshots = this.applying ? this.localBlocksDuringApply : this.pendingLocalBlocks;
                    let pending = snapshots.get(id);
                    if (!pending) {
                        pending = new Map();
                        snapshots.set(id, pending);
                    }
                    for (const blockId of Object.keys(change[1])) {
                        pending.set(blockId, current[blockId] ?? null);
                    }
                }
            }
            mark(id, 'blocks');
            if (change?.[0] !== 'update' || Object.values(change[1] ?? {}).some(value =>
                Object.keys(value as object).some(key => key.includes('mutation')))) {
                this.markAllBlocksSoon();
            }
        });
        on(rt, 'TARGET_COMMENTS_CHANGED', (id: string) => mark(id, 'comments', 'blocks'));
        on(rt, 'TARGET_FRAMES_CHANGED', (id: string) => mark(id, 'frames'));
        on(rt, 'TARGET_VARIABLES_CHANGED', (id: string) => {
            mark(id, 'variables');
            // 舞台变量也可能改到 VM 里其它角色
            mark(this.runtime.getTargetForStage?.()?.id, 'variables');
        });
        on(rt, 'TARGET_COSTUME_CHANGED', (id: string) => mark(id, 'costumes', 'motion'));
        on(rt, 'SOUNDS_CHANGED', (id: string) => mark(id, 'sounds'));
        on(rt, 'TARGET_SIMPLE_PROPERTY_CHANGED', (data: Any) => {
            for (const [id] of Array.isArray(data) ? data : []) {
                mark(id, 'props');
            }
        });
        on(rt, 'TARGETS_INDEX_CHANGED', () => this.markAllLocal('props'));
        on(rt, 'MONITORS_CHANGED', () => mark('__monitors', 'props'));
        on(rt, 'EXTENSION_ADDED', () => mark('__meta', 'props'));
        on(rt, 'STAGE_SIZE_CHANGED', () => mark('__meta', 'props'));
        on(rt, 'SCENES_UPDATE', () => this.resyncTargets());
        // Agent edits can target a nonfocused sprite; never infer code-page ownership from editingTarget.
        on(rt, 'CODE_FILES_CHANGED', (targetId: string) => mark(targetId, 'codeFiles'));
        // 积木页 / 文件夹的增删改名只改 target.codeFiles，不发 VM 事件：编辑器那边的订阅告诉我们
        const offCodeFiles = this.hooks.onCodeFilesChanged?.(() => {
            if (!this.applying) {
                this.markAllLocal('codeFiles');
            }
        });
        if (offCodeFiles) {
            this.disposers.push(offCodeFiles);
        }
        // 其余说不清改了什么的：角色增删、改名、造型/声音增删、代码文件……
        on(this.vm, 'targetsUpdate', () => this.markTargetsList());
        on(this.vm, 'DELETE_SPRITE', (id: string) => {
            if (this.applying && !this.readOnly && this.hooks.canEditSpriteProps?.() !== false && this.r.targets.has(id)) {
                this.localDeletedDuringApply.add(id);
            }
        });
        on(rt, 'PROJECT_CHANGED', () => {
            if (this.applying || this.blockEventThisTurn) {
                return;
            }
            this.markEditing();
            // 全局积木、查找替换、跨角色批量改会直接写别的角色的积木表，不一定发那个角色的事件：
            // 停手后把所有角色的积木复查一遍（和底比，没变的不写）
            this.markAllBlocksSoon();
        });
        this.doc.on('afterTransaction', this.onDocTransaction);
        this.disposers.push(() => this.doc.off('afterTransaction', this.onDocTransaction));
        // 瓦片地图：画的每一笔、改的每一处都马上写出去
        const onTilemap = (e: Any): void => {
            const target = e?.sprite?.clones?.find((c: Any) => c.isOriginal);
            if (target && !e.remote) {
                this.noteTilemap(target.id);
            }
        };
        rt.on('TILEMAP_CHANGED', onTilemap);
        this.disposers.push(() => rt.off('TILEMAP_CHANGED', onTilemap));
        this.reportDetached = true;
    }

    /** 进房间的整份落地完成之后才报「积木被挪到旁边」（见 onDetached）。 */
    private reportDetached = false;
    /** 每个角色上一次派生挪到旁边的积木：同一批只报一次。 */
    private detachedSeen = new Map<string, Set<string>>();

    private noteDetached (t: Any): void {
        const tid = t.originalTargetId ?? t.id;
        const now = new Set(detachedByLastDerive().keys());
        const seen = this.detachedSeen.get(tid) ?? new Set<string>();
        this.detachedSeen.set(tid, now);
        if (!this.reportDetached) {
            return;
        }
        const fresh = [...now].filter(id => !seen.has(id));
        if (fresh.length) {
            this.hooks.onDetached?.(tid, fresh);
        }
    }

    private offlineAssetGuard: (() => string[]) | null = null;

    syncUnloadedSceneVars (): void {
        const scenes = this.runtime.scenes;
        const ids = this.r.scenes.get('_sceneVars');
        if (!scenes || !Array.isArray(ids)) return;
        for (const scene of scenes.scenes ?? []) {
            if (scene.state !== 'unloaded' || typeof scene.json !== 'string') continue;
            let stageId: string | null = null;
            let variables: Record<string, VariableRecord> | null = null;
            this.r.targets.forEach((record, id) => {
                const props = record.get('props') as PropsRecord | undefined;
                if (props?.isStage && props.scene === scene.id) {
                    stageId = id;
                    variables = plain<VariableRecord>(record.get('variables'));
                }
            });
            if (!stageId || !variables) continue;
            const owned = new Map<string, Any>();
            for (const id of ids) {
                const variable = (variables as Record<string, VariableRecord>)[id];
                if (!variable) continue;
                owned.set(id, variable.value ?? scene.sceneVarValues?.get(id) ?? (variable.type === 'list' ? [] : 0));
                scenes._rememberSceneVarShape?.({id, name: variable.name, type: variable.type, targetId: stageId});
            }
            scene.sceneVarValues = owned;
        }
    }

    materializeUnloadedScenes (): void {
        const scenes = this.runtime.scenes;
        if (!scenes?.exportUnloadedScene) return;
        this.syncUnloadedSceneVars();
        const project = JSON.parse(this.vm.toJSON());
        const pending = (scenes.scenes ?? [])
            .filter((scene: Any) => scene.state === 'unloaded' && typeof scene.json === 'string')
            .map((scene: Any) => {
                const exported = project.scenes?.find((item: Any) => item.id === scene.id);
                if (!Array.isArray(exported?.targets)) throw new Error('unloaded scene serialization incomplete');
                return {scene, exported};
            });
        const requiredByScene = new WeakMap<Any, string[]>();
        for (const {scene, exported} of pending) {
            scene.json = JSON.stringify(exported);
            scene.targetIds = exported.targets.map((target: Any) => target.id);
            scene.summary = {
                spriteCount: exported.targets.filter((target: Any) => !target.isStage).length,
                targets: exported.targets.map((target: Any) => ({
                    id: target.id, name: target.name, isStage: !!target.isStage
                }))
            };
            requiredByScene.set(scene, exported.targets.flatMap((target: Any) => [
                ...(target.costumes ?? []).map((costume: Any) => costume.md5ext),
                ...(target.sounds ?? []).map((sound: Any) => sound.md5ext)
            ]).filter(Boolean));
        }
        this.offlineAssetGuard = pending.length ? () => (scenes.scenes ?? [])
            .flatMap((scene: Any) => requiredByScene.get(scene) ?? []) : null;
    }

    stop (): void {
        try {
            this.materializeUnloadedScenes();
        } catch (error) {
            this.hooks.log?.('[collab] could not materialize unloaded scenes', error);
        }
        this.destroyed = true;
        cancelAnimationFrame(this.frame);
        window.clearTimeout(this.auditTimer);
        this.disposers.forEach(fn => fn());
        this.disposers = [];
        if (this.offlineAssetGuard) this.runtime.scenes.requiredCollaborativeAssets = this.offlineAssetGuard;
    }

    private exportUnloadedScene (
        scene: Any,
        snapshot: Any,
        serializeTarget: (target: Any, extensions: Set<string>, saveVarId: boolean) => Any,
        extensions: Set<string>
    ): Any {
        const existing = new Map<string, Any>();
        (snapshot.targets ?? []).forEach((target: Any, index: number) => {
            const id = scene.targetIds?.[index] ?? target.id;
            if (id) existing.set(id, target);
        });
        const targets: {id: string; props: PropsRecord; record: Y.Map<Any>}[] = [];
        this.r.targets.forEach((record, id) => {
            const props = record.get('props') as PropsRecord | undefined;
            if (props && props.scene === scene.id) targets.push({id, props, record});
        });
        targets.sort((left, right) => Number(right.props.isStage) - Number(left.props.isStage) ||
            String(left.props.fi ?? '').localeCompare(String(right.props.fi ?? '')));
        if (!targets.some(({props}) => props.isStage)) return snapshot;
        const projected = targets.map(({id, props, record}, index) => {
            const original = existing.get(id);
            const target = original ? {...original} : {
                isStage: props.isStage, name: props.name, variables: {}, lists: {}, broadcasts: {},
                comments: {}, costumes: [], sounds: [], volume: 100,
                visible: true, x: 0, y: 0, size: 100, direction: 90,
                draggable: false, rotationStyle: 'all around'
            };
            target.id = id;
            target.name = props.isStage ? 'Stage' : props.name;
            target.isStage = props.isStage;
            target.layerOrder = props.isStage ? 0 : index;
            const blocks = record.get('blocks') as Y.Map<Any> | undefined;
            target.blocks = deriveBlocks(readBlocks(blocks));
            target.comments = plain<CommentRecord>(record.get('comments'));
            const frames = plain<Any>(record.get('frames'));
            target.frames = Object.fromEntries(Object.entries(frames).map(([frameId, frame]) =>
                [frameId, {id: frameId, ...frame}]));
            const costumes = sortByOrder(Object.entries(plain<CostumeRecord>(record.get('costumes'))));
            target.costumes = costumes.map(([costumeId, costume]) => ({
                id: costumeId, name: costume.name, assetId: costume.assetId,
                md5ext: costume.md5ext, dataFormat: costume.dataFormat,
                bitmapResolution: costume.bitmapResolution, rotationCenterX: costume.rotationCenterX,
                rotationCenterY: costume.rotationCenterY, libraryId: costume.libraryId,
                ...(costume.folder ? {folder: costume.folder} : {})
            }));
            target.currentCostume = Math.max(0, costumes.findIndex(([costumeId]) => costumeId === props.currentCostume));
            target.sounds = sortByOrder(Object.entries(plain<SoundRecord>(record.get('sounds'))))
                .map(([soundId, sound]) => ({
                    id: soundId, name: sound.name, assetId: sound.assetId,
                    md5ext: sound.md5ext, dataFormat: sound.dataFormat,
                    format: sound.format, rate: sound.rate, sampleCount: sound.sampleCount,
                    libraryId: sound.libraryId,
                    ...(sound.folder ? {folder: sound.folder} : {})
                }));
            const hasOrder = Boolean(props.order && Object.keys(props.order).length);
            const hasStyles = Boolean(props.folderStyles && Object.keys(props.folderStyles).length);
            if (props.folder || props.folders?.length || props.autoFolders?.length || hasOrder || hasStyles) {
                target.gandi = {
                    ...(props.folder ? {folder: props.folder} : {}),
                    ...(props.folders?.length ? {folders: props.folders} : {}),
                    ...(props.autoFolders?.length ? {autoFolders: props.autoFolders} : {}),
                    ...(hasOrder ? {order: props.order} : {}),
                    ...(hasStyles ? {folderStyles: props.folderStyles} : {})
                };
            }
            const variables = plain<VariableRecord>(record.get('variables'));
            const sceneVariables = this.r.scenes.get('_sceneVars');
            const values = props.isStage ? new Set<string>(Array.isArray(sceneVariables) ? sceneVariables : [
                ...Object.keys(original?.variables ?? {}), ...Object.keys(original?.lists ?? {}),
                ...Object.keys(original?.broadcasts ?? {})
            ]) : null;
            target.variables = {};
            target.lists = {};
            target.broadcasts = {};
            for (const [variableId, variable] of Object.entries(variables)) {
                if (values && !values.has(variableId)) continue;
                if (variable.type === 'broadcast_msg') {
                    target.broadcasts[variableId] = variable.name;
                    continue;
                }
                const list = variable.type === 'list';
                const previous = (list ? original?.lists : original?.variables)?.[variableId]?.[1];
                const value = variable.value ?? previous ?? (list ? [] : 0);
                (list ? target.lists : target.variables)[variableId] =
                    variable.isCloud ? [variable.name, value, true] : [variable.name, value];
            }
            if (!props.isStage) {
                for (const key of ['visible', 'x', 'y', 'size', 'direction', 'draggable', 'rotationStyle'] as const) {
                    if (props[key] !== undefined) target[key] = props[key];
                }
            }
            if (props.volume !== undefined) target.volume = props.volume;
            const variablesForVm: Record<string, Any> = {};
            for (const [variableId, [name, value, isCloud]] of Object.entries(target.variables) as [string, Any[]][]) {
                variablesForVm[variableId] = {id: variableId, name, value, type: '', isCloud};
            }
            for (const [variableId, [name, value, isCloud]] of Object.entries(target.lists) as [string, Any[]][]) {
                variablesForVm[variableId] = {id: variableId, name, value, type: 'list', isCloud};
            }
            for (const [variableId, name] of Object.entries(target.broadcasts)) {
                variablesForVm[variableId] = {id: variableId, name, value: name, type: 'broadcast_msg'};
            }
            target.variables = variablesForVm;
            target.costumes = target.costumes.map((costume: Any) => ({...costume, md5: costume.md5ext}));
            target.sounds = target.sounds.map((sound: Any) => ({...sound, md5: sound.md5ext}));
            const codeFiles = record.get('codeFiles');
            if (codeFiles) target.codeFiles = codeFiles;
            const gandi = original?.gandi ?? {};
            target.stretch = props.stretch ?? gandi.stretch;
            target.rotationCenterOffset = props.rotationCenterOffset ?? gandi.rotationCenterOffset;
            target.bubbleStyle = props.bubbleStyle ?? gandi.bubbleStyle;
            target.interpolationSetting = props.interpolationMode ?? original?.interpolationMode;
            target.interpolationToleranceSetting = props.interpolationTolerance ?? original?.interpolationTolerance;
            for (const key of ['tempo', 'videoTransparency', 'videoState', 'textToSpeechLanguage'] as const) {
                if (props[key] !== undefined) target[key] = props[key];
            }
            const serialized = serializeTarget(target, extensions, true);
            const extensionStorage = record.get('ext');
            if (extensionStorage) serialized.extensionStorage = extensionStorage;
            const tilemap = this.tilemapSync.snapshot(record) ?? original?.gandi?.tilemap;
            if (tilemap) serialized.gandi = {...(serialized.gandi ?? {}), tilemap};
            return serialized;
        });
        const targetIds = new Set(targets.map(({id}) => id));
        const xOffset = (this.runtime.stageWidth - 480) / 2;
        const yOffset = (this.runtime.stageHeight - 360) / 2;
        const monitors: Any[] = [];
        this.r.monitors.forEach((monitor, id) => {
            if (!targetIds.has(monitor.targetId)) return;
            const serialized: Any = {
                id, mode: monitor.mode, opcode: monitor.opcode, params: monitor.params,
                spriteName: monitor.spriteName, value: monitor.mode === 'list' ? [] : 0,
                width: monitor.width, height: monitor.height,
                x: monitor.x - xOffset, y: monitor.y - yOffset, visible: monitor.visible
            };
            if (monitor.mode !== 'list') {
                serialized.sliderMin = monitor.sliderMin;
                serialized.sliderMax = monitor.sliderMax;
                serialized.isDiscrete = monitor.isDiscrete;
            }
            monitors.push(serialized);
        });
        return {...snapshot, targets: projected, monitors};
    }

    async prepareUnloadedAssets (sceneId?: string): Promise<void> {
        for (const scene of this.runtime.scenes?.scenes ?? []) {
            if (sceneId && scene.id !== sceneId) continue;
            if (scene.state !== 'unloaded' || typeof scene.json !== 'string') continue;
            if (!(scene.assets instanceof Map)) scene.assets = new Map();
            for (const record of this.r.targets.values()) {
                const props = record.get('props') as PropsRecord | undefined;
                if (props?.scene !== scene.id) continue;
                for (const [costumeId, costume] of Object.entries(plain<CostumeRecord>(record.get('costumes')))) {
                    if (scene.assets.get(costume.md5ext)?.data) continue;
                    const loaded = await this.hooks.loadCostume?.(null, costume, costumeId);
                    if (!loaded?.asset?.data) throw new Error(`Missing collaborative asset: ${costume.md5ext}`);
                    scene.assets.set(costume.md5ext, loaded.asset);
                }
                for (const [soundId, sound] of Object.entries(plain<SoundRecord>(record.get('sounds')))) {
                    if (scene.assets.get(sound.md5ext)?.data) continue;
                    const loaded = await this.hooks.loadSound?.(this.runtime.getTargetForStage?.(), sound, soundId);
                    if (!loaded?.asset?.data) throw new Error(`Missing collaborative asset: ${sound.md5ext}`);
                    scene.assets.set(sound.md5ext, loaded.asset);
                }
            }
        }
    }

    private requiredUnloadedAssets (): string[] {
        const ids = new Set<string>();
        for (const scene of this.runtime.scenes?.scenes ?? []) {
            if (scene.state !== 'unloaded' || typeof scene.json !== 'string') continue;
            this.r.targets.forEach(record => {
                if ((record.get('props') as PropsRecord | undefined)?.scene !== scene.id) return;
                for (const costume of Object.values(plain<CostumeRecord>(record.get('costumes')))) {
                    if (costume.md5ext) ids.add(costume.md5ext);
                }
                for (const sound of Object.values(plain<SoundRecord>(record.get('sounds')))) {
                    if (sound.md5ext) ids.add(sound.md5ext);
                }
            });
        }
        return [...ids];
    }

    /** 场景结构变了（别处建了场景）：整张角色表按文档重新对一遍。 */
    resyncTargets (): void {
        this.remoteTargetsChanged = true;
        this.r.targets.forEach((_, id) => {
            const set = this.remoteDirty.get(id) ?? new Set<Part>();
            ['props', 'codeFiles', 'ext', 'tilemap', 'values', ...TARGET_TABLES].forEach(p => set.add(p as Part));
            this.remoteDirty.set(id, set);
        });
        this.remoteDirty.set('__monitors', new Set(['props']));
        this.schedule();
    }

    private remoteSceneStages = new Set<string>();

    beginRemoteScene (sceneId: string): void {
        this.remoteSceneStages.add(sceneId);
    }

    cancelRemoteScene (sceneId: string): void {
        this.remoteSceneStages.delete(sceneId);
    }

    sceneStructureChanged (removedSceneIds: string[] = []): string[] {
        if (this.destroyed || this.readOnly) {
            return [];
        }
        const assets: [Any, string][] = [];
        this.collectTargetList(assets, removedSceneIds);
        this.localDirty.delete('__list');
        return assets.map(([, md5ext]) => md5ext);
    }

    /** 显式编辑（舞台上拖角色、属性栏、点造型、改监视器值）：连同位置一起写。 */
    noteEdit (targetId: string, what: 'motion' | 'values' = 'motion'): void {
        this.markLocal(targetId, [what]);
    }

    /**
     * 把 VM 里此刻所有没进文档的本地改动收进文档，收完才返回（MCP 工具写完作品后调）。
     *
     * 工具直接改 VM 的积木表、积木页表、角色属性，有的路径不发 VM 事件（积木页表、扩展存储），
     * 所以不能只等事件：所有角色的编辑部分都标脏，按三方比较收一遍（没变的不写）。位置和运行时
     * 变量值不在内，那两样只在显式编辑时写（noteEdit）。用户正拖着东西时收集会推迟：等到收完或超时，
     * 返回是否收完（没收完的留在脏表里，用户松手后照常收，不会丢）。
     */
    async flushLocal (timeoutMs = 8000): Promise<boolean> {
        if (this.destroyed || this.readOnly) {
            return true;
        }
        for (const t of this.allTargets()) {
            this.markLocal(t.id, ['blocks', 'comments', 'frames', 'variables', 'costumes', 'sounds', 'props', 'codeFiles', 'ext']);
        }
        for (const t of this.allTargets()) {
            this.tilemapDirty.add(t.id);
        }
        this.markLocal('__list', ['props']);
        this.markLocal('__monitors', ['props']);
        this.markLocal('__meta', ['props']);
        const deadline = Date.now() + timeoutMs;
        while (!this.destroyed) {
            if (this.frame) {
                cancelAnimationFrame(this.frame);
                this.frame = 0;
            }
            if (!this.flushing) {
                await this.flush();
            }
            if (!this.localDirty.size && !this.flushing) {
                return true;
            }
            if (Date.now() > deadline) {
                this.schedule();
                return false;
            }
            await new Promise(resolve => setTimeout(resolve, 30));
        }
        return false;
    }

    /**
     * 角色的扩展存储（引擎物体、挂点、碰撞体）改了：马上写，不等松手。
     *
     * 装配编辑器拖动时每一帧都改数据，别人应该看见挂点 / 碰撞体跟着手走（REQ-DND-3）。
     * 普通的收集在按着鼠标时会等（积木拖到一半 VM 里是半截），扩展存储没有这个问题，
     * 所以这一路单独收、按帧节流。
     */
    noteExtensionStorage (targetId: string): void {
        this.extDirty.add(targetId);
        if (this.extFrame || this.destroyed) {
            return;
        }
        this.extFrame = requestAnimationFrame(() => {
            this.extFrame = 0;
            if (this.readOnly) {
                this.extDirty.clear();
                return;
            }
            const ids = [...this.extDirty];
            this.extDirty.clear();
            this.doc.transact(() => {
                for (const id of ids) {
                    const t = this.targetById(id);
                    const y = this.r.targets.get(id);
                    if (t && y) {
                        this.collectTarget(t, y, new Set<Part>(['ext']), {push: () => undefined});
                    }
                }
            }, LOCAL);
        });
    }

    private extDirty = new Set<string>();
    private extFrame = 0;

    /**
     * 角色的瓦片地图改了：按帧收，不等松手 —— 别人看着这一笔跟着手走。
     *
     * 和扩展存储一样单独一路：画地图时鼠标是按着的，普通的收集这时在等。
     */
    noteTilemap (targetId: string): void {
        this.tilemapDirty.add(targetId);
        if (this.tilemapFrame || this.destroyed) {
            return;
        }
        this.tilemapFrame = requestAnimationFrame(() => {
            this.tilemapFrame = 0;
            this.collectTilemaps();
        });
    }

    private tilemapDirty = new Set<string>();
    private tilemapFrame = 0;

    /** 地图改过的角色：把变了的键写进文档。自己一个事务，不进撤销栈。 */
    private collectTilemaps (): void {
        if (!this.tilemapDirty.size || this.destroyed) {
            return;
        }
        const ids = [...this.tilemapDirty];
        this.tilemapDirty.clear();
        if (this.readOnly || this.hooks.canEditSpriteProps?.() === false) {
            return;
        }
        this.doc.transact(() => {
            for (const id of ids) {
                const t = this.targetById(id);
                const y = this.r.targets.get(id);
                // 文档里还没有这只角色（刚建的）：等角色表收进去时再收，见 collectTargetList
                if (t && y) {
                    this.tilemapSync.collect(t, y);
                }
            }
        }, LOCAL_QUIET);
    }

    private markLocal (id: string, parts: Part[]): void {
        let set = this.localDirty.get(id);
        if (!set) {
            set = new Set();
            this.localDirty.set(id, set);
        }
        parts.forEach(p => set!.add(p));
        this.schedule();
    }

    private markAllLocal (part: Part): void {
        for (const t of this.allTargets()) {
            this.markLocal(t.id, [part]);
        }
    }

    private allBlocksTimer = 0;
    private blockEventThisTurn = false;
    private markAllBlocksSoon (): void {
        window.clearTimeout(this.allBlocksTimer);
        this.allBlocksTimer = window.setTimeout(() => this.markAllLocal('blocks'), 300);
    }

    /** 没说改了什么：编辑中的角色全部复查，外加角色表。 */
    private markEditing (): void {
        if (this.applying) {
            return;
        }
        const t = this.vm.editingTarget;
        if (t) {
            this.markLocal(t.id, ['blocks', 'comments', 'frames', 'variables', 'costumes', 'sounds', 'props', 'codeFiles', 'ext']);
        }
        this.markLocal(this.runtime.getTargetForStage?.()?.id ?? '__stage', ['variables']);
        this.markTargetsList();
    }

    private markTargetsList (): void {
        if (this.applying) {
            if (!this.readOnly && this.hooks.canEditSpriteProps?.() !== false) {
                for (const target of this.allTargets()) {
                    if (!target.isStage && !this.r.targets.has(target.id)) {
                        this.localTargetsDuringApply.add(target.id);
                    }
                }
            }
            return;
        }
        this.markLocal('__list', ['props']);
    }

    private schedule (): void {
        if (this.frame || this.destroyed) {
            return;
        }
        this.frame = requestAnimationFrame(() => {
            this.frame = 0;
            void this.flush();
        });
    }

    /** 文档事务：别人的改动记进远程脏表。 */
    private onDocTransaction = (tr: Y.Transaction): void => {
        if (tr.origin === LOCAL || tr.origin === LOCAL_QUIET) {
            return;
        }
        for (const [type] of tr.changed) {
            this.noteRemote(type);
        }
        for (const [type] of tr.changedParentTypes) {
            this.noteRemote(type);
        }
        this.schedule();
    };

    private noteRemote (type: Y.AbstractType<Any>): void {
        // 从改动的类型往上找到 targets/<tid>/<part>
        const path: (string | number)[] = [];
        let cur: Any = type;
        while (cur && cur._item) {
            path.unshift(cur._item.parentSub ?? '');
            cur = cur._item.parent;
        }
        const rootName = this.rootName(cur);
        if (rootName === 'targets') {
            if (path.length === 0) {
                this.remoteTargetsChanged = true;
                return;
            }
            const tid = String(path[0]);
            let set = this.remoteDirty.get(tid);
            if (!set) {
                set = new Set();
                this.remoteDirty.set(tid, set);
            }
            if (path.length === 1) {
                // targets/<tid> 本身：props/codeFiles/ext 或子表换了
                set.add('props');
                set.add('codeFiles');
                set.add('ext');
                set.add('tilemap');
                set.add('motion');
                TARGET_TABLES.forEach(tb => set!.add(tb));
                this.remoteTargetsChanged = true;
            } else {
                set.add(String(path[1]) as Part);
            }
        } else if (rootName === 'monitors') {
            this.remoteDirty.set('__monitors', new Set(['props']));
        } else if (rootName === 'meta') {
            this.remoteDirty.set('__meta', new Set(['props']));
        }
    }

    private rootName (type: Any): string | null {
        for (const [name, t] of this.doc.share) {
            if (t === type) {
                return name;
            }
        }
        return null;
    }

    private flushing = false;

    private async flush (): Promise<void> {
        if (this.flushing || this.destroyed) {
            this.schedule();
            return;
        }
        this.flushing = true;
        try {
            /*
             * 先收本地、再落远程，次序不能反。
             *
             * 落远程时每个角色的"底"会重读成 VM 此刻的样子（rebase）—— 而 VM 里还带着本地没收的
             * 改动。先落远程的话，这些改动就进了底，紧接着的本地收集拿 VM 和底一比没有差别，一个字
             * 不写：自己拖的那一下从文档里丢了，别人永远收不到；更糟的是 applyBlocks 按文档把 VM
             * 改回去，自己这边的 VM 也被悄悄撤销，而工作区还显示着拖过的样子。高频拖动时，两边的
             * 更新几乎每帧都撞在同一次 flush 里，于是"积木回弹 / 两边不一样 / 多出一块"。
             *
             * 先收本地：本地改动先写进文档（和别人的改动在 CRDT 里合并），再按合并后的文档落回 VM。
             * 拖动中不收（VM 里是半截），这时也先不落远程，免得按旧底把手里这串拽回去 —— 等松手。
             */
            /*
             * 按住鼠标（拖动中）时两件事都不做：本地的 VM 是半截，收了是错的；远程的落下去，面板要么推迟
             * 重建（松手后按当时的 VM 补），要么在拖动中途把 VM 改了而 Blockly 手上的积木还按旧的父积木
             * 去摘 —— 松手那一刻 Blockly 的 move 事件对着一个被远程改过的 VM 执行，结果和两边谁想要的都
             * 不一样。所以等松手：先收本地（此时 VM 是用户的完整意图），再落远程。
             */
            let busy = !!this.hooks.busy?.();
            // 收集要等资源上传（await），这期间 VM 又可能被改：落远程之前把这些也收掉
            for (let i = 0; i < 4 && this.localDirty.size && !busy; i++) {
                await this.collectLocal();
                busy = !!this.hooks.busy?.();
            }
            // 地图同理：先收本地的，再落别人的
            this.collectTilemaps();
            if (busy) {
                window.setTimeout(() => this.schedule(), 120);
            } else if (this.remoteDirty.size || this.remoteTargetsChanged) {
                await this.applyRemote();
            }
        } catch (e) {
            this.hooks.log?.('[collab] flush failed', e);
        } finally {
            this.flushing = false;
        }
        // 两边都静下来之后自检一次（见 audit）：合并掉连续的几次 flush，只在最后一次之后做
        window.clearTimeout(this.auditTimer);
        this.auditTimer = window.setTimeout(() => this.audit(), 600);
    }

    private auditTimer = 0;

    /* ---- 本地 → 文档 ----------------------------------------------------- */

    /**
     * 三方比较的"底"：上一次 VM 和文档对齐时，VM 里这一部分长什么样。
     *
     * 本地收集只写"VM 现在 ≠ 底"的实体 —— 文档里别人新加、VM 还没收到的东西，底里没有、
     * VM 里也没有，就不会被当成"本地删了"；远程应用之后底跟着更新成 VM 的新样子，派生
     * 时修正出来的形状也就算进了底，不会被当成本地改动写回去（评审意见 2.2）。
     */
    private base = new Map<string, Map<string, unknown>>();

    private getBase (id: string, part: string): unknown {
        return this.base.get(id)?.get(part);
    }

    private setBase (id: string, part: string, value: unknown): void {
        let m = this.base.get(id);
        if (!m) {
            m = new Map();
            this.base.set(id, m);
        }
        m.set(part, value);
    }

    /** VM 现在的样子（按部分）。 */
    private readPart (t: Any, part: string): unknown {
        switch (part) {
        case 'blocks': return recordsFromVm(t.blocks._blocks);
        case 'comments': return readComments(t);
        case 'frames': return readFrames(t);
        case 'variables': return readVariables(t, false);
        case 'values': return valuesOf(readVariables(t, true));
        case 'costumes': return readCostumes(t, this.costumeOrderPlaceholder(t, 'costumes'));
        case 'sounds': return readSounds(t, this.costumeOrderPlaceholder(t, 'sounds'));
        case 'props': return readProps(t, false);
        case 'motion': return readMotion(t);
        case 'codeFiles': return readCodeFiles(t);
        case 'ext': return readExtensionStorage(t);
        default: return undefined;
        }
    }

    /** 底里造型 / 声音的先后不看键，只看次序：用下标占位。 */
    private costumeOrderPlaceholder (t: Any, kind: 'costumes' | 'sounds'): string[] {
        const list: Any[] = kind === 'costumes' ? (t.getCostumes?.() ?? []) : (t.getSounds?.() ?? t.sprite?.sounds ?? []);
        return list.map((_, i) => String(i).padStart(6, '0'));
    }

    private static readonly PARTS = ['blocks', 'comments', 'frames', 'variables', 'values', 'costumes', 'sounds',
        'props', 'motion', 'codeFiles', 'ext'];

    /** 把一个角色的底整个重读一遍（远程应用之后、新建之后）。 */
    private rebase (t: Any, parts: Iterable<string> = SyncEngine.PARTS): void {
        for (const part of parts) {
            if (part === 'values') {
                const target = this.r.targets.get(t.id);
                this.setBase(t.id, part, target ? valuesOf(plain<VariableRecord>(table(target, 'variables'))) :
                    this.readPart(t, part));
            } else {
                this.setBase(t.id, part, this.readPart(t, part));
            }
        }
    }

    private rebaseList (): void {
        this.setBase('__list', 'ids', this.allTargets().map(t => t.id));
        this.setBase('__monitors', 'all', this.readMonitors());
        this.setBase('__meta', 'all', this.readMeta());
    }

    /** 表的三方写：只动本地改过的键。 */
    private diffTable (m: Y.Map<Any>, now: Record<string, unknown>, base: Record<string, unknown> | undefined,
        write: (k: string, v: unknown) => unknown = (_k, v) => v): string[] {
        const changed: string[] = [];
        const b = base ?? {};
        for (const k in b) {
            if (!(k in now) && m.has(k)) {
                m.delete(k);
                changed.push(k);
            }
        }
        for (const k in now) {
            if (!(k in b) || !sameRecord(now[k], b[k])) {
                const v = write(k, now[k]);
                const cur = m.get(k);
                if (cur === undefined || !sameRecord(cur, v)) {
                    m.set(k, v);
                    changed.push(k);
                }
            }
        }
        return changed;
    }

    private async collectLocal (): Promise<void> {
        if (this.readOnly) {
            this.localDirty.clear();
            return;
        }
        const dirty = this.localDirty;
        this.localDirty = new Map();
        this.lastLocalAt = Date.now();
        /*
         * 素材在写记录的同一个事务里开始上传：上传登记在事务提交之前，连接层据此把这次改动压到字节传上去
         * 之后再发（见 provider 的 holdUntil）。别人收到造型记录时，字节一定已经在服务器上了。
         */
        const uploads: Promise<void>[] = [];
        const assets: AssetSink = {push: ([t, md5ext]) => uploads.push(this.ensureUploaded(t, md5ext))};
        this.doc.transact(() => {
            if (dirty.has('__list')) {
                this.collectTargetList(assets);
                dirty.delete('__list');
            }
            if (dirty.has('__monitors')) {
                this.collectMonitors();
                dirty.delete('__monitors');
            }
            if (dirty.has('__meta')) {
                this.collectMeta();
                dirty.delete('__meta');
            }
            for (const [id, parts] of dirty) {
                const t = this.targetById(id);
                const y = this.r.targets.get(id);
                if (!t || !y) {
                    continue;
                }
                this.collectTarget(t, y, parts, assets);
            }
        }, LOCAL);
        this.repairHalfAttached();
        await Promise.all(uploads);
    }

    /** 收集时发现积木表不自洽的角色（见 collectTarget）。 */
    private repair = new Set<string>();

    private lastLocalAt = 0;
    private lastRemoteAt = 0;

    /** 把一次修正报出去：VM 里的积木表（修正前）和按文档派生出来的差在哪。 */
    private reportDrift (kind: DriftReport['kind'], t: Any, local: Record<string, Any>, doc: Record<string, Any>,
        half: boolean): void {
        const onlyLocal = Object.keys(local).filter(id => !(id in doc));
        const onlyDoc = Object.keys(doc).filter(id => !(id in local));
        const differ = Object.keys(local).filter(id => id in doc && !sameRecord(local[id], doc[id]));
        const now = Date.now();
        const report: DriftReport = {
            kind,
            target: String(t.getName?.() ?? t.id),
            counts: {onlyLocal: onlyLocal.length, onlyDoc: onlyDoc.length, differ: differ.length},
            onlyLocal: onlyLocal.slice(0, DRIFT_SAMPLES).map(id => ({id, ...shapeOf(local[id])})),
            onlyDoc: onlyDoc.slice(0, DRIFT_SAMPLES).map(id => ({id, ...shapeOf(doc[id])})),
            differ: differ.slice(0, DRIFT_SAMPLES).map(id => ({id, local: shapeOf(local[id]), doc: shapeOf(doc[id])})),
            halfAttached: half,
            sinceLocal: this.lastLocalAt ? now - this.lastLocalAt : null,
            sinceRemote: this.lastRemoteAt ? now - this.lastRemoteAt : null
        };
        this.hooks.log?.(`[collab] ${kind}: corrected ${report.target} from the document`, report);
        try {
            this.hooks.onDrift?.(report);
        } catch (e) {
            this.hooks.log?.('[collab] drift report failed', e);
        }
    }

    private includeNewLocalBlocks (id: string, current: Record<string, BlockRecord>,
        blocks: Y.Map<Any>, pending: Map<string, BlockRecord | null>): void {
        const base = (this.getBase(id, 'blocks') ?? {}) as Record<string, BlockRecord>;
        for (const blockId in current) {
            if (!(blockId in base) && !blocks.has(blockId) && !pending.has(blockId)) {
                pending.set(blockId, current[blockId]);
            }
        }
    }

    private repairHalfAttached (): void {
        if (!this.repair.size) {
            return;
        }
        const ids = [...this.repair];
        this.repair.clear();
        this.applying++;
        try {
            for (const id of ids) {
                const t = this.targetById(id);
                const y = this.r.targets.get(id);
                if (t && y) {
                    const recs = readBlocks(table(y, 'blocks'));
                    const fromDoc = recordsFromVm(deriveBlocks(recs));
                    this.reportDrift('half-attached', t, recordsFromVm(t.blocks._blocks), fromDoc, true);
                    this.applyBlocks(t, recs);
                    this.setBase(id, 'blocks', fromDoc);
                }
            }
        } finally {
            this.applying--;
        }
    }

    private collectTarget (t: Any, y: Y.Map<Any>, parts: Set<Part>, assets: AssetSink): void {
        if (!t.isStage && this.hooks.canEditSpriteProps?.() === false) {
            if (parts.has('props') && this.hooks.canEditSceneMembership?.()) {
                const current = y.get('props') as PropsRecord | undefined;
                const scene = readProps(t, false).scene;
                if (current && stableJson(current.scene) !== stableJson(scene)) {
                    const next = {...current};
                    if (scene === undefined) delete next.scene;
                    else next.scene = scene;
                    this.writeValue(y, 'props', next);
                }
            }
            parts.delete('props');
            parts.delete('motion');
        }
        if (this.hooks.canEditBlocks?.() === false) {
            for (const part of ['blocks', 'comments', 'frames', 'variables', 'values', 'codeFiles'] as Part[]) {
                parts.delete(part);
            }
            this.pendingLocalBlocks.delete(t.id);
            this.localBlocksDuringApply.delete(t.id);
            this.maybeLocal.delete(t.id);
        }
        const id = t.id;
        const tableParts: TargetTable[] = ['blocks', 'comments', 'frames'];
        // 注释的事件也会改积木（积木上的 comment 字段），积木变了代码框的成员可能跟着变
        const want = new Set<string>(parts);
        if (want.has('comments')) {
            want.add('blocks');
        }
        if (want.has('blocks')) {
            want.add('frames');
            want.add('codeFiles');
        }
        if (this.hooks.canEditBlocks?.() !== false) want.add('codeFiles');
        want.add('ext');
        for (const part of tableParts) {
            if (!want.has(part)) {
                continue;
            }
            let now = this.readPart(t, part) as Record<string, unknown>;
            if (part === 'blocks') {
                const pending = this.pendingLocalBlocks.get(id);
                this.pendingLocalBlocks.delete(id);
                if (pending?.size) {
                    const current = now;
                    const blocks = table(y, 'blocks');
                    this.includeNewLocalBlocks(id, current as Record<string, BlockRecord>, blocks, pending);
                    now = readBlocks(blocks);
                    for (const [blockId, snapshot] of pending) {
                        /*
                         * 记下来之后又被删掉的积木按删掉算。删除一段积木是先拔下来（VM 发一次 update，
                         * 这里记下它拔下来那一刻的样子）再删（VM 发的是 delete，不更新这份记录）；照旧
                         * 记录写回去，这段积木就又以顶层的身份回到文档里 —— 右键删一次只断开、要删第二次，就是这一条。
                         */
                        const record = snapshot !== null && !(blockId in current) ? null : snapshot;
                        if (!sameRecord(current[blockId], record)) {
                            this.repair.add(id);
                        }
                        if (record === null) {
                            delete now[blockId];
                        } else {
                            now[blockId] = record;
                        }
                    }
                    /*
                     * 删一段积木时 VM 只为最外面那块发事件，里面的子积木、shadow 不在 pending 里。它们上次收集
                     * 时在文档里（底里有），现在 VM 里没了：是本地删掉的，别从文档那份里带回来。
                     */
                    const base = (this.getBase(id, 'blocks') ?? {}) as Record<string, unknown>;
                    for (const blockId of Object.keys(now)) {
                        if (!(blockId in current) && blockId in base && !pending.has(blockId)) {
                            delete now[blockId];
                        }
                    }
                }
            }
            if (part === 'blocks' && halfAttached(t.blocks._blocks)) {
                // VM 里有块积木认了父积木、父积木却没指回来（见 halfAttached）：文档按顶层记，收完
                // 按文档把 VM 和工作区一起摆正
                this.repair.add(id);
            }
            const base = this.getBase(id, part) as Record<string, unknown> | undefined;
            const m = table(y, part);
            if (part === 'blocks') {
                // 积木按部分写：只写本地改过的那几部分，别人刚改、本地还没落下的部分不被盖掉（见 model/blockDoc）
                writeBlocks(m, now as Record<string, BlockRecord>, base as Record<string, BlockRecord> | undefined);
            } else {
                this.diffTable(m, now, base);
            }
            this.setBase(id, part, now);
        }
        if (want.has('variables') || want.has('values')) {
            const now = readVariables(t, false);
            const values = valuesOf(readVariables(t, true));
            const baseValues = (this.getBase(id, 'values') ?? {}) as Record<string, unknown>;
            const doc = plain<VariableRecord>(table(y, 'variables'));
            const writeValues = want.has('values');
            const documentValues = {...(this.documentValues.get(id) ?? {})};
            const variables = table(y, 'variables');
            const changed = this.diffTable(variables, now, this.getBase(id, 'variables') as Record<string, unknown>, (k, v) => {
                const rec = {...(v as VariableRecord)};
                // 新变量带上它现在的值（那就是它的初始值）；老变量的值沿用文档，显式编辑时才换
                rec.value = doc[k] && !writeValues ? doc[k].value : values[k];
                return rec;
            });
            for (const key of changed) {
                if (!variables.has(key)) {
                    delete documentValues[key];
                } else if (!Object.prototype.hasOwnProperty.call(doc, key)) {
                    documentValues[key] = (variables.get(key) as VariableRecord).value;
                }
            }
            if (writeValues) {
                for (const k in values) {
                    const cur = variables.get(k) as VariableRecord | undefined;
                    if (cur && !sameRecord(values[k], baseValues[k]) && !sameRecord(cur.value, values[k])) {
                        variables.set(k, {...cur, value: values[k]});
                        documentValues[k] = values[k];
                    }
                }
            }
            this.setBase(id, 'variables', now);
            if (writeValues) {
                this.setBase(id, 'values', values);
            } else {
                const nextBaseValues = {...baseValues};
                for (const key of changed) {
                    if (!variables.has(key)) {
                        delete nextBaseValues[key];
                    } else if (!(key in nextBaseValues)) {
                        nextBaseValues[key] = (variables.get(key) as VariableRecord).value;
                    }
                }
                this.setBase(id, 'values', nextBaseValues);
            }
            this.documentValues.set(id, documentValues);
        }
        for (const kind of ['costumes', 'sounds'] as const) {
            if (!want.has(kind)) {
                continue;
            }
            const m = table(y, kind);
            const nowOrdered = this.readPart(t, kind) as Record<string, CostumeRecord | SoundRecord>;
            const base = this.getBase(id, kind) as Record<string, CostumeRecord | SoundRecord> | undefined;
            const strip = (r: Record<string, CostumeRecord | SoundRecord> | undefined): Record<string, unknown> => {
                const out: Record<string, unknown> = {};
                for (const k in r ?? {}) {
                    const {fi: _fi, ...rest} = r![k];
                    out[k] = rest;
                }
                return out;
            };
            const orderNow = Object.keys(nowOrdered);
            const orderBase = base ? Object.keys(base) : [];
            const docFis: Record<string, string | undefined> = {};
            m.forEach((v: Any, k) => {
                docFis[k] = v?.fi;
            });
            this.diffTable(m, strip(nowOrdered), strip(base), (k, v) => {
                const rec = v as CostumeRecord;
                const cur = m.get(k) as CostumeRecord | undefined;
                if (!cur || cur.md5ext !== rec.md5ext) {
                    assets.push([t, rec.md5ext]);
                }
                return {...rec, fi: cur?.fi ?? docFis[k] ?? ''};
            });
            // 次序：本地次序变了（或有新项）才重排
            const newItems = orderNow.some(k => !m.get(k)?.fi);
            if (newItems || orderNow.join() !== orderBase.join()) {
                const current: Record<string, string | undefined> = {};
                for (const k of orderNow) {
                    current[k] = (m.get(k) as Any)?.fi || undefined;
                }
                const changes = reorder(orderNow, current);
                for (const k in changes) {
                    const cur = m.get(k) as Any;
                    if (cur) {
                        m.set(k, {...cur, fi: changes[k]});
                    }
                }
            }
            this.setBase(id, kind, nowOrdered);
        }
        if (want.has('props') || want.has('motion') || want.has('costumes')) {
            const doc: PropsRecord = y.get('props') ?? {name: '', isStage: !!t.isStage};
            const next: Any = {...doc};
            let dirtyProps = false;
            const now = readProps(t, false) as Any;
            const base = (this.getBase(id, 'props') ?? {}) as Any;
            for (const k of new Set([...Object.keys(now), ...Object.keys(base)])) {
                if (stableJson(now[k]) !== stableJson(base[k])) {
                    if (now[k] === undefined) {
                        delete next[k];
                    } else {
                        next[k] = now[k];
                    }
                    dirtyProps = true;
                }
            }
            if (want.has('motion')) {
                const motion = readMotion(t) as Any;
                for (const k of MOTION_KEYS) {
                    if (motion[k] !== undefined && stableJson(next[k]) !== stableJson(motion[k])) {
                        next[k] = motion[k];
                        dirtyProps = true;
                    }
                }
                this.setBase(id, 'motion', motion);
            }
            // 当前造型被删了：跟着 VM
            const costumes = t.getCostumes?.() ?? [];
            if (next.currentCostume && !costumes.some((c: Any) => c.id === next.currentCostume)) {
                next.currentCostume = costumes[t.currentCostume]?.id ?? null;
                dirtyProps = true;
            }
            if (dirtyProps) {
                this.writeValue(y, 'props', next);
            }
            this.setBase(id, 'props', now);
        }
        for (const part of ['codeFiles', 'ext'] as const) {
            if (!want.has(part)) {
                continue;
            }
            const now = this.readPart(t, part);
            if (stableJson(now ?? null) !== stableJson(this.getBase(id, part) ?? null)) {
                this.writeValue(y, part, now);
            }
            this.setBase(id, part, now);
        }
    }

    /** 角色增删、排序（改名在 props 里）。 */
    private collectTargetList (assets: AssetSink, removedSceneIds: string[] = []): void {
        const scenes = this.doc.getMap('scenes');
        const targets = this.allTargets().filter(t =>
            !(this.restoredSnapshotTargets.get(t.id) === t.sceneId &&
                (this.r.targets.get(t.id)?.get('props') as PropsRecord | undefined)?.scene !== t.sceneId) &&
            !(t.isStage && (
                this.remoteSceneStages.has(t.sceneId) ||
                (t.sceneId && scenes.size > 0 && !scenes.has(t.sceneId))
            )));
        const baseIds = new Set((this.getBase('__list', 'ids') ?? []) as string[]);
        const targetIds = new Set(targets.map(t => t.id));
        const pendingUnloadedTargets = [...baseIds].filter(id => {
            if (targetIds.has(id)) return false;
            const props = this.r.targets.get(id)?.get('props') as PropsRecord | undefined;
            if (typeof props?.scene !== 'string' || removedSceneIds.includes(props.scene)) return false;
            if (props.isStage) return true;
            return scenes.has(props.scene) && ['unloaded', 'loading'].includes(
                this.runtime.scenes?.get?.(props.scene)?.state
            );
        });
        const ids = [...targets.map(t => t.id), ...pendingUnloadedTargets];
        const now = new Set(ids);
        // 本地删掉的
        for (const id of baseIds) {
            if (!now.has(id) && this.r.targets.has(id)) {
                this.r.targets.delete(id);
                this.documentValues.delete(id);
            }
        }
        for (const [id, target] of this.r.targets) {
            const props = target.get('props') as PropsRecord | undefined;
            if (props?.isStage && typeof props.scene === 'string' && removedSceneIds.includes(props.scene)) {
                this.r.targets.delete(id);
                this.documentValues.delete(id);
            }
        }
        // 本地新建的
        for (const t of targets) {
            if (this.r.targets.has(t.id)) {
                continue;
            }
            const y = ensureTarget(this.r, t.id);
            const props = readProps(t, true);
            y.set('props', props);
            this.writeTables(t, y, true);
            this.rebase(t);
            this.tilemapDirty.add(t.id);
            for (const c of t.getCostumes?.() ?? []) {
                assets.push([t, c.md5 || `${c.assetId}.${c.dataFormat}`]);
            }
            for (const s of t.getSounds?.() ?? t.sprite?.sounds ?? []) {
                assets.push([t, s.md5 || `${s.assetId}.${s.dataFormat}`]);
            }
        }
        // 次序：只在本地次序和底不同时写
        const baseOrder = ((this.getBase('__list', 'ids') ?? []) as string[]).filter(id => now.has(id));
        const nowOld = ids.filter(id => baseIds.has(id));
        const added = ids.some(id => !baseIds.has(id));
        if (added || nowOld.join() !== baseOrder.join()) {
            const current: Record<string, string | undefined> = {};
            for (const id of ids) {
                current[id] = (this.r.targets.get(id)?.get('props') as PropsRecord | undefined)?.fi;
            }
            const changes = reorder(ids, current);
            for (const id in changes) {
                const y = this.r.targets.get(id);
                const props = y?.get('props');
                if (props && (props.isStage || this.hooks.canEditSpriteProps?.() !== false)) {
                    y!.set('props', {...props, fi: changes[id]});
                }
            }
        }
        this.setBase('__list', 'ids', ids);
        // 造型 / 声音的增删不一定有专门的事件
        for (const t of targets) {
            const y = this.r.targets.get(t.id);
            if (y && baseIds.has(t.id)) {
                this.collectTarget(t, y, new Set<Part>(['costumes', 'sounds', 'props']), assets);
            }
        }
    }

    private readMonitors (): Record<string, Any> {
        const want: Record<string, Any> = {};
        const state = this.runtime.getMonitorState?.();
        state?.forEach?.((m: Any, id: string) => {
            const rec = m.toJS ? m.toJS() : m;
            want[id] = {
                spriteName: rec.spriteName ?? null,
                targetId: rec.targetId ?? null,
                opcode: rec.opcode,
                params: rec.params ?? {},
                mode: rec.mode,
                visible: !!rec.visible,
                x: rec.x ?? 0,
                y: rec.y ?? 0,
                width: rec.width ?? 0,
                height: rec.height ?? 0,
                sliderMin: rec.sliderMin,
                sliderMax: rec.sliderMax,
                isDiscrete: rec.isDiscrete
            };
        });
        return want;
    }

    private collectMonitors (): void {
        const now = this.readMonitors();
        this.diffTable(this.r.monitors, now, this.getBase('__monitors', 'all') as Record<string, unknown>);
        this.setBase('__monitors', 'all', now);
    }

    private ensureUploaded (t: Any, md5ext: string): Promise<void> {
        const upload = this.hooks.uploadAsset;
        if (!upload || !md5ext) {
            return Promise.resolve();
        }
        let p = this.pendingAssets.get(md5ext);
        if (!p) {
            p = upload(t, md5ext).catch(e => {
                this.pendingAssets.delete(md5ext);
                this.hooks.log?.('[collab] upload failed', md5ext, e);
            });
            this.pendingAssets.set(md5ext, p);
        }
        return p;
    }
    /* ---- 文档 → 本地 ----------------------------------------------------- */

    /** 整份文档落进 VM（进入房间时）。 */
    async applyAll (): Promise<void> {
        let total = 0;
        this.r.targets.forEach(y => {
            total += table(y, 'costumes').size + table(y, 'sounds').size;
        });
        this.initialAssets = {loaded: 0, total};
        this.hooks.onLoadProgress?.(0, total);
        try {
            this.remoteTargetsChanged = true;
            this.r.targets.forEach((_, id) => {
                this.remoteDirty.set(id, new Set<Part>(['props', 'motion', 'codeFiles', 'ext', 'tilemap', 'values', ...TARGET_TABLES]));
            });
            this.remoteDirty.set('__monitors', new Set(['props']));
            this.remoteDirty.set('__meta', new Set(['props']));
            await this.applyRemote(true);
            for (const t of this.allTargets()) {
                this.rebase(t);
            }
            this.rebaseList();
        } finally {
            this.initialAssets = null;
        }
    }

    private loadedAsset (): void {
        if (this.initialAssets) {
            this.initialAssets.loaded++;
            this.hooks.onLoadProgress?.(this.initialAssets.loaded, this.initialAssets.total);
        }
    }

    private async applyRemote (initial = false): Promise<void> {
        this.lastRemoteAt = Date.now();
        const dirty = this.remoteDirty;
        const listChanged = this.remoteTargetsChanged;
        if ([...dirty.values()].some(parts => parts.has('variables'))) {
            dirty.set('__monitors', new Set(['props']));
        }
        this.remoteDirty = new Map();
        this.remoteTargetsChanged = false;
        this.applying++;
        const changed = new Map<string, Set<Part>>();
        try {
            if (listChanged || [...dirty].some(([id, parts]) => this.isStageId(id) &&
                (parts.has('variables') || parts.has('values')))) this.syncUnloadedSceneVars();
            if (listChanged) {
                await this.applyTargetList(dirty, initial);
                this.setBase('__list', 'ids', this.allTargets().map(t => t.id));
            }
            /*
             * 次序：扩展（meta）最先 —— 别人刚装的扩展和用到它的积木常在同一批里到，积木先落地的话
             * 积木栏里没有定义，工作区只能画成占位块；舞台其次（变量先于积木：积木的变量字段要能
             * 找到全局变量），其余角色最后。
             */
            const rank = (id: string): number => (id === '__meta' ? 0 : this.isStageId(id) ? 1 : 2);
            const order = [...dirty.keys()].sort((a, b) => rank(a) - rank(b));
            for (const id of order) {
                const parts = dirty.get(id)!;
                if (id === '__monitors') {
                    this.applyMonitors();
                    this.setBase('__monitors', 'all', this.readMonitors());
                    continue;
                }
                if (id === '__meta') {
                    await this.applyMeta();
                    this.setBase('__meta', 'all', this.readMeta());
                    continue;
                }
                const t = this.targetById(id);
                const y = this.r.targets.get(id);
                if (!t || !y) {
                    continue;
                }
                if (!await this.applyTarget(id, t, y, parts, initial)) {
                    if (this.r.targets.has(id)) {
                        this.remoteTargetsChanged = true;
                        this.remoteDirty.set(id, parts);
                        this.schedule();
                    }
                    continue;
                }
                changed.set(id, parts);
                /*
                 * VM 现在就是文档该有的样子：底跟上，下一次本地收集才不会把它当成本地改动。
                 *
                 * 但落地的这几步里有 await（造型 / 声音要装），这期间用户可能又改了 VM（松手落下一块
                 * 积木）。这时 VM 已经不是"文档的样子"了：按 VM 重读底，就把这次本地改动当成了底，
                 * 之后怎么比都没差别、永远不写进文档 —— 这一块只在自己这边动了，别人看不到，文档里
                 * 还是旧位置。所以本地已经标脏的部分，底改用文档里的样子（按文档派生），让下次收集
                 * 看得出差别。
                 */
                /*
                 * 积木的底一律取文档派生出来的样子，不读 VM：没有穿插时两者一模一样（applyBlocks 就是
                 * 按它改的 VM）；有穿插时（本地的积木事件晚一拍才到，VM 已经带着用户刚落下的那一块）
                 * 读 VM 就把本地改动吞进了底。派生结果里已经含修正出来的形状，不会被当成本地改动写回。
                 */
                const pending = this.localDirty.get(t.id);
                this.rebase(t, SyncEngine.PARTS.filter(p => p !== 'blocks' && !pending?.has(p as Part)));
                this.setBase(t.id, 'blocks', recordsFromVm(deriveBlocks(readBlocks(table(y, 'blocks')))));
            }
        } finally {
            this.applying--;
        }
        if (!this.applying && this.localDeletedDuringApply.size) {
            const ids = this.localDeletedDuringApply;
            this.localDeletedDuringApply = new Set();
            if (!this.readOnly && this.hooks.canEditSpriteProps?.() !== false) {
                this.doc.transact(() => {
                    for (const id of ids) {
                        if (this.r.targets.has(id)) {
                            this.r.targets.delete(id);
                            this.documentValues.delete(id);
                        }
                    }
                }, LOCAL);
            } else {
                this.remoteTargetsChanged = true;
                this.schedule();
            }
        }
        if (!this.applying && this.localTargetsDuringApply.size) {
            const ids = new Set([...this.localTargetsDuringApply].filter(id =>
                this.targetById(id) && !this.r.targets.has(id)));
            this.localTargetsDuringApply = new Set();
            if (ids.size && !this.readOnly && this.hooks.canEditSpriteProps?.() !== false) {
                const baseIds = (this.getBase('__list', 'ids') ?? []) as string[];
                this.setBase('__list', 'ids', baseIds.filter(id => !ids.has(id)));
                this.markLocal('__list', ['props']);
            }
        }
        if (!this.applying && this.localScenesDuringApply.size) {
            const localScenes = this.localScenesDuringApply;
            this.localScenesDuringApply = new Map();
            if (!this.readOnly && (this.hooks.canEditSceneMembership?.() !== false ||
                this.hooks.canEditSpriteProps?.() !== false)) {
                this.doc.transact(() => {
                    for (const [id, scene] of localScenes) {
                        const record = this.r.targets.get(id);
                        const props = record?.get('props') as PropsRecord | undefined;
                        if (!record || !props || props.isStage) continue;
                        if (stableJson(props.scene) !== stableJson(scene)) record.set('props', {...props, scene});
                        this.remoteTargetsChanged = true;
                    }
                }, LOCAL);
                if (this.remoteTargetsChanged) this.schedule();
            }
        }
        if (listChanged && !initial && !this.readOnly) {
            const scenes = this.doc.getMap('scenes');
            if (this.allTargets().some(t => t.isStage && t.sceneId && scenes.has(t.sceneId) &&
                !this.remoteSceneStages.has(t.sceneId) && !this.r.targets.has(t.id))) {
                this.markLocal('__list', ['props']);
            }
        }
        this.recoverLocalDuringApply();
        if (changed.size || listChanged) {
            this.vm.emitTargetsUpdate?.(false);
            this.runtime.requestTargetsUpdate?.(this.vm.editingTarget);
            this.hooks.afterRemote?.(changed);
        }
    }

    /**
     * 远程落地期间 VM 被用户改过的角色：积木表和文档派生出来的不一样，就是用户的改动（回声的话
     * 两者一致）。底改成文档的样子、标本地脏，下一次收集就会把这次改动写进文档。
     */
    /**
     * 自检：VM 的积木表和文档派生出来的对不上、又没有待收的本地改动 / 待落的远程改动时，说明有一次
     * 改动在交错里丢了（本地那一下既没写进文档、也没被文档覆盖）。按文档落回 VM —— 文档是各端
     * 一致的那份，按它来两边就一样。拖动中不做（VM 是半截）。
     */
    private audit (): void {
        if (this.destroyed || this.applying || this.flushing || this.localDirty.size || this.remoteDirty.size ||
            this.hooks.busy?.()) {
            return;
        }
        for (const t of this.allTargets()) {
            const y = this.r.targets.get(t.id);
            if (!y) {
                continue;
            }
            const recs = readBlocks(table(y, 'blocks'));
            const derived = deriveBlocks(recs);
            const fromDoc = recordsFromVm(derived);
            // 逐块比 VM 的完整形状（next、输入口、父积木），不只比记录：记录只存"挂在谁下面"，
            // 父积木一侧多指了一块（见 halfAttached）从记录上看不出来
            const local = recordsFromVm(t.blocks._blocks);
            const half = halfAttached(t.blocks._blocks);
            if (sameRecord(local, fromDoc) && !half) {
                continue;
            }
            // 没有改积木权限的人本地改了积木：写不进文档，按文档改回去是预期内的，不是漏洞，不报
            if (!this.readOnly && this.hooks.canEditBlocks?.() !== false) {
                this.reportDrift('drift', t, local, fromDoc, half);
            }
            this.applying++;
            try {
                this.applyBlocks(t, recs);
            } finally {
                this.applying--;
            }
            this.setBase(t.id, 'blocks', fromDoc);
        }
        /*
         * 工作区和 VM 也对一遍：本地一次拖放和远程改动交错时，Blockly 手上画的形状可能和 VM 的结果
         * 不一样，而这种差别不会再有别的改动去触发重建。发一条空的远程改动，面板会全量核对、对不上
         * 的脚本按 VM 重建（见 BlocksPanel 里 'remote' 那段）；对得上就什么都不做。
         */
        const editing = this.vm.editingTarget;
        if (editing) {
            this.runtime.emitTargetBlocksChanged(editing.originalTargetId ?? editing.id, [REMOTE_SOURCE, {changed: [], removed: []}]);
        }
    }

    private recoverLocalDuringApply (): void {
        if (!this.maybeLocal.size || this.applying) {
            return;
        }
        const ids = [...this.maybeLocal];
        this.maybeLocal.clear();
        const snapshots = this.localBlocksDuringApply;
        this.localBlocksDuringApply = new Map();
        for (const id of ids) {
            if (this.hooks.canEditBlocks?.() === false) continue;
            const t = this.targetById(id);
            const y = this.r.targets.get(id);
            if (!t || !y) {
                continue;
            }
            const pending = snapshots.get(id);
            if (pending?.size) {
                const blocks = table(y, 'blocks');
                const current = recordsFromVm(t.blocks._blocks);
                this.includeNewLocalBlocks(id, current, blocks, pending);
                let changed = false;
                this.doc.transact(() => {
                    const docNow = readBlocks(blocks);
                    for (const [blockId, snapshot] of pending) {
                        // 记下之后又被删掉的按删掉算（见 collectTarget 里同一条）。
                        const record = snapshot !== null && !(blockId in current) ? null : snapshot;
                        if (record === null) {
                            if (blocks.has(blockId)) {
                                removeBlock(blocks, blockId);
                                changed = true;
                            }
                        } else if (!sameRecord(docNow[blockId], record)) {
                            writeBlocks(blocks, {[blockId]: record});
                            changed = true;
                        }
                    }
                }, LOCAL);
                if (changed) {
                    const records = readBlocks(blocks);
                    this.applyBlocks(t, records);
                    this.setBase(id, 'blocks', recordsFromVm(deriveBlocks(records)));
                }
            }
            const fromDoc = recordsFromVm(deriveBlocks(readBlocks(table(y, 'blocks'))));
            if (!sameRecord(recordsFromVm(t.blocks._blocks), fromDoc)) {
                this.setBase(id, 'blocks', fromDoc);
                this.markLocal(id, ['blocks']);
            }
        }
    }

    private isStageId (id: string): boolean {
        return !!(this.r.targets.get(id)?.get('props') as PropsRecord | undefined)?.isStage;
    }

    private async applyTargetList (dirty: Map<string, Set<Part>>, initial: boolean): Promise<void> {
        const want = sortByOrder([...this.r.targets.entries()]
            .map(([id, y]) => [id, (y.get('props') ?? {}) as PropsRecord] as [string, PropsRecord]));
        const scenes = this.runtime.scenes;
        const multi = !!scenes?.scenes?.length && want.some(([, p]) => p.scene !== undefined);
        // 舞台：每个场景一个。文档里的舞台按场景对上 VM 里那个场景的舞台，id 改成文档里的
        const stageOfScene = (sceneId: string | undefined): Any => {
            if (!multi || !sceneId) {
                return this.runtime.getTargetForStage?.() ?? this.allTargets().find(t => t.isStage);
            }
            return scenes.stageOfScene?.(scenes.get(sceneId)) ?? null;
        };
        for (const [id, props] of want) {
            if (!props.isStage) {
                continue;
            }
            const stage = stageOfScene(typeof props.scene === 'string' ? props.scene : undefined);
            if (stage && stage.id !== id && !this.targetById(id)) {
                stage.id = id;
                const set = dirty.get(id) ?? new Set<Part>();
                ['props', 'codeFiles', 'ext', 'tilemap', 'values', ...TARGET_TABLES].forEach(p => set.add(p as Part));
                dirty.set(id, set);
            }
        }
        for (const t of this.allTargets()) {
            if (t.isStage || this.restoredSnapshotTargets.get(t.id) !== t.sceneId) continue;
            const props = this.r.targets.get(t.id)?.get('props') as PropsRecord | undefined;
            if (props?.scene === t.sceneId) continue;
            if (!scenes?.removeDormantTarget?.(t) && this.targetById(t.id) === t) {
                this.hooks.deleteTarget?.(t);
            }
        }
        const have = new Map(this.allTargets().map(t => [t.id, t]));
        for (const id of this.documentValues.keys()) {
            if (!this.r.targets.has(id)) {
                this.documentValues.delete(id);
            }
        }
        // 删
        for (const [id, t] of have) {
            if (!this.r.targets.has(id) && !t.isStage && !this.localTargetsDuringApply.has(id) && this.targetById(id) === t) {
                this.hooks.deleteTarget?.(t);
            }
        }
        const remainingSnapshots = new Set(this.allTargets()
            .filter(t => this.restoredSnapshotTargets.get(t.id) === t.sceneId).map(t => t.id));
        for (const [id, sceneId] of this.restoredSnapshotTargets) {
            const props = this.r.targets.get(id)?.get('props') as PropsRecord | undefined;
            if (props?.scene === sceneId || !remainingSnapshots.has(id)) {
                this.restoredSnapshotTargets.delete(id);
            }
        }
        // 建
        for (const [id, props] of want) {
            if (have.has(id) || props.isStage || this.localDeletedDuringApply.has(id)) {
                continue;
            }
            /*
             * 归在一个没加载的场景里的角色，等那个场景加载时再建。跨场景角色（scene 是 '*' 或场景 id 列表）不属于
             * 任何一个场景记录，照常建 —— '*' 也是字符串，以前在这里被当成「找不到的场景」跳过，结果进协作 /
             * 刷新以后跨场景角色就没了（建出来之后下面的「场景归属」再把它设成跨场景）。
             */
            if (multi && typeof props.scene === 'string' && props.scene !== '*' &&
                (!scenes.get(props.scene) || ['unloaded', 'loading'].includes(scenes.get(props.scene).state))) {
                continue;
            }
            const t = await this.hooks.createTarget?.(id, props);
            if (t) {
                const set = dirty.get(id) ?? new Set<Part>();
                ['props', 'motion', 'codeFiles', 'ext', 'tilemap', 'values', ...TARGET_TABLES].forEach(p => set.add(p as Part));
                dirty.set(id, set);
            }
        }
        // 场景归属：不在该在的场景里就挪过去（跨场景角色的名单另算）
        if (multi) {
            for (const [id, props] of want) {
                const t = this.targetById(id);
                if (!t || t.isStage) {
                    continue;
                }
                try {
                    if (props.scene === '*' || Array.isArray(props.scene)) {
                        if (stableJson(scenes.getSpriteScenes?.(id)) !== stableJson(props.scene)) {
                            scenes.setSpriteScenes(id, props.scene);
                        }
                    } else if (typeof props.scene === 'string' && scenes.get(props.scene)) {
                        if (['unloaded', 'loading'].includes(scenes.get(props.scene).state)) {
                            continue;
                        }
                        if (scenes.getSpriteScenes?.(id) != null) {
                            scenes.setSpriteScenes(id, null);
                        }
                        if (t.sceneId !== props.scene) {
                            scenes.moveSpriteToScene(id, props.scene);
                        }
                    }
                } catch (e) {
                    this.hooks.log?.('[collab] sync sprite scenes', e);
                }
            }
        }
        for (const sceneId of this.remoteSceneStages) {
            const stageId = want.find(([, props]) => props.isStage && props.scene === sceneId)?.[0];
            if (stageId && stageOfScene(sceneId)?.id === stageId) {
                this.remoteSceneStages.delete(sceneId);
            }
        }
        // 顺序（在场的那批）
        const rt = this.runtime;
        const panel: Any[] = rt.targets;
        const wantOrder = want.map(([id]) => id);
        const current = panel.filter((t: Any) => t.isOriginal).map((t: Any) => t.id);
        const inDocument = new Set(wantOrder);
        const filtered = wantOrder.filter(id => current.includes(id)).concat(current.filter(id => !inDocument.has(id)));
        if (filtered.join() !== current.join()) {
            const byId = new Map(panel.map((t: Any) => [t.id, t]));
            const originals = filtered.map(id => byId.get(id));
            const rest = panel.filter((t: Any) => !t.isOriginal);
            panel.splice(0, panel.length, ...originals, ...rest);
        }
        if (initial) {
            return;
        }
        // 改名等在 props 里
        for (const [id] of want) {
            const set = dirty.get(id) ?? new Set<Part>();
            set.add('props');
            dirty.set(id, set);
        }
    }
    private async applyTarget (id: string, t: Any, y: Y.Map<Any>, parts: Set<Part>, initial: boolean): Promise<boolean> {
        const current = (): boolean => this.targetById(id) === t && this.r.targets.get(id) === y;
        if (parts.has('variables') || parts.has('values')) {
            this.applyVariables(t, plain<VariableRecord>(table(y, 'variables')), initial);
        }
        if (parts.has('costumes')) {
            await this.applyCostumes(t, plain<CostumeRecord>(table(y, 'costumes')), current);
            if (!current()) return false;
        }
        if (parts.has('sounds')) {
            await this.applySounds(t, plain<SoundRecord>(table(y, 'sounds')), current);
            if (!current()) return false;
        }
        if (parts.has('blocks')) {
            this.applyBlocks(t, readBlocks(table(y, 'blocks')));
        }
        if (parts.has('comments') || parts.has('blocks')) {
            this.applyComments(t, plain<CommentRecord>(table(y, 'comments')));
        }
        if (parts.has('frames') || parts.has('blocks')) {
            this.applyFrames(t, plain<Any>(table(y, 'frames')));
        }
        if (parts.has('codeFiles') || parts.has('blocks')) {
            const cf = y.get('codeFiles');
            if (cf && stableJson(cf) !== stableJson(t.codeFiles ?? null)) {
                t.codeFiles = JSON.parse(JSON.stringify(cf));
                // 角色列表里的积木页 / 文件夹树要马上跟着变，不等本地操作
                this.hooks.afterCodeFiles?.(t.id);
            }
        }
        if (parts.has('ext')) {
            const ext = y.get('ext');
            if (stableJson(ext ?? null) !== stableJson(readExtensionStorage(t))) {
                t.extensionStorage = ext ? JSON.parse(JSON.stringify(ext)) : {};
                // 引擎层（物体、挂点、物理、光照）按版本号缓存了这份存档，告诉它整份换了
                this.hooks.afterExtensionStorage?.(t.id);
            }
        }
        if (parts.has('tilemap') || parts.has('costumes')) {
            // 排在造型后面：图块集的图是这只角色的一张造型，要先有
            this.tilemapSync.apply(t, y);
        }
        if (parts.has('props') || parts.has('motion') || parts.has('costumes')) {
            this.applyProps(t, y.get('props') ?? {}, initial);
        }
        return true;
    }

    /** 造型 / 声音的文件夹跟着记录走（没有这个键就是在根上）。 */
    private applyFolder (item: Any, folder: string | undefined): void {
        if ((item.folder ?? '') === (folder ?? '')) {
            return;
        }
        if (folder) {
            item.folder = folder;
        } else {
            delete item.folder;
        }
    }

    private applyProps (t: Any, p: PropsRecord, initial: boolean): void {
        if (!t.isStage && p.name && t.getName() !== p.name) {
            this.vm.renameSprite(t.id, p.name, false);
        }
        // 文件夹：角色放在哪、这个角色（舞台）自己有哪些文件夹。落地后统一发 targetsUpdate，树会刷新
        if (!t.isStage && (t.folder ?? '') !== (p.folder ?? '')) {
            t.folder = p.folder ?? '';
        }
        if (stableJson(t.folders ?? []) !== stableJson(p.folders ?? [])) {
            t.folders = (p.folders ?? []).slice();
        }
        if (stableJson(t.autoFolders ?? []) !== stableJson(p.autoFolders ?? [])) {
            t.autoFolders = (p.autoFolders ?? []).slice();
        }
        // 手动顺序和清单一样整份跟着走
        if (stableJson(t.order ?? {}) !== stableJson(p.order ?? {})) {
            t.order = JSON.parse(JSON.stringify(p.order ?? {}));
        }
        if (stableJson(t.folderStyles ?? {}) !== stableJson(p.folderStyles ?? {})) {
            t.folderStyles = JSON.parse(JSON.stringify(p.folderStyles ?? {}));
        }
        const info: Any = {};
        const set = (k: string, v: Any): void => {
            if (v !== undefined && t[k] !== v) {
                info[k] = v;
            }
        };
        if (!t.isStage) {
            set('draggable', p.draggable);
            set('rotationStyle', p.rotationStyle);
            // 运行中不把别人拖的位置硬拽过来：只在停止时 / 初次装入时应用位置
            const running = this.runtime.threads?.some?.((th: Any) => th.target?.sprite === t.sprite);
            if (initial || !running) {
                set('x', p.x);
                set('y', p.y);
                set('direction', p.direction);
                set('size', p.size);
                set('visible', p.visible);
            }
        }
        if (Object.keys(info).length) {
            info.force = true;
            t.postSpriteInfo(info);
        }
        if (p.currentCostume) {
            const idx = t.getCostumeIndexById?.(p.currentCostume) ?? -1;
            if (idx >= 0 && idx !== t.currentCostume) {
                t.setCostume(idx);
            }
        }
        if (typeof p.volume === 'number' && t.volume !== p.volume) {
            t.volume = p.volume;
        }
        if (t.isStage && typeof p.tempo === 'number') {
            t.tempo = p.tempo;
        }
        if (!t.isStage) {
            if (p.stretch && t.setStretch) {
                t.setStretch(p.stretch[0], p.stretch[1]);
            }
            if (p.bubbleStyle) {
                t.bubbleStyle = {...p.bubbleStyle};
            }
        }
    }

    private applyVariables (t: Any, want: Record<string, VariableRecord>, initial: boolean): void {
        const have = t.variables || {};
        const previousValues = this.documentValues.get(t.id);
        for (const id in have) {
            const v = have[id];
            if (v?.isSceneGhost || v?.sceneGhost) {
                continue;
            }
            if (!want[id]) {
                t.deleteVariable(id, true);
                // 远程删的变量即使被引用也要删（VM 的 isRemoteOperation 在被引用时会 return）
                if (t.variables[id]) {
                    delete t.variables[id];
                }
            }
        }
        for (const id in want) {
            const w = want[id];
            const v = have[id];
            if (!v || v.isSceneGhost || v.sceneGhost) {
                t.createVariable(id, w.name, w.type, false, true);
                const created = t.variables[id];
                if (created) {
                    if (w.isCloud) {
                        created.isCloud = true;
                    }
                    if (w.value !== null && w.value !== undefined) {
                        created.value = Array.isArray(w.value) ? w.value.slice() : w.value;
                    }
                }
                continue;
            }
            if (v.name !== w.name) {
                t.renameVariable(id, w.name);
            }
            if ((initial || !previousValues || stableJson(previousValues[id]) !== stableJson(w.value)) &&
                w.value !== null && w.value !== undefined &&
                stableJson(v.value) !== stableJson(w.value)) {
                v.value = Array.isArray(w.value) ? w.value.slice() : w.value;
            }
        }
        this.documentValues.set(t.id, valuesOf(want));
        this.runtime.scenes?.syncStageVariables?.();
    }

    /** 显式编辑的变量值（监视器里改、列表导入）。 */
    applyVariableValues (t: Any, want: Record<string, VariableRecord>): void {
        for (const id in want) {
            const v = t.variables?.[id];
            const w = want[id];
            if (v && w.value !== null && w.value !== undefined && stableJson(v.value) !== stableJson(w.value)) {
                v.value = Array.isArray(w.value) ? w.value.slice() : w.value;
            }
        }
    }

    private applyBlocks (t: Any, records: Record<string, BlockRecord>): void {
        const want = deriveBlocks(records);
        this.noteDetached(t);
        const blocks = t.blocks;
        const have: Record<string, Any> = blocks._blocks;
        const changedIds: string[] = [];
        const removed: string[] = [];
        for (const id in have) {
            if (!want[id]) {
                removed.push(id);
            }
        }
        for (const id of removed) {
            delete have[id];
        }
        for (const id in want) {
            const w = want[id];
            const h = have[id];
            if (!h) {
                have[id] = w;
                changedIds.push(id);
                continue;
            }
            if (stableJson(comparable(h)) !== stableJson(comparable(w))) {
                // 原地改：别处（线程、缓存）拿着这个对象的引用
                for (const k of Object.keys(h)) {
                    if (!(k in w)) {
                        delete h[k];
                    }
                }
                Object.assign(h, w);
                changedIds.push(id);
            }
        }
        if (!changedIds.length && !removed.length) {
            return;
        }
        blocks._scripts = Object.keys(have).filter(id => have[id].topLevel);
        blocks.resetCache();
        this.runtime.emitProjectChanged?.();
        this.runtime.emitTargetBlocksChanged(t.originalTargetId ?? t.id, [REMOTE_SOURCE, {changed: changedIds, removed}]);
    }

    private applyComments (t: Any, want: Record<string, CommentRecord>): void {
        const have = t.comments || {};
        let changed = false;
        /*
         * 挂在积木上的注释在工作区里是那块积木身上的一个图标 + 气泡，只有重建那块积木才会画出来 /
         * 收回去：新挂上、摘下、换了挂在哪块，都把那块积木（前后两块）报成"变了"，面板按脚本重建。
         * 只改文字、位置、折叠的不用重建，面板的注释比对（syncCommentsFromVm）就地改。
         */
        const hosts = new Set<string>();
        for (const id in have) {
            if (!want[id]) {
                if (have[id].blockId) {
                    hosts.add(have[id].blockId);
                    const blk = t.blocks.getBlock(have[id].blockId);
                    if (blk && blk.comment === id) {
                        delete blk.comment;
                    }
                }
                delete have[id];
                changed = true;
            }
        }
        for (const id in want) {
            const w = want[id];
            const h = have[id];
            if (!h) {
                t.createComment(id, w.blockId, w.text, w.x, w.y, w.width, w.height, w.minimized, true);
                if (w.blockId) {
                    hosts.add(w.blockId);
                }
                changed = true;
                continue;
            }
            const cur = readComments({comments: {[id]: h}})[id];
            if (!sameRecord(cur, w)) {
                if ((h.blockId ?? null) !== (w.blockId ?? null)) {
                    if (h.blockId) {
                        hosts.add(h.blockId);
                        const old = t.blocks.getBlock(h.blockId);
                        if (old && old.comment === id) {
                            delete old.comment;
                        }
                    }
                    if (w.blockId) {
                        hosts.add(w.blockId);
                        const blk = t.blocks.getBlock(w.blockId);
                        if (blk) {
                            blk.comment = id;
                        }
                    }
                }
                Object.assign(h, {text: w.text, x: w.x, y: w.y, width: w.width, height: w.height, minimized: w.minimized, blockId: w.blockId});
                changed = true;
            }
        }
        if (changed) {
            const touched = [...hosts].filter(b => t.blocks.getBlock(b));
            this.runtime.emitTargetBlocksChanged(t.originalTargetId ?? t.id, [REMOTE_SOURCE, {changed: touched, removed: [], comments: true}]);
        }
    }

    private applyFrames (t: Any, want: Record<string, Any>): void {
        const store = t.frames?._frames;
        if (!store) {
            return;
        }
        let changed = false;
        for (const id in store) {
            if (!want[id]) {
                delete store[id];
                changed = true;
            }
        }
        for (const id in want) {
            // 这边还没有这个框（别人新建的）：直接建，不去读一个不存在的框
            const cur = store[id] ? readFrames({frames: {_frames: {[id]: store[id]}}})[id] : null;
            if (!store[id] || !sameRecord(cur, want[id])) {
                store[id] = {id, ...JSON.parse(JSON.stringify(want[id]))};
                changed = true;
            }
        }
        if (changed) {
            this.runtime.emitTargetBlocksChanged(t.originalTargetId ?? t.id, [REMOTE_SOURCE, {changed: [], removed: [], frames: true}]);
        }
    }

    private async applyCostumes (t: Any, want: Record<string, CostumeRecord>, current: () => boolean): Promise<void> {
        const order = sortByOrder(Object.entries(want));
        const list: Any[] = t.sprite?.costumes ?? [];
        // 建 / 改在前、删在后：换掉整套造型时角色不会中途闪成「一张都没有」
        for (const [id, rec] of order) {
            const idx = list.findIndex(c => c.id === id);
            const cur = idx >= 0 ? list[idx] : null;
            if (cur && (cur.md5 || `${cur.assetId}.${cur.dataFormat}`) === rec.md5ext) {
                if (cur.name !== rec.name) {
                    cur.name = rec.name;
                }
                this.applyFolder(cur, rec.folder);
                this.loadedAsset();
                continue;
            }
            let loaded: Any;
            try {
                loaded = await this.hooks.loadCostume?.(t, rec, id);
            } finally {
                this.loadedAsset();
            }
            if (!current()) return;
            if (!loaded) {
                continue;
            }
            // 同一个资源库条目（见 applySounds）：别人每画一笔、存一次，都不该在资源库里多出一条
            if (!loaded.libraryId && cur?.libraryId) {
                loaded.libraryId = cur.libraryId;
            }
            this.applyFolder(loaded, rec.folder);
            if (cur) {
                // 内容变了：换掉
                const at = list.indexOf(cur);
                const wasCurrent = t.currentCostume === at;
                list.splice(at, 1, loaded);
                if (wasCurrent) {
                    t.setCostume(at);
                }
            } else {
                t.addCostume(loaded, list.length, true, 'remote');
            }
        }
        // 删。最后一张也照删：对方把造型删光了，这边也得是零造型（VM 里是合法状态）
        for (let i = list.length - 1; i >= 0; i--) {
            if (!want[list[i].id]) {
                t.deleteCostume(i, true, 'remote');
            }
        }
        // 顺序
        const wantIds = order.map(([id]) => id).filter(id => list.some(c => c.id === id));
        if (list.map(c => c.id).join() !== wantIds.join()) {
            const currentId = list[t.currentCostume]?.id;
            const byId = new Map(list.map(c => [c.id, c]));
            list.splice(0, list.length, ...wantIds.map(id => byId.get(id)), ...list.filter(c => !want[c.id]));
            const idx = list.findIndex(c => c.id === currentId);
            if (idx >= 0) {
                t.setCostume(idx);
            }
        }
        this.fis.set(t.id + ':costumes', Object.fromEntries(order.map(([id, r]) => [id, r.fi])));
        this.runtime.library?.invalidate?.();
    }

    private async applySounds (t: Any, want: Record<string, SoundRecord>, current: () => boolean): Promise<void> {
        const order = sortByOrder(Object.entries(want));
        const list: Any[] = t.sprite?.sounds ?? [];
        for (let i = list.length - 1; i >= 0; i--) {
            if (!want[list[i].id]) {
                t.deleteSound(i);
            }
        }
        for (const [id, rec] of order) {
            const idx = list.findIndex(s => s.id === id);
            const cur = idx >= 0 ? list[idx] : null;
            if (cur && (cur.md5 || `${cur.assetId}.${cur.dataFormat}`) === rec.md5ext) {
                if (cur.name !== rec.name) {
                    cur.name = rec.name;
                }
                this.applyFolder(cur, rec.folder);
                this.loadedAsset();
                continue;
            }
            let loaded: Any;
            try {
                loaded = await this.hooks.loadSound?.(t, rec, id);
            } finally {
                this.loadedAsset();
            }
            if (!current()) return;
            if (!loaded) {
                continue;
            }
            /*
             * 同一个资源库条目：记录里带了就用它；没带（老文档）也别让条目断开 —— 换内容的时候沿用
             * 原来那个声音的条目，库重建时会把条目的内容换成新的 md5，而不是新建一个。
             */
            if (!loaded.libraryId && cur?.libraryId) {
                loaded.libraryId = cur.libraryId;
            }
            this.applyFolder(loaded, rec.folder);
            if (cur) {
                list.splice(list.indexOf(cur), 1, loaded);
            } else {
                t.addSound(loaded, list.length);
            }
        }
        // 声音换了内容：资源库按新 md5 重新对一次条目（不然直接改列表它不知道）
        this.runtime.library?.invalidate?.();
        const wantIds = order.map(([id]) => id).filter(id => list.some(s => s.id === id));
        if (list.map(s => s.id).join() !== wantIds.join()) {
            const byId = new Map(list.map(s => [s.id, s]));
            list.splice(0, list.length, ...wantIds.map(id => byId.get(id)), ...list.filter(s => !want[s.id]));
        }
        this.runtime.emitTargetSoundsChanged?.(t.originalTargetId ?? t.id, ['update', '', {origin: 'remote'}]);
    }

    private applyMonitors (): void {
        const want = plain<Any>(this.r.monitors);
        const rt = this.runtime;
        const state = rt.getMonitorState?.();
        if (!state) {
            return;
        }
        state.forEach((_m: Any, id: string) => {
            if (!want[id]) {
                rt.requestRemoveMonitor(id, true);
            }
        });
        for (const id in want) {
            const w = want[id];
            const cur = state.get(id);
            const rec = cur?.toJS ? cur.toJS() : cur;
            const patch = {
                id,
                visible: w.visible,
                mode: w.mode,
                x: w.x,
                y: w.y,
                width: w.width,
                height: w.height,
                sliderMin: w.sliderMin,
                sliderMax: w.sliderMax,
                isDiscrete: w.isDiscrete
            };
            if (!rec) {
                const target = w.targetId ? this.targetById(w.targetId) : rt.getTargetForStage?.();
                if (!target || ((w.opcode === 'data_variable' || w.opcode === 'data_listcontents') &&
                    !Object.keys(target.variables ?? {}).includes(id))) continue;
                try {
                    this.vm.restoreCollaborativeMonitor({id, ...w});
                } catch (error) {
                    this.hooks.log?.('[collab] restore monitor', id, error);
                }
                continue;
            }
            const differs = Object.entries(patch).some(([k, v]) => v !== undefined && rec[k] !== v);
            if (differs) {
                const {Map: IMap} = (window as Any).__collabImmutable ?? {};
                const payload = IMap ? IMap(patch) : patch;
                rt.requestUpdateMonitor?.(payload);
            }
        }
    }
}

/** 比较两块积木时不看的字段。 */
/**
 * 积木表里有没有"半接着"的积木：parent 指着一块积木，那块积木的 next / 输入口却没指回来。
 *
 * 高频拖动时两个人的改动在同一串脚本上交错落地，VM 偶尔会留下这种一头断开的状态（Blockly 的
 * move 事件按它看到的旧父积木去摘，摘的时候父积木已经被远程改过了）。它在 VM 里既不算顶层也不在
 * 父积木下面，工作区里就是一块"不见了"或"挂错地方"的积木。
 */
export const halfAttached = (blocks: Record<string, Any>): boolean => {
    const state = new Map<string, 1 | 2>();
    for (const id in blocks) {
        const path: string[] = [];
        let cur: string | null = id;
        while (cur && blocks[cur] && !state.has(cur)) {
            state.set(cur, 1);
            path.push(cur);
            cur = blocks[cur].parent ?? null;
        }
        if (cur && state.get(cur) === 1) {
            return true;
        }
        for (const member of path) {
            state.set(member, 2);
        }
    }
    /*
     * 反方向：父积木的 next / 输入口指着一块积木，那块却认别人做父积木（或者被两处同时指着）。VM 序列化
     * 时这块会被写两遍，工作区装的时候 id 撞号、第二份被换成随机 id —— 一块谁也不认的积木，每重建一次
     * 就换一个 id 再冒出来。
     */
    const pointedBy = new Map<string, string>();
    for (const id in blocks) {
        const b = blocks[id];
        const kids: {id: string; covered: boolean}[] = [];
        if (b?.next) {
            kids.push({id: b.next, covered: false});
        }
        for (const k in b?.inputs ?? {}) {
            const inp = b.inputs[k];
            if (inp.block) {
                kids.push({id: inp.block, covered: false});
            }
            if (inp.shadow && inp.shadow !== inp.block) {
                kids.push({id: inp.shadow, covered: true});
            }
        }
        for (const kid of kids) {
            const child = blocks[kid.id];
            if (!child || (kid.covered ? !child.shadow || child.parent !== null || child.topLevel : child.parent !== id) ||
                pointedBy.has(kid.id)) {
                return true;
            }
            pointedBy.set(kid.id, id);
        }
    }
    for (const id in blocks) {
        const b = blocks[id];
        const pb = b?.parent ? blocks[b.parent] : null;
        if (!pb) {
            continue;
        }
        if (pb.next === id) {
            continue;
        }
        let pointed = false;
        for (const k in pb.inputs) {
            if (pb.inputs[k].block === id || pb.inputs[k].shadow === id) {
                pointed = true;
                break;
            }
        }
        if (!pointed) {
            return true;
        }
    }
    return false;
};

const comparable = (b: Any): Any => {
    const out: Any = {
        opcode: b.opcode,
        inputs: b.inputs,
        fields: b.fields,
        next: b.next ?? null,
        topLevel: !!b.topLevel,
        parent: b.parent ?? null,
        shadow: !!b.shadow,
        mutation: b.mutation ?? null,
        comment: b.comment ?? null,
        hidden: !!b.hidden,
        locked: !!b.locked,
        collapsed: !!b.collapsed
    };
    if (b.topLevel) {
        out.x = Math.round(Number(b.x) * 100) / 100;
        out.y = Math.round(Number(b.y) * 100) / 100;
    }
    return out;
};

/** 变量表里只取值。 */
const valuesOf = (vars: Record<string, VariableRecord>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const k in vars) {
        out[k] = vars[k].value;
    }
    return out;
};

export {EMPTY};
