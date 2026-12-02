import {engine} from '@/vm/engine';
import type {OperationContext} from './operation';
import {extensionDiscoverySnapshot, extensionDiscoveryPublicRow, discoveryBlockMatch, unknownExtensionBlocks,
    requireDiscoveryId} from './extensionDiscovery';
import {readRuntimeExtensionBlocks} from './extensionBlockMetadata';
import {extractExtensionSourcePreview} from './extensionSourcePreview';
import {fetchDiscoveryText} from './extensionDiscoveryFetch';
import {sha256} from './sha256';
export type ExtensionBlocksOptions = {extensionId: string; query?: string; limit?: number; offset?: number;
    source?: 'auto' | 'runtime' | 'static'};
export const discoverExtensionBlocks = async (options: ExtensionBlocksOptions, operation?: OperationContext) => {
    requireDiscoveryId(options.extensionId); operation?.check();
    const limit = options.limit ?? 50; const offset = options.offset ?? 0;
    const source = options.source ?? 'auto';
    const metadata = readRuntimeExtensionBlocks(engine.vm.runtime, options.extensionId);
    const loaded = engine.vm.extensionManager?._loadedExtensions?.has(options.extensionId) === true;
    if (source !== 'static' && loaded && metadata.available) {
        const matching = metadata.blocks.filter(block => discoveryBlockMatch(JSON.stringify(block), options.query ?? ''));
        const blocks = matching.slice(offset, offset + limit).map(block => ({...block, runnable: true}));
        return {extensionId: options.extensionId, available: true, loaded: true, schemaSource: 'runtime',
            complete: metadata.complete, blockListComplete: !metadata.diagnostics.some(message => /cap|limit|truncat/i.test(message)),
            runnable: true, total: matching.length, totalExact: metadata.complete, count: blocks.length, offset, limit,
            hasMore: offset + blocks.length < matching.length, nextOffset: offset + blocks.length < matching.length ? offset + blocks.length : null,
            blocks, menus: metadata.menus, diagnostics: metadata.diagnostics,
            note: 'Existing registered metadata only. Dynamic menus are not invoked. Use get_blocks_help after installation for current DSL examples.'};
    }
    if (source === 'runtime') return {...unknownExtensionBlocks(options.extensionId, 'No registered runtime block metadata for this exact extension'), loaded};
    const snapshot = await extensionDiscoverySnapshot(operation);
    const row = snapshot.rows.find(item => item.extensionId === options.extensionId);
    if (!row?.primarySourceURL) return {...unknownExtensionBlocks(options.extensionId,
        'No verified primary source asset was identified in the static catalogue'), loaded,
        extension: row ? extensionDiscoveryPublicRow(row) : undefined, sources: snapshot.statuses};
    operation?.check();
    try {
        const parent = new URL('./', row.primarySourceURL).href;
        const text = await fetchDiscoveryText(row.primarySourceURL, parent, operation?.signal);
        operation?.check();
        const preview = extractExtensionSourcePreview({extensionId: row.extensionId, sourceText: text,
            sourceURL: row.primarySourceURL, locale: 'zh-cn'});
        // The same literal can occur twice in a returned palette; list its metadata once,
        // but keep genuinely different descriptors/locations for an opcode distinct.
        const english = extractExtensionSourcePreview({extensionId: row.extensionId, sourceText: text,
            sourceURL: row.primarySourceURL, locale: 'en'});
        const englishByRange = new Map(english.blocks.map(block => [`${block.id}:${block.sourceRange.start}:${block.sourceRange.end}`, block]));
        const unique = [...new Map(preview.blocks.map(block => {
            const key = `${block.id}:${block.sourceRange.start}:${block.sourceRange.end}`;
            const en = englishByRange.get(key)?.text;
            return [key, {...block, texts: {'zh-cn': block.text, en}}] as const;
        })).values()];
        const matching = unique.filter(block => discoveryBlockMatch(JSON.stringify(block), options.query ?? ''));
        const blocks = matching.slice(offset, offset + limit).map(block => ({...block,
            localOpcode: block.opcode, qualifiedOpcode: block.id}));
        return {extensionId: row.extensionId, extension: extensionDiscoveryPublicRow(row), available: preview.blocks.length > 0,
            loaded, schemaSource: 'source', complete: false, runnable: false, count: blocks.length, total: matching.length,
            totalExact: false, offset, limit, hasMore: offset + blocks.length < matching.length,
            nextOffset: offset + blocks.length < matching.length ? offset + blocks.length : null,
            blocks, menus: preview.menus, confidence: preview.confidence, unavailable: preview.unavailable,
            diagnostics: preview.diagnostics, sourceVersion: `sha256:${sha256(text)}`,
            note: 'Inert AST preview, not executed getInfo or an installed DSL schema. A missing match is inconclusive; helper-generated blocks and dynamic menus may be unresolved.'};
    } catch (error) {
        operation?.check();
        return {...unknownExtensionBlocks(row.extensionId, 'Static source unavailable or could not be analyzed safely'), loaded,
            diagnostics: [error instanceof Error ? error.message.slice(0, 256) : 'Unknown discovery failure']};
    }
};
