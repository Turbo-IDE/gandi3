import {NodeId, SceneNode} from '../model/doc';
import type {Vec} from '../model/geom';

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

export const register = (station: Station): (() => void) => {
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
