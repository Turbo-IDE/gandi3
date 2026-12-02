import {getCollabState} from '@/collab/session';
import {getExtensionLibraryState, install} from '@/extensions/library';
import {BUILTIN} from '@/extensions/catalogue';
import {hasMarketplace, marketplaceId, marketplaceURL} from '@/extensions/marketplace';
import {serviceURLs} from '@/extensions/services';
import {engine} from '@/vm/engine';
import {t} from '@/i18n';
import {FileError} from './virtualFiles';

/** Visible library entries are safe to enumerate, not safe to execute without a user decision. */
const visible = (entry: {id: string; hidden?: boolean; promptForUrl?: boolean}): boolean =>
    !!entry.id && !entry.hidden && !entry.promptForUrl;
const sourceOf = (entry: {id: string; tag: string; extensionURL?: string}): string =>
    BUILTIN.some(builtin => builtin.id === entry.id) ? 'bundled' :
        entry.tag === 'custom' ? 'loaded-from-url' : 'extension-service';

// 只给实际已枚举的条目加检索词，不把服务未知的扩展伪造成可安装结果。
// 别名绑定准确 ID，避免把摄像头动作侦测当舞台相机；原有元数据子串检索仍保留。
import {DISCOVERY_ALIASES} from './extensionDiscoveryAliases';
const normalizeSearch = (value: string): string => value.normalize('NFKC').toLocaleLowerCase().trim()
    .replace(/[\s_-]+/g, ' ');
const matchesDiscovery = (entry: {id: string; name: string; description: string; collaborator?: string},
    query: string): boolean => {
    if (!query) return true;
    const text = normalizeSearch(`${entry.id} ${entry.name} ${entry.description} ${entry.collaborator ?? ''}`);
    const aliases = (DISCOVERY_ALIASES[entry.id] ?? []).map(normalizeSearch);
    return text.includes(query) || aliases.some(alias => alias === query) ||
        query.split(' ').every(term => text.includes(term) || aliases.some(alias => alias.split(' ').includes(term)));
};

export const listExtensions = async (query = '') => {
    const {entries, loaded} = await getExtensionLibraryState();
    const needle = normalizeSearch(query);
    const extensions = entries.filter(entry => visible(entry) && matchesDiscovery(entry, needle))
        .map(entry => ({extensionId: entry.id, name: entry.name, description: entry.description,
            tag: entry.tag, source: sourceOf(entry), author: entry.collaborator,
            docURL: entry.docURL ?? entry.helpLink, bluetoothRequired: !!entry.bluetoothRequired,
            internetConnectionRequired: !!entry.internetConnectionRequired, loaded: loaded.has(entry.id)}));
    const builtinCount = entries.filter(entry => visible(entry) && BUILTIN.some(builtin => builtin.id === entry.id)).length;
    const serviceCount = entries.filter(entry => visible(entry) && !BUILTIN.some(builtin => builtin.id === entry.id)).length;
    return {count: extensions.length, extensions, catalogue: {builtinCount, serviceCount,
        serviceConfigured: serviceURLs().length > 0,
        complete: false, // Marketplace entries (when one is configured) are not enumerated by the extension-service registry.
        note: 'Official service entries are visible here when a service is configured and reachable. A configured community marketplace may contain further entries; query exact IDs with lookup_extension. No exhaustive marketplace enumeration is available.'}};
};

/** Read-only exact-ID lookup for marketplace entries not enumerated by the official bundle. */
export const lookupExtension = async (extensionId: string, options: {catalogue?: boolean} = {}) => {
    const query = extensionId.trim();
    const {entries, loaded} = options.catalogue === false ? {entries: [], loaded: new Set<string>()} : await getExtensionLibraryState();
    const entry = entries.find(candidate => visible(candidate) && candidate.id === query);
    if (entry) return {found: true, extensionId: entry.id, name: entry.name, description: entry.description,
        source: sourceOf(entry), loaded: loaded.has(entry.id), installable: true};
    const id = marketplaceId(query) ?? query;
    if (!/^[\w.-]{1,64}$/.test(id)) throw new FileError('E_EXTENSION', 'Expected marketplace extension ID or page URL');
    if (!hasMarketplace()) return {found: false, extensionId: id, unknown: true,
        note: 'Not in the extension library, and this deployment has no community marketplace configured.'};
    const url = await marketplaceURL(id);
    return url ? {found: true, extensionId: id, source: 'marketplace', installable: true,
        note: 'Marketplace ID is not necessarily the extension ID declared by its executable script; check loaded blocks after installation.'} :
        {found: false, extensionId: id, source: 'marketplace', unknown: true,
            note: 'Lookup failed or marketplace was unreachable; this is not proof that the extension does not exist.'};
};

/* Collaboration syncs installs as project metadata; tools.tsx checks permission and asks the user first. */
export const addExtension = async (extensionId: string, guard: () => void = () => {
    const state = getCollabState();
    if (state.joining || (state.room && !state.perms.includes('edit.project')))
        throw new FileError('E_PERM', t('正在加入协作，请稍后再写入')); // @i18n-ignore non-UI agent recipe / search alias data
}, signal?: AbortSignal) => {
    guard();
    const requested = extensionId.trim();
    const {entries, loaded} = await getExtensionLibraryState();
    guard();
    const entry = entries.find(candidate => visible(candidate) && candidate.id === requested);
    if (entry) {
        if (loaded.has(entry.id)) return {extensionId: entry.id, name: entry.name, loaded: true, alreadyLoaded: true};
        await install(entry, undefined, {guard, signal});
        guard();
        const installed = !!engine.vm.extensionManager.isExtensionLoaded(entry.id);
        if (!installed) throw new FileError('E_EXTENSION', t('扩展 {id} 加载后未注册', {id: entry.id})); // @i18n-ignore non-UI agent recipe / search alias data
        return {extensionId: entry.id, name: entry.name, loaded: true, alreadyLoaded: false};
    }
    if (!/^[\w.-]{1,64}$/.test(requested))
        throw new FileError('E_EXTENSION', t('扩展库中没有可安装的扩展 ID：{id}', {id: requested})); // @i18n-ignore non-UI agent recipe / search alias data
    const url = await marketplaceURL(requested);
    guard();
    if (!url) throw new FileError('E_EXTENSION', t('扩展库中没有可安装的扩展 ID：{id}', {id: requested})); // @i18n-ignore non-UI agent recipe / search alias data
    const manager = engine.vm.extensionManager as typeof engine.vm.extensionManager & {
        _loadedExtensions?: Map<string, unknown>; isExtensionURLLoaded?: (url: string) => boolean
    };
    if (manager.isExtensionURLLoaded?.(url)) return {extensionId: requested, marketplaceId: requested,
        loaded: true, alreadyLoaded: true, source: 'marketplace'};
    const registered = await engine.vm.extensionManager.loadExtensionURL(url, false, {guard, signal});
    guard();
    const installedIds = (Array.isArray(registered) ? registered : []).filter((id): id is string =>
        typeof id === 'string' && manager.isExtensionLoaded(id));
    if (!manager.isExtensionURLLoaded?.(url) || !installedIds.length)
        throw new FileError('E_EXTENSION', 'Marketplace extension did not load or returned no registered IDs');
    return {extensionId: installedIds[0], extensionIds: installedIds, marketplaceId: requested, loaded: true,
        alreadyLoaded: false, source: 'marketplace'};
};
