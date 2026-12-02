/**
 * MCP 工具在编辑器这一侧的实现。本机 MCP（localMcp.ts）和沙箱脚本里的 tools.call 都走这里。
 */
import {engine, targetById} from '@/vm/engine';
import {notifyCodeFilesChanged} from '@/files/codeFiles';
import {flushCollab, getCollabState, noteExplicitEdit} from '@/collab/session';
import {extraPermForNewPath, permForFileId, permForNewPath} from './collabPerms';
import {t} from '@/i18n';
import {getBlocksHelp, getBlocksHelpPage, getDslGuide} from '@/dsl';
import {installExtensionsForDsl, registryExtensionIds, runtimeSchema} from '@/dsl/runtimeSchema';
import {dslExtensionNeeds, projectNamesOf} from '@/dsl/extensionNeeds';
import {DATA_STRUCTURES_FIX} from '@/dsl/sugar/moreDataTypesSyntax';
import {ask} from '@/ui/ask';
import {VirtualFiles, FileError, type FileSource} from './virtualFiles';
import {prepareReadExtensions, readInstalledExtensions} from './readExtensionsHost';
import type {ReadExtensionReport} from './readExtensions';
import {sliceFileRead} from './fileReadRange';
import {findFiles, searchFiles, type FileFilters, type SearchFilesOptions} from './fileQuery';
import {createVmResource, setAssetRecycler, takeScoreLevels, vmProjectSources} from './vmProject';
import {rememberAsset, rememberSprite} from '@/trash/bin';
import {blankStage} from '@/scenes/scenes';
import {assertScenePermission, listScenes, runSceneEdit, sceneOverview} from './scenes';
import {addExtension} from './extensionTools';
import {discoverExtensions, discoverExtension, discoverExtensionSources, type ExtensionDiscoveryOptions} from './extensionDiscovery';
import {discoverExtensionBlocks, type ExtensionBlocksOptions} from './extensionDiscoveryBlocks';
import {applyPatch} from './applyPatch';
import {Transaction} from './transaction';
import {sha256} from './sha256';
import {arrangeProject, type ArrangeArgs} from './arrange';
import {editFile, type EditFileArgs} from './exactEdit';
import {parseTestSuite} from './testSuite';
import {runSavedTestSuite} from './testSuiteHost';
import {hasDeviceAuthorization} from './deviceTrust';
import {runSandboxScript} from './sandbox/host';
import {runInWorker} from './sandbox/inWorker';
import type {Approve} from './sandbox/network';
import {TurnLog} from './turns';
import {exportProjectSb3} from './projectExport';
import {projectOutline} from './outline';
import {describeSb3Error} from './serializationError';
import {readProjectSettings, setProjectSetting} from '@/vm/projectSettings';
import {getProjectSettings, setProjectSettings, type SettingsIO, type ToolSettings} from './projectSettingsTool';
import {evaluateAssertion, readState, runProject, readLogs as readRunnerLogs, installRunnerDiagnostics,
    runnerProjectOptions, type LogQuery, type RunOptions, type StateQuery} from './runner';
import {setRigViewer, viewFile, viewRig, stageCaptureCapabilities, stageCaptureDescription} from './view';
import {createRigFile, rigOverlayOf, rigSources} from './rigFiles';
import {createEffectFile, effectSources, isEffectPath} from './effectFiles';
import {tilemapSource} from './tilemapFiles';
import {schemaToken as schemaTokenOf} from './schemaToken';
import {deleteRestorePoints, listRestorePoints, prepareRestore, listRestoreOperations, saveRestorePoint} from '@/restore/store';
import {lintProject} from '@/lint/scan';
import {BackgroundStage} from '@/runner/host';
import {createOperation, operationWait, projectOperationState, type OperationContext} from './operation';
import {guardExtensionInstall} from '@/dsl/runtimeSchema';
import {runSceneAction, pickSceneView, requireHostStageConfirmation, type SceneRuntimeArgs} from './sceneRuntime';
import {validateToolArgs, toolDescriptors} from '../../../cli/lib/tool-contract.mjs';

/*
 * 运行调试默认在后台舞台（屏幕外 iframe 里的一台独立 VM）上做，不碰用户正在用的舞台；
 * runner: 'host-stage' 才接管编辑器的真实舞台（旧行为，用户能看着它跑）。
 * 作品每改一次代号加一，后台舞台下一次用之前按代号判断要不要重装。
 */
installRunnerDiagnostics(engine.vm, window);
let projectVersion = 0;
// 改动（PROJECT_CHANGED）和整份换了作品（打开、进协作：PROJECT_LOADED）都算。切换编辑目标不算：它不改作品
engine.vm.runtime.on('PROJECT_CHANGED', () => { projectVersion++; });
for (const event of ['FRAMERATE_CHANGED', 'STAGE_SIZE_CHANGED', 'GANDI_ASSET_UPDATE', 'GANDI_ASSET_UPDATE_FROM_SERVER'])
    engine.vm.runtime.on(event, () => {projectVersion++;});
engine.vm.on('PROJECT_LOADED', () => { projectVersion++; });
const background = new BackgroundStage({
    /*
     * 不调 storeProjectOptions：它往舞台上加一条配置注释并发 PROJECT_CHANGED —— 会改用户的作品（协作中还会写进
     * 协作文档），代号也跟着变，下一次又得重装。舞台尺寸 sb3 里本来就带（gandi.stage）。
     */
    save: async () => {
        const blob: Blob = await engine.vm.saveProjectSb3();
        return blob.arrayBuffer();
    },
    version: () => projectVersion,
    options: () => runnerProjectOptions(engine.vm)
});
// Whole-project replacement also replaces the background realm. Third-party extensions
// may retain module/prototype state even after normal VM cleanup; never inherit it across projects.
engine.vm.on('PROJECT_LOADING', () => background.dispose('Project replacement'));


type Runner = 'background' | 'host-stage';
const runnerOf = (args: ToolArgs): Runner => {
    const runner = args.runner ?? 'background';
    if (runner !== 'background' && runner !== 'host-stage') {
        throw new FileError('E_RUNNER', 'runner must be "background" or "host-stage"');
    }
    return runner;
};
const withoutRunner = (args: ToolArgs): ToolArgs => {
    const {runner: _runner, ...rest} = args;
    return rest;
};

const runTool = async (args: ToolArgs, context: OperationContext): Promise<unknown> => {
    context.check();
    if (runnerOf(args) === 'host-stage') {
        guardWrite();
        return {...await runProject(engine.vm, withoutRunner(args) as RunOptions, () => {
            context.check();
            guardWrite();
        }, () => {
            const state = projectOperationState();
            return state.generation === context.generation && !state.loading;
        }, true), runner: 'host-stage'};
    }
    // 装载校验失败时把几十条 schema 原文压成 ≤5 条，并用积木 id 回查所属角色/页面
    return background.run(withoutRunner(args) as RunOptions, context).catch(error => { throw describeSb3Error(error, engine.vm) ?? error; });
};

/*
 * 协作中 MCP 照常写作品：写的是本机 VM，同步引擎把变化收进协作文档（和人在界面上编辑同一条路），
 * 服务端再按文档路径校验权限。MCP 的身份就是配对它的这个人，按他的账号权限。
 *
 * 这里在改 VM 之前按同一张权限表先挡一次（collabPerms.ts）：越权的改动要是先落进 VM，服务端撤销之后
 * 整个连接会被断开重进。正在进入协作（作品整份换成协作里那一份）时一律不许写。
 */
const collab = (): boolean => !!getCollabState().room;
const joining = (): boolean => !!getCollabState().joining;
const hasPerm = (perm: string): boolean => getCollabState().perms.includes(perm);
const canWriteFile = (id: string): boolean => {
    if (joining()) return false;
    if (!collab()) return true;
    const perm = permForFileId(id);
    return !!perm && hasPerm(perm);
};
/** 没有具体文件的写（装扩展、脚本整体提交）：进入协作过程中不许，协作中至少要有编辑权。 */
const editable = (): boolean => !joining() && (!collab() || getCollabState().perms.some(p => p.startsWith('edit.')));

const denied = (perm: string, path?: string): FileError => new FileError('E_PERM',
    t('协作中没有权限：{perm}', {perm}), path, {missingPermission: perm});

/*
 * runtimeSchema() 把 Blockly 里每一种积木都实例化一遍才导出 schema，一次要上百毫秒；积木页的版本号和打印
 * 每个文件都要问一次，大作品列文件就是被它拖到超时的。Blockly 积木定义和已装扩展的积木不变就复用上一份。
 */
let schemaCache: {token: string; value: ReturnType<typeof runtimeSchema>} | null = null;
const schemaToken = (): string | null => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const Blockly = (window as any).Blockly;
    if (!Blockly?.Blocks) return null; // Blockly 还没加载：runtimeSchema 返回随包的核心 schema，本来就便宜
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const info: any[] = (engine.vm.runtime as any)._blockInfo ?? [];
    return schemaTokenOf(Object.keys(Blockly.Blocks).length, info);
};
const cachedRuntimeSchema = (): ReturnType<typeof runtimeSchema> => {
    const token = schemaToken();
    if (token === null) return runtimeSchema();
    if (schemaCache?.token === token) return schemaCache.value;
    const value = runtimeSchema();
    schemaCache = {token, value};
    return value;
};

const readToolSettings = (): ToolSettings => ({...readProjectSettings(),
    stageWidth: engine.stageWidth, stageHeight: engine.stageHeight});
const setToolSetting: SettingsIO['set'] = (key, value) => {
    if (key === 'stageWidth') engine.setStageSize(value as number, engine.stageHeight);
    else if (key === 'stageHeight') engine.setStageSize(engine.stageWidth, value as number);
    else setProjectSetting(key, value as never);
};

// AI 删造型 / 声音和编辑器一样先进回收站（vmProject 不直接依赖编辑器，由这里注入）
setAssetRecycler(rememberAsset);

/** 写粒子效果前：权限和装配一样（collabPerms 的 effect） */
const guardEffects = (): void => {
    const perm = permForFileId('effect:')!;
    if (joining()) throw new FileError('E_PERM', t('正在加入协作，请稍后再写入'));
    if (collab() && !hasPerm(perm)) throw denied(perm);
};

export const files = new VirtualFiles(() => [...vmProjectSources(engine.vm, {
    // 真实编辑器里的积木和已装扩展：不传的话扩展积木在 MCP 里一律认不出来
    schema: cachedRuntimeSchema,
    codeFilesChanged: notifyCodeFilesChanged,
    canWrite: editable,
    // 装配拆成文件，写入走 engine/objects 的正规路径（撤销栈、版本号、碰撞索引都跟着）
    rig: (target, prefix, guard) => {
        const map = tilemapSource(target, prefix, guard);
        return map ? [...rigSources(target, prefix, guard), map] : rigSources(target, prefix, guard);
    }
}), ...effectSources(guardEffects)].map(file => ({...file, canWrite: () => canWriteFile(file.id) && (file.canWrite?.() ?? true),
    // 只读视图（颜色太多的字符画）仍可删：删除的权限不看它能不能写，但协作权限照旧
    ...(file.canRemove ? {canRemove: () => canWriteFile(file.id) && file.canRemove!()} : {})})),
async (path: string, content: string, commitGuard): Promise<string | void> => {
    if (joining()) throw new FileError('E_PERM', t('正在加入协作，请稍后再写入'), path);
    // 粒子效果：/粒子效果/…（effectFiles.ts）
    if (isEffectPath(path)) return createEffectFile(path, content, guardEffects, commitGuard);
    if (collab() && !hasPerm(permForNewPath(path))) throw denied(permForNewPath(path), path);
    const extraPerm = extraPermForNewPath(path); // 跨场景角色：还要场景成员权限
    if (collab() && extraPerm && !hasPerm(extraPerm)) throw denied(extraPerm, path);
    // 单张造型的一层装配（<角色>/装配/<物体>/造型/<造型>/碰撞体.json）：建在那张造型上
    const owner = vmProjectSources(engine.vm).find(file => file.kind === 'sprite' &&
        path.startsWith(file.path.slice(0, -'sprite.json'.length)));
    if (owner) {
        const target = targetById(owner.id.slice('sprite:'.length));
        const prefix = owner.path.slice(0, -'/sprite.json'.length);
        const created = target && createRigFile(target, prefix, path, content, () => {
            if (joining() || (collab() && !hasPerm(permForNewPath(path))))
                throw new FileError('E_PERM', 'Project editing is unavailable', path);
        }, commitGuard);
        if (created) return created;
    }
    return createVmResource(engine.vm, path, content, () => {
        if (joining()) return false;
        return !collab() || hasPerm(permForNewPath(path));
    }, undefined, {schema: cachedRuntimeSchema, codeFilesChanged: notifyCodeFilesChanged, commitGuard});
});

// view 画装配文件：造型上叠碰撞框、光源范围、发射区
setRigViewer((id, args) => {
    const overlay = rigOverlayOf(id, args.costume as string | undefined);
    return overlay ? viewRig(overlay.costume, overlay, {scale: args.scale as number | undefined}) : null;
});

const guardWrite = (): void => {
    if (joining()) throw new FileError('E_PERM', t('正在加入协作，请稍后再写入'));
    if (!editable()) throw denied('edit.*');
};

/** 写已有文件前：协作中缺哪项权限就直接说出来（虚拟文件那一层只知道「不能写」） */
const guardFile = (ref: string): void => {
    if (!collab()) return;
    const file = files.source(ref);
    const perm = file ? permForFileId(file.id) : null;
    if (perm && !hasPerm(perm)) throw denied(perm, file!.path);
};

/**
 * 协作中写完之后：把 VM 里的改动立刻收进协作文档，结果里带上同步状态。
 * 不等下一帧的自动收集 —— 工具返回时，别人应该已经能收到（离线的等重连补发）。
 */
const withCollab = async <T extends object>(result: T): Promise<T & {collab?: {written: boolean; online: boolean}}> => {
    const synced = await flushCollab();
    return synced ? {...result, collab: synced} : result;
};

/*
 * 角色的位置、大小、方向、显隐、当前造型是「编辑态」：同步引擎平时不收（作品运行时它们每帧都在变），
 * 只在显式编辑时写（舞台上拖、属性栏改）。MCP 写 sprite.json 就是一次显式编辑，照同一条路标出来。
 */
const EXPLICIT = /^sprite:(.+)$/;
files.observe({
    before: () => undefined,
    after: ({id}) => {
        const match = EXPLICIT.exec(id);
        if (match) noteExplicitEdit(match[1]);
    }
});

/**
 * AI 写的 DSL 里用到还没装的扩展：拿扩展 id 去扩展库找，找到就装上，schema 这才有那些积木。
 * 扩展库里没有的，报 E_EXTENSION 回给 AI（附缺的积木），不写入。协作中装扩展要 edit.project（写作品元数据）。
 */
const prepareExtensions = async (content: string, context: OperationContext): Promise<{installed: string[]} | null> => {
    context.check();
    // 带着作品当前的 schema 解析：装了「高级数据结构」时 store.set / o.push(1) 是糖，不是缺扩展（见 dsl/extensionNeeds.ts）
    const needs = dslExtensionNeeds(content, runtimeSchema() as never, registryExtensionIds(), projectNamesOf(engine.vm));
    if (needs.sugar.length) {
        throw new FileError('E_MDT_MISSING', t('这段代码使用了「高级数据结构」的写法（{names}），但作品尚未安装该扩展', {names: needs.sugar.join('、')}),
            undefined, {sugar: needs.sugar, extensionIds: ['moreDataTypes', 'test.moreDataTypes'], fix: DATA_STRUCTURES_FIX});
    }
    if (!needs.missing.size) return null;
    /*
     * 没装的扩展不再按「页面上本来就有」放行：含缺扩展积木的页是只读预览，写回会改动它们的隐藏结构，
     * 所以这里照新写的积木一样先装；装不上，写入层（vmProject 的 E_DEGRADED_WRITE）会拒绝。
     */
    const fix = await installExtensionsForDsl(content, context);
    if (fix.notFound.length) {
        throw new FileError('E_EXTENSION', t('扩展库中找不到 DSL 使用的扩展：{ids}', {ids: fix.notFound.join('、')}),
            undefined, {notFound: fix.notFound, fix: 'Use list_extensions to find the right extensionId'});
    }
    return fix.installed.length ? {installed: fix.installed} : null;
};

export const turns = new TurnLog(files);

/** 补丁里新写的 .js 积木页可能用到没装的扩展：先装 */
const prepareExtensionsInPatch = async (patch: string, context: OperationContext): Promise<{installed: string[]} | null> => {
    const added = patch.split(/\r?\n/).filter(line => /^[+ ]/.test(line) && !line.startsWith('+++'))
        .map(line => line.slice(1)).join('\n');
    return added.trim() ? prepareExtensions(added, context).catch(error => {
        // 补丁里的片段不一定是完整的 DSL，解析不了就不预装，交给检查报错
        if (error instanceof FileError && error.code !== 'E_PARSE') throw error;
        return null;
    }) : null;
};

/** 脚本联网：逐次问用户（这次运行里同一主机的 GET 只问一次） */
const approveNetwork = (context: OperationContext): Approve => request => hasDeviceAuthorization(context) ?
    Promise.resolve(true) : ask({
    signal: context.signal,
    title: t('自动化脚本请求联网'),
    body: <>
        <div>{t('脚本：{script}', {script: request.script})}</div>
        <div>{t('请求：{method} {url}', {method: request.method, url: request.url})}</div>
        {request.purpose ? <div>{t('用途：{purpose}', {purpose: request.purpose})}</div> : null}
        <div>{request.method === 'GET' || request.method === 'HEAD' ?
            t('允许后，本次运行中读取该网站时不再询问。') : t('此请求会向外发送数据，每次均需确认。')}</div>
    </>,
    okLabel: t('允许')
});

export type ToolArgs = Record<string, unknown>;

/*
 * 读取路径的扩展：要读的积木页用到没装的扩展，先和写入一样按需装上（扩展库里找不到、没有权限、用户不同意、装失败：
 * 不装，该页退回只读预览）。批量取内容之前一次算出要读的页缺哪些扩展，装一次。
 */
const prepareRead = async (sources: Array<FileSource | null | undefined>, context?: OperationContext): Promise<ReadExtensionReport | null> => {
    const pages = sources.filter((source): source is FileSource => !!source && source.kind === 'blocks');
    if (!pages.some(source => source.extensionNeeds?.().size)) return null;
    const own = context ?? createOperation();
    try { return await prepareReadExtensions(pages, own); } finally { if (!context) own.dispose(); }
};
/** 读取结果里说明环境被动过（installedExtensions）或哪些扩展缺（missingExtensions）；数组结果原样返回 */
const annotateRead = <T,>(result: T, report: ReadExtensionReport | null, markDegraded = false): T => {
    if (!report || (!report.installed.length && !report.missing.length) || !result || typeof result !== 'object' ||
        Array.isArray(result)) return result;
    return {...result, ...(report.installed.length ? {installedExtensions: report.installed} : {}),
        ...(report.missing.length ? {...(markDegraded ? {degraded: true} : {}), missingExtensions: report.missing} : {})};
};
/** 作品里还缺的扩展（按积木页汇总），不装、不打印，只扫积木的操作码 */
const projectMissingExtensions = (sources: FileSource[]): Array<{extension: string; blocks: string[]; pages: number}> => {
    const found = new Map<string, {blocks: Set<string>; pages: number}>();
    for (const source of sources) {
        if (source.kind !== 'blocks' || !source.extensionNeeds) continue;
        try {
            for (const [extension, opcodes] of source.extensionNeeds()) {
                const entry = found.get(extension) ?? {blocks: new Set<string>(), pages: 0};
                opcodes.forEach(opcode => entry.blocks.add(opcode));
                entry.pages++;
                found.set(extension, entry);
            }
        } catch { /* 汇总不该让概览失败 */ }
    }
    return [...found].map(([extension, entry]) => ({extension, blocks: [...entry.blocks], pages: entry.pages}));
};

/**
 * 路径参数允许省略 `~标识`（见 VirtualFiles.canonicalPath）：在工具入口统一换成规范路径，
 * 后面按前缀过滤、按路径判权限的代码看到的都是规范路径。
 */
const canonicalArgs = (args: ToolArgs, source: {canonicalPath(ref: string): string}): ToolArgs => {
    let out = args;
    for (const key of ['ref', 'prefix', 'to'] as const) {
        const value = args[key];
        if (typeof value !== 'string' || !value.startsWith('/')) continue;
        const canonical = source.canonicalPath(value);
        if (canonical !== value) out = {...out, [key]: canonical};
    }
    return out;
};

/** 只读工具 + 检查：沙箱脚本里能直接调的那些 */
export const readTool = async (name: string, args: ToolArgs, context?: OperationContext): Promise<unknown> => {
    validateToolArgs(name, args);
    context?.check();
    const requestFiles = context ? files.withGuard(() => context.check()) : files;
    args = canonicalArgs(args, requestFiles);
    const queryFiles = {
        assertCurrent: () => requestFiles.assertCurrent(),
        sourceList: () => requestFiles.sourceList(),
        revisionNow: (source: Parameters<typeof requestFiles.revisionNow>[0]) => requestFiles.revisionNow(source),
        getProjectRevision: () => `${projectOperationState().generation}:${projectVersion}`
    };
    switch (name) {
    case 'tools': return {tools: toolDescriptors};
    case 'list_files': {
        /*
         * 按类型过滤：只要积木页（kind: "blocks"）、只要造型…… 装配文件每个造型好几份，不过滤的话一个大作品
         * 列出来几百行。exclude 反过来：除了这些都要（常用 "rig"）。
         */
        const kinds = (value: unknown): Set<string> | null => value === undefined ? null :
            new Set((Array.isArray(value) ? value : [value]).map(String));
        const only = kinds(args.kind);
        const except = kinds(args.exclude);
        const prefix = String(args.prefix ?? '');
        /*
         * 装配文件（每个造型一份碰撞体、每个物体好几节）默认不列：一个大作品能多出几百行，把真正要找的文件挤掉。
         * 要看它们：includeRig: true、kind 里写 "rig"、自己给 exclude（给了就完全照你写的）、或者 prefix 本身就在装配目录里。
         */
        const showRig = args.includeRig === true || !!only?.has('rig') || except !== null || prefix.includes('/装配/'); // @i18n-ignore virtual path
        // 过滤在读任何东西之前做：kind / exclude / prefix 都是看路径和类型的，不需要算版本号
        const listed = await requestFiles.list(prefix, {kind: only, exclude: except ?? (showRig ? null : ['rig'])});
        if (showRig) return listed;
        const hidden = requestFiles.sourceList().filter(file => file.kind === 'rig' && file.path.startsWith(prefix) &&
            (!only || only.has('rig'))).length;
        return hidden ? {files: listed, hidden: {rig: hidden},
            hint: 'Rig files (collision/emitter/light sections, and 动画.json = animation clips and the animation state machine, read it before changing sprite animation) are hidden by default; pass includeRig: true or kind: "rig" to list them.'} : // @i18n-ignore agent hint
            listed;
    }
    case 'read_file': {
        const ref = String(args.ref);
        const report = await prepareRead([requestFiles.source(ref)], context);
        return annotateRead(sliceFileRead(await requestFiles.read(ref, {full: args.full === true}),
            {offset: args.offset as number | undefined, limit: args.limit as number | undefined}), report, true);
    }
    case 'get_overview': {
        // 只数个数：不需要每个文件的版本号和大小，更不需要读内容
        const kindsOfFiles = requestFiles.sourceList().map(file => file.kind);
        const byKind: Record<string, number> = {};
        for (const kind of kindsOfFiles) byKind[kind] = (byKind[kind] ?? 0) + 1;
        const missing = projectMissingExtensions(requestFiles.sourceList());
        const installed = readInstalledExtensions();
        return {total: kindsOfFiles.length, byKind, project: (await requestFiles.read('project:overview')).content,
            ...sceneOverview(engine.vm),
            ...(missing.length ? {missingExtensions: missing} : {}), ...(installed.length ? {installedExtensions: installed} : {})};
    }
    case 'find_files': return findFiles(queryFiles, args as FileFilters);
    case 'search_files': {
        const kinds = args.kind === undefined ? null : (Array.isArray(args.kind) ? args.kind : [args.kind]).map(String);
        /*
         * 两段：先照现状搜（缺扩展的页按只读预览搜），只为「命中了」的缺扩展页装扩展（查询只命中其中几页，
         * 不该为 prefix 下所有页装第三方代码），装上了再搜一遍，命中页就是正式写法。
         */
        let result = await searchFiles(queryFiles, args as unknown as SearchFilesOptions);
        let report: ReadExtensionReport | null = null;
        if ((!kinds || kinds.includes('blocks')) && result.degraded?.length) {
            const hits = new Set(result.results.map(item => (item as {id?: string}).id));
            report = await prepareRead(result.degraded.filter(item => hits.has(item.id)).map(item => requestFiles.source(item.id)), context);
            if (report?.installed.length) result = await searchFiles(queryFiles, args as unknown as SearchFilesOptions);
        }
        return annotateRead(result, report);
    }
    case 'preview_edit': return editFile(requestFiles, {...args as unknown as EditFileArgs, dryRun: true});
    case 'validate_test_suite': {
        try {
            const suite = parseTestSuite(String(args.content));
            return {valid: true, diagnostics: [], name: suite.name, cases: suite.cases.map(item => item.name),
                execution: 'not-run', note: 'Schema validation only; project variables and behavior require running the suite.'};
        } catch (error) {
            return {valid: false, diagnostics: [{code: error instanceof FileError ? error.code : 'E_TEST_SUITE',
                message: error instanceof Error ? error.message : 'Invalid suite'}], execution: 'not-run'};
        }
    }
    case 'check': {
        // 带草稿内容的 check 是纯只读：需要扩展时返回诊断；绝不因预检草稿就在用户浏览器运行远程代码。
        // 不带内容 = 检查作品里现有的页，和读取一样先装它用到的扩展。
        const report = args.content === undefined ? await prepareRead([requestFiles.source(String(args.ref))], context) : null;
        return annotateRead(await requestFiles.check(String(args.ref), args.content as string | undefined), report);
    }
    case 'get_blocks_help': return args.paged === true || args.offset !== undefined ?
        getBlocksHelpPage(String(args.query ?? ''), runtimeSchema(), Math.min(Number(args.limit ?? 20), 100), Number(args.offset ?? 0)) :
        getBlocksHelp(String(args.query ?? ''), runtimeSchema(), Math.min(Number(args.limit ?? 20), 100));
    case 'get_guide': return getDslGuide(args.topic as Parameters<typeof getDslGuide>[0]);
    case 'list_extensions': return discoverExtensions(args as ExtensionDiscoveryOptions, context);
    case 'list_extension_sources': return discoverExtensionSources(context);
    case 'get_extension_blocks': return discoverExtensionBlocks(args as ExtensionBlocksOptions, context);
    case 'lookup_extension': return discoverExtension(String(args.extensionId ?? ''), context);
    case 'list_scenes': return listScenes(engine.vm);
    case 'project_outline': {
        const outline = projectOutline(engine.vm, runtimeSchema(),
            {page: args.page as number | undefined, pageSize: args.pageSize as number | undefined});
        const installed = readInstalledExtensions();
        return installed.length ? {...outline, installedExtensions: installed} : outline;
    }
    case 'changes_since': return turns.changesSince();
    case 'list_turns': return turns.list();
    case 'list_restore_points': return listRestorePoints();
    case 'delete_restore_points': {
        // 只删这个作品的本机版本：不认识的 id 原样报回去，不当成删掉了
        const ids = (args.ids as string[]).map(String);
        const mine = new Set((await listRestorePoints()).map(v => v.id));
        const deleted = ids.filter(id => mine.has(id));
        if (deleted.length) await deleteRestorePoints(deleted);
        return {deleted, notFound: ids.filter(id => !mine.has(id))};
    }
    case 'read_state': return runnerOf(args) === 'host-stage' ?
        {...readState(engine.vm, withoutRunner(args) as StateQuery), runner: 'host-stage'} :
        background.readState(withoutRunner(args) as StateQuery);
    case 'assert': {
        const checks = ((args.checks ?? []) as unknown[]).map(String);
        if (runnerOf(args) !== 'host-stage') return background.assert(checks);
        const results = checks.map(check => evaluateAssertion(engine.vm, check));
        return {passed: results.filter(item => item.pass).length, failed: results.filter(item => !item.pass).length,
            results, runner: 'host-stage'};
    }
    case 'read_logs': {
        const limit = Number(args.limit ?? 50);
        const lint = lintProject();
        const diagnostics = runnerOf(args) === 'background' ? await background.readLogs(withoutRunner(args) as LogQuery) :
            readRunnerLogs(engine.vm, withoutRunner(args) as LogQuery, 'host-stage');
        return {...diagnostics, lint: {source: 'host-project-static', counts: lint.counts,
            findings: lint.findings.slice(0, limit).map(item => ({severity: item.severity, rule: item.rule,
                target: item.targetName, title: item.title, advice: item.advice}))}};
    }
    case 'view': {
        if (args.capabilities === true) return stageCaptureCapabilities(runnerOf(args));
        // 看舞台（不给文件，或给 sprite.json）：默认看后台舞台此刻的画面；别的文件（积木页、造型……）和舞台无关
        const ref = args.ref === undefined ? null : String(args.ref);
        const stageView = runnerOf(args) !== 'host-stage' && (!ref || requestFiles.source(ref)?.kind === 'sprite');
        if (args.scene !== undefined && !stageView) throw new FileError('E_ARGS',
            'view scene applies only to the background runner stage (no file ref, runner background)');
        if (stageView) {
            const shot = await background.screenshot(Number(args.width ?? engine.stageWidth), Number(args.height ?? engine.stageHeight), args.format as 'png' | 'jpeg' | undefined,
                args.scene as string | undefined);
            if (!shot.image) return {...shot, describes: stageCaptureDescription('background')};
            return {image: shot.image, width: shot.width, height: shot.height,
                mime: /^data:([^;]+)/.exec(shot.image)?.[1], encoding: 'base64',
                describes: {...stageCaptureDescription('background'), reloaded: shot.reloaded,
                    ...pickSceneView(shot),
                    // 有造型在时限内没装好（通常是素材还在下载）：画面可能缺东西
                    ...(shot.complete === false ? {incomplete: true} : {})}};
        }
        const view = await viewFile(requestFiles, withoutRunner(args));
        return {...view, mime: /^data:([^;]+)/.exec(view.image)?.[1], encoding: 'base64'};
    }
    case 'get_project_settings': return getProjectSettings({read: readToolSettings});
    case 'runner_status': return {...background.status(), projectReplacements: listRestoreOperations(),
        captureCapabilities: stageCaptureCapabilities('background'), currentProjectOptions: runnerProjectOptions(engine.vm)};
    case 'scene_runtime': {
        const {runner: _runner, confirmHostStage, ...request} = args;
        if (runnerOf(args) === 'host-stage') {
            // 会改变用户眼前的舞台：默认不开放，调用方必须明说
            requireHostStageConfirmation(confirmHostStage);
            guardWrite();
            return {...await runSceneAction(engine.vm, request as unknown as SceneRuntimeArgs, {hostStage: true}), runner: 'host-stage'};
        }
        return background.sceneRuntime(request as unknown as SceneRuntimeArgs, context)
            .catch(error => { throw describeSb3Error(error, engine.vm) ?? error; });
    }
    case 'runner_reload': return background.reload().catch(error => { throw describeSb3Error(error, engine.vm) ?? error; });
    case 'runner_close': background.dispose(); return {closed: true};
    default: throw new FileError('E_TOOL', `Unknown tool: ${name}`);
    }
};

export const callTool = async (name: string, args: ToolArgs, operation?: OperationContext): Promise<unknown> => {
    validateToolArgs(name, args);
    const context = operation ?? createOperation();
    try {
        context.check();
        return await operationWait(executeTool(name, args, context), context);
    } finally { if (!operation) context.dispose(); }
};

const executeTool = async (name: string, args: ToolArgs, context: OperationContext): Promise<unknown> => {
    const requestFiles = files.withGuard(() => context.check());
    args = canonicalArgs(args, requestFiles);
    switch (name) {
    case 'export_project': return exportProjectSb3(engine.vm, {
        context,
        assertBound: () => context.check(), // transport independently enforces the descriptor's session binding
        assertCanRead: () => {context.check(); if (joining()) throw denied('read.project');},
        maxBytes: args.maxBytes as number | undefined,
        maxUncompressedBytes: args.maxUncompressedBytes as number | undefined
    });
    case 'add_extension': {
        if (joining() || (collab() && !hasPerm('edit.project'))) throw denied('edit.project');
        const extensionId = String(args.extensionId);
        const found = await discoverExtension(extensionId, context);
        guardExtensionInstall(context);
        if (!found.found) throw new FileError('E_EXTENSION', t('扩展库中没有可安装的扩展 ID：{id}', {id: extensionId}));
        const allowed = hasDeviceAuthorization(context) || await ask({title: t('安装扩展：{id}', {id: extensionId}),
            body: t('扩展可能运行第三方代码。确认允许安装此扩展吗？'), signal: context.signal});
        guardExtensionInstall(context);
        if (!allowed) throw new FileError('E_APPROVAL', t('用户取消安装扩展'));
        return withCollab(await addExtension(extensionId, () => guardExtensionInstall(context), context.signal));
    }
    case 'edit_file': {
        guardWrite(); guardFile(String(args.ref));
        const result = await editFile(requestFiles, args as unknown as EditFileArgs, {
            beforeCommit: () => {context.check(); guardWrite(); guardFile(String(args.ref));}
        });
        return withCollab(result);
    }
    case 'run_test_suite': {
        if (joining()) throw denied('read.project');
        return runSavedTestSuite(requestFiles, args as unknown as {ref: string; expectedRev: string; caseNames?: string[]}, {
            version: () => projectVersion,
            options: () => runnerProjectOptions(engine.vm),
            save: async () => (await engine.vm.saveProjectSb3() as Blob).arrayBuffer()
        }, context);
    }
    case 'write_file': {
        guardWrite();
        const ref = String(args.ref);
        if (args.baseRev !== null) guardFile(ref);
        const extensions = ref.endsWith('.js') && typeof args.content === 'string' ?
            await prepareExtensions(args.content, context) : null;
        const written = await requestFiles.write(ref, String(args.content ?? ''), args.baseRev as string | null);
        // 乐谱：渲染出来的电平（峰值、太轻的建议值、normalize 调了多少）
        const levels = written.kind === 'score' ? takeScoreLevels(written.id) : undefined;
        return withCollab({...written, ...(extensions ? {extensions} : {}), ...(levels ? {levels} : {})});
    }
    case 'write_files': {
        /*
         * gandi push：一批文件（新建、覆盖、删除）先全部暂存检查，再按给的顺序写；一处失败前面的尽力回滚（同 apply_patch）。
         * 二进制照 write_file 的规矩是 base64。新写的积木页用到的扩展先装。
         */
        if (!args.dryRun) guardWrite();
        const changes = args.changes as Array<{ref: string; content?: string; baseRev: string | null; delete?: boolean; baseSha256?: string}>;
        for (const change of changes) if (change.baseRev !== null && !args.dryRun) guardFile(change.ref);
        const installed: string[] = [];
        if (!args.dryRun) {
            for (const change of changes) {
                // a page is named by its path when created and by its id ("blocks:…") when updated
                const page = change.ref.endsWith('.js') || requestFiles.source(change.ref)?.kind === 'blocks';
                if (change.delete || !page || typeof change.content !== 'string') continue;
                const report = await prepareExtensions(change.content, context).catch(error => {
                    if (error instanceof FileError && error.code === 'E_PARSE') return null; // the write reports it with its path
                    throw error;
                });
                installed.push(...report?.installed ?? []);
            }
        }
        const transaction = new Transaction(requestFiles);
        for (const change of changes) {
            let baseRev = change.baseRev;
            // installing an extension for this request changes the block schema, which every page's revision hashes: a
            // revision that moved only through shared dependencies after an install this request made is not a conflict
            if (installed.length && baseRev !== null && !change.delete && !change.baseSha256) {
                const current = requestFiles.source(change.ref);
                const now = current?.get();
                if (current && now !== undefined && !(now instanceof Promise))
                    baseRev = requestFiles.rebasedRev(change.ref, baseRev, sha256(now as string | Uint8Array)) ?? baseRev;
            }
            await transaction.stage(change.delete ? {op: 'delete', ref: change.ref, baseRev} :
                {op: 'write', ref: change.ref, content: change.content ?? '', baseRev,
                    ...(change.baseSha256 ? {baseSha256: change.baseSha256} : {})});
        }
        const result = {...await transaction.commit(!!args.dryRun), ...(installed.length ? {extensions: {installed}} : {})};
        return args.dryRun ? result : withCollab(result);
    }
    case 'apply_patch': {
        if (!args.dryRun) guardWrite();
        const patch = String(args.patch ?? '');
        const extensions = args.dryRun ? null : await prepareExtensionsInPatch(patch, context);
        const result = {...await applyPatch(requestFiles, patch, {dryRun: !!args.dryRun,
            baseRevs: args.baseRevs as Record<string, string> | undefined}), ...(extensions ? {extensions} : {})};
        return args.dryRun ? result : withCollab(result);
    }
    case 'arrange': {
        // 只写积木的位置（x/y），不碰代码；dryRun 只给计划。整次排布在编辑器里是一步撤销，见 agent/arrange.ts
        if (!args.dryRun) guardWrite();
        // 协作中逐页过权限：没有这页权限的跳过，结果里列出 skipped
        const allow = (page: {id: string}): string | null => {
            try { guardFile(page.id); return null; } catch (error) { return error instanceof Error ? error.message : String(error); }
        };
        const result = arrangeProject(await requestFiles.list(), args as ArrangeArgs, {allow});
        return args.dryRun ? result : withCollab(result);
    }
    case 'begin_turn': {
        const title = String(args.title ?? '');
        // 每轮开始前整份作品存一个还原点：这一轮改坏了能整体回去（按轮撤销只管 AI 改过的文件）
        const point = await saveRestorePoint('ai', title ? t('CLI 改动之前：{title}', {title}) : t('CLI 改动前'), context);
        context.check();
        const turn = turns.begin(title);
        return {turnId: turn.id, ...(point ? {restorePoint: point.id} : {})};
    }
    case 'save_restore_point': return saveRestorePoint('manual', String(args.label ?? ''), context);
    case 'restore': {
        // 协作中仍然不许：整份换掉作品会把房间里所有人的作品一起换掉（和编辑器里的还原按钮一样）
        if (collab() || joining()) {
            throw new FileError('E_COLLAB', t('协作中无法还原整个作品：将替换房间内所有人的作品'));
        }
        return prepareRestore(String(args.id), context);
    }
    // 按轮撤销是按文件写回：每个文件照常过权限，写完进协作文档
    case 'undo_turn': guardWrite(); return withCollab(await turns.undo(args.turnId as string | undefined, requestFiles));
    case 'run': return runTool(args, context);
    case 'set_project_settings': {
        // 作品设置跟着作品走（舞台上的配置注释）：和写文件同样的协作权限与绑定约定
        if (joining() || (collab() && !hasPerm('edit.project'))) throw denied('edit.project');
        context.check();
        return withCollab(setProjectSettings({read: readToolSettings, set: setToolSetting}, args));
    }
    case 'scene_edit': {
        // 场景增删改：权限在改 VM 之前判完（协作中缺哪项说哪项）；本轮第一次真正改动前存还原点，undo_turn 指向 restore
        assertScenePermission(String(args.action), {joining: joining(), collab: collab(), perms: getCollabState().perms});
        context.check();
        // 和 write_file 同一把队列：并发的两个 scene_edit 不会交错（重名后缀、重复删除都靠这个）
        return withCollab(await requestFiles.exclusive(() => runSceneEdit(engine.vm, args, {turns, blankStage, recycleSprite: rememberSprite,
            saveRestorePoint: action => saveRestorePoint('ai', t('场景操作之前：{action}', {action}), context), check: () => context.check()})));
    }
    case 'run_sandbox_js': {
        if (!args.dryRun) guardWrite();
        const result = await runSandboxScript(requestFiles, (tool, toolArgs) => readTool(tool, toolArgs, context), approveNetwork(context), {path: String(args.path),
            expectedRev: String(args.expectedRev ?? ''), input: args.input, dryRun: !!args.dryRun}, runInWorker,
            // 脚本里能跑作品、读状态、断言、看图、看日志（run 之前先提交暂存的写入，见 host.ts）
            (tool, toolArgs) => tool === 'run' ? runTool(toolArgs, context) : readTool(tool, toolArgs, context), context);
        return args.dryRun ? result : withCollab(result);
    }
    default: return readTool(name, args, context);
    }
};
