import React from 'react';
import * as ReactDOMClient from 'react-dom/client';
import {engine} from '@/vm/engine';
import * as pluginReg from '@/plugins/registry';
import type {PluginModule} from '@/plugins/types';
import {frameBudgetMs} from '@/debug/budget';
import {ColourField, Field, Group, IconButton, NumberField, Segmented, Select} from '@/paint2/ui/bits';
import * as reg from './registry';
import * as objects from './objects';
import type {PluginContext} from '@/plugins/types';
import type {Any, EngineContext} from './types';
import {enginePanelId} from './editorIds';
import type {PluginScope} from '@/plugins/lifecycle';

/**
 * 给一个扩展配引擎层的上下文。
 *
 * 插件系统的 makeContext 配完基础那份之后调这里，把引擎层的 register* 接上去。
 * 每个 register 都把 dispose 推进 undo —— 卸载时插件系统会倒着把它们全跑一遍，
 * 扩展不用记自己注册过什么。
 */
export const engineContextFor = (mod: PluginModule, undo: Array<() => void>, scope?: PluginScope): Omit<EngineContext, keyof PluginContext> => {
    const own = (off: () => void): {dispose: () => void} => {
        const cleanup = scope ? scope.own(off) : off;
        undo.push(cleanup);
        return {dispose: cleanup};
    };
    const subscription = (off: () => void): (() => void) => scope ? scope.own(off) : off;
    const id = mod.id;

    return {
        objects: {
            current: spriteId => objects.currentObject(spriteId),
            list: spriteId => objects.listObjects(spriteId ?? engine.vm?.editingTarget?.id ?? ''),
            mark: (spriteId, folder, on) => objects.markFolder(spriteId, folder, on),
            // 老签名：'change' 收数据变更和 targets / reset（和以前一样什么都收），'select' 只收点选
            on: (ev, fn) => subscription(objects.onObjects((obj, ns, what, change) => {
                const kind = change?.kind ?? what;
                if (kind === ev || (ev === 'change' && what === 'change')) {
                    fn(obj, ns, change);
                }
            })),
            onChange: (filter, fn) => subscription(objects.onChange(filter, fn)),
            versionOf: addr => objects.versionOf(addr),
            storeVersion: spriteId => objects.storeVersion(spriteId),
            version: () => objects.version(),
            beginBatch: (label, opts) => objects.beginBatch(label, opts),
            endBatch: () => objects.endBatch(),
            cancelBatch: () => objects.cancelBatch(),
            transaction: (label, fn) => objects.transaction(label, fn),
            costume: () => objects.currentCostume(),
            scene: ns => objects.sceneData(ns),
            setScene: (ns, patch, opts) => objects.setSceneData(ns, patch, opts)
        },
        runtime: {
            objectData: (target, ns) => objects.runtimeObjectData(target, ns),
            override: (target, ns, patch) => objects.runtimeOverride(target, ns, patch),
            anchor: (target, aid) => objects.runtimeAnchor(target, aid),
            frameBudgetMs: () => frameBudgetMs(),
            objectId: target => objects.runtimeObjectId(target),
            sceneData: ns => objects.sceneData(ns),
            objectItems: (target, ns) => objects.runtimeObjectItems(target, ns)
        },
        react: React,
        reactDom: ReactDOMClient as Any,
        ui: {Field, Group, NumberField, ColourField, Segmented, Select, IconButton} as Any,

        registerObjectSection: def => own(reg.addObjectSection(id, def)),
        registerSceneSection: def => own(reg.addSceneSection(id, def)),
        registerRigTool: def => own(reg.addRigTool(id, def)),
        registerRigPage: def => own(reg.addRigPage(id, def)),
        registerStageLayer: def => own(reg.addStageLayer(id, def)),
        registerCostumeLayer: def => own(reg.addCostumeLayer(id, def)),
        registerBlockCategory: def => own(reg.addBlockCategory(id, def)),
        registerAssetKind: def => own(reg.addAssetKind(id, def)),
        registerDebugRow: def => own(reg.addDebugRow(id, def)),
        contribute: (slot, def) => own(reg.addContribution(id, slot, def)),

        registerEditor: def => {
            const offs = [reg.addEditor(id, def)];
            const title = typeof def.title === 'string' ? def.title : def.id;
            let panelId: string;
            if (def.scope === 'global') {
                // 全局一份：就是一块普通的插件面板
                panelId = pluginReg.pluginPanelId(id, def.id);
                offs.push(pluginReg.addPanel({
                    pluginId: id,
                    id: panelId,
                    title,
                    render: host => (def.render ? def.render(host, {subjectId: null, target: null, vm: engine.vm}) : undefined)
                }));
            } else {
                // 每个角色 / 每个资源一份：engine:<编辑器>@<对象>；抽屉里那格开的是跟着当前角色的那份
                panelId = enginePanelId(def.id);
            }
            offs.push(reg.addPanelExtra(id, panelId, title, def));
            if (def.openOnInstall) {
                queueMicrotask(() => { if (!scope?.signal.aborted) openWithPlacement(panelId, def.placement); });
            }
            return own(() => offs.forEach(f => f()));
        },

        registerPanelWith: (panelId, title, render, options) => {
            const full = pluginReg.pluginPanelId(id, panelId);
            const offs = [
                pluginReg.addPanel({pluginId: id, id: full, title, render}),
                reg.addPanelExtra(id, full, title, options)
            ];
            if (options.openOnInstall) {
                queueMicrotask(() => { if (!scope?.signal.aborted) openWithPlacement(full, options.placement); });
            }
            return own(() => offs.forEach(f => f()));
        },

        openEditor: (editorId, subjectId) => {
            const def = reg.getEditor(editorId);
            if (!def) {
                return;
            }
            const panelId = def.scope === 'global' ?
                pluginReg.pluginPanelId(def.pluginId, def.id) :
                enginePanelId(def.id, subjectId ?? null);
            openWithPlacement(panelId, def.placement);
        },

        slots: {list: () => reg.listSlots()}
    };
};

/** 打开一块面板，尽量按落位要求放。 */
export const openWithPlacement = (panelId: string, placement?: {group: string; after?: string; before?: string}): void => {
    const w = window as unknown as {
        __gandi3OpenPluginPanel?: (panel: string, floating: boolean) => void;
        __gandi3OpenBeside?: (panel: string, beside: string) => void;
    };
    if (placement?.group === 'float') {
        w.__gandi3OpenPluginPanel?.(panelId, true);
        return;
    }
    const beside = placement?.after ?? placement?.before;
    if (beside && w.__gandi3OpenBeside) {
        w.__gandi3OpenBeside(panelId, beside);
        return;
    }
    w.__gandi3OpenPluginPanel?.(panelId, false);
};

/** 一个扩展卸载了：引擎层注册表也得清。 */
export const dropEnginePlugin = (pluginId: string): void => reg.dropPlugin(pluginId);
