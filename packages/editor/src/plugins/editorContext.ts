import {engine, targetById} from '@/vm/engine';
import {panelId, parsePanelId, SINGLETON_KINDS, PER_TARGET_KINDS} from '@/panels/registry';
import {panelsIn, type DockLayout} from '@/dock/model';
import {pluginDock, mutablePluginDock, writablePluginDock, onPluginLayout, layoutRevision, beginPluginLayoutWrite, finishPluginLayoutWrite} from './host';
import {PluginApiError, PluginScope, requireFinite, snapshot} from './lifecycle';
import {tileLayout, validateLayout, type TileOptions} from './layout';
import * as keymap from '@/ui/keymap';
import {addMenuContribution, type MenuContribution} from './contributions';
import {canEdit, getCollabState, onCollabState, flushCollab, inCollab} from '@/collab/session';
import {getSettings, setSetting, onSettingsChanged, type Settings} from '@/settings';
import * as themes from '@/themes/store';
import {normalizeTheme} from '@/themes/model';
import {DARK} from '@/themes/presets';
import * as files from '@/files/gandiFiles';
import * as pages from '@/files/codeFiles';
import * as assets from '@/files/assets';
import * as scenes from '@/scenes/scenes';
import {getLibrarySnapshot} from '@/library/useLibrary';
import * as library from '@/library/library';
import {searchIndex, searchHits, type SearchOptions} from '@/search';
import {jumpTo, jumpToBlock} from '@/search/jump';
import {lintProject} from '@/lint/scan';
import {toast} from '@/ui/toast';
import {ask, type AskOptions} from '@/ui/ask';
import {openSettings} from '@/ui/openSettings';
import {uiScale, uiBlockScale, uiPx, onUiScale} from '@/ui/uiScale';
import {t} from '@/i18n';
import {flushEditors} from '@/paint2/ui/editorSync';
import * as projectSettings from '@/vm/projectSettings';
import * as sprites from '@/vm/sprites';
import * as extensions from '@/extensions/library';
import * as overlays from '@/stage/stageOverlays';
import * as history from '@/restore/store';
import {session as debugSession} from '@/debug/session';
import {forEachWorkspace} from '@/blocks/dragBridge';
import {draggingBlocks} from '@/blocks/dragState';
import {collabUndo, collabRedo} from '@/collab/session';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {buildStructure} from '@/datapanel/model';
import {variableOf, sensorValue, writeValue} from '@/datapanel/source';
import {particleController, openParticleEditor} from '@/particles/store';
import {apiOf as particleApi, speaksEffects} from '@/particles/api';
import type {Effect} from '@/particles/model';
import * as tilemaps from '@/tilemap/api';
import {parseCostumeFiles, parseSoundFile} from '@/vm/upload';

// Raw VM / Blockly handles remain explicit escape hatches, not versioned data contracts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
export interface PluginCommand {
    id: string;
    label: string;
    group?: string;
    shortcut?: string;
    enabled?: () => boolean;
    run(): unknown | Promise<unknown>;
}
const pluginCommands = new Map<string, PluginCommand>();

export const editorContextFor = (pluginId: string, scope: PluginScope) => {
    const active = (): void => scope.assertActive();
    const own = (off: () => void) => ({dispose: scope.own(off)});
    const safe = <T extends unknown[]>(fn: (...args: T) => void) => scope.guard(fn);
    const permission = (name: string): void => {
        active();
        if (getCollabState().joining) throw new PluginApiError('EDITOR_BUSY', 'Joining a collaborative project');
        if (!canEdit(name)) throw new PluginApiError('PERMISSION_DENIED', `Missing permission: ${name}`);
    };
    const operationGuard = (perm: string): (() => void) => {
        permission(perm);
        const generation = engine.vm._projectProcessingUniqueId;
        return () => {
            permission(perm);
            if (engine.vm._projectProcessingUniqueId !== generation) throw new PluginApiError('PROJECT_CHANGED', 'Project was replaced');
        };
    };
    const target = (id: string): Any => {
        const found = targetById(id);
        if (!found) throw new PluginApiError('NOT_FOUND', `Target not found: ${id}`);
        return found;
    };
    const checked = <A extends unknown[], R>(perm: string, fn: (...args: A) => R) => (...args: A): R => {
        permission(perm);
        if (perm === 'edit.blocks' && draggingBlocks()) throw new PluginApiError('EDITOR_BUSY', 'Blocks are being dragged');
        return fn(...args);
    };
    const read = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => { active(); return fn(...args); };
    const event = (emitter: Any, name: string, fn: (...args: Any[]) => void) => {
        active(); const listener = safe(fn); emitter.on(name, listener);
        return own(() => emitter.off(name, listener));
    };
    const rect = (r: {x?: number; y?: number; width?: number; height?: number}): void => {
        for (const key of ['x', 'y', 'width', 'height'] as const) {
            if (r[key] !== undefined) requireFinite(r[key]!, key, key === 'width' || key === 'height' ? 1 : -Infinity);
        }
    };
    const bounds = () => {
        const r = document.querySelector('.dock-root')?.getBoundingClientRect();
        return {x: r?.x ?? 0, y: r?.y ?? 0, width: r?.width ?? 0, height: r?.height ?? 0};
    };
    const knownPanel = (id: string): void => {
        if (!pluginDock().panels.has(id) && !parsePanelId(id) && !id.startsWith(`plugin:${pluginId}/`)) {
            throw new PluginApiError('NOT_FOUND', `Unknown panel: ${id}`);
        }
    };
    const mutateLayout = (fn: (layout: DockLayout) => DockLayout, expectedRevision?: string): void => {
        active(); const dock = writablePluginDock();
        if (expectedRevision !== undefined && expectedRevision !== layoutRevision()) throw new PluginApiError('LAYOUT_CONFLICT', 'Layout changed since the snapshot');
        beginPluginLayoutWrite();
        try {
            const before = panelsIn(dock.layout);
            const next = validateLayout(fn(snapshot(dock.layout)));
            const after = panelsIn(next);
            // Whole-layout replacement cannot bypass close guards or panel ownership.
            if (before.some(p => !after.includes(p))) throw new PluginApiError('INVALID_LAYOUT', 'Use panels.close() to close panels; layout edits must preserve open panels');
            for (const p of after) knownPanel(p);
            next.locked = dock.layout.locked;
            writablePluginDock().applyLayout(next);
        } catch (error) { finishPluginLayoutWrite(); throw error; }
    };
    const assetAt = (targetId: string, kind: assets.AssetKind, id: string): number => {
        target(targetId);
        const index = assets.listAssets(targetId, kind).findIndex(a => a.id === id);
        if (index < 0) throw new PluginApiError('NOT_FOUND', `Asset not found: ${id}`);
        return index;
    };
    const assetPerm = (kind: assets.AssetKind): string => kind === 'costume' ? 'edit.costumes' : 'edit.sounds';
    const effects = () => {
        active(); const controller = particleController();
        if (!controller || !speaksEffects(controller)) throw new PluginApiError('UNAVAILABLE', 'Particle extension is not installed');
        return particleApi(controller);
    };
    const dataEntry = (key: string) => {
        const entry = buildStructure().byKey.get(key);
        if (!entry) throw new PluginApiError('NOT_FOUND', key);
        return entry;
    };
    const commands = {
        register: (def: PluginCommand) => {
            active();
            const id = `plugin:${pluginId}/${def.id}`;
            if (!def.id || pluginCommands.has(id)) throw new PluginApiError('DUPLICATE_ID', `Duplicate command: ${id}`);
            const run = async (): Promise<unknown> => {
                active();
                if (def.enabled && !def.enabled()) throw new PluginApiError('COMMAND_DISABLED', id);
                return def.run();
            };
            pluginCommands.set(id, {...def, id, run});
            const unprovide = keymap.provideCommands(() => [{id, label: def.label, group: def.group ?? pluginId, fallback: def.shortcut ?? ''}]);
            const unbind = keymap.registerCommand(id, () => { void run().catch(error => console.error('[plugins] Command failed', id, error)); });
            const off = scope.own(() => { unbind(); unprovide(); pluginCommands.delete(id); });
            return {id, dispose: off};
        },
        list: read(() => keymap.allCommands().map(c => ({...c, shortcut: keymap.comboFor(c.id)}))),
        execute: async (id: string): Promise<unknown> => {
            active();
            const command = pluginCommands.get(id);
            if (!command) throw new PluginApiError('NOT_FOUND', 'Only registered plugin commands support programmatic execution');
            return command.run();
        },
        setShortcut: read((id: string, combo: string) => {
            if (!id.startsWith(`plugin:${pluginId}/`)) throw new PluginApiError('PERMISSION_DENIED', 'Only own command bindings may be changed');
            keymap.setCombo(id, combo);
        }),
        onChanged: (fn: () => void) => { active(); return own(keymap.onKeymapChanged(safe(fn))); }
    };
    return {
        apiVersion: '1.0.0' as const,
        capabilities: Object.freeze(['lifecycle', 'events', 'layout', 'panels', 'commands', 'menus', 'project', 'targets', 'workspaces',
            'pages', 'files', 'assets', 'library', 'scenes', 'stage', 'preferences', 'themes', 'search', 'diagnostics', 'collaboration', 'engine', 'extensions', 'history', 'projectSettings', 'data', 'particles', 'tilemaps'] as const),
        lifecycle: {
            signal: scope.signal,
            get disposed() { return scope.signal.aborted; },
            add: (cleanup: () => void) => { active(); return own(cleanup); },
            listen: (source: EventTarget, name: string, fn: EventListener, options?: AddEventListenerOptions) => {
                active(); const listener: EventListener = safe(fn);
                source.addEventListener(name, listener, options);
                return own(() => source.removeEventListener(name, listener, options));
            },
            timeout: (fn: () => void, ms: number) => {
                active(); requireFinite(ms, 'delay', 0);
                let off = (): void => {};
                const id = window.setTimeout(() => { off(); safe(fn)(); }, ms);
                off = scope.own(() => window.clearTimeout(id)); return {dispose: off};
            },
            interval: (fn: () => void, ms: number) => {
                active(); requireFinite(ms, 'interval', 16);
                const id = window.setInterval(safe(fn), ms); return own(() => window.clearInterval(id));
            },
            animationFrame: (fn: (time: number) => void) => {
                active(); let off = (): void => {};
                const id = requestAnimationFrame(time => { off(); safe(fn)(time); });
                off = scope.own(() => cancelAnimationFrame(id)); return {dispose: off};
            }
        },
        events: {
            onVm: (name: string, fn: (...args: Any[]) => void) => event(engine.vm, name, fn),
            onRuntime: (name: string, fn: (...args: Any[]) => void) => event(engine.vm.runtime, name, fn),
            onProjectChanged: (fn: () => void) => event(engine.vm, 'PROJECT_CHANGED', fn)
        },
        layout: {
            getSnapshot: read(() => ({layout: snapshot(pluginDock().layout), revision: layoutRevision()})),
            getBounds: read(bounds),
            apply: (next: DockLayout, options?: {expectedRevision?: string}) => mutateLayout(() => next, options?.expectedRevision),
            update: (fn: (layout: DockLayout) => DockLayout, options?: {expectedRevision?: string}) => mutateLayout(fn, options?.expectedRevision),
            tile: (options: TileOptions = {}) => mutateLayout(l => tileLayout(l, options, bounds())),
            subscribe: (fn: () => void) => { active(); return own(onPluginLayout(safe(fn))); },
            setLocked: read((locked: boolean) => mutablePluginDock().setLocked(locked)),
            getLocked: read(() => ({locked: pluginDock().locked, following: pluginDock().followLocked}))
        },
        panels: {
            id: (kind: Parameters<typeof panelId>[0], targetId?: string, fileId?: string) => {
                if (kind === 'file') {
                    const id = fileId ?? targetId;
                    if (!id) throw new PluginApiError('INVALID_ARGUMENT', 'A file ID is required');
                    return `file#${id}`;
                }
                return panelId(kind, targetId, fileId);
            },
            parseId: parsePanelId,
            kinds: read(() => ({singleton: [...SINGLETON_KINDS], perTarget: [...PER_TARGET_KINDS]})),
            ownId: (id: string) => `plugin:${pluginId}/${id}`,
            list: read(() => {
                const dock = pluginDock(); const open = panelsIn(dock.layout);
                return [...new Set([...dock.panels.keys(), ...open, ...dock.layout.hidden])].map(id => {
                    const w = dock.layout.floating.find(f => f.panels.includes(id));
                    return {id, title: dock.panels.get(id)?.title ?? id, open: open.includes(id),
                        hidden: dock.layout.hidden.includes(id), floatingWindowId: w?.id ?? null, ref: parsePanelId(id)};
                });
            }),
            measure: read((id: string) => {
                const selector = `.dock-body[data-panel-id="${CSS.escape(id)}"]`;
                const element = [...document.querySelectorAll<HTMLElement>(selector)].find(el => el.getClientRects().length > 0);
                if (!element) return null;
                const r = element.getBoundingClientRect();
                return {x: r.x, y: r.y, width: r.width, height: r.height, coordinateSpace: 'viewport' as const};
            }),
            open: read((id: string) => { knownPanel(id); mutablePluginDock().open(id); }),
            close: read((id: string) => mutablePluginDock().close(id)),
            activate: read((id: string) => mutablePluginDock().activate(id)),
            openBeside: read((id: string, beside: string, options?: {activate?: boolean; adjacent?: boolean; fresh?: boolean}) => {
                knownPanel(id); mutablePluginDock().openBeside(id, beside, options);
            }),
            float: read((id: string, value: {x: number; y: number; width: number; height: number}) => {
                knownPanel(id); rect(value); writablePluginDock().float(id, value);
            }),
            moveFloating: read((id: string, value: {x?: number; y?: number; width?: number; height?: number}) => {
                rect(value); writablePluginDock().moveFloating(id, value);
            }),
            dock: read((id: string, groupId: string, zone: 'center' | 'left' | 'right' | 'top' | 'bottom') => writablePluginDock().drop(id, groupId, zone)),
            dockBack: read((id: string) => writablePluginDock().dockBack(id)),
            maximise: read((id: string) => writablePluginDock().toggleMaximise(id)),
            raise: read((id: string) => mutablePluginDock().raiseFloating(id)),
            setWeights: read((id: string, weights: number[]) => {
                if (!weights.length || weights.some(w => !Number.isFinite(w) || w <= 0)) throw new PluginApiError('INVALID_ARGUMENT', 'Invalid weights');
                const total = weights.reduce((a, b) => a + b, 0);
                if (!Number.isFinite(total)) throw new PluginApiError('INVALID_ARGUMENT', 'Weights overflow');
                mutateLayout(layout => {
                    const nodes = [layout.root];
                    while (nodes.length) {
                        const node = nodes.pop()!;
                        if (node.kind !== 'split') continue;
                        if (node.id === id) {
                            if (node.children.length !== weights.length) throw new PluginApiError('INVALID_ARGUMENT', 'One weight is required per child');
                            node.weights = weights.map(w => w / total); return layout;
                        }
                        nodes.push(...node.children);
                    }
                    throw new PluginApiError('NOT_FOUND', `Split not found: ${id}`);
                });
            })
        },
        commands,
        menus: {register: (def: MenuContribution) => {
            active(); return own(addMenuContribution(`${pluginId}/${def.id}`, {...def, provide: context => {
                if (scope.signal.aborted) return [];
                const wrap = (items: ContextMenuItem[]): ContextMenuItem[] => items.map(item => ({...item,
                    onClick: item.onClick ? safe(item.onClick) : undefined,
                    children: item.children ? wrap(item.children) : undefined}));
                return wrap(def.provide(context));
            }}));
        }},
        notifications: {
            info: read(toast.info), success: read(toast.success), warn: read(toast.warn), error: read(toast.error),
            loading: read((text: string) => { const id = toast.loading(text); scope.own(() => toast.dismiss(id)); return id; }),
            dismiss: read(toast.dismiss),
            confirm: read((options: Omit<AskOptions, 'signal'>) => ask({...options, signal: scope.signal})),
            openSettings: read(openSettings)
        },
        preferences: {
            get: read(() => snapshot(getSettings())),
            set: <K extends keyof Settings>(key: K, value: Settings[K]): void => { active(); setSetting(key, value); },
            subscribe: (fn: (settings: Settings) => void) => { active(); return own(onSettingsChanged(safe(s => fn(snapshot(s))))); },
            scale: read(() => ({ui: uiScale(), blocks: uiBlockScale()})), px: uiPx,
            onScale: (fn: (value: number) => void) => { active(); return own(onUiScale(safe(fn))); }
        },
        themes: {
            list: read(() => snapshot(themes.listThemes())), current: read(() => snapshot(themes.currentTheme())),
            select: read(themes.selectTheme), import: read((raw: unknown, select: boolean = true) => {
                const doc = normalizeTheme(raw, DARK);
                if (!doc) throw new PluginApiError('INVALID_ARGUMENT', 'Invalid theme document');
                return themes.importTheme(doc, select);
            }), fork: read(themes.forkTheme),
            update: read(themes.updateTheme), rename: read(themes.renameTheme), delete: read(themes.deleteTheme),
            subscribe: (fn: () => void) => { active(); return own(themes.subscribeThemes(safe(fn))); }
        },
        project: {
            snapshot: read(() => { flushEditors(); return engine.snapshotProject(); }),
            settings: {
                get: read(projectSettings.readProjectSettings),
                set: <K extends keyof projectSettings.ProjectSettings>(key: K, value: projectSettings.ProjectSettings[K]): void => {
                    permission('edit.project'); projectSettings.setProjectSetting(key, value);
                },
                subscribe: (fn: (value: projectSettings.ProjectSettings) => void) => { active(); return own(projectSettings.onProjectSettingsChanged(safe(fn))); }
            },
            export: read((name: string) => engine.saveToFile(name)),
            load: async (data: ArrayBuffer | string): Promise<void> => {
                active(); if (inCollab()) throw new PluginApiError('COLLAB_ACTIVE', 'Cannot replace a collaborative project');
                if (!await ask({title: t('打开作品'), body: 'Replace the current project?', signal: scope.signal})) return;
                active(); if (inCollab()) throw new PluginApiError('COLLAB_ACTIVE', 'Cannot replace a collaborative project');
                engine.stopAll(); await engine.loadProject(data);
            },
            create: async (): Promise<void> => {
                active(); if (inCollab()) throw new PluginApiError('COLLAB_ACTIVE', 'Cannot replace a collaborative project');
                if (!await ask({title: t('新建作品'), body: 'Replace the current project?', signal: scope.signal})) return;
                active(); if (inCollab()) throw new PluginApiError('COLLAB_ACTIVE', 'Cannot replace a collaborative project');
                await engine.newProject();
            }
        },
        targets: {
            list: read(() => {
                const rt = engine.vm.runtime;
                const all: Any[] = rt.scenes?.allOriginalTargets?.() ?? rt.targets.filter((v: Any) => v.isOriginal);
                return all.map(v => ({id: String(v.id), name: String(v.getName()), isStage: !!v.isStage,
                    x: v.x, y: v.y, direction: v.direction, size: v.size, visible: v.visible}));
            }),
            getRaw: read(target),
            currentId: read(() => engine.vm.editingTarget?.id ?? null),
            select: read((id: string) => { target(id); engine.setEditingTarget(id); }),
            rename: checked('edit.sprites', sprites.renameSprite),
            create: checked('edit.sprites', sprites.addSprite),
            duplicate: checked('edit.sprites', sprites.duplicateSprite),
            delete: (id: string) => sprites.deleteSprite(id, operationGuard('edit.sprites')),
            reorder: checked('edit.sprites', sprites.reorderSprite),
            setScenes: checked('edit.scenes', sprites.setSpriteScenes),
            onChanged: (fn: () => void) => event(engine.vm, 'targetsUpdate', fn)
        },
        workspaces: {
            list: read(() => {
                const result: Array<{workspace: Any; targetId: string}> = [];
                forEachWorkspace((workspace, targetId) => { if (targetId) result.push({workspace, targetId}); });
                return result;
            }),
            revealBlock: read((targetId: string, blockId: string) => jumpToBlock(targetId, blockId, undefined, pluginDock(), () => !scope.signal.aborted)),
            undo: checked('edit.blocks', (workspace: Any, redo = false) => workspace.undo(redo)),
            onChanged: (workspace: Any, fn: (event: Any) => void) => {
                active(); const listener = safe(fn); workspace.addChangeListener(listener);
                return own(() => workspace.removeChangeListener(listener));
            }
        },
        pages: {
            list: read((id: string) => snapshot(pages.listFiles(id))),
            create: checked('edit.blocks', pages.createFile), rename: checked('edit.blocks', pages.renameFile),
            move: checked('edit.blocks', pages.moveFile), delete: checked('edit.blocks', pages.deleteFile),
            reorder: checked('edit.blocks', pages.reorderFile), moveBlock: checked('edit.blocks', pages.moveBlockToFile),
            pageOfBlock: read(pages.fileOfBlock),
            subscribe: (fn: () => void) => { active(); return own(pages.onCodeFilesChanged(safe(fn))); }
        },
        files: {
            list: read(() => snapshot(files.currentFiles())),
            readText: read(files.readFileById), readBytes: read((id: string) => files.readFileBytes(id)?.slice() ?? null),
            writeText: checked('edit.code', files.writeFileById), writeBytes: checked('edit.code', files.writeFileBytesById),
            create: checked('edit.code', files.createFile), delete: checked('edit.code', files.deleteFile),
            rename: checked('edit.code', (id: string, name: string, extension?: string) => {
                const file = files.getFileById(id); if (!file) throw new PluginApiError('NOT_FOUND', id);
                files.renameFile(file, name, extension);
            }),
            move: checked('edit.code', files.moveFile),
            open: read((id: string) => { files.requestOpenFile(id); mutablePluginDock().open(`file#${id}`); }),
            currentId: read(files.getOpenFileId),
            onOpened: (fn: () => void) => { active(); return own(files.onOpenFileChanged(safe(fn))); }
        },
        assets: {
            list: read((id: string, kind: assets.AssetKind) => assets.listAssets(id, kind).map(({asset: _asset, ...item}) => item)),
            rename: (id: string, kind: assets.AssetKind, assetId: string, name: string) => { permission(assetPerm(kind)); assets.renameAsset(id, kind, assetAt(id, kind, assetId), name); },
            move: (id: string, kind: assets.AssetKind, assetId: string, folder: string) => { permission(assetPerm(kind)); assets.moveAsset(id, kind, assetAt(id, kind, assetId), folder); },
            delete: (id: string, kind: assets.AssetKind, assetId: string) => { permission(assetPerm(kind)); assets.deleteAsset(id, kind, assetAt(id, kind, assetId)); },
            copy: (id: string, kind: assets.AssetKind, assetId: string, to: string, folder = '') => { permission(assetPerm(kind)); target(to); return assets.copyAssetTo(id, kind, assetAt(id, kind, assetId), to, folder); },
            reorder: (id: string, kind: assets.AssetKind, assetId: string, index: number) => { permission(assetPerm(kind)); requireFinite(index, 'index', 0); assets.reorderAsset(id, kind, assetAt(id, kind, assetId), index); },
            import: async (id: string, kind: assets.AssetKind, file: File): Promise<string> => {
                const guard = operationGuard(assetPerm(kind)); const owner = target(id);
                const parsed = kind === 'costume' ? (await parseCostumeFiles(file))[0] : await parseSoundFile(file);
                guard(); if (target(id) !== owner) throw new PluginApiError('PROJECT_CHANGED', 'Target was replaced');
                if (kind === 'costume') await engine.vm.addCostume(parsed.md5, parsed, id);
                else await engine.vm.addSound(parsed, id);
                return parsed.name;
            },
            writeSvg: checked('edit.costumes', (id: string, assetId: string, svg: string, centerX: number, centerY: number, options?: {propagate?: boolean}) => {
                assetAt(id, 'costume', assetId); requireFinite(centerX, 'centerX'); requireFinite(centerY, 'centerY');
                flushEditors(); engine.vm.updateSvgById(id, assetId, svg, centerX, centerY, {propagate: !!options?.propagate});
            }),
            subscribe: (fn: () => void) => { active(); return own(assets.onAssetFoldersChanged(safe(fn))); }
        },
        library: {
            list: read(() => { const state = getLibrarySnapshot(); return {available: state.available, version: state.version,
                folders: [...state.folders], entries: snapshot(state.entries)}; }),
            rename: (id: string, name: string) => {
                permission('edit.library');
                const entry = getLibrarySnapshot().byId.get(id);
                if (!entry) throw new PluginApiError('NOT_FOUND', id);
                if (entry.type === 'file') permission('edit.code');
                if (entry.type === 'script') permission('edit.code');
                if (entry.type === 'particle') permission('edit.engine');
                return library.renameEntry(id, name);
            },
            move: checked('edit.library', library.moveEntry),
            importFiles: (items: File[], folder: string) => library.importFiles(items, folder, operationGuard('edit.library')),
            useInTarget: (...args: Parameters<typeof library.useInTarget>) => {
                permission('edit.library');
                const entry = getLibrarySnapshot().byId.get(args[0]);
                if (!entry) throw new PluginApiError('NOT_FOUND', args[0]);
                permission(entry.type === 'script' ? 'edit.blocks' : entry.type === 'sound' ? 'edit.sounds' : 'edit.costumes');
                return library.useInTarget(...args);
            },
            open: read((id: string) => { const entry = getLibrarySnapshot().byId.get(id); if (!entry) throw new PluginApiError('NOT_FOUND', id); return library.openInEditor(entry); })
        },
        scenes: {
            list: read(() => snapshot(scenes.listScenes())),
            switch: read(scenes.switchScene), edit: read(scenes.editScene), show: read(scenes.showSceneOnly),
            create: checked('edit.scenes', scenes.addScene), rename: checked('edit.scenes', scenes.renameScene),
            duplicate: checked('edit.scenes', scenes.duplicateScene),
            delete: (id: string) => scenes.deleteScene(id, undefined, operationGuard('edit.scenes')),
            reorder: checked('edit.scenes', scenes.reorderScene), setEntry: checked('edit.scenes', scenes.setEntryScene),
            load: read(scenes.loadScene), unload: read(scenes.unloadScene),
            start: read(scenes.startSceneInBackground), pause: read(scenes.pauseScene), resume: read(scenes.resumeScene), stop: read(scenes.stopScene)
        },
        stage: {
            greenFlag: read((options?: {fromEntry?: boolean}) => engine.greenFlag(options)), stop: read(() => engine.stopAll()),
            pause: read((paused: boolean = true) => engine.setPaused(paused)), isPaused: read(() => engine.isPaused()),
            getCanvas: read(overlays.getCanvas),
            addOverlay: (options?: Parameters<typeof overlays.addOverlay>[0]) => {
                active(); const element = overlays.addOverlay(options);
                return {element, dispose: scope.own(() => { overlays.removeOverlay(element); })};
            },
            capture: read((width: number = 480, height: number = 360, format: 'png' | 'jpeg' = 'png') => {
                requireFinite(width, 'width', 1); requireFinite(height, 'height', 1);
                if (width > 8192 || height > 8192) throw new PluginApiError('INVALID_ARGUMENT', 'Capture is limited to 8192px');
                return engine.captureStage(width, height, format);
            }),
            setSize: checked('edit.project', (width: number, height: number) => {
                requireFinite(width, 'width', 16); requireFinite(height, 'height', 16);
                if (width > 4096 || height > 4096) throw new PluginApiError('INVALID_ARGUMENT', 'Stage is limited to 4096px');
                engine.setStageSize(width, height);
            }),
            modes: read(() => ({compiled: engine.isCompiled(), turbo: engine.isTurbo(), paused: engine.isPaused()})),
            setTurbo: checked('edit.project', (enabled: boolean) => engine.setTurbo(enabled)),
            setCompiled: checked('edit.project', (enabled: boolean) => engine.setCompiled(enabled)),
            onModes: (fn: () => void) => { active(); return own(engine.onModesChanged(safe(fn))); }
        },
        search: {
            query: read((query: string, options?: SearchOptions) => snapshot(searchHits(query, searchIndex(), options))),
            reveal: read((hit: Parameters<typeof jumpTo>[0]) => jumpTo(hit, pluginDock()))
        },
        data: {
            list: read(() => snapshot(buildStructure().groups)),
            read: read((key: string) => {
                const entry = dataEntry(key);
                const value = entry.kind === 'sensor' ? sensorValue(entry.varId as 'timer' | 'mouse' | 'answer') : variableOf(entry)?.value;
                return value === undefined ? undefined : structuredClone(value);
            }),
            write: checked('edit.blocks', (key: string, value: unknown) => {
                const entry = dataEntry(key);
                if (entry.kind === 'sensor') throw new PluginApiError('READ_ONLY', 'Sensors are read-only');
                return writeValue(entry, structuredClone(value));
            })
        },
        particles: {
            available: read(() => speaksEffects(particleController())),
            list: read(() => snapshot(effects().mine())),
            templates: read(() => snapshot(effects().builtin())),
            get: read((id: string) => snapshot(effects().get(id))),
            create: checked('edit.engine', (options: {from?: string; name?: string}) => effects().create(options)),
            update: checked('edit.engine', (id: string, doc: Effect) => effects().update(id, snapshot(doc))),
            rename: checked('edit.engine', (id: string, name: string) => effects().rename(id, name)),
            delete: checked('edit.engine', (id: string) => effects().remove(id)),
            usage: read((id: string) => snapshot(effects().usage(id))),
            open: read(openParticleEditor)
        },
        tilemaps: {
            targets: read(() => tilemaps.mapTargets().map(t => ({id: String(t.id), name: String(t.getName())}))),
            getRawStore: read((id: string) => tilemaps.storeOf(target(id))),
            getRawMap: read((id: string) => tilemaps.mapOf(target(id))),
            getRawManager: read(tilemaps.manager),
            open: read((id: string) => { target(id); mutablePluginDock().open(panelId('tilemap', id)); }),
            cell: {make: tilemaps.makeCell, index: tilemaps.indexOfCell, slot: tilemaps.slotOfCell, flip: tilemaps.flipOfCell}
        },
        extensions: {
            list: async () => { active(); const state = await extensions.getExtensionLibraryState(); active(); return {entries: snapshot(state.entries), loaded: [...state.loaded]}; },
            install: async (id: string, url?: string): Promise<void> => {
                permission('edit.project');
                const generation = engine.vm._projectProcessingUniqueId;
                const guard = (): void => {
                    permission('edit.project');
                    if (generation !== engine.vm._projectProcessingUniqueId) throw new PluginApiError('PROJECT_CHANGED', 'Project was replaced');
                };
                const state = await extensions.getExtensionLibraryState(); guard();
                const entry = state.entries.find(e => e.id === id);
                if (!entry) throw new PluginApiError('NOT_FOUND', `Unknown extension: ${id}`);
                await extensions.install(entry, url, {guard, signal: scope.signal});
            },
            uninstall: checked('edit.project', extensions.uninstall),
            uninstallReason: read(extensions.uninstallLockReason)
        },
        history: {
            list: read(history.listRestorePoints),
            save: read((label: string) => history.saveRestorePoint('manual', label, () => scope.assertActive())),
            subscribe: (fn: () => void) => { active(); return own(history.onRestorePointsChanged(safe(fn))); }
        },
        undo: {
            collaboration: checked('edit.blocks', collabUndo),
            collaborationRedo: checked('edit.blocks', collabRedo)
        },
        diagnostics: {
            lint: read(lintProject),
            traceSnapshot: read(() => snapshot({level: debugSession.level, overheadMs: debugSession.overheadMs,
                frames: debugSession.frames, threads: debugSession.threads, events: debugSession.events})),
            subscribe: (fn: () => void) => { active(); return own(debugSession.onChange(safe(fn))); }
        },
        collaboration: {
            status: read(() => { const state = getCollabState(); return {active: !!state.room, status: state.status, permissions: [...state.perms]}; }),
            canEdit: read(canEdit), flush: read(flushCollab),
            subscribe: (fn: () => void) => { active(); return own(onCollabState(safe(fn))); }
        }
    };
};

export type EditorPluginApi = ReturnType<typeof editorContextFor>;
