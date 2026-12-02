import type {Peer} from './presence';

export const codeBadgePeers = (peers: readonly Peer[], target: string, page: string): Array<{id: number; name: string; script: string}> =>
    peers.flatMap(peer => {
        const location = peer.where?.pages?.codemode as {target?: unknown; page?: unknown; script?: unknown} | null | undefined;
        return location?.target === target && location.page === page && typeof location.script === 'string' && location.script ?
            [{id: peer.clientId, name: peer.name, script: location.script}] : [];
    });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
/** 只渲染在线位置，绝不修改积木、连接、锁或协作文档。 */
export const createCodeBadges = (): {paint(ws: Any, target: string, peers: readonly Peer[]): void; clear(): void} => {
    const layers = new Map<HTMLElement, HTMLDivElement>();
    return {
        paint(ws, target, peers) {
            const host = ws.getInjectionDiv?.() as HTMLElement | undefined;
            if (!host?.isConnected) return;
            const box = host.getBoundingClientRect();
            const groups = new Map<string, string[]>();
            for (const peer of codeBadgePeers(peers, target, ws.__collabPage ?? `main-${target}`)) {
                const names = groups.get(peer.script) ?? [];
                names.push(peer.name);
                groups.set(peer.script, names);
            }
            const visible: Array<{script: string; names: string[]; x: number; y: number}> = [];
            if (box.width && box.height) for (const [script, names] of groups) {
                const block = ws.getBlockById?.(script);
                // Never reinterpret a stale id as an arbitrary descendant.
                if (!block || block.getParent?.() || block.isShadow?.() || block.isInsertionMarker?.()) continue;
                const root = block.getSvgRoot?.();
                if (!root?.isConnected || getComputedStyle(root).visibility === 'hidden') continue;
                const rect = root.getBoundingClientRect();
                if (rect.right < box.left || rect.left > box.right || rect.bottom < box.top || rect.top > box.bottom) continue;
                visible.push({script, names, x: Math.max(0, rect.left - box.left), y: Math.max(0, rect.top - box.top - 22)});
            }
            let layer = layers.get(host);
            if (!visible.length) { layer?.remove(); layers.delete(host); return; }
            if (!layer) {
                layer = document.createElement('div');
                layer.className = 'collab-code-badges';
                layer.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:12;';
                if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
                host.appendChild(layer);
                layers.set(host, layer);
            }
            const keep = new Set(visible.map(item => item.script));
            for (const child of [...layer.children] as HTMLElement[]) if (!keep.has(child.dataset.script ?? '')) child.remove();
            for (const item of visible) {
                let node = [...layer.children].find(child => (child as HTMLElement).dataset.script === item.script) as HTMLElement | undefined;
                if (!node) {
                    node = document.createElement('div');
                    node.dataset.script = item.script;
                    node.style.cssText = 'position:absolute;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' +
                        'font:11px/18px sans-serif;padding:0 6px;border-radius:4px;background:var(--g-panel);color:var(--g-text);border:1px solid var(--g-line);';
                    layer.appendChild(node);
                }
                // Peer names are untrusted: never interpolate them into HTML or CSS.
                node.textContent = item.names.join(' · ');
                node.title = node.textContent;
                node.style.transform = `translate(${item.x}px,${item.y}px)`;
            }
            for (const [oldHost, oldLayer] of layers) if (!oldHost.isConnected) { oldLayer.remove(); layers.delete(oldHost); }
        },
        clear() { layers.forEach(layer => layer.remove()); layers.clear(); }
    };
};
