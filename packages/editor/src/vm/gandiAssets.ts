/**
 * The asset types Gandi added, taught to scratch-storage.
 *
 * A Scratch project holds costumes, sounds and nothing else.  A Gandi project
 * can also carry loose data files -- JSON the project reads at runtime, GLSL
 * for a shader, Python and JavaScript for scripted extensions -- listed under
 * `gandi.assets` and loaded by scratch-vm's own `import/gandi-load-asset.js`.
 *
 * That loader asks the storage for `AssetType.Python`, `AssetType.Json`,
 * `AssetType.JavaScript`, `AssetType.GLSL` and `AssetType.Extension`.  Gandi's
 * fork of scratch-storage defines them; the public package does not, and its
 * first line reads `AssetType.Python.runtimeFormat` with no guard.  So opening
 * any project with a single loose data file died on
 *
 *     Cannot read properties of undefined (reading 'runtimeFormat')
 *
 * before a single sprite was built.  The five types are added here, to the
 * same object the loader reads, along with the default asset each falls back
 * to when its file cannot be fetched -- the loader reaches for those too, and
 * a missing one turns a failed download into a second crash.
 *
 * They also need somewhere to be fetched *from*.  Unlike costumes, loose files
 * are not packed into the .sb3: the project names them by hash and they live
 * on the deployment's asset host (none in a bare build; see config/site.ts).
 */

import {GANDI_ASSET_HOST} from './assetHosts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * Where Gandi keeps the files a project refers to but does not carry.
 *
 * The same host costumes and sounds come from -- see assetHosts, which is also
 * where an override for it is read.
 */
export const GANDI_ASSETS = GANDI_ASSET_HOST;

interface GandiType {
    contentType: string;
    name: string;
    runtimeFormat: string;
    immutable: boolean;
}

/**
 * The five, in the order the loader's switch tests them.
 *
 * Extension and JavaScript are both `.js`; which one a file is comes from its
 * name, not its extension -- a file called "extension" is the extension, and
 * the loader decides that itself.
 */
const GANDI_TYPES: GandiType[] = [
    {contentType: 'text/x-python', name: 'Python', runtimeFormat: 'py', immutable: false},
    {contentType: 'application/json', name: 'Json', runtimeFormat: 'json', immutable: false},
    {contentType: 'text/javascript', name: 'JavaScript', runtimeFormat: 'js', immutable: false},
    {contentType: 'text/javascript', name: 'Extension', runtimeFormat: 'js', immutable: false},
    {contentType: 'text/plain', name: 'GLSL', runtimeFormat: 'glsl', immutable: false},
    /*
     * 其余所有后缀（.cpp .html .md .png .mp4 ……）：一份字节加一个名字。
     *
     * 前面五种按后缀分，是因为它们各自有运行时的用途；别的后缀没有，统一叫 File。
     * 它的 runtimeFormat 只是个占位，真正的后缀记在每个文件的 dataFormat 上。
     */
    {contentType: 'application/octet-stream', name: 'File', runtimeFormat: 'txt', immutable: false}
];

/** What an asset of each type falls back to when its file cannot be had. */
const EMPTY: Record<string, string> = {
    Python: '',
    Json: '{}',
    JavaScript: '',
    Extension: '',
    GLSL: '',
    File: ''
};

/**
 * Add the Gandi asset types to a storage instance, and say where files of
 * those types are fetched from.
 *
 * @param storage The ScratchStorage the VM is using.
 * @param host Where loose files live; the default is Gandi's own.
 * @return The types, for runtime.gandi.supportedAssetTypes.
 */
export const installGandiAssetTypes = (
    storage: Any, host: string = GANDI_ASSETS
): GandiType[] => {
    const AssetType = storage.AssetType;
    const DataFormat = storage.DataFormat;

    // The loader switches on these, so they have to be formats storage knows.
    Object.assign(DataFormat, {PY: 'py', JS: 'js', GLSL: 'glsl'});

    const types = GANDI_TYPES.map(type => {
        if (!AssetType[type.name]) {
            AssetType[type.name] = type;
        }
        return AssetType[type.name] as GandiType;
    });

    /*
     * A default per type, kept in the builtin store.
     *
     * When a file cannot be fetched the loader swaps in
     * `defaultAssetId[<type>]` and then reads `asset.dataFormat` off whatever
     * came back -- so an unregistered default is not a graceful fallback but a
     * TypeError one line later.  These stand in for a file that is missing:
     * empty, but a real asset.
     */
    for (const type of types) {
        if (storage.defaultAssetId?.[type.name]) {
            continue;
        }
        const id = `gandi-empty-${type.name.toLowerCase()}`;
        storage.builtinHelper._store(
            type,
            type.runtimeFormat,
            new TextEncoder().encode(EMPTY[type.name] ?? ''),
            id
        );
        storage.setDefaultAssetId(type, id);
    }

    // 没有素材站就不注册：一个空的 host 会拼出站内的相对地址去问自己的网站。取不到的文件换成上面那份空的。
    if (host) {
        storage.addWebStore(
            types,
            (asset: {assetId: string; dataFormat: string}) =>
                `${host}/${asset.assetId}.${asset.dataFormat}`
        );
    }

    return types;
};
