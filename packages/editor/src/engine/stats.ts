/**
 * 引擎层的计数器。
 *
 * 每一条性能承诺都要能用数字验收：一次拖动进几条撤销、作品运行时广播了几次、手柄层
 * 重建了几回、遮罩重画了几回、同步花了几毫秒……各处只管 `stats.x++`，探针从
 * `window.__engineStats` 读，`reset()` 归零再量。常驻，成本是一次加法。
 *
 * 字段归属（谁在哪里加）：
 *   - announces / writes / records / batches / projectChanged：objects.ts
 *   - rigRenders / gizmoBuilds / gizmoNodes / overlayDraws / costumeLayerDraws / docCacheSize：RigEditor.tsx
 *   - sectionRenders / rowRenders：Section.tsx
 *   - overlayDraws 里舞台那份：StageOverlay.tsx
 *   - syncSteps / syncApplies / syncMs：gandi-engine 的 rig-sync（`window.__engineStats?.syncSteps++`）
 */
export const stats = {
    /** 派发出去的变更通知条数（合并到一帧的算一条）。 */
    announces: 0,
    /** 写路径被调的次数（每一步拖动都算）。 */
    writes: 0,
    /** 进撤销栈的条数（一次拖动、一次事务算一条）。 */
    records: 0,
    /** 收批时真压了东西的批数。 */
    batches: 0,
    /** VM 的 PROJECT_CHANGED 发了几次。 */
    projectChanged: 0,
    /** 装配编辑器整棵重渲染的次数。 */
    rigRenders: 0,
    /** 手柄层重建的次数与最近一次的节点数。 */
    gizmoBuilds: 0,
    gizmoNodes: 0,
    /** 检查器分节 / 行的渲染次数。 */
    sectionRenders: 0,
    rowRenders: 0,
    /** 舞台叠加层重画的次数。 */
    overlayDraws: 0,
    /** 装配画布造型遮罩层重画（drawDoc）的次数。 */
    costumeLayerDraws: 0,
    /** 装配编辑器缓存的造型文档数。 */
    docCacheSize: 0,
    /** 运行时同步：步数、真正 apply 的次数、累计毫秒。 */
    syncSteps: 0,
    syncApplies: 0,
    syncMs: 0,
    reset(): void {
        for (const k of Object.keys(stats) as Array<keyof typeof stats>) {
            if (typeof stats[k] === 'number') {
                (stats as unknown as Record<string, number>)[k] = 0;
            }
        }
    }
};

(window as unknown as {__engineStats?: typeof stats}).__engineStats = stats;
