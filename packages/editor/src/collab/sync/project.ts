/**
 * 作品层面的其余内容（阶段 3，REQ-MISC-3~6）：
 *
 *  - `gandi/assets`：Gandi 代码文件的元数据（名字、格式、md5）。正文逐字协同走
 *    `files/<id>`（sync/text），这里只管有哪些文件、叫什么、字节的 md5。
 *  - `gandi/configs`：扩展配置表 —— 粒子资源、物理世界设置都存在这里（gandi-engine
 *    的 controller 写 `runtime.gandi.configs[key]`）。按键同步，最后写入为准。
 *  - `gandi/extensionStorage`：全局扩展存储（角色级的在 targets/<tid>/ext）。
 *  - `library`：资源库条目与文件夹（名字、文件夹、条目身份）。字节按 md5 走资源服务。
 *  - `scenes`：场景的名字、次序、入口；新建 / 复制 / 删除以整个场景为单位。
 *
 * 做法和 sync/engine 一样：VM 事件只当"哪里脏了"的信号，读 VM 现状 → 和上次对齐的
 * "底"比 → 只写本地改过的键；远程改动按键落回 VM。
 */
import * as Y from 'yjs';
import {LOCAL} from './engine';
import {same} from '../model/media';
import {isTextExtension} from '../../files/fileTypes';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

type Part = 'assets' | 'places' | 'configs' | 'extStorage' | 'library' | 'scenes';

export interface ProjectHooks {
    busy?: () => boolean;
    /** 资源（Gandi 文件的字节）先上传。 */
    uploadAsset?: (md5ext: string) => Promise<void>;
    /** 记录可能先于字节到达，等一等。 */
    whenAssetReady?: (md5ext: string) => Promise<void>;
    readOnly?: (part: Part) => boolean;
    log?: (...a: unknown[]) => void;
}

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

export class ProjectSync {
    private vm: Any;
    private doc: Y.Doc;
    private hooks: ProjectHooks;
    private base = new Map<Part, Record<string, unknown>>();
    private dirty = new Set<Part>();
    private remote = new Set<Part>();
    private timer = 0;
    private applying = 0;
    private sceneApplyBefore: Record<string, unknown> | null = null;
    private sceneNamesDuringApply = new Map<string, string>();
    private sceneEntryDuringApply: string | null = null;
    private sceneOrderDuringApply: string[] | null = null;
    private sceneVarsDuringApply: string[] | null = null;
    private applyingSceneOrder = false;
    private remoteRemovingScene = false;
    private knownLocalSceneIds = new Set<string>();
    private scenesDeletedDuringApply = new Set<string>();
    private pendingLocalScenes = new Set<string>();
    private disposers: (() => void)[] = [];
    /** 远程建出一个场景之后（它的舞台是新造的，要换成文档里那个舞台的 id）。 */
    onSceneCreated?: (sceneId: string) => void;
    onSceneVarsApplied?: () => void;
    onSceneWillCreate?: (sceneId: string) => void;
    onSceneCreateFailed?: (sceneId: string) => void;
    onLocalScenesChanged?: (removedSceneIds: string[]) => string[] | void;

    constructor (vm: Any, doc: Y.Doc, hooks: ProjectHooks = {}) {
        this.vm = vm;
        this.doc = doc;
        this.hooks = hooks;
    }

    private get rt (): Any {
        return this.vm.runtime;
    }

    private gandiMap (): Y.Map<Any> {
        return this.doc.getMap('gandi');
    }

    private sub (name: string): Y.Map<Any> {
        const g = this.gandiMap();
        let m = g.get(name);
        if (!(m instanceof Y.Map)) {
            m = new Y.Map();
            this.doc.transact(() => g.set(name, m), LOCAL);
        }
        return m;
    }

    private yFor (part: Part): Y.Map<Any> {
        switch (part) {
        case 'assets': return this.sub('assets');
        case 'places': return this.sub('places');
        case 'configs': return this.sub('configs');
        case 'extStorage': return this.sub('extensionStorage');
        case 'library': return this.doc.getMap('library');
        case 'scenes': return this.doc.getMap('scenes');
        }
    }

    /* ---- 读 VM ---------------------------------------------------------- */

    private read (part: Part): Record<string, unknown> {
        const rt = this.rt;
        switch (part) {
        case 'assets': {
            const out: Record<string, unknown> = {};
            for (const a of rt.gandi?.assets ?? []) {
                out[a.id] = {name: a.name, dataFormat: a.dataFormat, assetId: a.assetId, md5ext: a.md5 || `${a.assetId}.${a.dataFormat}`};
            }
            return out;
        }
        case 'places': {
            // 文件在哪：单独一张表，不动 assets 记录。老客户端重写 assets 时不会把位置冲掉，
            // 也看不到位置，会把所有文件当根目录（内容不丢）。根目录的文件不进这张表。
            const out: Record<string, unknown> = {};
            for (const a of rt.gandi?.assets ?? []) {
                if (a.owner) {
                    out[a.id] = {owner: a.owner, folder: a.folder || ''};
                }
            }
            return out;
        }
        case 'configs':
            return clone(rt.gandi?.configs ?? {});
        case 'extStorage': {
            const out: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(rt.extensionStorage ?? {})) {
                out[k] = clone(v);
            }
            return out;
        }
        case 'library': {
            const lib = rt.library;
            const out: Record<string, unknown> = {};
            if (!lib || lib.disabled) {
                return out;
            }
            const json = lib.serialize?.() ?? null;
            for (const e of json?.entries ?? []) {
                out[e.id] = e;
            }
            out._folders = (json?.folders ?? []).slice().sort();
            return out;
        }
        case 'scenes': {
            const s = rt.scenes;
            const out: Record<string, unknown> = {};
            if (!s?.scenes?.length) {
                return out;
            }
            s.scenes.forEach((scene: Any, i: number) => {
                out[scene.id] = {name: scene.name, index: i};
            });
            out._entry = s.entryId ?? null;
            out._sceneVars = [...(s.sceneVarIds ?? [])].sort();
            return out;
        }
        }
    }

    /**
     * 两个人同时在同一个位置建了同名文件：id 排在后面的那个改名（`data` → `data 2`），两份内容都保留。
     *
     * 每个客户端按同一个规则（id 排序）挑，所以各自算出来的结果一样；改名走正常的本地改名，
     * 之后作为一次普通改动同步出去，别人那边已经是这个名字了就什么都不变。
     */
    private renameClashingFiles (): boolean {
        const gandi = this.rt.gandi;
        let renamed = false;
        const seen = new Map<string, Any>();
        const files = [...(gandi.assets as Any[])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        for (const file of files) {
            const at = gandi.placeOf(file);
            const key = `${at.owner}\u0000${at.folder}\u0000${file.dataFormat}\u0000${file.name}`;
            if (!seen.has(key)) {
                seen.set(key, file);
                continue;
            }
            let n = 2;
            while (gandi.findAtPlace(`${file.name} ${n}`, file.dataFormat, at, file.id)) {
                n++;
            }
            // 不能走 renameGandiAssetById：它正是因为「同位置已有同名」才拒绝，而这就是我们要处理的状态。
            file.name = `${file.name} ${n}`;
            renamed = true;
            this.rt.emitGandiAssetsUpdate?.({type: 'update', data: file});
        }
        return renamed;
    }

    /* ---- 播种 / 启动 ---------------------------------------------------- */

    /** 当前作品的这几部分写进文档（建房间时）。 */
    seed (): void {
        this.doc.transact(() => {
            for (const part of ['assets', 'places', 'configs', 'extStorage', 'library', 'scenes'] as Part[]) {
                const now = this.read(part);
                const m = this.yFor(part);
                for (const k in now) {
                    m.set(k, now[k]);
                }
                this.base.set(part, now);
            }
        }, LOCAL);
        // Gandi 文件的正文：逐字协同用的 Y.Text 起头
        const files = this.doc.getMap<Y.Text>('files');
        this.doc.transact(() => {
            for (const a of this.rt.gandi?.assets ?? []) {
                // 图片、视频这类文件没有「正文」：字节转成字符串会损坏，它们只走资源服务（按校验和存取）。
                if (!files.has(a.id) && isTextExtension(String(a.dataFormat ?? ''))) {
                    const text = new Y.Text();
                    text.insert(0, String(a.asset?.decodeText?.() ?? ''));
                    files.set(a.id, text);
                }
            }
        }, LOCAL);
    }

    /**
     * 把资源库里一个条目的 id 换成文档里那一个（内容相同，只是各自建的时候 id 不同）。
     *
     * 条目本身、指向它的用法（造型 / 声音的 libraryId）一起改，然后让库重建一次。重建按 libraryId 分组，
     * 用法都改过去了，条目就只剩这一个。
     */
    private adoptEntryId (lib: Any, entry: Any, id: string): void {
        const old = entry.id;
        if (old === id) {
            return;
        }
        lib.entries.delete(old);
        entry.id = id;
        lib.entries.set(id, entry);
        const all = this.rt.scenes?.allOriginalTargets?.() ?? this.rt.targets ?? [];
        for (const t of all) {
            for (const item of [...(t.getCostumes?.() ?? []), ...(t.getSounds?.() ?? [])]) {
                if (item.libraryId === old) {
                    item.libraryId = id;
                }
            }
        }
        lib.invalidate?.();
    }

    async start (): Promise<void> {
        for (const part of ['scenes', 'library', 'assets', 'places', 'configs', 'extStorage'] as Part[]) {
            this.remote.add(part);
        }
        await this.applyRemote(true);
        this.knownLocalSceneIds = new Set(Object.keys(this.read('scenes')).filter(id => !id.startsWith('_')));
        const scenes = this.rt.scenes;
        if (scenes) {
            const remove = scenes.remove;
            const add = scenes.add;
            const duplicate = scenes.duplicate;
            scenes.add = async (...args: Any[]): Promise<string> => {
                const id = await add.apply(scenes, args);
                if (!args[3]?.id) this.noteLocalSceneAddition(id);
                return id;
            };
            scenes.duplicate = async (...args: Any[]): Promise<string> => {
                const id = await duplicate.apply(scenes, args);
                this.noteLocalSceneAddition(id);
                return id;
            };
            scenes.remove = (id: string): boolean => {
                const removed = remove.call(scenes, id);
                if (removed && !this.remoteRemovingScene && this.doc.getMap('scenes').has(id)) {
                    this.scenesDeletedDuringApply.add(id);
                    this.dirty.add('scenes');
                    this.schedule();
                }
                return removed;
            };
            this.disposers.push(() => {
                scenes.add = add;
                scenes.duplicate = duplicate;
                scenes.remove = remove;
            });
            const renameScene = this.vm.renameScene;
            const setEntryScene = this.vm.setEntryScene;
            const reorderScene = this.vm.reorderScene;
            const setVariableScope = this.vm.setVariableScope;
            this.vm.renameScene = (id: string, name: string): boolean => {
                const renamed = renameScene.call(this.vm, id, name);
                if (renamed) {
                    this.sceneNamesDuringApply.set(id, scenes.get(id).name);
                    this.noteLocalSceneEdit();
                }
                return renamed;
            };
            this.vm.setEntryScene = (id: string): boolean => {
                const changed = setEntryScene.call(this.vm, id);
                if (changed) {
                    this.sceneEntryDuringApply = id;
                    this.noteLocalSceneEdit();
                }
                return changed;
            };
            this.vm.reorderScene = (id: string, index: number): boolean => {
                const changed = reorderScene.call(this.vm, id, index);
                if (changed) {
                    this.sceneOrderDuringApply = scenes.scenes.map((scene: Any) => scene.id);
                    this.noteLocalSceneEdit();
                }
                return changed;
            };
            this.vm.setVariableScope = (id: string, scope: string): boolean => {
                const changed = setVariableScope.call(this.vm, id, scope);
                if (changed) {
                    this.sceneVarsDuringApply = [...scenes.sceneVarIds].sort();
                    this.noteLocalSceneEdit();
                }
                return changed;
            };
            this.disposers.push(() => {
                this.vm.renameScene = renameScene;
                this.vm.setEntryScene = setEntryScene;
                this.vm.reorderScene = reorderScene;
                this.vm.setVariableScope = setVariableScope;
            });
        }
        const on = (em: Any, ev: string, fn: (...a: Any[]) => void): void => {
            em.on(ev, fn);
            this.disposers.push(() => em.off(ev, fn));
        };
        const mark = (...parts: Part[]) => (): void => {
            if (parts.includes('scenes')) {
                const current = this.read('scenes');
                const want = this.plain(this.yFor('scenes'));
                const base = this.base.get('scenes') ?? {};
                const currentIds = new Set(Object.keys(current).filter(id => !id.startsWith('_')));
                for (const id of currentIds) {
                    if (!(id in want) && (!this.knownLocalSceneIds.has(id) || !(id in base))) {
                        this.pendingLocalScenes.add(id);
                    }
                }
                this.knownLocalSceneIds = currentIds;
            }
            if (this.applying) {
                if (parts.includes('scenes') && this.sceneApplyBefore) {
                    const current = this.read('scenes');
                    const want = this.plain(this.yFor('scenes'));
                    if (typeof current._entry === 'string' && current._entry !== this.sceneApplyBefore._entry &&
                        current._entry !== want._entry) {
                        this.sceneEntryDuringApply = current._entry;
                    }
                    if (Array.isArray(current._sceneVars) && !same(current._sceneVars, this.sceneApplyBefore._sceneVars) &&
                        !same(current._sceneVars, want._sceneVars)) {
                        this.sceneVarsDuringApply = current._sceneVars as string[];
                    }
                    const remoteSceneAdded = this.rt.scenes.scenes.some((scene: Any) =>
                        !(scene.id in this.sceneApplyBefore!) && scene.id in want);
                    if (!this.applyingSceneOrder && !remoteSceneAdded) {
                        const tracked = (id: string): boolean =>
                            (id in this.sceneApplyBefore! && id in want) ||
                            (!(id in this.sceneApplyBefore!) && !(id in want));
                        const beforeOrder = Object.keys(this.sceneApplyBefore).filter(id => !id.startsWith('_') && id in want)
                            .sort((left, right) => (this.sceneApplyBefore![left] as Any).index -
                                (this.sceneApplyBefore![right] as Any).index);
                        const currentOrder = this.rt.scenes.scenes.map((scene: Any) => scene.id).filter(tracked);
                        if (currentOrder.join() !== beforeOrder.join()) {
                            this.sceneOrderDuringApply = currentOrder;
                        }
                    }
                    for (const id in this.sceneApplyBefore) {
                        const name = (current[id] as Any)?.name;
                        if (!id.startsWith('_') && id in want && typeof name === 'string' &&
                            name !== (this.sceneApplyBefore[id] as Any)?.name && name !== (want[id] as Any)?.name) {
                            this.sceneNamesDuringApply.set(id, name);
                        }
                    }
                }
                return;
            }
            parts.forEach(p => this.dirty.add(p));
            this.schedule();
        };
        on(this.rt, 'GANDI_ASSET_UPDATE', mark('assets', 'places'));
        // 远端的文件是异步进 VM 的（要等字节），进来的这一刻才知道有没有和本地撞名。
        // 改完名要让本地改动写回文档，别人那边也就是新名字了。
        on(this.rt, 'GANDI_ASSET_UPDATE_FROM_SERVER', () => {
            if (this.renameClashingFiles()) {
                this.dirty.add('assets');
                this.schedule();
            }
        });
        on(this.rt, 'GANDI_CONFIGS_UPDATE', mark('configs'));
        on(this.rt, 'LIBRARY_UPDATE', mark('library'));
        on(this.rt, 'SCENES_UPDATE', mark('scenes'));
        on(this.rt, 'PROJECT_CHANGED', mark('scenes'));
        // 扩展存储、配置没有统一的事件（扩展直接改对象）：作品一变就复查
        on(this.rt, 'PROJECT_CHANGED', mark('configs', 'extStorage', 'assets', 'places'));
        const onDoc = (events: Y.YEvent<Any>[], tr: Y.Transaction): void => {
            if (tr.origin === LOCAL) {
                return;
            }
            for (const e of events) {
                const root = this.rootOf(e.target);
                if (root) {
                    this.remote.add(root);
                }
            }
            this.schedule();
        };
        this.gandiMap().observeDeep(onDoc);
        this.doc.getMap('library').observeDeep(onDoc);
        this.doc.getMap('scenes').observeDeep(onDoc);
        this.disposers.push(() => {
            this.gandiMap().unobserveDeep(onDoc);
            this.doc.getMap('library').unobserveDeep(onDoc);
            this.doc.getMap('scenes').unobserveDeep(onDoc);
        });
    }

    /** 作品级的本地改动（代码文件、扩展配置、资源库、场景）全部复查并收进文档，收完才返回。 */
    async flushLocal (timeoutMs = 8000): Promise<boolean> {
        (['assets', 'places', 'configs', 'extStorage', 'library', 'scenes'] as Part[]).forEach(p => this.dirty.add(p));
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            window.clearTimeout(this.timer);
            this.timer = 0;
            if (!this.flushing) {
                await this.flush();
            }
            if (!this.dirty.size && !this.flushing) {
                return true;
            }
            if (Date.now() > deadline) {
                this.schedule();
                return false;
            }
            await new Promise(resolve => setTimeout(resolve, 30));
        }
    }

    stop (): void {
        window.clearTimeout(this.timer);
        this.disposers.forEach(fn => fn());
        this.disposers = [];
        this.pendingLocalScenes.clear();
        this.scenesDeletedDuringApply.clear();
        this.sceneNamesDuringApply.clear();
    }

    private rootOf (type: Any): Part | null {
        const want: [Y.AbstractType<Any>, Part][] = [
            [this.sub('assets'), 'assets'],
            [this.sub('places'), 'places'],
            [this.sub('configs'), 'configs'],
            [this.sub('extensionStorage'), 'extStorage'],
            [this.doc.getMap('library'), 'library'],
            [this.doc.getMap('scenes'), 'scenes']
        ];
        let cur = type;
        while (cur) {
            const hit = want.find(([t]) => t === cur);
            if (hit) {
                return hit[1];
            }
            cur = cur._item?.parent ?? null;
        }
        return null;
    }

    private schedule (): void {
        if (this.timer) {
            return;
        }
        this.timer = window.setTimeout(() => {
            this.timer = 0;
            void this.flush();
        }, 30);
    }

    private flushing = false;
    private async flush (): Promise<void> {
        if (this.flushing) {
            this.schedule();
            return;
        }
        this.flushing = true;
        try {
            let busy = !!this.hooks.busy?.();
            for (let attempt = 0; attempt < 4 && this.dirty.size && !busy; attempt++) {
                await this.collect();
                busy = !!this.hooks.busy?.();
            }
            if (busy) {
                window.setTimeout(() => this.schedule(), 150);
            } else if (this.remote.size) {
                await this.applyRemote(false);
            }
        } catch (e) {
            this.hooks.log?.('[collab] project sync', e);
        } finally {
            this.flushing = false;
        }
    }

    /* ---- 本地 → 文档 ----------------------------------------------------- */

    private async collect (): Promise<void> {
        const parts = [...this.dirty];
        this.dirty.clear();
        if (parts.includes('scenes') && !this.hooks.readOnly?.('scenes')) {
            this.applying++;
            try {
                for (const [id, name] of this.sceneNamesDuringApply) {
                    const scene = this.rt.scenes?.get(id);
                    if (scene && scene.name !== name) {
                        try {
                            this.rt.scenes.rename(id, name);
                        } catch (error) {
                            this.hooks.log?.('[collab] restore local scene name', id, error);
                        }
                    }
                }
            } finally {
                this.applying--;
            }
        }
        // 素材在写记录的同一个事务里开始上传，连接层据此把这次改动压到字节传上去之后再发
        const uploads: Promise<void>[] = [];
        const upload = (md5ext: string): void => {
            const p = this.hooks.uploadAsset?.(md5ext);
            if (p) uploads.push(p);
        };
        let removedSceneIds: string[] = [];
        this.doc.transact(() => {
            for (const part of parts) {
                const now = this.read(part);
                if (this.hooks.readOnly?.(part)) {
                    this.base.set(part, now);
                    continue;
                }
                const base = this.base.get(part) ?? {};
                const m = this.yFor(part);
                if (part === 'scenes') {
                    removedSceneIds = Object.keys(base).filter(id => !id.startsWith('_') && !(id in now));
                    for (const id of this.scenesDeletedDuringApply) {
                        if (!removedSceneIds.includes(id)) removedSceneIds.push(id);
                        if (m.has(id)) m.delete(id);
                    }
                }
                for (const k in base) {
                    if (!(k in now) && m.has(k)) {
                        m.delete(k);
                    }
                }
                for (const k in now) {
                    if (part === 'scenes' && this.scenesDeletedDuringApply.has(k)) continue;
                    if (!(k in base) || !same(now[k], base[k]) ||
                        (part === 'scenes' && this.pendingLocalScenes.has(k) && !m.has(k)) ||
                        (part === 'scenes' && this.sceneNamesDuringApply.has(k))) {
                        if (!same(m.get(k), now[k])) {
                            m.set(k, now[k]);
                        }
                        if (part === 'assets') {
                            upload((now[k] as Any).md5ext);
                            // 新文件：正文的 Y.Text 和记录在同一个事务里建，别人拿到记录时正文已经在了
                            // （各自懒建的话两份 Y.Text 抢同一个键，先写的那份整个丢掉）
                            const files = this.doc.getMap<Y.Text>('files');
                            const file = (this.rt.gandi?.assets ?? []).find((a: Any) => a.id === k);
                            if (!(k in base) && !files.has(k) && isTextExtension(String(file?.dataFormat ?? ''))) {
                                const text = new Y.Text();
                                text.insert(0, String(file?.asset?.decodeText?.() ?? ''));
                                files.set(k, text);
                            }
                        }
                    }
                }
                this.base.set(part, now);
                if (part === 'scenes') {
                    for (const id of this.pendingLocalScenes) {
                        if (!(id in now) || (m.has(id) && !this.remote.size && !this.applying)) {
                            this.pendingLocalScenes.delete(id);
                        }
                    }
                    for (const id of this.scenesDeletedDuringApply) {
                        if (!m.has(id)) this.scenesDeletedDuringApply.delete(id);
                    }
                    if (!this.remote.size && !this.applying) {
                        if (this.sceneEntryDuringApply === m.get('_entry')) this.sceneEntryDuringApply = null;
                        if (this.sceneVarsDuringApply && same(this.sceneVarsDuringApply, m.get('_sceneVars'))) {
                            this.sceneVarsDuringApply = null;
                        }
                    }
                    for (const [id, name] of this.sceneNamesDuringApply) {
                        if (!(id in now) || (m.get(id) as Any)?.name === name) this.sceneNamesDuringApply.delete(id);
                    }
                }
            }
            if (parts.includes('scenes') && !this.hooks.readOnly?.('scenes')) {
                const sceneAssets = this.onLocalScenesChanged?.(removedSceneIds);
                sceneAssets?.forEach(upload);
            }
        }, LOCAL);
        if (parts.includes('scenes') && !this.hooks.readOnly?.('scenes') && this.rt.scenes?.scenes?.length) {
            const records: Record<string, {name: string; index: number}> = {};
            for (const [id, record] of Object.entries(this.plain(this.doc.getMap('scenes')))) {
                if (!id.startsWith('_')) records[id] = record as {name: string; index: number};
            }
            this.applying++;
            try {
                this.applySceneNames(this.rt.scenes, this.sceneNames(records));
                this.base.set('scenes', this.read('scenes'));
            } finally {
                this.applying--;
            }
        }
        await Promise.all(uploads);
    }

    /* ---- 文档 → 本地 ----------------------------------------------------- */

    private plain (m: Y.Map<Any>): Record<string, unknown> {
        const out: Record<string, unknown> = {};
        m.forEach((v, k) => {
            out[k] = v instanceof Y.AbstractType ? v.toJSON() : v;
        });
        return out;
    }

    private async applyRemote (initial: boolean): Promise<void> {
        const parts = [...this.remote];
        this.remote.clear();
        this.applying++;
        try {
            // 场景先于别的（角色要归到已有的场景里）
            for (const part of (['scenes', 'library', 'assets', 'places', 'configs', 'extStorage'] as Part[]).filter(p => parts.includes(p))) {
                const want = this.plain(this.yFor(part));
                if (initial && Object.keys(want).length === 0) {
                    // 文档里没有（老房间 / 刚播种前）：以本地为底，下次本地变化再写
                    this.base.set(part, this.read(part));
                    continue;
                }
                const before = part === 'scenes' ? this.read(part) : null;
                this.sceneApplyBefore = before;
                try {
                    await this.applyPart(part, want, before);
                    if (before) {
                        this.applyingSceneOrder = true;
                        try {
                            for (const id of this.scenesDeletedDuringApply) {
                                if (this.rt.scenes?.get(id)) this.removeRemoteScene(id);
                            }
                            for (const [id, name] of this.sceneNamesDuringApply) {
                                const scene = this.rt.scenes?.get(id);
                                if (scene && id in want && scene.name !== name) {
                                    try {
                                        this.rt.scenes.rename(id, name);
                                    } catch (error) {
                                        this.hooks.log?.('[collab] restore local scene name', id, error);
                                    }
                                }
                            }
                            if (this.sceneEntryDuringApply && this.rt.scenes?.get(this.sceneEntryDuringApply) &&
                                this.rt.scenes.entryId !== this.sceneEntryDuringApply) {
                                this.rt.scenes.setEntry(this.sceneEntryDuringApply);
                            }
                            if (this.sceneVarsDuringApply) {
                                const scenes = this.rt.scenes;
                                const desired = new Set(this.sceneVarsDuringApply);
                                for (const id of [...scenes.sceneVarIds] as string[]) {
                                    if (!desired.has(id) && !scenes.setVariableScope(id, 'global')) scenes.sceneVarIds.delete(id);
                                }
                                for (const id of desired) {
                                    if (!scenes.sceneVarIds.has(id) && !scenes.setVariableScope(id, 'scene')) {
                                        scenes.sceneVarIds.add(id);
                                    }
                                }
                                scenes.syncStageVariables?.();
                                this.onSceneVarsApplied?.();
                            }
                            if (this.sceneOrderDuringApply) {
                                const scenes = this.rt.scenes;
                                const present = this.sceneOrderDuringApply.filter(id => scenes.get(id));
                                const order = [...present, ...scenes.scenes.map((scene: Any) => scene.id)
                                    .filter((id: string) => !present.includes(id))];
                                order.forEach((id, index) => {
                                    if (scenes.scenes[index]?.id !== id) scenes.reorder(id, index);
                                });
                            }
                        } finally {
                            this.applyingSceneOrder = false;
                        }
                    }
                } finally {
                    this.sceneApplyBefore = null;
                }
                const after = this.read(part);
                if (part === 'scenes' && before) {
                    for (const id of this.pendingLocalScenes) {
                        if (id in want && id in after && this.yFor('scenes').has(id)) {
                            this.pendingLocalScenes.delete(id);
                        }
                    }
                    const baseline = {...after};
                    let localChanged = false;
                    for (const id in before) {
                        if (!id.startsWith('_') && id in want && !(id in after)) {
                            baseline[id] = want[id];
                            localChanged = true;
                        }
                    }
                    for (const id of this.scenesDeletedDuringApply) {
                        if (id in want && !(id in after)) {
                            baseline[id] = want[id];
                            localChanged = true;
                        }
                    }
                    for (const id in after) {
                        if (!id.startsWith('_') && !(id in want) &&
                            (!(id in before) || this.pendingLocalScenes.has(id))) {
                            delete baseline[id];
                            localChanged = true;
                        }
                    }
                    for (const id of this.sceneNamesDuringApply.keys()) {
                        if (id in after && id in want && (after[id] as Any).name !== (want[id] as Any).name) {
                            baseline[id] = want[id];
                            localChanged = true;
                        }
                    }
                    if (this.sceneEntryDuringApply && after._entry === this.sceneEntryDuringApply &&
                        after._entry !== want._entry) {
                        baseline._entry = want._entry;
                        localChanged = true;
                    }
                    if (this.sceneVarsDuringApply && !same(after._sceneVars, want._sceneVars)) {
                        baseline._sceneVars = want._sceneVars;
                        localChanged = true;
                    }
                    if (this.sceneOrderDuringApply) {
                        for (const id in after) {
                            if (!id.startsWith('_') && id in want && (after[id] as Any).index !== (want[id] as Any).index) {
                                baseline[id] = {...(baseline[id] as Any), index: (want[id] as Any).index};
                                localChanged = true;
                            }
                        }
                    }
                    this.sceneEntryDuringApply = null;
                    this.sceneOrderDuringApply = null;
                    this.sceneVarsDuringApply = null;
                    this.base.set(part, baseline);
                    if (localChanged) {
                        this.dirty.add(part);
                        this.schedule();
                    }
                } else {
                    this.base.set(part, after);
                }
            }
        } finally {
            this.sceneApplyBefore = null;
            this.sceneEntryDuringApply = null;
            this.sceneOrderDuringApply = null;
            this.sceneVarsDuringApply = null;
            this.applying--;
        }
    }

    private noteLocalSceneAddition (id: string): void {
        if (!this.doc.getMap('scenes').has(id)) {
            this.pendingLocalScenes.add(id);
            this.noteLocalSceneEdit();
        }
    }

    private noteLocalSceneEdit (): void {
        this.dirty.add('scenes');
        this.schedule();
    }

    private removeRemoteScene (id: string): void {
        this.remoteRemovingScene = true;
        try {
            this.rt.scenes.remove(id);
        } finally {
            this.remoteRemovingScene = false;
        }
    }

    private sceneNames (records: Record<string, {name: string; index: number}>): Map<string, string> {
        const ordered = Object.entries(records).sort(([leftId, left], [rightId, right]) =>
            (Number(left.index) - Number(right.index)) ||
            (leftId < rightId ? -1 : leftId > rightId ? 1 : 0));
        const reserved = new Set(ordered.map(([, record]) => record.name));
        const claimed = new Set<string>();
        const names = new Map<string, string>();
        for (const [id, record] of ordered) {
            const preferred = record.name;
            let name = preferred;
            for (let suffix = 2; claimed.has(name); suffix++) {
                name = `${preferred} (${suffix})`;
                while (reserved.has(name)) name = `${preferred} (${++suffix})`;
            }
            claimed.add(name);
            names.set(id, name);
        }
        return names;
    }

    private applySceneNames (scenes: Any, names: Map<string, string>): void {
        const pending = scenes.scenes.filter((scene: Any) => names.has(scene.id) && scene.name !== names.get(scene.id));
        while (pending.length) {
            const used = new Set(scenes.scenes.map((scene: Any) => scene.name));
            const ready = pending.find((scene: Any) => !used.has(names.get(scene.id)));
            if (ready) {
                scenes.rename(ready.id, names.get(ready.id));
                pending.splice(pending.indexOf(ready), 1);
                continue;
            }
            const scene = pending.find((candidate: Any) => pending.some((other: Any) =>
                other !== candidate && names.get(other.id) === candidate.name));
            if (!scene) {
                this.hooks.log?.('[collab] scene name is held by a scene that could not be removed');
                break;
            }
            let suffix = 1;
            let temporary = `${scene.name} (sync ${suffix})`;
            while (used.has(temporary) || [...names.values()].includes(temporary)) {
                temporary = `${scene.name} (sync ${++suffix})`;
            }
            scenes.rename(scene.id, temporary);
        }
    }

    private async applyPart (part: Part, want: Record<string, unknown>, localScenesBefore?: Record<string, unknown> | null): Promise<void> {
        const rt = this.rt;
        switch (part) {
        case 'configs': {
            const cur = rt.gandi.configs ?? (rt.gandi.configs = {});
            for (const k of Object.keys(cur)) {
                if (!(k in want)) {
                    delete cur[k];
                }
            }
            for (const k in want) {
                if (!same(cur[k], want[k])) {
                    cur[k] = clone(want[k]);
                    rt.emitGandiConfigsUpdate?.(k, cur[k]);
                }
            }
            return;
        }
        case 'extStorage': {
            const cur = rt.extensionStorage ?? (rt.extensionStorage = {});
            for (const k of Object.keys(cur)) {
                if (!(k in want)) {
                    delete cur[k];
                }
            }
            for (const k in want) {
                if (!same(cur[k], want[k])) {
                    cur[k] = clone(want[k]);
                }
            }
            return;
        }
        case 'assets': {
            const cur: Any[] = rt.gandi.assets;
            for (const a of cur.slice()) {
                if (!(a.id in want)) {
                    this.vm.deleteGandiAssetFromRemote(a.id);
                }
            }
            // 位置在另一张表里；新文件进来时就带上，不然它要等资源下载完才进 VM，
            // 那时位置表早已应用过，它会先落在根目录再跳走。
            const places = this.plain(this.yFor('places')) as Record<string, Any>;
            for (const id in want) {
                const w = {...(want[id] as Any), owner: places[id]?.owner || '', folder: places[id]?.folder || ''} as Any;
                const have = cur.find(a => a.id === id);
                if (have && have.md5 === w.md5ext && have.name === w.name) {
                    continue;
                }
                await this.hooks.whenAssetReady?.(w.md5ext);
                if (have) {
                    this.vm.updateGandiAssetFromRemote(id, w);
                } else {
                    this.vm.addGandiAssetFromRemote(id, w);
                }
            }
            return;
        }
        case 'places': {
            // 文件的位置。文件记录先到（assets 在前），位置后到；位置表里没有的文件就是根目录。
            for (const a of rt.gandi.assets as Any[]) {
                const w = (want as Any)[a.id];
                const owner = w?.owner || '';
                const folder = w?.folder || '';
                if ((a.owner || '') !== owner || (a.folder || '') !== folder) {
                    a.owner = owner;
                    a.folder = folder;
                    rt.emitGandiAssetsUpdateFromServer?.({type: 'update', data: a});
                }
            }
            this.renameClashingFiles();
            return;
        }
        case 'library': {
            const lib = rt.library;
            if (!lib || lib.disabled) {
                return;
            }
            const {_folders: folders, ...entries} = want as Any;
            for (const folder of (folders ?? []) as string[]) {
                try {
                    lib.createFolder(folder);
                } catch { /* 已有 */ }
            }
            for (const id in entries) {
                const w = entries[id];
                const e = lib.entries.get(id);
                if (!e) {
                    /*
                     * 文档里有、这边没有的条目。
                     *
                     * 同一个内容（同 md5、同类型）这边已经有一条了，只是 id 不一样（进房间时作品是从文档
                     * 重建的，资源库在那一刻按 md5 各自新建了条目）：不再装一条，把这边那条的 id 改成
                     * 文档里的 —— 两边的条目 id 从此对齐，用法也一起改指过去。按表再装一条的话，资源库里
                     * 每个素材都会多出一个"未使用"的副本，每次进出、每次换内容都再多一批。
                     */
                    const twin = [...lib.entries.values()].find((x: Any) => x.type === w.type && x.assetId === w.assetId &&
                        !(x.id in entries));
                    if (twin) {
                        this.adoptEntryId(lib, twin, id);
                        if (twin.name !== w.name) {
                            lib.rename(id, w.name);
                        }
                        if ((twin.folder ?? '') !== (w.folder ?? '')) {
                            lib.move(id, w.folder ?? '');
                        }
                        continue;
                    }
                    // 别人新建的条目（没有用法）：按表装进来，字节从资源服务拉
                    await this.hooks.whenAssetReady?.(w.md5ext);
                    lib.loadTable({entries: [w]});
                    lib.loadOrphanAssets?.(null);
                    continue;
                }
                if (e.name !== w.name) {
                    lib.rename(id, w.name);
                }
                if ((e.folder ?? '') !== (w.folder ?? '')) {
                    lib.move(id, w.folder ?? '');
                }
            }
            for (const [id] of lib.entries) {
                if (!(id in entries)) {
                    try {
                        lib.remove(id, {detachUses: false});
                    } catch { /* 还有用法的条目由角色那边的同步去掉 */ }
                }
            }
            lib.invalidate?.();
            return;
        }
        case 'scenes': {
            const s = rt.scenes;
            if (!s?.scenes?.length) {
                return;
            }
            const {_entry: entry, _sceneVars: sceneVars, ...recs} = want as Any;
            const names = this.sceneNames(recs);
            // 别人新建 / 复制的场景：按原 id 建一个空场景（只有舞台），里面的舞台和角色由
            // targets 同步按各自的 props.scene 填进来
            for (const id in recs) {
                if (this.scenesDeletedDuringApply.has(id)) continue;
                if (s.scenes.some((x: Any) => x.id === id)) {
                    continue;
                }
                const stageJson = {
                    isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {},
                    currentCostume: 0,
                    costumes: [{assetId: 'cd21514d0531fdffb22204e0ec5ed84a', name: 'backdrop1',
                        md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg', dataFormat: 'svg', rotationCenterX: 240, rotationCenterY: 180}],
                    sounds: [], volume: 100
                };
                try {
                    this.knownLocalSceneIds = new Set(s.scenes.map((scene: Any) => scene.id));
                    this.onSceneWillCreate?.(id);
                    await s.add(names.get(id), [stageJson], null, {id});
                    this.onSceneCreated?.(id);
                } catch (e) {
                    this.onSceneCreateFailed?.(id);
                    this.hooks.log?.('[collab] add scene', e);
                }
            }
            for (const scene of s.scenes.slice()) {
                const w = recs[scene.id];
                if (!w && !this.pendingLocalScenes.has(scene.id) &&
                    (localScenesBefore === undefined || localScenesBefore === null || scene.id in localScenesBefore)) {
                    try {
                        this.removeRemoteScene(scene.id);
                    } catch (e) {
                        this.hooks.log?.('[collab] remove scene', e);
                    }
                    continue;
                }
            }
            this.applySceneNames(s, names);
            // 次序
            const order = Object.entries(recs).sort((a: Any, b: Any) => a[1].index - b[1].index).map(([id]) => id);
            this.applyingSceneOrder = true;
            try {
                order.forEach((id, i) => {
                    const at = s.scenes.findIndex((x: Any) => x.id === id);
                    if (at !== -1 && at !== i) {
                        try {
                            s.reorder(id, i);
                        } catch { /* ignore */ }
                    }
                });
            } finally {
                this.applyingSceneOrder = false;
            }
            if (entry && s.entryId !== entry && s.scenes.some((x: Any) => x.id === entry)) {
                try {
                    s.setEntry(entry);
                } catch { /* 还没加载的场景不能设为入口 */ }
            }
            if (Array.isArray(sceneVars) && s.sceneVarIds) {
                const next = new Set<string>(sceneVars.filter((id: unknown): id is string => typeof id === 'string'));
                for (const id of [...s.sceneVarIds] as string[]) {
                    if (!next.has(id) && !s.setVariableScope?.(id, 'global')) {
                        s.sceneVarIds.delete(id);
                    }
                }
                for (const id of next) {
                    if (!s.sceneVarIds.has(id) && !s.setVariableScope?.(id, 'scene')) {
                        s.sceneVarIds.add(id);
                    }
                }
                s.syncStageVariables?.();
                this.onSceneVarsApplied?.();
            }
            return;
        }
        }
    }
}
