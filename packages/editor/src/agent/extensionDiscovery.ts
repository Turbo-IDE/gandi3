import {BUILTIN, CCW_DEPENDENT_EXTENSIONS} from '@/extensions/catalogue';
import {hasMarketplace, marketplaceId, marketplaceLookupURL, marketplacePageURL} from '@/extensions/marketplace';
import {serviceURLs} from '@/extensions/services';
import {engine} from '@/vm/engine';
import {FileError} from './virtualFiles';
import type {OperationContext} from './operation';
import {extractServiceManifest} from './extensionServiceManifest';
import {readRuntimeExtensionBlocks} from './extensionBlockMetadata';
import {fetchDiscoveryText, discoveryURL, publicDiscoveryURL} from './extensionDiscoveryFetch';
import {ownData, dataKeys, dataArray, dataString, translationWords, localizeDiscovery, allLocalized} from './extensionDiscoveryData';
import {DISCOVERY_ALIASES, normalizeDiscoveryQuery} from './extensionDiscoveryAliases';

// Discovery reads inert text or already-registered plain metadata. Do not call
// initExtensionServices, extension factories/getInfo, runtimeSchema or menu handlers.
type Source = 'bundled' | 'extension-service' | 'loaded-from-url';
type Row = {extensionId: string; name: string; description: string; names: Record<string, string>;
    descriptions: Record<string, string>; tag: string; tags: string[]; source: Source;
    author?: string; authors: Array<{name: string; url?: string}>; docURL?: string; loaded: boolean;
    hidden: boolean; codeURLs: string[]; primarySourceURL?: string; metadataSource: string;
    vocabulary: string[]; l10n: Record<string, Record<string, string>>; bluetoothRequired: boolean;
    internetConnectionRequired: boolean};
type Status = {source: string; url?: string; status: string; count: number; complete: boolean;
    diagnostics: string[]; sourceVersion?: string};
export type ExtensionDiscoveryOptions = {query?: string; limit?: number; offset?: number; paged?: boolean;
    source?: Source | 'all'; tag?: string; loaded?: boolean; searchIn?: 'introduction' | 'blocks' | 'all'; includeHidden?: boolean};
const parsedServices = new Map<string, {text: string; manifest: ReturnType<typeof extractServiceManifest>}>();
const parseService = (text: string, url: string, key = url): ReturnType<typeof extractServiceManifest> => {
    const cached = parsedServices.get(key);
    if (cached?.text === text) return cached.manifest;
    const manifest = extractServiceManifest(text, url);
    // No cross-user mutable registry or execution objects in this cache; bounded source data only.
    while (parsedServices.size >= 4) parsedServices.delete(parsedServices.keys().next().value!);
    parsedServices.set(key, {text, manifest});
    return manifest;
};
const rowsFromRegistry = (registry: unknown, source: Source, loaded: Set<string>): Row[] => {
    const rows: Row[] = [];
    for (const key of dataKeys(registry, 1000)) {
        const entry = ownData(registry, key); const info = ownData(entry, 'info');
        const id = dataString(ownData(info, 'extensionId'), 128) || key;
        if (!id || !info) continue;
        const words = translationWords(ownData(entry, 'l10n'));
        const tagsValue = ownData(info, 'tags');
        const tags = dataArray(tagsValue, 16).map(v => dataString(v, 64)).filter(Boolean);
        const authors: Row['authors'] = [];
        const authorsValue = ownData(info, 'collaboratorList');
        for (const author of dataArray(authorsValue, 32)) {
            const name = dataString(ownData(author, 'collaborator'), 256);
            if (name) authors.push({name, url: dataString(ownData(author, 'collaboratorURL'), 2048) || undefined});
        }
        const author = dataString(ownData(info, 'collaborator'), 256);
        if (!authors.length && author) authors.push({name: author});
        const nameValue = ownData(info, 'name'); const descriptionValue = ownData(info, 'description');
        const url = dataString(ownData(info, 'extensionURL')) || dataString(ownData(entry, 'url'));
        rows.push({extensionId: id, name: localizeDiscovery(nameValue, words) || id,
            description: localizeDiscovery(descriptionValue, words), names: allLocalized(nameValue, words),
            descriptions: allLocalized(descriptionValue, words), tag: tags[0] ?? (source === 'bundled' ? 'scratch' : 'gandi'), tags,
            source, author: author || undefined, authors, docURL: localizeDiscovery(ownData(info, 'doc'), words) ||
                dataString(ownData(info, 'helpLink')) || undefined,
            loaded: loaded.has(id),
            // CCW-dependent official extensions stay registered (projects keep
            // opening) but are hidden from discovery like upstream-hidden
            // ones; see CCW_DEPENDENT_EXTENSIONS in catalogue.
            hidden: ownData(entry, 'onlyVisibleOnShortcut') === true ||
                (source === 'extension-service' && !!CCW_DEPENDENT_EXTENSIONS[id]),
            codeURLs: url ? [url] : [], metadataSource: 'existing-registry', l10n: words,
            vocabulary: Object.values(words).flatMap(table => Object.values(table)).slice(0, 4000),
            bluetoothRequired: ownData(info, 'bluetoothRequired') === true,
            internetConnectionRequired: ownData(info, 'internetConnectionRequired') === true});
    }
    return rows;
};
const asManifestRow = (value: unknown, loaded: Set<string>): Row | null => {
    const id = dataString(ownData(value, 'id'), 128);
    if (!id) return null;
    const words = translationWords(ownData(value, 'l10n'));
    const tagsValue = ownData(value, 'tags');
    const tags = dataArray(tagsValue, 16).map(v => dataString(v, 64)).filter(Boolean);
    const urlsValue = ownData(value, 'sourceUrls') ?? ownData(value, 'sourceURLs');
    const urls = dataArray(urlsValue, 16).map(v => dataString(v)).filter(Boolean);
    const primary = dataString(ownData(value, 'sourceUrl'));
    if (primary && !urls.includes(primary)) urls.unshift(primary);
    const name = ownData(value, 'name'); const description = ownData(value, 'description');
    const authorsValue = ownData(value, 'authors');
    const authors = dataArray(authorsValue, 32).map(item => ({name: dataString(ownData(item, 'name'), 256),
        url: dataString(ownData(item, 'url')) || undefined})).filter(item => item.name);
    return {extensionId: id, name: localizeDiscovery(name, words) || id, description: localizeDiscovery(description, words),
        names: allLocalized(name, words), descriptions: allLocalized(description, words), source: 'extension-service',
        tag: tags[0] ?? 'gandi', tags, authors, author: authors[0]?.name,
        docURL: localizeDiscovery(ownData(value, 'docURL'), words) || undefined,
        hidden: ownData(value, 'hidden') === true || ownData(ownData(value, 'metadata'), 'onlyVisibleOnShortcut') === true ||
            !!CCW_DEPENDENT_EXTENSIONS[id],
        loaded: loaded.has(id), codeURLs: urls, primarySourceURL: primary || undefined, metadataSource: 'static-catalogue',
        l10n: words, vocabulary: Object.values(words).flatMap(table => Object.values(table)).slice(0, 4000),
        bluetoothRequired: ownData(value, 'bluetoothRequired') === true,
        internetConnectionRequired: ownData(value, 'internetConnectionRequired') === true};
};
const loadedIds = (): Set<string> => {
    const manager = engine.vm.extensionManager;
    return new Set<string>(manager?._loadedExtensions instanceof Map ? manager._loadedExtensions.keys() : []);
};
const serviceSnapshot = async (url: string, loaded: Set<string>, operation?: OperationContext): Promise<{rows: Row[]; status: Status}> => {
    const status: Status = {source: 'extension-service', url: publicDiscoveryURL(url), status: 'unknown', count: 0,
        complete: false, diagnostics: []};
    try {
        operation?.check();
        const main = await fetchDiscoveryText(url, undefined, operation?.signal);
        operation?.check();
        const bootstrap = parseService(main, url);
        const chunks: string[] = [];
        const assetFailures: string[] = [];
        let combinedBytes = new TextEncoder().encode(main).length;
        for (const candidate of bootstrap.manifestSourceUrls.slice(0, 4)) {
            try {
                const target = discoveryURL(candidate, new URL('../', url).href);
                const chunk = await fetchDiscoveryText(target, new URL('../', url).href, operation?.signal);
                operation?.check();
                const bytes = new TextEncoder().encode(chunk).length;
                if (combinedBytes + bytes + 1 > 2 * 1024 * 1024) {
                    assetFailures.push('Combined catalogue source exceeds 2 MiB limit'); continue;
                }
                combinedBytes += bytes + 1; chunks.push(chunk);
            } catch {
                operation?.check(); assetFailures.push('A statically referenced catalogue asset was unavailable');
            }
        }
        const manifest = chunks.length ? parseService(main + '\n' + chunks.join('\n'), url, `${url}#catalogue`) : bootstrap;
        const rows = manifest.entries.map(entry => asManifestRow(entry, loaded)).filter((row): row is Row => !!row);
        for (const row of rows) {
            const verified: string[] = [];
            for (const candidate of row.codeURLs) {
                try {verified.push(discoveryURL(candidate, new URL('../', url).href));}
                catch {assetFailures.push('A catalogue source URL was outside its configured service directory');}
            }
            row.codeURLs = verified;
            if (!row.primarySourceURL || !verified.includes(row.primarySourceURL)) row.primarySourceURL = undefined;
        }
        status.complete = manifest.complete && assetFailures.length === 0;
        status.status = status.complete ? 'complete' : 'partial';
        status.count = rows.length; status.sourceVersion = manifest.sourceVersion;
        status.diagnostics = [...assetFailures, ...manifest.diagnostics].slice(0, 20);
        return {rows, status};
    } catch (error) {
        operation?.check();
        status.status = 'unavailable';
        status.diagnostics = [error instanceof Error ? error.message.slice(0, 256) : 'Catalogue unavailable'];
        return {rows: [], status};
    }
};
const snapshot = async (operation?: OperationContext): Promise<{rows: Row[]; statuses: Status[]; complete: boolean}> => {
    operation?.check(); const loaded = loadedIds();
    const manager = engine.vm.extensionManager;
    const builtin = BUILTIN.filter(entry => !entry.promptForUrl).map(entry => ({extensionId: entry.id, name: entry.name,
        description: entry.description, names: {}, descriptions: {}, tag: entry.tag, tags: [entry.tag], source: 'bundled' as const,
        author: entry.collaborator, authors: entry.collaborators ?? [], docURL: entry.docURL ?? entry.helpLink,
        loaded: loaded.has(entry.id), hidden: !!entry.hidden, codeURLs: [], metadataSource: 'bundled-catalogue',
        l10n: {}, vocabulary: [], bluetoothRequired: !!entry.bluetoothRequired, internetConnectionRequired: !!entry.internetConnectionRequired}));
    const official = rowsFromRegistry(manager?._officialExtensionInfo, 'extension-service', loaded);
    const custom = rowsFromRegistry(manager?._customExtensionInfo, 'loaded-from-url', loaded);
    const configured = serviceURLs();
    const services: Awaited<ReturnType<typeof serviceSnapshot>>[] = [];
    // One query never starts an unbounded parallel crawl. Only configured services, max eight.
    for (const url of configured.slice(0, 8)) services.push(await serviceSnapshot(url, loaded, operation));
    operation?.check();
    const merged = new Map<string, Row>();
    for (const row of services.flatMap(service => service.rows)) merged.set(row.extensionId, row);
    for (const row of official) {
        const previous = merged.get(row.extensionId);
        merged.set(row.extensionId, {...row, codeURLs: previous?.codeURLs.length ? previous.codeURLs : row.codeURLs,
            primarySourceURL: previous?.primarySourceURL, l10n: {...previous?.l10n, ...row.l10n},
            vocabulary: [...(previous?.vocabulary ?? []), ...row.vocabulary].slice(0, 4000)});
    }
    for (const row of custom) merged.set(row.extensionId, row);
    for (const row of builtin) merged.set(row.extensionId, row);
    const statuses = [{source: 'bundled', status: 'complete', count: builtin.length, complete: true, diagnostics: []},
        {source: 'existing-registry', status: 'snapshot', count: official.length + custom.length, complete: true,
            diagnostics: ['Registry snapshot does not prove all configured services loaded.']},
        ...services.map(service => service.status),
        ...(hasMarketplace() ? [{source: 'marketplace', status: 'not-enumerable', count: 0, complete: false,
            diagnostics: ['Community marketplace has no verified exhaustive listing endpoint; exact-ID lookup is separate.']}] : [])];
    if (configured.length > 8) statuses.push({source: 'extension-service', status: 'partial', count: 0, complete: false,
        diagnostics: ['Only first eight configured services examined.']});
    return {rows: [...merged.values()].sort((a, b) => a.extensionId.localeCompare(b.extensionId)), statuses,
        complete: configured.length <= 8 && services.every(service => service.status.complete)};
};
const publicRow = (row: Row) => ({extensionId: row.extensionId, name: row.name, description: row.description,
    names: row.names, descriptions: row.descriptions, source: row.source, tag: row.tag, tags: row.tags,
    author: row.author, authors: row.authors, docURL: row.docURL, loaded: row.loaded, hidden: row.hidden,
    metadataSource: row.metadataSource, bluetoothRequired: row.bluetoothRequired,
    internetConnectionRequired: row.internetConnectionRequired,
    blockMetadata: row.loaded ? 'runtime' : row.primarySourceURL ? 'source-preview-available' : 'unknown'});
const textMatches = (text: string, query: string): boolean => {
    const normalized = normalizeDiscoveryQuery(text);
    const needle = normalizeDiscoveryQuery(query);
    return !needle || normalized.includes(needle) || needle.split(' ').every(term => normalized.includes(term));
};
export const discoverExtensions = async (options: ExtensionDiscoveryOptions = {}, operation?: OperationContext) => {
    const state = await snapshot(operation);
    const query = normalizeDiscoveryQuery(options.query ?? ''); const searchIn = options.searchIn ?? 'all';
    const matches: Array<{row: Row; match: {fields: string[]; evidence: string}; score: number}> = [];
    for (const row of state.rows) {
        if ((!options.includeHidden && row.hidden) || (options.source && options.source !== 'all' && row.source !== options.source) ||
            (options.tag && options.tag !== row.tag && !row.tags.includes(options.tag)) || (options.loaded !== undefined && row.loaded !== options.loaded)) continue;
        const intro = [row.extensionId, row.name, row.description, ...Object.values(row.names), ...Object.values(row.descriptions),
            row.author, ...row.authors.map(author => author.name), ...row.tags, ...(DISCOVERY_ALIASES[row.extensionId] ?? [])].join(' ');
        const fields: string[] = [];
        if (searchIn !== 'blocks' && textMatches(intro, query)) fields.push('introduction-or-alias');
        if (searchIn !== 'introduction') {
            if (row.loaded) {
                const runtime = readRuntimeExtensionBlocks(engine.vm.runtime, row.extensionId);
                if (runtime.blocks.some(block => textMatches(JSON.stringify(block), query))) fields.push('runtime-block-metadata');
            }
            if (row.vocabulary.length && textMatches(row.vocabulary.join(' '), query)) fields.push('localization-vocabulary');
        }
        if (!query || fields.length) matches.push({row, match: {fields, evidence: fields.includes('runtime-block-metadata') ?
            'registered-blocks' : fields.includes('localization-vocabulary') ? 'candidate-vocabulary-not-block-proof' : 'catalogue'},
        score: normalizeDiscoveryQuery(row.extensionId) === query ? 4 :
            (DISCOVERY_ALIASES[row.extensionId] ?? []).some(alias => normalizeDiscoveryQuery(alias) === query) ? 3 :
                fields.includes('runtime-block-metadata') ? 2 : 1});
    }
    matches.sort((a, b) => b.score - a.score || a.row.extensionId.localeCompare(b.row.extensionId));
    const limit = options.limit ?? 50; const offset = options.offset ?? 0;
    const page = matches.slice(offset, offset + limit).map(item => ({...publicRow(item.row), match: item.match}));
    return {count: page.length, total: matches.length, totalExact: state.complete, limit, offset,
        hasMore: offset + page.length < matches.length, nextOffset: offset + page.length < matches.length ? offset + page.length : null,
        extensions: page, catalogue: {complete: false, configuredLibrariesComplete: state.complete,
            scope: 'bundled + configured services + existing custom registry', sources: state.statuses,
            note: 'No source code was executed or installed. Partial catalogue/vocabulary matches are candidates; inspect extension blocks before choosing.'}};
};
export const discoverExtensionSources = async (operation?: OperationContext) => {
    const state = await snapshot(operation);
    return {sources: state.statuses, count: state.rows.length, complete: false, configuredLibrariesComplete: state.complete,
        effects: ['bounded-text-fetch', 'static-parse', 'existing-metadata-read'], executesExtensionCode: false};
};
export const discoverExtension = async (extensionId: string, operation?: OperationContext) => {
    const requested = extensionId.trim();
    const state = await snapshot(operation); const row = state.rows.find(item => item.extensionId === requested);
    if (row) return {found: true, ...publicRow(row), installable: !row.hidden,
        aliases: DISCOVERY_ALIASES[row.extensionId] ?? [], sources: state.statuses,
        note: 'Use get_extension_blocks for exact runtime metadata or a clearly labeled static preview. Discovery never installs.'};
    const id = marketplaceId(requested) ?? requested;
    const lookup = marketplaceLookupURL(id);
    if (lookup) {
        try {
            const text = await fetchDiscoveryText(lookup, undefined, operation?.signal);
            operation?.check(); const json: unknown = JSON.parse(text); const body = ownData(json, 'body');
            if (dataString(ownData(body, 'eid'), 128) === id) {
                const version = dataArray(ownData(body, 'versions'), 1)[0];
                const asset = dataString(ownData(version, 'assetUri'));
                const publisher = ownData(body, 'publisher');
                return {found: true, extensionId: id, source: 'marketplace',
                    name: dataString(ownData(body, 'name'), 256) || id,
                    description: dataString(ownData(body, 'description'), 8192),
                    author: dataString(ownData(publisher, 'nickname'), 256),
                    docURL: marketplacePageURL(id) ?? undefined,
                    loaded: false, installable: /^https:\/\//i.test(asset), blockMetadata: 'unknown', sources: state.statuses,
                    note: 'Marketplace listing ID can differ from the extension ID declared by its script. JSON metadata only; no code fetched or installed.'};
            }
        } catch {operation?.check(); /* Failure is unknown, never a proof of absence. */}
    }
    return {found: false, extensionId: id, unknown: true, sources: state.statuses,
        note: 'Not observed in configured catalogue or exact marketplace lookup; missing or unreachable is unknown, not proof of absence.'};
};
// Static preview integration is kept separate: source descriptors never enter the compiler schema.
export const extensionDiscoverySnapshot = snapshot;
export const extensionDiscoveryPublicRow = publicRow;
export const discoveryBlockMatch = textMatches;
export const unknownExtensionBlocks = (extensionId: string, reason: string) => ({extensionId, schemaSource: 'unknown',
    available: false, blocks: null, menus: null, complete: false, total: null, totalExact: false,
    runnable: false, reason, nextAction: 'Search configured catalogue / exact marketplace ID; install only with human approval if necessary.'});
export const requireDiscoveryId = (id: string): void => {
    if (!/^[\w.-]{1,128}$/.test(id)) throw new FileError('E_EXTENSION', 'Expected exact extension ID');
};
