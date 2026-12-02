import {createParticles, openParticles, particleController} from './store';
import {t} from '@/i18n';

/**
 * 右键粒子积木 →「编辑粒子效果「篝火」」「新建粒子效果」。
 *
 * 粒子积木上选效果的那一格（「播放 [篝火]」「碰到 [篝火] 的粒子？」）是扩展菜单的影子积木，
 * 字段名就是菜单名（effects、touchEffects），值是效果的 id。右键这种积木时读出它现在选的效果，直接进编辑器。
 *
 * 挂法和 blocks/snippetMenu 一样（别往积木原型上混 customContextMenu，见那里的说明）：
 * showContextMenu_ 记下是哪块积木，ContextMenu.show 在画之前把菜单项塞进去。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const PREFIX = 'gandiParticles_';

/** 选效果的两张菜单。 */
const MENUS = ['effects', 'touchEffects'];

/** 这块积木选的效果 id（没有选效果那一格、或者选的是「任意」就是 null）。 */
const effectOf = (block: Any): string | null => {
    for (const input of block.inputList ?? []) {
        const shadow = input.connection?.targetBlock?.();
        const menu = shadow ? MENUS.find(m => String(shadow.type) === `${PREFIX}menu_${m}`) : undefined;
        if (menu) {
            const v = shadow.getFieldValue?.(menu);
            return v && !/^_.*_$/.test(String(v)) ? String(v) : null;
        }
    }
    return null;
};

const addOptions = (block: Any, options: Any[]): void => {
    if (!block || !String(block.type).startsWith(PREFIX) || block.isShadow?.()) {
        return;
    }
    const id = effectOf(block);
    if (id) {
        const effect = particleController()?.effect?.(id);
        options.push({
            enabled: Boolean(effect),
            text: t('编辑粒子效果「{name}」', {name: effect?.name ?? id}),
            callback: () => openParticles(id)
        });
    }
    options.push({enabled: true, text: t('新建粒子效果'), callback: () => createParticles()});
};

let installed = false;

export const installParticleBlockMenu = (Blockly: Any): void => {
    if (installed || !Blockly?.ContextMenu || !Blockly?.BlockSvg) {
        return;
    }
    installed = true;
    let forBlock: Any = null;
    const realShow = Blockly.ContextMenu.show;
    Blockly.ContextMenu.show = function (this: Any, e: Any, options: Any[], rtl: boolean): Any {
        if (forBlock) {
            try {
                addOptions(forBlock, options);
            } catch {
                // 读不出来就不加，别让右键菜单整个出不来
            }
            forBlock = null;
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
