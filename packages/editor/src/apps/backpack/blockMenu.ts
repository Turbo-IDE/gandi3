/**
 * 积木右键菜单里的「放进云背包」：从这块积木起往下的那一串，存成背包里的一段脚本。
 *
 * 照 blocks/snippetMenu.ts 的办法加菜单项（Blockly 不收 customContextMenu 混入）：记住这次菜单是哪块
 * 积木的，菜单弹出那一刻往里塞一项。宿主没给云背包时不加。
 */
import {engine} from '@/vm/engine';
import {t} from '@/i18n';
import {scriptUpload} from './payloads';
import {addToBackpack, cloudBackpack} from './service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const save = (block: Any): void => {
    const Blockly = (window as unknown as {Blockly?: Any}).Blockly;
    let blocks: Any[] = [];
    let label = '';
    try {
        // 带 id 的 XML 换成 VM 积木对象（背包脚本的格式，和拖进来的一样）
        blocks = (engine.vm as Any).xmlAdapter(Blockly.Xml.blockToDom(block, true)) ?? [];
        label = String(block.toString?.(24) ?? '').trim();
    } catch {
        blocks = [];
    }
    if (blocks.length) {
        addToBackpack(() => scriptUpload(blocks, label || t('脚本')).then(item => [item]));
    }
};

let installed = false;

/** 装一次就够：页面上只有一个 Blockly。 */
export const installBackpackBlockMenu = (Blockly: Any): void => {
    if (installed || !Blockly?.ContextMenu || !Blockly?.BlockSvg) {
        return;
    }
    installed = true;
    let forBlock: Any = null;
    const realShow = Blockly.ContextMenu.show;
    Blockly.ContextMenu.show = function (this: Any, e: Any, options: Any[], rtl: boolean): Any {
        const block = forBlock;
        forBlock = null;
        if (block && cloudBackpack() && !block.workspace?.isFlyout) {
            options.push({enabled: true, text: t('添加到云背包'), callback: () => save(block)});
        }
        return realShow.call(this, e, options, rtl);
    };
    const realMenu = Blockly.BlockSvg.prototype.showContextMenu_;
    Blockly.BlockSvg.prototype.showContextMenu_ = function (this: Any, e: Any): void {
        forBlock = this;
        try {
            realMenu.call(this, e);
        } finally {
            forBlock = null;
        }
    };
};
