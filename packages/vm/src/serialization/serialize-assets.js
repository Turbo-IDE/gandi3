const {PLACEHOLDER_JSON_MARK, placeholderFileDesc} = require('./empty-costume');

/**
 * Serialize all the assets of the given type ('sounds' or 'costumes')
 * in the provided runtime into an array of file descriptors.
 * A file descriptor is an object containing the name of the file
 * to be written and the contents of the file, the serialized asset.
 * @param {Runtime} runtime The runtime with the assets to be serialized
 * @param {string} assetType The type of assets to be serialized: 'sounds' | 'costumes'
 * @param {string=} optTargetId Optional target id to serialize assets for
 * @param {Array<Target>=} optTargets Optional explicit list of targets to serialize (ignored when optTargetId is given)
 * @returns {Array<object>} An array of file descriptors for each asset
 */
const serializeAssets = function (runtime, assetType, optTargetId, optTargets) {
    const assetDescs = [];
    let targets;
    if (optTargetId) {
        // 休眠场景里的角色也能单独导出
        const target = runtime.getTargetById(optTargetId) ||
            (runtime.scenes ? runtime.scenes.getTargetInAnyScene(optTargetId) : null);
        // The target may not exist.
        if (!target) return assetDescs;
        targets = [target];
    } else if (optTargets) {
        targets = [...optTargets];
    } else {
        // 整个作品：休眠场景的资源也要进 zip，不然重新打开全是灰问号
        targets = runtime.scenes ? runtime.scenes.allOriginalTargets() : [...runtime.targets];
    }
    // 有没有零造型的角色：它们存盘时写的是一张占位造型（见 empty-costume.js），那张图的文件也得进 zip
    let needsPlaceholder = false;
    for (let i = 0; i < targets.length; i++) {
        const currTarget = targets[i];
        if (!currTarget || !currTarget.isOriginal) continue;
        if (assetType === 'costumes' &&
            !currTarget.sprite.costumes.some(costume => !costume.isRuntimeAsyncLoad)) {
            needsPlaceholder = true;
        }
        // Got error report that currTarget may undefined sometimes
        // Possible cause: currTarget get a cloned target, and the clone was deleted in same time.
        // unlimited clone max number may cause this problem.
        // make sure currTarget is not undefined
        const currAssets = currTarget.sprite[assetType];
        for (let j = 0; j < currAssets.length; j++) {
            const currAsset = currAssets[j];
            if (currAsset.isRuntimeAsyncLoad) continue;
            const asset = currAsset.broken ? currAsset.broken.asset : currAsset.asset;
            if (asset) {
                // Serialize asset if it exists, otherwise skip
                assetDescs.push({
                    fileName: `${asset.assetId}.${asset.dataFormat}`,
                    fileContent: asset.data
                });
            }
        }
    }
    if (assetType === 'costumes') {
        // 卸载过的场景只剩快照字符串，里面有占位造型的话同样要带文件
        if (!needsPlaceholder && !optTargetId && runtime.scenes && Array.isArray(runtime.scenes.scenes)) {
            needsPlaceholder = runtime.scenes.scenes.some(scene =>
                scene && typeof scene.json === 'string' && scene.json.indexOf(PLACEHOLDER_JSON_MARK) !== -1);
        }
        if (needsPlaceholder) {
            const desc = placeholderFileDesc();
            if (!assetDescs.some(existing => existing.fileName === desc.fileName)) assetDescs.push(desc);
        }
    }
    return assetDescs;
};

/**
 * Serialize all the sounds in the provided runtime or, if a target id is provided,
 * in the specified target into an array of file descriptors.
 * A file descriptor is an object containing the name of the file
 * to be written and the contents of the file, the serialized sound.
 * @param {Runtime} runtime The runtime with the sounds to be serialized
 * @param {string=} optTargetId Optional targetid for serializing sounds of a single target
 * @param {Array<Target>=} optTargets Optional explicit list of targets to serialize
 * @returns {Array<object>} An array of file descriptors for each sound
 */
const serializeSounds = function (runtime, optTargetId, optTargets) {
    return serializeAssets(runtime, 'sounds', optTargetId, optTargets);
};

/**
 * Serialize all the costumes in the provided runtime into an array of file
 * descriptors. A file descriptor is an object containing the name of the file
 * to be written and the contents of the file, the serialized costume.
 * @param {Runtime} runtime The runtime with the costumes to be serialized
 * @param {string} optTargetId Optional targetid for serializing costumes of a single target
 * @param {Array<Target>=} optTargets Optional explicit list of targets to serialize
 * @returns {Array<object>} An array of file descriptors for each costume
 */
const serializeCostumes = function (runtime, optTargetId, optTargets) {
    return serializeAssets(runtime, 'costumes', optTargetId, optTargets);
};

module.exports = {
    serializeSounds,
    serializeCostumes
};
