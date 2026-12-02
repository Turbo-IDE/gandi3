/**
 * 自制积木的参数椭圆悬停时说它属于哪块自制积木。
 *
 * 不同自制积木常有同名参数（「玩家ID」），椭圆本身分不出是谁的。积木库只在定义的帽子下
 * 给它着色，没有任何文字线索，所以在这边给两种参数积木补一条 tooltip，不去改 gandi-blocks。
 * 在定义里（含帽子上的影子）按根块找；拖出来单放在工作区上的，按名字回去找声明了它的定义。
 */
import {t} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const TYPES = ['argument_reporter_string_number', 'argument_reporter_boolean', 'procedures_run_branch'];

/** 一条定义显示给人看的名字：proccode 里的参数占位换成参数名。 */
const procLabel = (proto: Any): string => {
    const names: string[] = proto.displayNames_ ?? [];
    let i = 0;
    const code: string = String(proto.procCode_ ?? '');
    return code.replace(/(^|[^\\])%[nbscpk]/g, (_m, pre: string) => `${pre}[${names[i++] ?? ''}]`)
        .replace(/\\%/g, '%')
        .trim();
};

const prototypeOf = (def: Any): Any => {
    const input = def?.getInput?.('custom_block');
    return input?.connection?.targetBlock?.() ?? null;
};

const ownersOf = (block: Any, blockly: Any): string[] => {
    const root = block.getRootBlock?.();
    if (root && root !== block && root.type === blockly.PROCEDURES_DEFINITION_BLOCK_TYPE) {
        const proto = prototypeOf(root);
        return proto ? [procLabel(proto)] : [];
    }
    const name = block.getFieldValue?.('VALUE');
    // 单放在工作区上的：定义帽子都在顶层，看顶层就够了。
    const ws = block.workspace?.isFlyout && block.workspace.targetWorkspace
        ? block.workspace.targetWorkspace : block.workspace;
    if (!name || !ws?.getTopBlocks) return [];
    const found: string[] = [];
    for (const top of ws.getTopBlocks(false) as Any[]) {
        if (top.type !== blockly.PROCEDURES_DEFINITION_BLOCK_TYPE) continue;
        const proto = prototypeOf(top);
        if (proto?.displayNames_?.includes(name)) found.push(procLabel(proto));
    }
    return found;
};

/** 积木库加载完、参数积木建出来之前调一次。 */
export const installArgumentTooltip = (blockly: Any): void => {
    const types = [...TYPES];
    if (blockly.PROCEDURES_RUN_BRANCH_BLOCK_TYPE && !types.includes(blockly.PROCEDURES_RUN_BRANCH_BLOCK_TYPE)) {
        types.push(blockly.PROCEDURES_RUN_BRANCH_BLOCK_TYPE);
    }
    for (const type of types) {
        const def = blockly.Blocks[type];
        if (!def || def.argumentTooltip_) continue;
        def.argumentTooltip_ = true;
        const init = def.init;
        def.init = function (this: Any): void {
            init.call(this);
            this.setTooltip(() => {
                const owners = ownersOf(this, blockly);
                return owners.length ? t('属于：{name}', {name: owners.join(' / ')}) : '';
            });
        };
    }
};
