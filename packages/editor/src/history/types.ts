/*
 * 版本历史：一个作品的全部版本，三个来处 —— 这台机器上的、云端的（宿主存的）、发布出去的。
 *
 * 界面只认这里的形状；本机存储、宿主接口各自换成它。
 */

export type VersionSource = 'local' | 'cloud' | 'release';

/** 为什么有这个版本。 */
export type VersionKind =
    /** 停手之后自动存的 */
    | 'auto'
    /** 用户点「存一个版本」 */
    | 'manual'
    /** 作品保存成功的那一刻 */
    | 'saved'
    /** CLI / AI 每一轮改动之前 */
    | 'ai'
    /** 删角色、导入、整页替换这类改动之前 */
    | 'risky'
    /** 还原到别的版本之前 */
    | 'before-restore'
    /** 发布出去的那一份 */
    | 'release';

/** 和上一个版本比，一个角色（或舞台）改了什么。 */
export interface TargetChange {
    /** 角色名；舞台写「舞台」由界面翻 */
    name: string;
    isStage?: boolean;
    /** 新增 / 删除 / 改了 */
    state: 'added' | 'removed' | 'changed';
    blocks?: {added: number; removed: number};
    costumes?: {added: number; removed: number; changed: number};
    sounds?: {added: number; removed: number; changed: number};
    variables?: number;
}

export interface Version {
    id: string;
    source: VersionSource;
    kind: VersionKind;
    /** 毫秒 */
    at: number;
    /** 用户起的名字；没有就用自动摘要 */
    name?: string;
    /** 自动摘要：「改了 角色1 的积木」 */
    summary: string;
    changes: TargetChange[];
    /** 字节；云端和发布的不一定知道 */
    size?: number;
    thumb?: string;
    starred?: boolean;
    /** 本机版本已经传到云端了 */
    inCloud?: boolean;
    /** 云端版本是谁存的（协作作品） */
    author?: {name: string; avatar?: string};
    /** 发布版本 */
    release?: {version: string; notes?: string};
    /** 这次打开编辑器的第几次会话（同一会话的版本归在一起） */
    session?: number;
}

/** 正在预览的那个版本。 */
export interface PreviewState {
    version: Version;
    /** 和当前作品比 */
    changes: TargetChange[];
}
