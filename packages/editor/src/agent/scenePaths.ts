/**
 * 场景在虚拟文件树里的路径约定，以及把 VM 场景管理器的中文异常翻成结构化错误码。
 *
 * 场景目录：/<场景名>~<场景 id 前 6 位>；跨场景角色（VM 里 sceneId === '*'）住在固定的伪场景目录
 * /全局~shared。路径只用来「相等比较」，不做切分解析：场景名和角色名里允许出现 `~`，
 * 唯一的转义是 `/ % ? # \`（和旧版一致，旧路径原样有效）。
 */
import {FileError} from './virtualFiles';

export const SHARED_SCENE_NAME = '全局'; // @i18n-ignore virtual path
export const SHARED_SCENE_KEY = 'shared';
/** 跨场景角色目录（伪场景）。 */
export const SHARED_DIRECTORY = `/${SHARED_SCENE_NAME}~${SHARED_SCENE_KEY}`;

/** 路径段转义：只转 `/ % ? # \`，`~` 不转（旧路径兼容）。 */
export const segment = (name: string): string => name.replace(/[%/\\?#]/g, char =>
    `%${char.codePointAt(0)!.toString(16).toUpperCase().padStart(2, '0')}`);

/** 场景目录（无结尾斜杠）。 */
export const sceneDirectory = (scene: {id: unknown; name: string}): string =>
    `/${segment(scene.name)}~${segment(String(scene.id).slice(0, 6))}`;

type Pair = [RegExp, string];
// 顺序有意义：先匹配具体的。键是 scratch-vm scene-manager.js 里抛的中文原文片段，原样映射，不吞错误。
const MESSAGES: Pair[] = [
    [/至少要保留一个场景/, 'E_SCENE_LAST'],
    [/正在切换场景/, 'E_SCENE_BUSY'],
    [/场景正在加载，稍后再卸载/, 'E_SCENE_LOADING'],
    [/前台场景不能卸载/, 'E_SCENE_UNLOAD_FOREGROUND'],
    [/正在编辑的场景不能卸载/, 'E_SCENE_UNLOAD_EDITING'],
    [/入口场景不能卸载/, 'E_SCENE_UNLOAD_ENTRY'],
    [/场景加载已被取代/, 'E_SCENE_LOAD_SUPERSEDED'],
    [/要切过去的场景还没加载|还没加载的场景不能放角色进去|还没加载的场景不能复制|场景还没加载|场景正在加载/, 'E_SCENE_UNLOADED'],
    [/还没加载的场景不能设为入口/, 'E_SCENE_ENTRY_STATE'],
    [/场景名不能为空/, 'E_SCENE_NAME'],
    [/已经有叫「.*」的场景了/, 'E_SCENE_NAME_TAKEN'],
    [/找不到要复制的场景|找不到场景|找不到目标场景|要复制的场景已经不存在|目标场景已经不存在/, 'E_UNKNOWN_SCENE'],
    [/舞台不能复制到别的场景|舞台不能移到别的场景|每个场景都有自己的舞台/, 'E_SPRITE_STAGE'],
    [/找不到要复制的角色|找不到要移动的角色|找不到角色/, 'E_UNKNOWN_SPRITE'],
    [/场景已随作品清空|场景必须包含一个舞台/, 'E_SCENE_STATE']
];

/** VM 抛出的场景异常 → FileError（带原文）。已经是 FileError 的原样返回。 */
export const sceneError = (error: unknown, fallback = 'E_SCENE'): FileError => {
    if (error instanceof FileError) return error;
    const message = error instanceof Error ? error.message : String(error);
    for (const [pattern, code] of MESSAGES) {
        if (pattern.test(message)) return new FileError(code, message, undefined, {vmMessage: message});
    }
    return new FileError(fallback, message, undefined, {vmMessage: message});
};

/** 调用 VM 的场景方法，把异常结构化。 */
export const viaVm = <T>(work: () => T): T => {
    try { return work(); } catch (error) { throw sceneError(error); }
};

/** 同上，异步版：VM 返回 Promise 的场景方法（addScene / duplicateScene / copySpriteToScene）。 */
export const viaVmAsync = async <T>(work: () => Promise<T>): Promise<T> => {
    try { return await work(); } catch (error) { throw sceneError(error); }
};

/** 角色目录（无结尾斜杠）：list_files 里该角色所有文件路径的前缀。scene 给 {shared: true} 或 id 'shared' 表示跨场景角色。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const targetDirectory = (scene: {id: unknown; name: string; shared?: boolean}, target: any): string =>
    `${scene.shared || scene.id === SHARED_SCENE_KEY ? SHARED_DIRECTORY : sceneDirectory(scene)}/${target.isStage ? 'stage' :
        segment(target.getName()) + '~' + segment(target.id.slice(0, 6))}`;
