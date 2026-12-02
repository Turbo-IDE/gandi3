/**
 * 评论和聊天的界面状态：文档里的讨论串、聊天消息（跟着 Y 文档变）、我读到哪了、评论模式开没开、展开的是哪一串、
 * 聊天展开没有。
 *
 * 已读是个人的：存浏览器（按房间、按人），不进协作文档 —— 我读没读过跟别人无关，写进文档就是每读一条
 * 都广播一次。
 *  - 讨论串"未读"= 里面有别人写的、比我上次看它的时候新的消息；
 *  - 聊天"未读"= 比我上次看聊天的时候新的、别人发的消息；
 *  - "提醒"（顶栏铃铛）= 别人 @ 了我、或者回复了我参与的讨论串、我还没看过的。我不在线时发生的，下次进房间
 *    铃铛上直接有数字，不自动弹出任何东西。
 */
import * as Y from 'yjs';
import {currentProfile} from '../client/api';
import {Anchor, Message, Thread, mentionsIn, readThreads} from './model';
import {ChatMessage, readChat} from './chat';

type Listener = () => void;

interface State {
    room: string | null;
    doc: Y.Doc | null;
    threads: Thread[];
    chat: ChatMessage[];
    /** 评论模式：点画面就落图钉 */
    placing: boolean;
    /** 展开着的讨论串（浮卡） */
    open: string | null;
    /** 刚落下、还没写第一句话的图钉（浮卡里是空输入框） */
    draft: {anchor: Anchor; at: {x: number; y: number}} | null;
    /** 已解决的是否也显示图钉 */
    showResolved: boolean;
    /** 已读变了就加一：让用 isUnread 的组件重画 */
    seenRev: number;
    /** 聊天展开着（悬浮面板），否则是左下角的胶囊 */
    chatOpen: boolean;
    /** 每次要求聚焦聊天输入框就加一；带着要接着写的草稿、要高亮的消息 */
    chatFocus: {rev: number; draft?: string; message?: string};
}

let state: State = {
    room: null, doc: null, threads: [], chat: [], placing: false, open: null, draft: null, showResolved: false, seenRev: 0,
    chatOpen: false, chatFocus: {rev: 0}
};
const listeners = new Set<Listener>();
let unobserve: (() => void) | null = null;

const set = (patch: Partial<State>): void => {
    state = {...state, ...patch};
    listeners.forEach(fn => fn());
};

export const getComments = (): State => state;

export const onComments = (fn: Listener): (() => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
};

/* ---- 已读 ------------------------------------------------------------------ */

interface Seen {
    threads: Record<string, number>;
    /** 聊天看到哪一刻了 */
    chat: number;
    /** 在铃铛里点掉的聊天提及（比 chat 那一刻新、但单独读过的） */
    chatIds: string[];
}

const seenKey = (): string => `gandi3.comments.seen:${state.room}:${currentProfile()?.uid ?? ''}`;
let seen: Seen = {threads: {}, chat: 0, chatIds: []};
// 重进房间时上次固定展开的聊天可能立刻挂上，入房那一下不能把离线提及当成读过。
let joiningInbox = false;

const loadSeen = (): void => {
    try {
        const raw = JSON.parse(window.localStorage.getItem(seenKey()) ?? '{}') ?? {};
        // 老格式：直接是 {threadId: at}
        seen = raw.threads
            ? {threads: raw.threads, chat: raw.chat ?? 0, chatIds: Array.isArray(raw.chatIds) ? raw.chatIds : []}
            : {threads: raw, chat: 0, chatIds: []};
    } catch {
        seen = {threads: {}, chat: 0, chatIds: []};
    }
};

const saveSeen = (): void => {
    // 聊天整体读到的那一刻之前的，单独记着的 id 没用了
    const later = new Set(state.chat.filter(m => m.at > seen.chat).map(m => m.id));
    seen.chatIds = seen.chatIds.filter(id => later.has(id));
    try {
        window.localStorage.setItem(seenKey(), JSON.stringify(seen));
    } catch {
        // 存不下就算了：最多是下次再显示一次未读
    }
    set({seenRev: state.seenRev + 1});
};

const me = (): string | undefined => currentProfile()?.uid;

/** 这个讨论串里有没有我还没看过的、别人写的消息 */
export const isUnread = (t: Thread): boolean => {
    const uid = me();
    const last = seen.threads[t.id] ?? 0;
    return t.messages.some(m => m.author !== uid && m.at > last && !m.deleted);
};

const markSeenQuiet = (threadId: string): boolean => {
    const t = state.threads.find(x => x.id === threadId);
    if (!t) {
        return false;
    }
    const newest = Math.max(0, ...t.messages.map(m => m.at));
    if ((seen.threads[threadId] ?? 0) >= newest) {
        return false;
    }
    seen.threads[threadId] = newest;
    return true;
};

export const markSeen = (threadId: string): void => {
    if (markSeenQuiet(threadId)) {
        saveSeen();
    }
};

/** 讨论串标回未读（⋯ 菜单里）：下次有人看之前一直算新的 */
export const markUnread = (threadId: string): void => {
    const t = state.threads.find(x => x.id === threadId);
    const uid = me();
    const others = t?.messages.filter(m => m.author !== uid && !m.deleted) ?? [];
    if (!others.length) {
        return;
    }
    seen.threads[threadId] = others[others.length - 1].at - 1;
    saveSeen();
};

export const markChatSeen = (): void => {
    if (joiningInbox) return;
    const newest = state.chat.reduce((at, m) => Math.max(at, m.at), 0);
    if (seen.chat >= newest) {
        return;
    }
    seen.chat = newest;
    saveSeen();
};

export const unreadCount = (): number => state.threads.filter(t => !t.resolved && isUnread(t)).length;
export const unreadChat = (): number => {
    const uid = me();
    return state.chat.filter(m => m.author !== uid && m.at > seen.chat && !m.deleted).length;
};

/** 和我有关：我开的、我说过话的、@ 到我的 */
export const involvesMe = (t: Thread): boolean => {
    const uid = me();
    if (!uid) {
        return false;
    }
    return t.author === uid || t.messages.some(m => m.author === uid || mentionsIn(m.text).includes(uid));
};

/* ---- 提醒（顶栏铃铛） --------------------------------------------------------- */

export type InboxItem =
    | {kind: 'mention' | 'reply'; key: string; thread: Thread; message: Message; at: number}
    | {kind: 'chat-mention'; key: string; message: ChatMessage; at: number};

/** 没看过的：评论里 @ 我的、我参与的讨论串的新回复、聊天里 @ 我的。新的在前。 */
export const inbox = (): InboxItem[] => {
    const uid = me();
    if (!uid) {
        return [];
    }
    const out: InboxItem[] = [];
    for (const t of state.threads) {
        if (t.resolved) {
            continue;
        }
        const last = seen.threads[t.id] ?? 0;
        const fresh = t.messages.filter(m => m.author !== uid && !m.deleted && m.at > last);
        if (!fresh.length) {
            continue;
        }
        const mention = [...fresh].reverse().find(m => mentionsIn(m.text).includes(uid));
        if (mention) {
            out.push({kind: 'mention', key: `t:${t.id}`, thread: t, message: mention, at: mention.at});
            continue;
        }
        const mine = t.author === uid || t.messages.some(m => m.author === uid && m.at <= fresh[0].at);
        if (mine) {
            const m = fresh[fresh.length - 1];
            out.push({kind: 'reply', key: `t:${t.id}`, thread: t, message: m, at: m.at});
        }
    }
    const read = new Set(seen.chatIds);
    for (const m of state.chat) {
        if (m.author !== uid && !m.deleted && m.at > seen.chat && !read.has(m.id) && mentionsIn(m.text).includes(uid)) {
            out.push({kind: 'chat-mention', key: `c:${m.id}`, message: m, at: m.at});
        }
    }
    return out.sort((a, b) => b.at - a.at);
};

/** 铃铛里点了一条：只把这一条标为读过 */
export const markInboxRead = (item: InboxItem): void => {
    if (item.kind === 'chat-mention') {
        if (!seen.chatIds.includes(item.message.id)) {
            seen.chatIds.push(item.message.id);
            saveSeen();
        }
        return;
    }
    markSeen(item.thread.id);
};

/** 「全部已读」：铃铛里的都清掉（聊天的未读数不动，那是另一件事） */
export const markInboxAllRead = (): void => {
    let changed = false;
    for (const item of inbox()) {
        if (item.kind === 'chat-mention') {
            seen.chatIds.push(item.message.id);
            changed = true;
        } else {
            changed = markSeenQuiet(item.thread.id) || changed;
        }
    }
    if (changed) {
        saveSeen();
    }
};

/* ---- 提醒事件 ------------------------------------------------------------------ */

export type Notice =
    | {kind: 'mention' | 'reply'; thread: Thread; by: string; byUid: string}
    | {kind: 'chat-mention'; message: ChatMessage; by: string; byUid: string};

const noticeListeners = new Set<(n: Notice) => void>();

/** 被 @ 了、或者我参与的讨论串有新回复（别人写的、进房间之后才来的） */
export const onCommentNotice = (fn: (n: Notice) => void): (() => void) => {
    noticeListeners.add(fn);
    return () => noticeListeners.delete(fn);
};

const chatListeners = new Set<(m: ChatMessage) => void>();

/** 进房间之后别人发来的每一条聊天（胶囊上方浮出来的那些） */
export const onChatArrived = (fn: (m: ChatMessage) => void): (() => void) => {
    chatListeners.add(fn);
    return () => chatListeners.delete(fn);
};

let knownMessages = new Set<string>();
let knownChat = new Set<string>();

const noticeNew = (threads: Thread[], chat: ChatMessage[], first: boolean): void => {
    const uid = me();
    const next = new Set<string>();
    for (const t of threads) {
        for (const m of t.messages) {
            const key = `${t.id}/${m.id}`;
            next.add(key);
            if (first || knownMessages.has(key) || m.author === uid || m.deleted) {
                continue;
            }
            const by = m.name ?? m.author;
            if (uid && mentionsIn(m.text).includes(uid)) {
                noticeListeners.forEach(fn => fn({thread: t, kind: 'mention', by, byUid: m.author}));
            } else if (involvesMe({...t, messages: t.messages.filter(x => x.id !== m.id)})) {
                noticeListeners.forEach(fn => fn({thread: t, kind: 'reply', by, byUid: m.author}));
            }
        }
    }
    knownMessages = next;
    const nextChat = new Set<string>();
    for (const m of chat) {
        nextChat.add(m.id);
        if (first || knownChat.has(m.id) || m.author === uid || m.deleted) {
            continue;
        }
        chatListeners.forEach(fn => fn(m));
        if (uid && mentionsIn(m.text).includes(uid)) {
            noticeListeners.forEach(fn => fn({kind: 'chat-mention', message: m, by: m.name ?? m.author, byUid: m.author}));
        }
    }
    knownChat = nextChat;
};

/* ---- 接上文档 ------------------------------------------------------------------ */

/** 进房间时接上文档，出房间时传 null */
export const attachComments = (room: string | null, doc: Y.Doc | null): void => {
    unobserve?.();
    unobserve = null;
    knownMessages = new Set();
    knownChat = new Set();
    if (!room || !doc) {
        set({room: null, doc: null, threads: [], chat: [], placing: false, open: null, draft: null, chatOpen: false});
        return;
    }
    joiningInbox = true;
    state = {...state, room, doc, open: null, draft: null, chatOpen: false};
    loadSeen();
    const roots = [doc.getMap('comments'), doc.getMap('chat')];
    let frame = 0;
    const refresh = (first = false): void => {
        const threads = readThreads(doc);
        const chat = readChat(doc);
        noticeNew(threads, chat, first);
        set({threads, chat});
    };
    // 一次回复是好几处变化（消息表、讨论串）：一帧合一次
    const onChange = (): void => {
        if (frame) {
            return;
        }
        frame = requestAnimationFrame(() => {
            frame = 0;
            refresh();
        });
    };
    roots.forEach(r => r.observeDeep(onChange));
    let joinTimer = 0;
    unobserve = () => {
        roots.forEach(r => r.unobserveDeep(onChange));
        cancelAnimationFrame(frame);
        window.clearTimeout(joinTimer);
    };
    refresh(true);
    // 文档第一次同步完可能还没把全部历史带过来，等界面挂好再允许聊天把消息标成读过。
    joinTimer = window.setTimeout(() => {
        joiningInbox = false;
    }, 800);
};

/* ---- 界面状态 ------------------------------------------------------------------ */

// 进评论模式时收起开着的讨论串：浮卡压在画面上，会挡住要落图钉的地方
export const setPlacing = (placing: boolean): void => set(placing ? {placing, draft: null, open: null} : {placing});
export const openThread = (id: string | null): void => {
    set({open: id, draft: null});
    if (id) {
        markSeen(id);
    }
};
/** 刚落下的图钉（草稿）；放下草稿同时退出评论模式 */
export const setDraft = (draft: State['draft']): void => set({draft, open: null, placing: false});
export const setShowResolved = (showResolved: boolean): void => set({showResolved});

/** 展开聊天并聚焦输入框；draft 是接着写的字（Ctrl+M 再按一次时带过来），message 是要滚到并高亮的那条 */
export const openChat = (opts: {draft?: string; message?: string} = {}): void => {
    joiningInbox = false;
    set({chatOpen: true, chatFocus: {rev: state.chatFocus.rev + 1, ...opts}});
};
export const closeChat = (): void => set({chatOpen: false});
