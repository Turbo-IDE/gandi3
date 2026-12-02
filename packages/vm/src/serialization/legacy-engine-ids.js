/**
 * 引擎三件套（光照 / 粒子 / 物理）改过一次扩展 id：`WitCatLighting / WitCatParticles / WitCatPhysics`
 * → `gandiLighting / gandiParticles / gandiPhysics`。用旧 id 存的作品、角色文件、积木片段，读进来时在这里就地换成新的，
 * 之后的读取、装扩展、再存盘看到的都只有新 id。
 *
 * 跟着 id 走的东西都要换：扩展清单、扩展地址表、积木和监视器的 opcode 前缀（含影子积木 `<id>_menu_…`）、
 * 角色和作品的 `extensionStorage` 里各扩展自己的那一格、作品配置 `gandi.configs` 里的键。
 * 新旧两个键同时存在时留新的。
 */

const IDS = {
    WitCatLighting: 'gandiLighting',
    WitCatParticles: 'gandiParticles',
    WitCatPhysics: 'gandiPhysics'
};

/**
 * 作品配置里的键：粒子是 `<键>` 加每个效果一个 `<键>/<效果 id>`，物理是一整块。
 * 更早的 `witcatParticles`（一整块的第一版格式）不在这里换，粒子扩展自己读它。
 */
const CONFIG_KEYS = {
    witCatParticles: 'gandiParticles',
    witcatPhysics: 'gandiPhysics'
};

const OLD_PREFIX = /^(WitCatLighting|WitCatParticles|WitCatPhysics)_/;

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {*} id 扩展 id
 * @returns {*} 新的 id；不是这三个旧 id 就原样返回
 */
const renameId = id => (typeof id === 'string' && Object.prototype.hasOwnProperty.call(IDS, id) ? IDS[id] : id);

/**
 * @param {*} opcode 积木 opcode 或监视器 id（`<扩展 id>_<名字>`）
 * @returns {*} 换掉前缀之后的；不是这三个扩展的原样返回
 */
const renameOpcode = opcode => (
    typeof opcode === 'string' ? opcode.replace(OLD_PREFIX, (whole, id) => `${IDS[id]}_`) : opcode
);

/**
 * 把一个对象里的键换掉（就地）。
 * @param {object} object 要改的对象
 * @param {function(string): string} rename 旧键 → 新键
 * @returns {boolean} 有没有改
 */
const renameKeys = (object, rename) => {
    if (!isRecord(object)) return false;
    let changed = false;
    for (const key of Object.keys(object)) {
        const next = rename(key);
        if (next === key) continue;
        if (!Object.prototype.hasOwnProperty.call(object, next)) object[next] = object[key];
        delete object[key];
        changed = true;
    }
    return changed;
};

/**
 * @param {object} blocks 积木表（id → 积木）；压缩成数组的顶层变量积木没有 opcode，跳过
 * @returns {boolean} 有没有改
 */
const renameBlocks = blocks => {
    if (!isRecord(blocks)) return false;
    let changed = false;
    for (const block of Object.values(blocks)) {
        if (!isRecord(block) || typeof block.opcode !== 'string') continue;
        const next = renameOpcode(block.opcode);
        if (next !== block.opcode) {
            block.opcode = next;
            changed = true;
        }
    }
    return changed;
};

/**
 * @param {object} target 存档里的一个角色 / 舞台
 * @returns {boolean} 有没有改
 */
const renameTarget = target => {
    if (!isRecord(target)) return false;
    const blocks = renameBlocks(target.blocks);
    const storage = renameKeys(target.extensionStorage, renameId);
    return blocks || storage;
};

const renameConfigKey = key => {
    if (Object.prototype.hasOwnProperty.call(CONFIG_KEYS, key)) return CONFIG_KEYS[key];
    const slash = key.indexOf('/');
    if (slash > 0) {
        const head = key.slice(0, slash);
        if (Object.prototype.hasOwnProperty.call(CONFIG_KEYS, head)) return CONFIG_KEYS[head] + key.slice(slash);
    }
    return key;
};

/**
 * 一份作品（或单个角色）的 JSON，就地换。
 * @param {object} json project.json / sprite.json 解出来的对象
 * @returns {boolean} 有没有改
 */
const renameLegacyEngineIds = json => {
    if (!isRecord(json)) return false;
    let changed = false;
    const mark = value => {
        if (value) changed = true;
    };
    if (Array.isArray(json.extensions)) {
        const next = [];
        for (const id of json.extensions) {
            const renamed = renameId(id);
            if (renamed !== id) changed = true;
            if (!next.includes(renamed)) next.push(renamed);
        }
        json.extensions = next;
    }
    mark(renameKeys(json.extensionURLs, renameId));
    mark(renameKeys(json.extensionStorage, renameId));
    // 单个角色：这份 JSON 自己就是那个角色
    mark(renameTarget(json));
    if (Array.isArray(json.targets)) json.targets.forEach(target => mark(renameTarget(target)));
    if (Array.isArray(json.scenes)) {
        for (const scene of json.scenes) {
            if (isRecord(scene) && Array.isArray(scene.targets)) scene.targets.forEach(target => mark(renameTarget(target)));
        }
    }
    if (Array.isArray(json.monitors)) {
        for (const monitor of json.monitors) {
            if (!isRecord(monitor)) continue;
            for (const key of ['id', 'opcode']) {
                const next = renameOpcode(monitor[key]);
                if (next !== monitor[key]) {
                    monitor[key] = next;
                    changed = true;
                }
            }
        }
    }
    if (isRecord(json.gandi)) {
        mark(renameKeys(json.gandi.configs, renameConfigKey));
        const wild = json.gandi.wildExtensions;
        if (isRecord(wild)) {
            mark(renameKeys(wild, renameId));
            for (const record of Object.values(wild)) {
                if (isRecord(record) && renameId(record.id) !== record.id) {
                    record.id = renameId(record.id);
                    changed = true;
                }
            }
        }
    }
    return changed;
};

/**
 * 场景的角色表（另一条读取路径：切到还没读过的场景时）。
 * @param {Array<object>} targets 存档里的角色表
 * @returns {boolean} 有没有改
 */
const renameLegacyEngineIdsInTargets = targets => {
    let changed = false;
    if (Array.isArray(targets)) {
        for (const target of targets) {
            if (renameTarget(target)) changed = true;
        }
    }
    return changed;
};

/**
 * 积木片段（复制粘贴、书包里的代码）：`{blocks: [...], extensionURLs}` 或者就是一个积木数组。
 * @param {object|Array<object>} payload 已经深拷贝过的片段
 */
const renameLegacyEngineIdsInBlocks = payload => {
    const list = Array.isArray(payload) ? payload : payload && payload.blocks;
    if (Array.isArray(list)) {
        for (const block of list) {
            if (isRecord(block)) block.opcode = renameOpcode(block.opcode);
        }
    } else {
        renameBlocks(list);
    }
    if (isRecord(payload)) renameKeys(payload.extensionURLs, renameId);
};

module.exports = {
    LEGACY_ENGINE_IDS: IDS,
    renameLegacyEngineId: renameId,
    renameLegacyEngineOpcode: renameOpcode,
    renameLegacyEngineIds,
    renameLegacyEngineIdsInTargets,
    renameLegacyEngineIdsInBlocks
};
