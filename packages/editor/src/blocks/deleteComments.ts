import {t} from '@/i18n';
import {toast} from '@/ui/toast';

/**
 * 工作区右键「删除所有注释」：当前这一页上的自由注释和积木注释一并删掉，一步撤销。
 *
 * 只动这一页（工作区就是一页）；删除走积木库自己的路（`dispose` / `setCommentText(null)`），
 * 事件照常发出去，VM、协作和撤销栈都不用另外接。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 自由注释。`getTopComments` 连积木注释也返回（带 blockId），那些归 commentedBlocks 管，不能数两遍。 */
const topComments = (ws: Any): Any[] =>
    ((ws.getTopComments?.(false) ?? []) as Any[]).filter(comment => !comment.blockId && !comment.block_);

const commentedBlocks = (ws: Any): Any[] =>
    (ws.getAllBlocks?.(false) ?? []).filter((block: Any) =>
        !block.isShadow?.() && !block.isInsertionMarker?.() && (block.getCommentText?.() || block.comment));

/** 这一页上有多少条注释。 */
export const commentCount = (ws: Any): number => topComments(ws).length + commentedBlocks(ws).length;

/**
 * 删掉这一页上所有注释。
 * @param Blockly 积木库。
 * @param ws 工作区。
 */
export const deleteAllComments = (Blockly: Any, ws: Any): void => {
    const floating = topComments(ws);
    const attached = commentedBlocks(ws);
    const total = floating.length + attached.length;
    if (!total) {
        return;
    }
    Blockly.Events.setGroup(true);
    try {
        for (const block of attached) {
            block.setCommentText(null);
        }
        for (const comment of floating) {
            comment.dispose();
        }
    } finally {
        Blockly.Events.setGroup(false);
    }
    toast.success(t('已删除 {count} 条注释', {count: total}));
};
