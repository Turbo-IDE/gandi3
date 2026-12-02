/**
 * 从云背包往外拖。
 *
 * 编辑器里别的拖动（角色、造型、资源库条目）都只带「引用」：一个 targetId、一个下标、一个条目 id，
 * 离开这份作品就没有意义。背包里的东西在宿主的服务器上，带不了引用，所以单开一种载荷：
 * 类型名里写着种类（dragover 期间只读得到 types），内容放在模块里的「在途」记录上，落点按需去取。
 *
 * 取内容是异步的、dragstart 是同步的：悬停时就开始取（prefetch），落下时 await 同一个 Promise。
 * 各落点（角色栏、造型条、声音列表、舞台、工作区）收到以后都走它们原来的「传文件」那条路。
 */
import type {BackpackEntry, BackpackKind} from '@/client/mode';
import {t} from '@/i18n';

export const BACKPACK_MIME = 'application/x-gandi-backpack';

export const backpackMime = (kind: BackpackKind): string => `${BACKPACK_MIME}-${kind}`;

type AnyDragEvent = {dataTransfer: DataTransfer | null};

interface InFlight {
    entry: BackpackEntry;
    bytes: () => Promise<ArrayBuffer>;
}

let inFlight: InFlight | null = null;

/** 背包里一件东西的内容：同一个地址只取一次。 */
const cache = new Map<string, Promise<ArrayBuffer>>();
export const backpackBytes = (entry: BackpackEntry): Promise<ArrayBuffer> => {
    const url = entry.body;
    if (!url) {
        return Promise.reject(new Error(t('此项无内容')));
    }
    let got = cache.get(url);
    if (!got) {
        got = fetch(url).then(r => {
            if (!r.ok) {
                throw new Error(t('下载失败（{status}）', {status: r.status}));
            }
            return r.arrayBuffer();
        });
        // 失败了别留着，下次重试
        got.catch(() => cache.delete(url));
        cache.set(url, got);
        // 只留最近的几十个：角色包动辄几兆
        if (cache.size > 40) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) {
                cache.delete(oldest);
            }
        }
    }
    return got;
};

/** 悬停时先取着，拖出去落下时多半已经到了。 */
export const prefetchBackpack = (entry: BackpackEntry): void => {
    if (entry.kind !== 'folder' && entry.body) {
        backpackBytes(entry).catch(() => undefined);
    }
};

export const startBackpackDrag = (e: React.DragEvent, entry: BackpackEntry & {kind: BackpackKind}): void => {
    // 不写 text/plain：Monaco 和快捷添加的拖放会把它当一段文字收下
    e.dataTransfer.setData(BACKPACK_MIME, entry.id);
    e.dataTransfer.setData(backpackMime(entry.kind), '1');
    // 落点设的是 copy，只给 move 的话收不到 drop
    e.dataTransfer.effectAllowed = 'copy';
    const record: InFlight = {entry, bytes: () => backpackBytes(entry)};
    inFlight = record;
    // 源卡片中途被拆掉的话这次 dragend 收不到，就等下一次拖动开始时覆盖。
    window.addEventListener('dragend', () => {
        if (inFlight === record) {
            inFlight = null;
        }
    }, {once: true});
};

/** dragover 期间判断：拖的是不是背包里的东西（可选：某几类）。只看 `types`。 */
export const hasBackpackType = (e: AnyDragEvent, ...kinds: BackpackKind[]): boolean => {
    const types = e.dataTransfer?.types;
    if (!types) {
        return false;
    }
    const list = Array.from(types);
    return kinds.length ? kinds.some(kind => list.includes(backpackMime(kind))) : list.includes(BACKPACK_MIME);
};

/** 落下时拿到那件东西和取内容的办法；不是从背包拖来的返回 null。 */
export const readBackpackDrop = (e: AnyDragEvent): InFlight | null => {
    const id = e.dataTransfer?.getData(BACKPACK_MIME);
    if (!id || !inFlight || inFlight.entry.id !== id) {
        return null;
    }
    return inFlight;
};

/** 正在拖的背包里的东西；没在拖是 null。 */
export const backpackDragInFlight = (): BackpackEntry | null => inFlight?.entry ?? null;
