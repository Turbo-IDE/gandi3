/**
 * 当前编辑器里真实可用的积木 schema：Blockly 的积木定义 + VM 里已装扩展的 getInfo()。
 *
 * DSL 只写 schema 里有的积木。复制为 DSL、快捷添加粘贴、导出 schema、MCP 读写作品都从这里取，不各写一遍：
 * 扩展菜单在 VM 里叫 `menuInfo`（不是 `menus`），传错一处，那一处的扩展下拉参数就整个没了。
 */
import {getToolboxXml} from '@/blocks/loadBlockly';
import {getExtensionLibraryState, install} from '@/extensions/library';
import {engine} from '@/vm/engine';
import {exportSchema, type ExtensionInfo} from './schema';
import type {Schema} from './compiler';
import {vmExtensionIds} from './extensionIds';
import {dslExtensionNeeds, projectNamesOf, type KnownNames} from './extensionNeeds';
import coreSchema from './core-schema.json';
import {ask} from '@/ui/ask';
import {hasDeviceAuthorization} from '@/agent/deviceTrust';
import {getCollabState} from '@/collab/session';
import {t} from '@/i18n';
import {FileError} from '@/agent/virtualFiles';
import {createOperation, type OperationContext} from '@/agent/operation';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** VM 里已装扩展的积木信息，按 exportSchema 要的形状 */
export const runtimeExtensions = (): ExtensionInfo[] => {
    const runtime = engine.vm.runtime as Any;
    return (runtime._blockInfo ?? []).map((category: Any) => ({
        id: category.id,
        blocks: (category.blocks ?? []).map((block: Any) => block.info ?? block),
        menus: category.menuInfo,
        version: category.version,
        url: category.url
    }));
};

/** 当前编辑器的完整 schema。Blockly 还没加载时退回随包的核心 schema（没有扩展）。 */
export const runtimeSchema = (): Schema => {
    const Blockly = (window as Any).Blockly;
    if (!Blockly?.Blocks) return {...coreSchema as Schema};
    return exportSchema(Blockly, runtimeExtensions(), getToolboxXml() ?? undefined);
};

/** 编辑器里扩展注册表（官方 / 自定义 / 已装）的扩展 id：扩展 id 带下划线时用来还原操作码的扩展前缀 */
export const registryExtensionIds = (): string[] => vmExtensionIds(engine.vm);

/** 作品里所有角色 / 舞台上的变量名和列表名：预检按名字认「这是接收者变量，不是扩展 id」 */
export const projectNames = (): KnownNames => projectNamesOf(engine.vm);

/**
 * DSL 文字里用到、而 schema 里没有的扩展积木，按扩展分组。带 schema 解析（见 extensionNeeds.ts）：
 * 装了「高级数据结构」时，糖（`store.set`、`o.push(1)`、`JSON.stringify(o)`）不会被当成缺扩展。
 */
export const missingExtensionsInDsl = (source: string, schema: Schema, knownIds?: Iterable<string>,
    known?: KnownNames): Map<string, string[]> => dslExtensionNeeds(source, schema, knownIds, known).missing;

export interface ExtensionFix {
    /** 按 id 在扩展库里找到并装上了的 */
    installed: string[];
    /** 扩展库里没有这个 id（或是隐藏 / 要填网址的，不自动装） */
    notFound: string[];
    /** 作品里没有「高级数据结构」却用了它的写法（`store.set`、`o.has`……）：缺的是它，不是名叫 store 的扩展 */
    needsDataStructures?: string[];
}


/**
 * DSL 里写了还没装的扩展积木：拿扩展 id 去扩展库找，找到就装上。之后调用方重新取 schema 再编译。
 * 不从文字里"猜"出一块不存在的积木去建 —— schema 里没有的积木，DSL 就不该生成它。
 */
export const guardExtensionInstall = (context: OperationContext): void => {
    context.check();
    const state = getCollabState();
    if (state.joining || (state.room && !state.perms.includes('edit.project'))) {
        throw new FileError('E_PERM', t('协作中没有权限：{perm}', {perm: 'edit.project'}));
    }
};

export const installExtensionsForDsl = async (source: string, operation?: OperationContext): Promise<ExtensionFix> => {
    const context = operation ?? createOperation();
    try {
        context.check();
        const needs = dslExtensionNeeds(source, runtimeSchema() as never, registryExtensionIds(), projectNames());
        const missing = needs.missing;
        const fix: ExtensionFix = {installed: [], notFound: [], ...(needs.sugar.length ? {needsDataStructures: needs.sugar} : {})};
        if (needs.sugar.length || !missing.size) return fix;
        guardExtensionInstall(context);
        const {entries, loaded} = await getExtensionLibraryState();
        guardExtensionInstall(context);
        const pending = [...missing.keys()].filter(id => !loaded.has(id));
        const candidates = pending.map(id => entries.find(entry => entry.id === id && !entry.hidden && !entry.promptForUrl));
        fix.notFound = pending.filter((_id, index) => !candidates[index]);
        if (fix.notFound.length) return fix;
        if (!pending.length) return fix;
        const allowed = hasDeviceAuthorization(context) || await ask({title: t('安装扩展：{id}', {id: pending.join('、')}),
            body: t('这些积木代码需要安装新扩展。扩展可能运行第三方代码，是否允许安装？'), signal: context.signal});
        guardExtensionInstall(context);
        if (!allowed) throw new FileError('E_APPROVAL', t('用户取消安装扩展'));
        for (const entry of candidates) {
            guardExtensionInstall(context);
            await install(entry!, undefined, {guard: () => guardExtensionInstall(context), signal: context.signal});
            guardExtensionInstall(context);
            if (engine.vm.extensionManager.isExtensionLoaded(entry!.id)) fix.installed.push(entry!.id);
            else fix.notFound.push(entry!.id);
        }
        return fix;
    } finally { if (!operation) context.dispose(); }
};
