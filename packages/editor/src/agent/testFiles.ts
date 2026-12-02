import type {CommitGuard, FileSource} from './virtualFiles';
import {FileError} from './virtualFiles';
import {parseTestSuite} from './testSuite';
// Test JSON stays in normal project assets and is exported/reopened with the project.
export const TEST_ASSET_PREFIX = '__gandi3_test__';
const PATH = /^\/自动化\/tests\/([A-Za-z][A-Za-z0-9_-]{0,63})\.json$/; // @i18n-ignore virtual path
const LIMIT = 256 * 1024;
type TestVM = {
    runtime: {on?(event: string, listener: (action: unknown) => void): void; storage?: {AssetType?: {Json?: unknown}}; gandi?: {assets?: Array<{id: string; name: string; dataFormat: string}>}};
    getGandiAssetFile(name: string): unknown;
    getGandiAssetContent(name: string): unknown;
    createGandiAssetFile(name: string, type: unknown, content: string, options: {commitGuard: CommitGuard}): void;
    updateGandiAssetData(name: string, content: string, options: {commitGuard: CommitGuard}): void;
    deleteGandiAsset(name: string, options: {commitGuard: CommitGuard}): void;
};
const identities = new WeakMap<object, number>(); let serial = 0;
const identity = (value: unknown): unknown => {
    if (!value || typeof value !== 'object') return value;
    if (!identities.has(value)) identities.set(value, ++serial);
    return identities.get(value);
};
const text = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (value instanceof Uint8Array) return new TextDecoder('utf-8', {fatal: true}).decode(value);
    if (value && typeof value === 'object') {
        const bytes = (value as {data?: unknown}).data;
        if (bytes instanceof Uint8Array) return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    }
    throw new FileError('E_ENCODING', 'Test asset is not UTF-8 text');
};
const validate = (content: string): void => {
    if (new TextEncoder().encode(content).length > LIMIT) throw new FileError('E_SIZE', 'Test suite exceeds 256 KiB');
    parseTestSuite(content);
};
const assetGuard = (check: () => void, outer: CommitGuard | undefined, id: string): CommitGuard => {
    const guard = (() => {check(); outer?.();}) as CommitGuard;
    guard.committed = (): void => outer?.committed(id);
    return guard;
};
export const createTestFile = (vm: TestVM, path: string, content: string, check: () => void, outer?: CommitGuard): string => {
    const match = PATH.exec(path);
    if (!match) throw new FileError('E_CREATE', 'Expected /automation/tests/<safe-name>.json virtual test path', path);
    validate(content); check();
    const type = vm.runtime.storage?.AssetType?.Json;
    if (!type) throw new FileError('E_CREATE', 'JSON project assets are unavailable', path);
    const name = TEST_ASSET_PREFIX + match[1]; const fileName = `${name}.json`;
    if (vm.getGandiAssetFile(fileName)) throw new FileError('E_CONFLICT', 'Test suite already exists', path);
    let createdId: string | undefined;
    const guard = (() => {check(); outer?.();}) as CommitGuard;
    guard.committed = (id?: string): void => {
        if (!id) throw new FileError('E_CAS_PROTOCOL', 'Test asset creation omitted its stable ID');
        createdId = `test:${id}`; outer?.committed(createdId);
    };
    vm.createGandiAssetFile(name, type, content, {commitGuard: guard});
    if (!createdId) throw new FileError('E_CAS_PROTOCOL', 'Test asset creation did not report commit');
    return createdId;
};
export const testFileSources = (vm: TestVM, check: () => void, canWrite: () => boolean): FileSource[] => {
    const result: FileSource[] = [];
    for (const asset of vm.runtime.gandi?.assets ?? []) {
        if (!asset.name.startsWith(TEST_ASSET_PREFIX) || asset.dataFormat !== 'json') continue;
        const name = asset.name.slice(TEST_ASSET_PREFIX.length);
        if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) continue;
        const fileName = `${asset.name}.json`; const id = `test:${asset.id}`;
        const current = (): void => {check(); if (!vm.runtime.gandi?.assets?.includes(asset) ||
            vm.getGandiAssetFile(fileName) !== asset) throw new FileError('E_CONFLICT', 'Test asset was replaced');};
        const writeCheck = (): void => {current(); if (!canWrite()) throw new FileError('E_PERM', 'Test editing is unavailable');};
        result.push({id, path: `/自动化/tests/${name}.json`, kind: 'test', // @i18n-ignore virtual path
            stamp: () => {current(); const content = vm.getGandiAssetContent(fileName);
                const data = content && typeof content === 'object' ? (content as {data?: unknown}).data : content;
                // encodeTextData allocates new authoritative bytes synchronously, even for A -> B -> A.
                // Unlike update events, this identity changes BEFORE the commit receipt is captured.
                return JSON.stringify([identity(asset), identity(content), identity(data), text(content)]);},
            get: () => {current(); return text(vm.getGandiAssetContent(fileName));},
            canWrite, check: content => {validate(content); return {valid: true, diagnostics: []};},
            put: (content, outer) => {
                if (typeof content !== 'string') throw new FileError('E_ENCODING', 'Test suite must be UTF-8 text');
                validate(content); writeCheck();
                vm.updateGandiAssetData(fileName, content, {commitGuard: assetGuard(writeCheck, outer, id)});
            },
            remove: outer => {writeCheck(); vm.deleteGandiAsset(fileName, {commitGuard: assetGuard(writeCheck, outer, id)});}});
    }
    return result;
};
