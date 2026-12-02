import {createRoot, Root} from 'react-dom/client';
import {ColourPicker} from '@/ui/ColourPicker';

/**
 * 代码框的自定义颜色（#241）。
 *
 * 框的颜色在 VM 里存的是 "r, g, b" 字符串（积木库 ColorSelector 的九个预设就是这个格式），
 * 填色、折叠三角、把手、标题都从它那一个值派生（--frame-color），所以自定义色不需要新字段，
 * 也不用动存档：拾色器给 #rrggbb，转成 "r, g, b" 交回去，走的还是 Frame#setColor →
 * frame 事件 → VM，存档、读档、协作和撤销都和选预设色一样。
 *
 * 积木库那头只留了一个口子（`Blockly.ColorSelector.customPicker`）：装上之后色板里多一个
 * 「自定义」色块，点它就到这里来开我们唯一的那个拾色器。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const toHex = (rgb: string): string => {
    const parts = rgb.split(',').map(n => Math.max(0, Math.min(255, Math.round(Number(n)) || 0)));
    return `#${parts.map(n => n.toString(16).padStart(2, '0')).join('')}`;
};

const toRgb = (hex: string): string | null => {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    return m ? `${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}` : null;
};

let installed = false;

export const installFrameColour = (Blockly: Any): void => {
    const selector = Blockly?.ColorSelector;
    if (installed || !selector) {
        return;
    }
    installed = true;
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;
    const close = (): void => {
        const r = root;
        const h = host;
        root = null;
        host = null;
        // 在拾色器自己的事件处理里卸载会撞上 React 的渲染，错开一拍。
        setTimeout(() => {
            r?.unmount();
            h?.remove();
        }, 0);
    };
    selector.customPicker = (anchor: DOMRect, current: string, apply: (rgb: string) => void): void => {
        close();
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        /*
         * 拖动时每一步都是一次改色：同一个 group，撤销一下回到打开拾色器之前的颜色，
         * 而不是一步一步退。每次设完立刻收 group，别人的事件不会被卷进来。
         */
        const group = Blockly.utils.genUid();
        const set = (hex: string): void => {
            const rgb = toRgb(hex);
            if (!rgb) {
                return;
            }
            Blockly.Events.setGroup(group);
            try {
                apply(rgb);
            } finally {
                Blockly.Events.setGroup(false);
            }
        };
        root.render(
            <ColourPicker
                value={toHex(current || '45, 140, 255')}
                anchor={anchor}
                alpha={false}
                onChange={set}
                onClose={close}
            />
        );
    };
};
