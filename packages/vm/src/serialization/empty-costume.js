/**
 * 零造型的角色存盘时用的占位造型。
 *
 * 一张造型都没有的角色（和没有背景的舞台）在这个编辑器里是合法状态，但作品格式不认：sb3 的
 * schema 写着 `costumes.minItems = 1`，原版 Scratch、TurboWarp 和老版 Gandi 读到空数组不是整份
 * 拒收就是在取 `costumes[currentCostume]` 时抛错。所以写出去的时候给这种角色补一张占位造型，
 * 读回来的时候认出它、丢掉，还原成零造型。别的编辑器看到的是一张普通的空白造型。
 *
 * 占位造型的三样东西：
 *
 * - 名字固定 `__empty__`。
 * - 图是原版 Scratch 的那张 2×2 空 SVG（新建空白造型用的就是它），md5 是
 *   `cd21514d0531fdffb22204e0ec5ed84a`。各家素材服务器上都有这个文件，作品 zip 里也照样带一份。
 * - 记号 `gandi: {placeholder: true}`，写在造型记录上。
 *
 * 认的时候**只认记号加 md5**，不看名字：用户自己画一张叫 `__empty__` 的造型没有记号，不会被丢；
 * 别的编辑器把占位造型画过了，md5 变了，也不会被丢。别的编辑器另存时一般不保留不认识的字段，
 * 那样回来的就是一张普通的空白造型，留着。
 */

const PLACEHOLDER_NAME = '__empty__';
const PLACEHOLDER_ASSET_ID = 'cd21514d0531fdffb22204e0ec5ed84a';
const PLACEHOLDER_DATA_FORMAT = 'svg';
const PLACEHOLDER_MD5EXT = `${PLACEHOLDER_ASSET_ID}.${PLACEHOLDER_DATA_FORMAT}`;

// 一个字节都不能改：md5 是按这串算的（test/unit/gandi_no_costume.js 里验）
const PLACEHOLDER_SVG = '<svg version="1.1" width="2" height="2" viewBox="-1 -1 2 2" ' +
    'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">\n' +
    '  <!-- Exported by Scratch - http://scratch.mit.edu/ -->\n' +
    '</svg>';

// 存成字符串的作品 JSON 里搜这一段，就知道里面有没有占位造型（卸载场景的快照只有字符串）
const PLACEHOLDER_JSON_MARK = '"placeholder":true';

/**
 * 占位造型在作品 JSON 里的记录。
 * @returns {object} 造型记录
 */
const placeholderCostumeJSON = () => ({
    name: PLACEHOLDER_NAME,
    bitmapResolution: 1,
    dataFormat: PLACEHOLDER_DATA_FORMAT,
    assetId: PLACEHOLDER_ASSET_ID,
    md5ext: PLACEHOLDER_MD5EXT,
    rotationCenterX: 0,
    rotationCenterY: 0,
    gandi: {placeholder: true}
});

/**
 * 这条造型记录是不是占位造型。记号和 md5 都对得上才算。
 * @param {*} costume 作品 JSON 里的造型记录
 * @returns {boolean} 是不是
 */
const isPlaceholderCostume = costume => Boolean(
    costume && typeof costume === 'object' &&
    costume.gandi && typeof costume.gandi === 'object' && costume.gandi.placeholder === true &&
    typeof costume.assetId === 'string' && costume.assetId.toLowerCase() === PLACEHOLDER_ASSET_ID
);

/**
 * 读档：把一个 target JSON 里的占位造型丢掉，当前造型的下标跟着挪。就地改。
 * @param {object} target 作品 JSON 里的一个 target
 * @returns {boolean} 有没有丢
 */
const stripPlaceholderCostumes = target => {
    if (!target || typeof target !== 'object' || !Array.isArray(target.costumes)) return false;
    if (!target.costumes.some(isPlaceholderCostume)) return false;
    let current = Number(target.currentCostume) || 0;
    const kept = [];
    target.costumes.forEach((costume, index) => {
        if (isPlaceholderCostume(costume)) {
            if (index < current) current--;
        } else {
            kept.push(costume);
        }
    });
    // 原来指着占位那张时落在它后面那张上，越界了退到最后一张；一张不剩就是 0
    target.costumes = kept;
    target.currentCostume = Math.max(0, Math.min(current, kept.length - 1));
    return true;
};

/**
 * 校验之前：造型数组是空的 target 补上占位造型。就地改。
 *
 * 写出去的作品总带着占位造型，空数组只会来自手写的 JSON 或别的工具；不补的话 scratch-parser
 * 在 `minItems` 上整份拒收。补上的那张在反序列化时照常被丢掉。
 * @param {object} json 作品 JSON、单个角色的 JSON，或者 {targets} 这样的片段
 * @returns {boolean} 有没有补
 */
const padEmptyCostumes = json => {
    if (!json || typeof json !== 'object') return false;
    let padded = false;
    const pad = target => {
        if (!target || typeof target !== 'object') return;
        if (Array.isArray(target.costumes) && target.costumes.length === 0) {
            target.costumes = [placeholderCostumeJSON()];
            target.currentCostume = 0;
            padded = true;
        }
    };
    if (Array.isArray(json.targets)) json.targets.forEach(pad);
    else pad(json);
    if (Array.isArray(json.scenes)) {
        json.scenes.forEach(scene => {
            if (scene && Array.isArray(scene.targets)) scene.targets.forEach(pad);
        });
    }
    return padded;
};

/**
 * 同 padEmptyCostumes，输入是还没解析的 JSON 字符串。里面没有空的造型数组就原样返回，不解析。
 * @param {string} text JSON 字符串
 * @returns {string} 补过的（或者原来的）字符串
 */
const padEmptyCostumesInText = text => {
    if (typeof text !== 'string' || !/"costumes"\s*:\s*\[\s*\]/.test(text)) return text;
    try {
        const json = JSON.parse(text);
        return padEmptyCostumes(json) ? JSON.stringify(json) : text;
    } catch (e) {
        // 不是 JSON：原样交给后面的校验去报错
        return text;
    }
};

/**
 * 占位造型的文件，放进 zip 用。
 * @returns {{fileName: string, fileContent: Uint8Array}} 文件描述
 */
const placeholderFileDesc = () => {
    const bytes = new Uint8Array(PLACEHOLDER_SVG.length);
    // 全是 ASCII，逐个码元就是字节
    for (let i = 0; i < PLACEHOLDER_SVG.length; i++) bytes[i] = PLACEHOLDER_SVG.charCodeAt(i);
    return {fileName: PLACEHOLDER_MD5EXT, fileContent: bytes};
};

module.exports = {
    PLACEHOLDER_NAME,
    PLACEHOLDER_ASSET_ID,
    PLACEHOLDER_MD5EXT,
    PLACEHOLDER_SVG,
    PLACEHOLDER_JSON_MARK,
    placeholderCostumeJSON,
    isPlaceholderCostume,
    stripPlaceholderCostumes,
    padEmptyCostumes,
    padEmptyCostumesInText,
    placeholderFileDesc
};
