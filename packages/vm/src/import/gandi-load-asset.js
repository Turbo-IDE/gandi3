const StringUtil = require('../util/string-util');
const log = require('../util/log');

/**
 * Find a file in the project zip, flat or one folder deep.
 *
 * Some tools put everything at the top level and some nest it, so the exact
 * name is tried first and a folder-tolerant pattern second -- the same two
 * steps deserialize-assets takes for costumes.
 * @param {JSZip} zip The project file.
 * @param {string} name The file name: md5 and extension.
 * @returns {?object} The zip entry, or null.
 */
const fileInZip = (zip, name) => {
    const exact = zip.file(name);
    if (exact) {
        return exact;
    }
    const inFolder = zip.file(new RegExp(`^([^/]*/)?${name}$`));
    return inFolder && inFolder.length ? inFolder[0] : null;
};

/**
 * Load a Gandi's extended asset into memory asynchronously.
 * @property {string} md5ext - the MD5 and extension of the sound to be loaded.
 * @property {Buffer} gandiAsset - asset data will be written here once loaded.
 * @param {!Runtime} runtime - Scratch runtime, used to access the storage module.

 * @returns {!Promise} - a promise which will resolve to the sound when ready.
 */
const loadGandiAsset = (md5ext, gandiAsset, runtime, zip) => {
    const idParts = StringUtil.splitFirst(md5ext, '.');
    const md5 = idParts[0];
    const ext = idParts[1].toLowerCase();
    gandiAsset.dataFormat = ext;

    // TODO: Gandi support upload local file
    // if (gandiAsset.asset) {
    //     // Costume comes with asset. It could be coming from image upload, drag and drop, or file
    //     return loadCostumeFromAsset(costume, runtime, optVersion);
    // }

    // Need to load the gandi asset from storage. The server should have a reference to this md5.
    if (!runtime.storage) {
        log.error('No storage module present; cannot load asset: ', md5ext);
        return Promise.resolve(gandiAsset);
    }

    if (!runtime.storage.defaultAssetId) {
        log.error(`No default assets found`);
        return Promise.resolve(gandiAsset);
    }
    const AssetType = runtime.storage.AssetType;
    let assetType = null;
    switch (ext) {
    case AssetType.Python.runtimeFormat:
        assetType = AssetType.Python;
        break;
    case AssetType.Json.runtimeFormat:
        assetType = AssetType.Json;
        break;
    case AssetType.JavaScript.runtimeFormat:
        // extension file  is .js, use reserved name to check if it is an extension asset
        // reserved file name: 'extension' , case insensitive
        assetType = gandiAsset.name.toLowerCase() === AssetType.Extension.name.toLowerCase() ? AssetType.Extension : AssetType.JavaScript;
        break;
    case AssetType.GLSL.runtimeFormat:
        assetType = AssetType.GLSL;
        break;
    default:
        // 其它后缀（.cpp .html .md .png ……）都是「一份字节加一个名字」，用通用的 File 类型。
        // 旧版没有这个类型时退回 Json，和从前的行为一样。
        assetType = AssetType.File || AssetType.Json;
        break;
    }

    gandiAsset.assetType = assetType;

    const isSupported = runtime.gandi.supportedAssetTypes.some(type => type.name === assetType.name);
    if (!isSupported && !runtime.isPlayerOnly) {
        log.error(`unsupported assets type: ${assetType.name} ${md5ext}`);
        return Promise.resolve(gandiAsset);
    }

    /*
     * The bytes may be in the project file itself.
     *
     * Costumes and sounds have always been read out of the zip -- see
     * deserialize-assets -- but these files only ever asked storage, which
     * means the network.  A file written in the editor and saved to disk was
     * never uploaded anywhere, so opening that file again found nothing and
     * fell through to the empty default below: every script, shader and JSON
     * file in the project came back blank.
     *
     * The zip is read first when there is one.  Storage stays the fallback,
     * which is what a project loaded from a server still needs.
     */
    if (zip) {
        const fromZip = fileInZip(zip, md5ext);
        if (fromZip) {
            return fromZip.async('uint8array')
                .then(bytes => {
                    gandiAsset.asset = runtime.storage.createAsset(
                        assetType, ext, bytes, md5, false
                    );
                    gandiAsset.assetId = gandiAsset.asset.assetId;
                    gandiAsset.md5 = `${gandiAsset.assetId}.${ext}`;
                    runtime.emit('LOAD_ASSETS_PROGRESS', gandiAsset);
                    return gandiAsset;
                })
                .catch(() => {
                    log.warn(`Could not read ${md5ext} out of the project file`);
                    return gandiAsset;
                });
        }
    }

    const filePromise = runtime.storage.load(assetType, md5, ext);
    if (!filePromise) {
        log.error(`Couldn't fetch costume asset: ${md5ext}`);
        return Promise.resolve(gandiAsset);
    }

    return filePromise.then(asset => {
        if (asset) {
            gandiAsset.asset = asset;
        } else {
            log.warn('Failed to find file data: ', gandiAsset.md5);
            // Keeping track of the original sound metadata in a `broken` field.
            gandiAsset.broken = {};
            gandiAsset.broken.assetId = gandiAsset.assetId;
            gandiAsset.broken.md5 = gandiAsset.md5;
            gandiAsset.broken.dataFormat = gandiAsset.dataFormat;

            runtime.emit('LOAD_ASSET_FAILED', {name: gandiAsset.name, assetId: gandiAsset.assetId});

            // Use default asset if original fails to load
            switch (ext) {
            case AssetType.Python.runtimeFormat:
                gandiAsset.assetId = runtime.storage.defaultAssetId.Python;
                break;
            case AssetType.Json.runtimeFormat:
                gandiAsset.assetId = runtime.storage.defaultAssetId.Json;
                break;
            case AssetType.Extension.runtimeFormat:
                gandiAsset.assetId = runtime.storage.defaultAssetId.Extension;
                break;
            case AssetType.JavaScript.runtimeFormat:
                gandiAsset.assetId = runtime.storage.defaultAssetId.JavaScript;
                break;
            case AssetType.GLSL.runtimeFormat:
                gandiAsset.assetId = runtime.storage.defaultAssetId.GLSL;
                break;
            default:
                // 通用文件取不到时换成一份空文件，不然下面读 asset.dataFormat 会炸。
                gandiAsset.assetId = runtime.storage.defaultAssetId.File || runtime.storage.defaultAssetId.Json;
                break;
            }
            gandiAsset.asset = runtime.storage.get(gandiAsset.assetId);
            // 通用文件的后缀是用户起的，换成空白内容后也得叫原来的后缀；不然 foo.cpp 会变成 foo.json。
            const isGeneric = assetType === AssetType.File;
            gandiAsset.md5 = `${gandiAsset.assetId}.${isGeneric ? ext : gandiAsset.asset.dataFormat}`;
        }
        runtime.emit('LOAD_ASSETS_PROGRESS', gandiAsset);
        return gandiAsset;
    });
};

module.exports = {
    loadGandiAsset
};
