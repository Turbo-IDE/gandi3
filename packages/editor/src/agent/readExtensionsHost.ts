/**
 * 读取路径装扩展的编辑器侧接线：扩展库、确认弹窗、协作权限都和写入（tools.tsx 的 prepareExtensions）是同一套。
 */
import {getExtensionLibraryState, install} from '@/extensions/library';
import {guardExtensionInstall} from '@/dsl/runtimeSchema';
import {engine} from '@/vm/engine';
import {ask} from '@/ui/ask';
import {t} from '@/i18n';
import {hasDeviceAuthorization} from './deviceTrust';
import type {FileSource} from './virtualFiles';
import {onProjectOperationChange, type OperationContext} from './operation';
import {collectExtensionNeeds, ensureReadExtensions, ReadExtensionState, type ReadExtensionReport} from './readExtensions';

const state = new ReadExtensionState();
// 换作品（打开、还原）：失败记忆和「这个作品里装过什么」都属于上一个作品，一并清掉
onProjectOperationChange(() => state.clear());

/** 读这些文件之前：缺的扩展装上，装不上的报出来。没有缺的就什么都不做 */
export const prepareReadExtensions = (sources: Iterable<FileSource>, context: OperationContext): Promise<ReadExtensionReport> =>
    ensureReadExtensions(collectExtensionNeeds(sources), {
        guard: () => guardExtensionInstall(context),
        library: async () => getExtensionLibraryState(),
        install: async (entry, signal) => {
            await install(entry as Parameters<typeof install>[0], undefined,
                {guard: () => guardExtensionInstall(context), signal: signal ? AbortSignal.any([context.signal, signal]) : context.signal});
            return engine.vm.extensionManager.isExtensionLoaded(entry.id);
        },
        approve: async ids => hasDeviceAuthorization(context) || await ask({title: t('安装扩展：{id}', {id: ids.join('、')}),
            body: t('这些积木代码需要安装新扩展。扩展可能运行第三方代码，是否允许安装？'), signal: context.signal}),
        check: () => context.check()
    }, state);

/** 这个作品里被读取装上的扩展（换作品清空） */
export const readInstalledExtensions = (): string[] => [...state.installedLog];
