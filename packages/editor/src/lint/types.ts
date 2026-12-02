/**
 * 作品静态检查的公共类型。
 *
 * 规则是纯函数：只读 `ProjectIndex`（index.ts 一次遍历建出来的索引），不碰 VM、不碰
 * 工作区。这样加一条规则就是加一个文件，扫描的开销也不随规则数增长。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Any = any;

/** 错误：跑起来一定出问题；警告：多半不是本意；提示：可以收拾一下。 */
export type LintSeverity = 'error' | 'warning' | 'hint';

export interface LintFinding {
    /** 稳定的键：规则 id + 定位，列表 key 和折叠状态用。 */
    id: string;
    rule: string;
    severity: LintSeverity;
    targetId: string;
    targetName: string;
    /** 多场景作品里在哪一幕；单场景是空串。 */
    sceneName: string;
    /** 一行：谁、哪块、什么问题。 */
    title: string;
    /** 一两句：为什么、怎么改。 */
    advice: string;
    /** 能跳过去的块。 */
    blockId?: string;
    /** 未使用的素材：资源库条目 id，跳转开资源面板。 */
    entryId?: string;
    /** 未定义变量 / 列表的聚合键（#744）：用于在问题面板中按变量名合并折叠。 */
    varKind?: 'variable' | 'list';
    varName?: string;
}

/** 一块积木在索引里的样子：VM 的原始对象加上它属于谁。 */
export interface IndexedBlock {
    id: string;
    opcode: string;
    block: Any;
    targetId: string;
}

/** 一个角色（含舞台）在索引里的样子。 */
export interface IndexedTarget {
    id: string;
    name: string;
    isStage: boolean;
    sceneName: string;
    target: Any;
    /** 它该看的舞台（多场景时是所在场景的舞台）。 */
    stage: Any | null;
    /** VM 的 `target.blocks`，describeBlock 要用它取影子块。 */
    container: Any;
    blocks: Record<string, Any>;
    /** 非影子块，按 id 顺序。 */
    real: IndexedBlock[];
    /** 顶层脚本的第一块（非影子、没有父块）。 */
    tops: IndexedBlock[];
    /** 本角色的变量 / 列表（不含舞台的），按 id。 */
    variables: Record<string, Any>;
    costumeNames: Set<string>;
    soundNames: Set<string>;
}

export interface ProcedureDef {
    proccode: string;
    targetId: string;
    /** `procedures_definition` 那块，跳过去用。 */
    blockId: string;
    isGlobal: boolean;
}

export interface ProcedureCall {
    proccode: string;
    targetId: string;
    blockId: string;
}

export interface BroadcastUse {
    /** 原名，显示用。 */
    name: string;
    targetId: string;
    blockId: string;
}

export interface ProjectIndex {
    targets: IndexedTarget[];
    byTargetId: Map<string, IndexedTarget>;
    /** 全部自制积木定义，按 proccode（同名的会有多条）。 */
    definitions: Map<string, ProcedureDef[]>;
    calls: ProcedureCall[];
    /** 广播名（大写化，运行时匹配不分大小写）→ 谁在发。 */
    senders: Map<string, BroadcastUse[]>;
    /** 广播名（大写化）→ 谁在接。 */
    receivers: Map<string, BroadcastUse[]>;
    /** 是不是帽子；未知 opcode 返回 false。 */
    isHat: (opcode: string) => boolean;
    /** VM 认不认识这个 opcode（原生积木、已装扩展的积木都算）。 */
    isKnownOpcode: (opcode: string) => boolean;
    /** 扩展装没装。 */
    isExtensionLoaded: (extensionId: string) => boolean;
    /** 多场景作品；单场景时 finding 不标场景。 */
    multiScene: boolean;
}

export interface LintRule {
    id: string;
    /** 设置里的名字（tm 过的中文，显示时再 t）。 */
    name: string;
    /** 一句说明。 */
    description: string;
    severity: LintSeverity;
    run: (index: ProjectIndex) => LintFinding[];
}
