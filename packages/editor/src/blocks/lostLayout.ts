/**
 * 坐标丢了的作品，打开的时候把脚本排开。
 *
 * ## 这是在修什么
 *
 * sb3 里每一串顶层脚本自己带 x/y。有些工具（在线改名器、脚本化的打包器、别的
 * 编辑器导出的东西）把作品重新序列化一遍之后**不写这两个数**，落盘就是 0 —— 文
 * 件里本来就这样，不是编辑器摆错了。这种作品打开，一个角色的几十串脚本全叠在
 * 原点，是一团谁也认不出来的黑影，编辑器等于用不了。
 *
 * 真实样本（129 个角色、9586 块积木）：618 串顶层脚本里 537 串的坐标是 (0,0)。
 *
 * ## 什么时候才算「丢了」
 *
 * 判据故意订得很死：**同一个角色的同一个代码页里，有 3 串以上顶层脚本的坐标完全
 * 一样**，才算丢。
 *
 * 正常作品里两串脚本偶然压在一起是常有的事（复制一串没挪开、拖回原处），那是用
 * 户自己摆的，动它就是背着人改作品。三串**一模一样**的坐标不可能是手摆出来的，
 * 只能是序列化时没写。落在这条线以下的，一个像素都不动。
 *
 * 只动共用坐标的那几串，剩下的（作者真摆过的）原样留着 —— 这也是为什么排开的那
 * 一列要落到留着不动的那些**下面**去，不然就撞上了。
 *
 * ## 排成什么样
 *
 * 交给 `dsl/layout`（整个编辑器、`gandi arrange`、AI 写脚本时的自动排位共用的那一套）：
 * 按 define 与调用、广播发送与接收分组，入口在左、被调用的在右，列宽列高按每串脚本
 * 自己的尺寸算，整体宽高比逼近一屏。**不再**是排成一竖列。
 *
 * 仍然只动共用坐标的那几串；没动的脚本当障碍，新排的落在空位上（先试原点，不行就放到
 * 它们的右边或下边）。
 *
 * ## 为什么尺寸是估的
 *
 * 真尺寸要问 `BlockSvg.getHeightWidth()`，而那要求积木已经画在工作区上。可这里是在
 * **填充之前**跑的：先把坐标定好，脚本才能一进来就落在它该在的地方；等画完再排会先叠给
 * 用户看一眼，长脚本还要几十秒之后才落位，整个工作区在人眼皮底下跳。所以尺寸按积木库
 * 自己的排版常量从 VM 里的积木结构算出来（见 `dsl/layout` 的 `measureStack`），估大不
 * 估小：估大只是空一点，估小才会压住。
 *
 * ## 用户看得见、撤得掉
 *
 * 排开会**写回作品**（直接改 VM 里积木的 x/y，存作品时就带上了），否则下次打开又
 * 叠回去，等于没修。既然要改人家的作品，就必须：
 *
 *  1. 给一条通知说清发生了什么（`toast`）；
 *  2. 整次排开算**一步**撤销 —— 往工作区的撤销栈里塞一条自己的事件（写法照着
 *     `blocks/globalProcedures` 的 `recordUndoTicket`），Ctrl+Z 一次全部回到原样。
 *
 * 撤销之后不会再排第二次：`handled` 记着这一页已经交代过了，换作品才清空。
 */

import {engine} from '@/vm/engine';
import {blocksOfFile} from '@/files/codeFiles';
import {toast} from '@/ui/toast';
import {planArrange} from '@/dsl/layout';
import {commitArrange, schemaLabelOf, targetOf} from './arrangeApply';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 几串脚本共用同一个坐标才算「坐标丢了」。 */
const MIN_CLUSTER = 3;

/** 这个角色这一页已经排过了，别再排第二次（撤销之后尤其）。 */
const handled = new Set<string>();
let watching = false;

/** 换了作品，上一份作品排没排过跟这份没关系。 */
const watchProject = (): void => {
    if (watching) {
        return;
    }
    watching = true;
    engine.vm.runtime?.on?.('PROJECT_LOADED', () => handled.clear());
};

/**
 * 这一页的脚本坐标要是丢了，就把它们排开。
 *
 * 在**填充之前**调用，而且只在整页装载时调用（只补几串的那种不算）：排完再去读
 * 积木的 XML，脚本就直接落在排好的位置上，屏幕上不会先叠一下再跳开。
 * @param blockly 积木库。
 * @param ws 这一页的工作区。
 * @param targetId 角色。
 * @param pageId 代码页 —— 同一个角色可以有好几页，排开要按页算，不同页的脚本
 *     各有各的一片地方，混在一起排就是把别的页的东西搬走了。
 * @returns 排开了几串；0 表示这一页看着正常，什么也没动。
 */
export const tidyLostLayout = (
    blockly: Any,
    ws: Any,
    targetId: string,
    pageId: string
): number => {
    watchProject();
    const key = `${targetId}/${pageId}`;
    if (handled.has(key)) {
        return 0;
    }
    const t = targetOf(targetId);
    if (!t) {
        return 0;
    }
    const all = (t.blocks?._blocks ?? {}) as Record<string, Any>;
    // 作品里原来的先后顺序 —— `blocksOfFile` 按 VM 里积木的登记顺序给，那就是
    // project.json 里的顺序。排开之后的上下关系跟作者写的时候一致。
    const ids = blocksOfFile(targetId, pageId).filter(id => all[id]);
    if (ids.length < MIN_CLUSTER) {
        return 0;
    }

    // 谁和谁**完全**同坐标。差一个像素都不算：那是人摆的。
    const clusters = new Map<string, string[]>();
    for (const id of ids) {
        const block = all[id];
        const at = `${block.x ?? 0},${block.y ?? 0}`;
        const group = clusters.get(at);
        if (group) {
            group.push(id);
        } else {
            clusters.set(at, [id]);
        }
    }
    const piled = new Set<string>();
    for (const group of clusters.values()) {
        if (group.length >= MIN_CLUSTER) {
            for (const id of group) {
                piled.add(id);
            }
        }
    }
    if (piled.size === 0) {
        return 0;
    }

    // 只动共用坐标的那几串；其余（作者真摆过的）当障碍，新排的落在空位上。
    const plan = planArrange(all, t.comments ?? {}, t.frames?._frames ?? {}, {
        mode: 'new', roots: ids, unplaced: piled, labelOf: schemaLabelOf()
    });
    if (plan.moved === 0) {
        return 0;
    }

    handled.add(key);
    commitArrange(blockly, ws, targetId, plan, 'gandi_lost_layout');

    const name = String(t.getName?.() ?? t.sprite?.name ?? '');
    toast.info(`「${name}」的脚本坐标丢了，已排开 ${plan.moved} 串；Ctrl+Z 撤销`);
    return plan.moved;
};
