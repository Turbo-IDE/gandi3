/** 按需绘制语言服务积木预览；不把 SVG/积木对象留在补全列表里。 */
import {drawBlock} from '@/blocks/blockThumbs';
import {catalog} from '@/quickadd/catalog';
import {themeRevision} from '@/theme';
import {getLocale} from '@/i18n';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const cache = new Map<string, string>();
let revision = '';
export const blockPreview = (opcode: string): string | null => {
    const B = (window as Any).Blockly;
    if (!B?.Blocks?.[opcode]) return null;
    const next = `${themeRevision()}:${getLocale()}`;
    if (revision !== next) { cache.clear(); revision = next; }
    const cached = cache.get(opcode);
    if (cached) return cached;
    try {
        const template = catalog().find(item => item.opcode === opcode);
        if (!template) return null;
        const thumb = drawBlock(B, B.Colours, template.xml);
        if (!thumb) return null;
        try {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
            svg.setAttribute('viewBox', `${thumb.x - 2} ${thumb.y - 2} ${thumb.width + 4} ${thumb.height + 4}`);
            const scale = Math.min(1, 360 / thumb.width, 110 / thumb.height);
            svg.setAttribute('width', String(Math.ceil((thumb.width + 4) * scale)));
            svg.setAttribute('height', String(Math.ceil((thumb.height + 4) * scale)));
            const defs = thumb.node.ownerSVGElement?.querySelector('defs');
            if (defs) svg.appendChild(defs.cloneNode(true));
            const copy = thumb.node.cloneNode(true) as SVGGElement;
            const originals = [thumb.node, ...thumb.node.querySelectorAll('*')];
            const copies = [copy, ...copy.querySelectorAll('*')];
            originals.forEach((node, index) => {
                const style = getComputedStyle(node);
                for (const property of ['fill', 'stroke', 'stroke-width', 'font-family', 'font-size', 'font-weight', 'display', 'opacity']) {
                    (copies[index] as SVGElement).style.setProperty(property, style.getPropertyValue(property));
                }
            });
            svg.appendChild(copy);
            const uri = `data:image/svg+xml;base64,${btoa(Array.from(new TextEncoder().encode(new XMLSerializer().serializeToString(svg)), byte => String.fromCharCode(byte)).join(''))}`;
            if (cache.size >= 24) cache.delete(cache.keys().next().value!);
            cache.set(opcode, uri);
            return uri;
        } finally { thumb.dispose(); }
    } catch { return null; }
};
