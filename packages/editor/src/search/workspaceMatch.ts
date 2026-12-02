interface TargetWorkspace {
    getInjectionDiv?: () => {closest?: (selector: string) => {dataset?: {targetId?: string}} | null} | null;
    getBlockById?: (id: string) => unknown;
    /** BlocksPanel sets this when loading the actual page into Blockly. */
    __collabPage?: string;
}

/** 积木 ID 在导入/复制后可能跨角色重复，不能单独作为定位工作区的依据。 */
export const findTargetBlockWorkspace = <T extends TargetWorkspace>(
    workspaces: readonly T[], targetId: string, blockId: string, fileId?: string
): T | null => workspaces.find(ws =>
    ws.getInjectionDiv?.()?.closest?.('.blocks-host')?.dataset?.targetId === targetId &&
    (fileId === undefined || ws.__collabPage === fileId) &&
    ws.getBlockById?.(blockId)) ?? null;
