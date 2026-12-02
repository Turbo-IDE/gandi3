import {drawBlock} from '@/blocks/blockThumbs';
import {blocklyColours} from '@/blocks/colours';
import {tm} from '@/i18n';

/**
 * 一个 opcode 长什么样：是堆叠块还是报告块、有没有下半截、有哪些坑。
 *
 * 这些只有**积木库**知道 —— VM 里的一块积木上只有 opcode、fields、inputs，没有「我这块
 * 能不能往下接」这回事；而积木替换的两条硬规矩全靠它：
 *
 *  - **形状必须兼容**才让换（设计文档第 5 节）：堆叠块 ↔ 堆叠块、报告块 ↔ 报告块、
 *    布尔块 ↔ 布尔块、帽子块 ↔ 帽子块。形状对不上，新积木根本接不进旧积木待的那个位置。
 *  - **接不回去的东西要写在预览里**：新积木没有肚子、或者它是终止块（下面接不了东西），
 *    旧积木的肚子和下半截就没处去。不许静默丢掉。
 *
 * 问法和 `replaceDraw.fieldOptions` 一样：在缩略图那个离屏工作区里真的造一块出来问它，
 * 问完撤掉。一个 opcode 问一次就记下来 —— 造一块积木不便宜，而一趟查找要问几百条命中。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 积木的形状 —— 能不能换，看的就是这个。 */
export type BlockShape =
    /** 帽子块：上面是圆帽，接不到别的积木底下。 */
    | 'hat'
    /** 堆叠块：上下都能接。终止块（`删除此克隆体`）也算这一类，只是 `hasNext` 是 false。 */
    | 'stack'
    /** 报告块：圆头，插在值槽里。 */
    | 'reporter'
    /** 布尔块：六边形，插在条件槽里。 */
    | 'boolean';

export const SHAPE_LABEL: Record<BlockShape, string> = {
    hat: tm('帽子块'), stack: tm('堆叠块'), reporter: tm('报告块'), boolean: tm('布尔块')
};

export interface BlockMeta {
    opcode: string;
    shape: BlockShape;
    /** 下面能不能再接积木。`删除此克隆体` 这种终止块是 false。 */
    hasNext: boolean;
    /** 有哪些值槽（圆坑、六边形坑），按积木上的先后。 */
    valueInputs: string[];
    /** 有哪些肚子（`SUBSTACK`、`SUBSTACK2`…）。 */
    statementInputs: string[];
}

const cache = new Map<string, BlockMeta | null>();

/** 造出来的那块积木是什么形状。 */
const shapeOf = (Blockly: Any, block: Any): BlockShape => {
    if (block.outputConnection) {
        // 六边形是布尔，剩下的（圆的、方的）都当报告块 —— 它们插的是同一种坑。
        return block.outputShape_ === Blockly.OUTPUT_SHAPE_HEXAGONAL ? 'boolean' : 'reporter';
    }
    /*
     * 帽子块认的是「上面接不了东西」。
     *
     * scratch-blocks 的帽子块（`当绿旗被点击`）压根没有 previousConnection，另有一类
     * 靠 `startHat_` 画出帽檐（自制积木的定义）。两种都不能接在别人底下，所以都归帽子。
     */
    if (!block.previousConnection || block.startHat_) {
        return 'hat';
    }
    return 'stack';
};

/** 从整段积木 XML 里提取 <mutation> 外层串（用于自制返回值积木等依赖 mutation 决定形状和输入槽的积木，#650）。 */
const mutationOf = (xml?: string): string => {
    if (!xml || !xml.includes('<mutation')) {
        return '';
    }
    try {
        const doc = new DOMParser().parseFromString(xml, 'text/xml');
        const root = doc.documentElement?.tagName.toLowerCase() === 'block'
            ? doc.documentElement
            : doc.documentElement?.firstElementChild;
        if (!root) return '';
        for (let i = 0; i < root.children.length; i++) {
            const child = root.children[i];
            if (child.tagName.toLowerCase() === 'mutation') {
                return new XMLSerializer().serializeToString(child);
            }
        }
    } catch {
        // 解析失败时退回裸 opcode
    }
    return '';
};

/**
 * 这个 opcode 长什么样。
 * @param opcode 积木类型。
 * @param xml 可选的积木 XML；含 `<mutation>` 时会带上它来测量真实形状和参数槽（#650）。
 * @return 问不出来（积木库还没加载、用到的扩展没装）就是 null，那一次不判形状。
 */
export const blockMeta = (opcode: string, xml?: string): BlockMeta | null => {
    if (!opcode) {
        return null;
    }
    const mut = mutationOf(xml);
    const cacheKey = mut ? `${opcode}\0${mut}` : opcode;
    const got = cache.get(cacheKey);
    if (got !== undefined) {
        return got;
    }
    let out: BlockMeta | null = null;
    const Blockly = (window as Any).Blockly;
    if (Blockly) {
        const snippet = mut
            ? `<xml><block type="${opcode}">${mut}</block></xml>`
            : `<xml><block type="${opcode}"/></xml>`;
        const doc = new DOMParser().parseFromString(snippet, 'text/xml');
        const root = doc.documentElement?.firstElementChild;
        const thumb = root ? drawBlock(Blockly, blocklyColours(), root) : null;
        if (thumb) {
            try {
                const block = thumb.block;
                const valueInputs: string[] = [];
                const statementInputs: string[] = [];
                for (const input of (block.inputList ?? []) as Any[]) {
                    if (!input?.name) {
                        continue;
                    }
                    // 1 = INPUT_VALUE，3 = NEXT_STATEMENT；剩下的是 DUMMY（积木上的字）。
                    if (input.type === Blockly.INPUT_VALUE) {
                        valueInputs.push(String(input.name));
                    } else if (input.type === Blockly.NEXT_STATEMENT) {
                        statementInputs.push(String(input.name));
                    }
                }
                out = {
                    opcode,
                    shape: shapeOf(Blockly, block),
                    hasNext: Boolean(block.nextConnection),
                    valueInputs,
                    statementInputs
                };
            } catch {
                out = null;
            }
            thumb.dispose();
        }
    }
    /*
     * 问不出来的不记 —— 多半是积木库还没加载完，记下来就一直是 null 了。
     * 问出来的记住：同一个 opcode 一趟里要问几百次。
     */
    if (out) {
        cache.set(cacheKey, out);
    }
    return out;
};

/** 两块积木的形状能不能互换。 */
export const shapesFit = (from: BlockShape, to: BlockShape): boolean => from === to;
