/**
 * project_outline：大作品先看这个，再按需 read_file。
 * 每个角色、每段脚本一行：帽子积木写成什么、接下来几块、整段多少块、在哪个积木页。
 */
import {printDsl} from '@/dsl';
import {vmExtensionIds} from '@/dsl/extensionIds';
import {missingExtensionBlocks, pageVirtualPath, sceneMenusOf, targetDirectory, withRawSpecs} from './vmProject';
import {sceneTable} from './sceneModel';
import {SHARED_SCENE_NAME} from './scenePaths';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const countBlocks = (blocks: Record<string, Any>, top: string): number => {
    let count = 0;
    const stack = [top];
    const seen = new Set<string>();
    while (stack.length) {
        const id = stack.pop()!;
        if (!id || seen.has(id) || !blocks[id]) continue;
        seen.add(id);
        const block = blocks[id];
        if (!block.shadow) count++;
        if (block.next) stack.push(block.next);
        for (const input of Object.values(block.inputs ?? {}) as Any[]) {
            if (input.block) stack.push(input.block);
        }
    }
    return count;
};

/** 这段脚本用到、schema 里没有的扩展 id（没装的扩展） */
const missingOf = (blocks: Record<string, Any>, top: string, schema: Any, known: string[]): string[] => {
    const slice: Record<string, Any> = {};
    const stack = [top];
    while (stack.length) {
        const id = stack.pop()!;
        if (!id || slice[id] || !blocks[id]) continue;
        slice[id] = blocks[id];
        const block = blocks[id];
        if (block.next) stack.push(block.next);
        for (const input of Object.values(block.inputs ?? {}) as Any[]) {
            if (input.block) stack.push(input.block);
            if (input.shadow) stack.push(input.shadow);
        }
    }
    return [...missingExtensionBlocks(slice, schema, known).keys()];
};

/** 一段脚本的一行摘要：DSL 的前几行拼起来 */
const summarize = (blocks: Record<string, Any>, top: string, schema: Any, known: string[],
    sceneMenus?: ReturnType<typeof sceneMenusOf>): string => {
    const slice: Record<string, Any> = {};
    const stack = [top];
    while (stack.length) {
        const id = stack.pop()!;
        if (!id || slice[id] || !blocks[id]) continue;
        slice[id] = {...blocks[id], topLevel: id === top, parent: id === top ? null : blocks[id].parent};
        const block = blocks[id];
        if (block.next) stack.push(block.next);
        for (const input of Object.values(block.inputs ?? {}) as Any[]) {
            if (input.block) stack.push(input.block);
            if (input.shadow) stack.push(input.shadow);
        }
    }
    let text: string;
    try {
        text = printDsl(slice, false, {}, {}, schema, {stage: [], sprite: []}, {sceneMenus});
    } catch (error) {
        // 缺扩展的脚本：摘要退回只读预览（不是能写回的 DSL），行上另标 degraded，不影响别的脚本
        if (!missingExtensionBlocks(slice, schema, known).size) return `(${(error as Error).message.slice(0, 80)})`;
        try { text = printDsl(slice, false, {}, {}, withRawSpecs(schema, slice, known), {stage: [], sprite: []}, {sceneMenus, sugar: false}); }
        catch { return `(${(error as Error).message.slice(0, 80)})`; }
    }
    const lines = text.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('@at') &&
        !line.startsWith('const ') && line !== '});' && line !== '}');
    const head = lines.slice(0, 4).join(' ');
    return head.length > 200 ? `${head.slice(0, 200)}…` : head;
};

export const projectOutline = (vm: Any, schema: Any, options: {page?: number; pageSize?: number} = {}) => {
    const pageSize = Math.min(Math.max(options.pageSize ?? 60, 1), 200);
    const rows: Array<Record<string, unknown>> = [];
    const missingAll = new Set<string>();
    const sceneMenus = sceneMenusOf(vm);
    const known = vmExtensionIds(vm);
    const scenes = vm.runtime.scenes?.list?.() ?? [{id: 'main', name: 'main'}];
    // 场景管理器的 _targetsOf 对在场的现取、对休眠的给记录里的；卸载的场景是空数组（内容在快照里）
    const groups: Array<{scene: Any; targets: Any[]}> = scenes.map((scene: Any) => ({scene,
        targets: (vm.runtime.scenes?._targetsOf?.(vm.runtime.scenes.get?.(scene.id) ?? scene) ??
            vm.runtime.targets).filter((target: Any) => target.isOriginal)}));
    // 跨场景角色不在任何场景里：放在伪场景 /全局~shared 下，和 list_files 的路径一致
    const sharedTargets: Any[] = vm.runtime.scenes?.sharedTargets?.() ?? [];
    if (sharedTargets.length) groups.push({scene: {id: 'shared', name: SHARED_SCENE_NAME, shared: true},
        targets: sharedTargets.filter((target: Any) => target.isOriginal)});
    for (const {scene, targets} of groups) {
        for (const target of targets) {
            const blocks = target.blocks._blocks as Record<string, Any>;
            const pages = target.codeFiles;
            const pageName = (id: string): string => {
                const fileId = pages?.assign?.[id] ?? pages?.files?.[0]?.id;
                return pages?.files?.find((file: Any) => file.id === fileId)?.path || 'main';
            };
            const scripts = Object.values(blocks).filter((block: Any) => block.topLevel && !block.shadow);
            const variables = Object.values(target.variables ?? {}).map((item: Any) =>
                `${item.type === 'list' ? 'list ' : item.type === 'broadcast_msg' ? 'broadcast ' : ''}${item.name}`);
            // Canonical paths, same as list_files: no need to list files just to learn where to read/write
            const dir = targetDirectory(scene, target);
            rows.push({scene: scene.name, target: target.getName(), isStage: target.isStage,
                path: dir, spriteFile: `${dir}/sprite.json`, variablesFile: `${dir}/variables.json`,
                costumes: target.getCostumes().length, sounds: target.getSounds().length,
                ...(target.isStage ? {} : {x: Math.round(target.x), y: Math.round(target.y), visible: target.visible}),
                variables,
                scripts: scripts.map((block: Any) => {
                    const missing = missingOf(blocks, block.id, schema, known);
                    missing.forEach(id => missingAll.add(id));
                    return {id: block.id, page: pageName(block.id),
                        file: pageVirtualPath(dir, pageName(block.id)),
                        blocks: countBlocks(blocks, block.id), summary: summarize(blocks, block.id, schema, known, sceneMenus),
                        ...(missing.length ? {degraded: true, missingExtensions: missing} : {})};
                })});
        }
    }
    const extensions = [...(vm.extensionManager?._loadedExtensions?.keys?.() ?? [])];
    const page = Math.max(options.page ?? 1, 1);
    // 场景表（和 list_scenes 同一份数据，精简版）：状态、入口、顺序、角色名单一眼可见
    const table = sceneTable(vm);
    const sceneRows = table.scenes.map(row => ({id: row.id, name: row.name, path: row.path, order: row.order,
        state: row.state, isEntry: row.isEntry, isForeground: row.isForeground, isEditing: row.isEditing,
        sprites: row.sprites.filter(item => !item.shared).length}));
    return {page, pages: Math.max(1, Math.ceil(rows.length / pageSize)), extensions,
        ...(sceneRows.length ? {scenes: sceneRows, ...(table.sharedSprites.length ? {sharedSprites: table.sharedSprites.map(item =>
            ({name: item.name, id: item.id, path: item.path, scenes: item.scenes}))} : {})} : {}),
        ...(missingAll.size ? {missingExtensions: [...missingAll]} : {}),
        targets: rows.slice((page - 1) * pageSize, page * pageSize)};
};
