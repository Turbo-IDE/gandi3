import {NodeId, RasterNode, SceneNode} from '../model/doc';
import type {Vec} from '../model/geom';
import {clientBridge} from '@/client/mode';
import {elementsAtScreenPoint, hasActiveTearOffWindows} from '@/dock/tearOffBridge';

/**
 * 跨画板拖动：把图形从一块画板拖到另一块。
 *
 * 跟工作区之间拖积木是同一件事，也是同一个道理：一个人同时开着两块画板，把一个形状
 * 从这张造型挪到那张，中间不该隔着「复制 → 切过去 → 粘贴 → 摆位置」四步。
 *
 * 做法是**接力**，不是「拖出去再落下」。指针越过边界的那一刻，图形就从来源那份文档里
 * 移走、在目的地那份里建出来，之后跟着指针在目的地走；再拖回来还能收回去。这样人看到
 * 的始终是同一个东西在动，而不是拖着一个虚影、松手才知道落在哪。
 *
 * 手势不交接 —— 也不需要。指针在按下时就被来源那张 canvas 捕获了，pointermove 会一直
 * 送到来源，所以来源就地当遥控器：每一帧算出指针在目的地的位置，喊目的地把东西挪过去。
 * 试过把 capture 也转过去，但 releasePointerCapture / setPointerCapture 中间那一帧
 * 事件会漏，拖动就会一顿。
 *
 * 每块画板在挂载时登记一个「站点」，登记的是自己的 DOM 和几个操作自己文档的口子。
 */

export interface Station {
    /** 这块画板的根元素，用来判断指针在不在它上面。 */
    host: HTMLElement;
    /** 接过一批节点，中心摆在页面上的某点。返回它们在这边的新 id。 */
    take: (nodes: SceneNode[], page: Vec) => NodeId[];
    /** 拖着接过来的那批走。 */
    move: (ids: NodeId[], page: Vec) => void;
    /** 松手了，落在这儿 —— 记一步撤销。 */
    keep: (ids: NodeId[]) => void;
    /** 又被拖走了，撤掉刚才那一下，不留痕迹。 */
    discard: (ids: NodeId[]) => void;
}

const stations = new Set<Station>();
let crossEditorSubscribed = false;

const rasterToDataUrl = (node: RasterNode): string | null => {
    if (node.source?.dataURI) return node.source.dataURI;
    try {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(node.width));
        c.height = Math.max(1, Math.round(node.height));
        const ctx = c.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(node.image, 0, 0, c.width, c.height);
        return c.toDataURL('image/png');
    } catch {
        return null;
    }
};

const serializeNode = (node: SceneNode): unknown => {
    if (node.kind === 'group') {
        return {...node, children: node.children.map(serializeNode)};
    }
    if (node.kind === 'raster') {
        const dataURI = rasterToDataUrl(node);
        const {image: _img, media: _media, ...rest} = node;
        return {...rest, __rasterDataUrl: dataURI};
    }
    return node;
};

const loadImageFromUrl = (url: string): Promise<HTMLImageElement | null> =>
    new Promise(resolve => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = url;
    });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const deserializeNode = async (raw: any): Promise<SceneNode | null> => {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.kind === 'group' && Array.isArray(raw.children)) {
        const children = (await Promise.all(raw.children.map(deserializeNode)))
            .filter((n): n is SceneNode => Boolean(n));
        return {...raw, children} as SceneNode;
    }
    if (raw.kind === 'raster') {
        const url = typeof raw.__rasterDataUrl === 'string' ? raw.__rasterDataUrl : raw.source?.dataURI;
        if (!url) return null;
        const img = await loadImageFromUrl(url);
        if (!img) return null;
        const {__rasterDataUrl: _u, ...rest} = raw;
        return {...rest, image: img, source: {dataURI: url}} as RasterNode;
    }
    return raw as SceneNode;
};

const ensureCrossEditorPaintReceiver = (): void => {
    if (crossEditorSubscribed) return;
    const host = clientBridge()?.tearOffWindow;
    if (!host?.onCrossEditorDrop) return;
    crossEditorSubscribed = true;
    host.onCrossEditorDrop(({kind, payload, screenX, screenY}) => {
        if (kind !== 'paint' || !payload || stations.size === 0) return;
        const hit = elementsAtScreenPoint(screenX, screenY);
        if (!hit || hit.elements.length === 0) return;
        const top = hit.elements[0];
        let targetStation: Station | null = null;
        for (const station of stations) {
            if (station.host.ownerDocument === hit.doc && station.host.contains(top)) {
                targetStation = station;
                break;
            }
        }
        if (!targetStation) return;
        void (async () => {
            try {
                const parsed = JSON.parse(payload);
                if (!Array.isArray(parsed)) return;
                const nodes = (await Promise.all(parsed.map(deserializeNode)))
                    .filter((n): n is SceneNode => Boolean(n));
                if (nodes.length === 0) return;
                const ids = targetStation.take(nodes, {x: hit.x, y: hit.y});
                targetStation.keep(ids);
                hit.win.focus?.();
            } catch (err) {
                console.warn('[cross-editor-drop] 接收跨编辑器画板组件失败', err);
            }
        })();
    });
};

/** 将选中的画板组件序列化并通过桌面宿主发送给其他独立编辑器窗口。 */
export const sendCrossEditorPaintDrop = (nodes: SceneNode[], screenX: number, screenY: number): boolean => {
    const host = clientBridge()?.tearOffWindow;
    if (!host?.sendCrossEditorDrop || nodes.length === 0) return false;
    try {
        const payload = JSON.stringify(nodes.map(serializeNode));
        void host.sendCrossEditorDrop({kind: 'paint', payload, screenX, screenY}).catch(() => {});
        return true;
    } catch {
        return false;
    }
};

export const register = (station: Station): (() => void) => {
    ensureCrossEditorPaintReceiver();
    stations.add(station);
    return () => {
        stations.delete(station);
    };
};

/**
 * 指针底下是哪块画板。
 *
 * 浮动窗口会叠在停靠面板上面，所以不能只看谁包含这个点 —— 得问浏览器最上面那个元素是
 * 谁，再往上找它属于哪个站点。elementFromPoint 认的是实际的层叠和命中区域，比自己拿
 * 矩形挨个比对靠谱。
 */
export const stationAt = (x: number, y: number): Station | null => {
    const el = document.elementFromPoint(x, y);
    if (!el) {
        return null;
    }
    for (const station of stations) {
        if (station.host.contains(el)) {
            return station;
        }
    }
    return null;
};

/**
 * 跨窗口版本：按指针事件（含全局 screenX / screenY）命中任意独立子窗口或主窗口内的画板站点，
 * 同时返回指针在目标画板所在窗口中的本地 client 坐标。
 */
export const stationAtEvent = (
    e: {clientX: number; clientY: number; screenX?: number; screenY?: number}
): {station: Station; x: number; y: number} | null => {
    if (hasActiveTearOffWindows() && typeof e.screenX === 'number' && typeof e.screenY === 'number') {
        const hit = elementsAtScreenPoint(e.screenX, e.screenY);
        if (hit && hit.elements.length > 0) {
            const top = hit.elements[0];
            for (const station of stations) {
                if (station.host.ownerDocument === hit.doc && station.host.contains(top)) {
                    return {station, x: hit.x, y: hit.y};
                }
            }
            return null;
        }
    }
    const station = stationAt(e.clientX, e.clientY);
    return station ? {station, x: e.clientX, y: e.clientY} : null;
};
