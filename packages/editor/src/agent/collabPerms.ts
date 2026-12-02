/**
 * 协作中 MCP 写一个虚拟文件要哪一项权限。
 *
 * 和服务端 collab-server/src/perms.rs 的 required_for 对上：MCP 写的是 VM，同步引擎把 VM 的变化收进
 * 协作文档，服务端再按文档路径校验一遍。这里先按同一张表挡一次，好在改 VM 之前就报 E_PERM ——
 * 否则越权的改动已经落进本地 VM，服务端撤销后还要整个连接断开重进（4403）。
 *
 * 服务端的校验不因这里而省略：这一层只是提前拒绝，真正的边界仍在服务端。
 */

/** 权限项（与服务端 perms.rs 同名）。 */
export const PERM = {
    blocks: 'edit.blocks',
    costumes: 'edit.costumes',
    sounds: 'edit.sounds',
    sprites: 'edit.sprites',
    scenes: 'edit.scenes',
    library: 'edit.library',
    code: 'edit.code',
    engine: 'edit.engine',
    project: 'edit.project'
} as const;

/**
 * 按文件 id 前缀判断（id 格式见 vmProject.ts / rigFiles.ts）。新建的文件按路径判断（见 permForNewPath）。
 * 返回 null 的是只读文件，写入本来就会被拒绝。
 */
export const permForFileId = (id: string): string | null => {
    const kind = id.slice(0, id.indexOf(':') < 0 ? id.length : id.indexOf(':'));
    switch (kind) {
    case 'blocks':
    case 'folder':
    case 'variables':
        // 积木页、积木页文件夹（角色的积木页表）、变量表：服务端都算 edit.blocks
        return PERM.blocks;
    case 'svg':
    case 'png':
    case 'pixels':
    case 'costume':
    case 'costume-order':
        return PERM.costumes;
    case 'audio':
    case 'sound':
    case 'score':
        return PERM.sounds;
    case 'sprite':
        return PERM.sprites;
    case 'scene':
        // scene.json（场景名、顺序、入口）：服务端的 scenes 部分，edit.scenes
        return PERM.scenes;
    case 'rig':
    case 'effect':
        // 装配和粒子效果都存在引擎扩展的数据里
        return PERM.engine;
    case 'code':
    case 'script':
    case 'test':
        // 代码文件、自动化脚本都是 Gandi 资源（gandi/assets）
        return PERM.code;
    default:
        return null;
    }
};

/** 新建文件（baseRev null）按路径判断要哪一项。 */
export const permForNewPath = (path: string): string => {
    if (path.startsWith('/自动化/scripts/') || path.startsWith('/自动化/tests/') || path.startsWith('/代码/')) return PERM.code; // @i18n-ignore virtual path
    if (path.startsWith('/代码/')) return PERM.code; // @i18n-ignore virtual path
    if (/\/装配\//.test(path)) return PERM.engine; // @i18n-ignore virtual path
    if (/\/造型\//.test(path)) return PERM.costumes; // @i18n-ignore virtual path
    if (/\/声音\//.test(path)) return PERM.sounds; // @i18n-ignore virtual path
    if (path.endsWith('/sprite.json')) return PERM.sprites;
    // 积木页 / 积木页文件夹
    return PERM.blocks;
};

/**
 * 新建时除 permForNewPath 之外还要的权限：在 /全局~shared/ 下建角色会把它登记成跨场景角色（场景成员名单），要 edit.scenes。
 * 没有额外要求返回 null。
 */
export const extraPermForNewPath = (path: string): string | null =>
    path.startsWith('/全局~shared/') && path.endsWith('/sprite.json') ? PERM.scenes : null; // @i18n-ignore virtual path
