/**
 * 当前布局画成一张 1280×800 的 PNG，给创意工坊当预览图（LayoutBar 的「分享到创意工坊」）。
 *
 * 量的是此刻屏幕上每一组面板的位置和它正在显示的页签名，按当前主题的颜色画成示意图：
 * 面积最大的那一格用强调色描边（和 LayoutThumb 一个意思），浮窗压在上面带阴影。
 * 不截面板里的内容 —— 那是作品，不该跟着布局一起公开。
 */

const W = 1280;
const H = 800;

const token = (name: string, fallback: string): string =>
    getComputedStyle(document.documentElement).getPropertyValue(`--g-${name}`).trim() || fallback;

export const renderLayoutSnapshot = async (): Promise<Blob | null> => {
    const root = document.querySelector('.dock-root');
    const area = root?.getBoundingClientRect();
    if (!area || area.width < 10 || area.height < 10) {
        return null;
    }
    // 页签名后面括号里的角色名是这个作品的，不带出去。
    const label = (el: Element | null | undefined): string =>
        (el?.textContent ?? '').replace(/\s*[（(][^）)]*[）)]\s*$/, '').trim();
    const shown = (el: HTMLElement): boolean => {
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
    };
    const docked = Array.from(document.querySelectorAll<HTMLElement>('.dock-group'))
        .filter(el => !el.closest('.dock-float'))
        .map(el => ({
            rect: el.getBoundingClientRect(),
            title: label(el.querySelector('.dock-tab.is-active .dock-tab-title') ?? el.querySelector('.dock-tab-title')),
            float: false
        }));
    const floats = Array.from(document.querySelectorAll<HTMLElement>('.dock-float'))
        .filter(shown)
        .map(el => ({
            rect: el.getBoundingClientRect(),
            title: label(el.querySelector('.dock-tab.is-active .dock-tab-title') ?? el.querySelector('.dock-float-title')),
            float: true
        }));
    const groups = [...docked, ...floats].filter(g => g.rect.width > 4 && g.rect.height > 4);
    if (groups.length === 0) {
        return null;
    }

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return null;
    }
    const bg = token('bg', '#16171a');
    const panel = token('panel', '#1e2024');
    const head = token('panel-head', '#24262b');
    const line = token('line', '#33363c');
    const accent = token('accent', '#4c97ff');
    const text = token('text', '#e6e6e6');
    const dim = token('text-dim', '#9aa0a6');
    const font = getComputedStyle(document.body).fontFamily || 'sans-serif';

    // 停靠区按比例铺满整张图，四周留一圈边。
    const pad = 24;
    const scale = Math.min((W - pad * 2) / area.width, (H - pad * 2) / area.height);
    const ox = (W - area.width * scale) / 2;
    const oy = (H - area.height * scale) / 2;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    let largest = -1;
    groups.forEach((g, i) => {
        if (!g.float && (largest < 0 || g.rect.width * g.rect.height > groups[largest].rect.width * groups[largest].rect.height)) {
            largest = i;
        }
    });

    // 停靠的先画，浮窗后画、压在上面。
    const order = groups.map((_, i) => i).sort((a, b) => Number(groups[a].float) - Number(groups[b].float));
    for (const i of order) {
        const g = groups[i];
        const x = ox + (g.rect.left - area.left) * scale + 3;
        const y = oy + (g.rect.top - area.top) * scale + 3;
        const w = g.rect.width * scale - 6;
        const h = g.rect.height * scale - 6;
        const tab = Math.min(30, h * 0.3);
        ctx.save();
        if (g.float) {
            ctx.shadowColor = 'rgb(0 0 0 / 35%)';
            ctx.shadowBlur = 24;
            ctx.shadowOffsetY = 8;
        }
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, 10);
        ctx.fillStyle = panel;
        ctx.fill();
        ctx.restore();
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, 10);
        ctx.clip();
        ctx.fillStyle = head;
        ctx.fillRect(x, y, w, tab);
        ctx.fillStyle = line;
        ctx.fillRect(x, y + tab, w, 1);
        if (g.title && w > 60) {
            ctx.font = `500 ${Math.round(Math.min(15, tab * 0.5))}px ${font}`;
            ctx.fillStyle = i === largest ? text : dim;
            ctx.textBaseline = 'middle';
            ctx.fillText(g.title, x + 14, y + tab / 2, w - 28);
        }
        ctx.restore();
        ctx.beginPath();
        ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, 10);
        ctx.strokeStyle = i === largest ? accent : line;
        ctx.lineWidth = i === largest ? 2 : 1;
        ctx.stroke();
    }

    return new Promise(resolve => canvas.toBlob(b => resolve(b), 'image/png'));
};
