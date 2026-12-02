/** 可见代码窗口的积木栏 DSL 卡片；真实 printer 输出，不执行积木。 */
import {t} from '@/i18n';
import {fragmentForBlock} from './paletteBridge';
import type {PageDoc} from './pageDoc';
import './palette.css';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
export const installPaletteHover = (currentDoc: () => PageDoc | null): (() => void) => {
    const card = document.createElement('div');
    card.className = 'cm-palette-tip';
    card.hidden = true;
    card.setAttribute('role', 'tooltip');
    const code = document.createElement('pre');
    const hint = document.createElement('span');
    hint.textContent = t('单击：插入到光标处　拖动：拖入代码');
    card.append(code, hint);
    document.body.appendChild(card);
    let timer = 0;
    let hovered: Element | null = null;
    const hide = (): void => {
        window.clearTimeout(timer);
        timer = 0;
        hovered = null;
        card.hidden = true;
    };
    const over = (event: PointerEvent): void => {
        if (event.buttons || event.pointerType === 'touch') { hide(); return; }
        const root = event.target instanceof Element ? event.target.closest('.blocklyDraggable') : null;
        if (root === hovered) return;
        hide();
        if (!root || !currentDoc()) return;
        const B = (window as Any).Blockly;
        let block: Any = null;
        for (const ws of Object.values(B?.Workspace?.WorkspaceDB_ ?? {}) as Any[]) {
            if (!ws.isFlyout) continue;
            block = ws.getAllBlocks?.(false)?.find((item: Any) => item.getSvgRoot?.() === root);
            if (block) break;
        }
        if (!block) return;
        hovered = root;
        timer = window.setTimeout(() => {
            timer = 0;
            const doc = currentDoc();
            if (!doc || !root.isConnected || hovered !== root) return;
            const fragment = fragmentForBlock(block, doc);
            if (!fragment) return;
            code.textContent = fragment.text;
            card.hidden = false;
            const box = root.getBoundingClientRect();
            const tip = card.getBoundingClientRect();
            card.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - tip.width - 8))}px`;
            card.style.top = `${Math.max(8, Math.min(box.bottom + 8, window.innerHeight - tip.height - 8))}px`;
        }, 450);
    };
    const out = (event: PointerEvent): void => {
        if (hovered && (!(event.relatedTarget instanceof Node) || !hovered.contains(event.relatedTarget))) hide();
    };
    document.addEventListener('pointerover', over, true);
    document.addEventListener('pointerout', out, true);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
        hide(); card.remove();
        document.removeEventListener('pointerover', over, true);
        document.removeEventListener('pointerout', out, true);
        document.removeEventListener('pointerdown', hide, true);
        document.removeEventListener('scroll', hide, true);
        window.removeEventListener('blur', hide);
    };
};
export const codeIntroSeen = (): boolean => {
    try { return localStorage.getItem('gandi3.codeModeIntroSeen') === '1'; } catch { return false; }
};
export const dismissCodeIntro = (): void => {
    try { localStorage.setItem('gandi3.codeModeIntroSeen', '1'); } catch { /* 本次仍可关闭 */ }
};
