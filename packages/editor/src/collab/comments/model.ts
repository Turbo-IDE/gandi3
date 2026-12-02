/**
 * 协作评论的数据：协作文档里 `comments` 这个根。
 *
 *   comments/<threadId>            Y.Map
 *     author    uid                开讨论串的人（图钉只有他能挪）
 *     anchor    Anchor             钉在哪
 *     resolved  {by, at} | null    谁标的已解决（有评论权限的人都能标 / 重新打开）
 *     at        number             开的时间
 *     messages  Y.Map              <msgId> → Message（第一条就是讨论串的正文）
 *
 * 一条消息一个键：两个人同时回复是两条各自完好的记录，不会互相覆盖。删消息是标 `deleted`、清空正文，
 * 不真删 —— 服务端也不允许真删（见 collab-server/src/room.rs 的 classify_comment），讨论串的来龙去脉
 * 不会在谁手底下消失。只有作者能改 / 删自己的消息，服务端逐条核对。
 *
 * 评论不进作品（VM 里没有它），也不影响作品保存；它和积木上的「注释」是两回事。
 */
import * as Y from 'yjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * 钉在哪。`key` 是画面（collab/surfaces 的 key：某个角色的某一页积木、某张造型、某条声音……），
 * (x, y) 是那个画面自己的文档坐标 —— 和协作指针同一套，两边缩放、滚动不同也指着同一处内容。
 *
 * 钉在积木上时带 `block`：图钉跟着那块积木走（积木拖走了跟着走，(dx, dy) 是相对积木左上角的偏移）。
 * `target` / `label` 给评论面板分组、显示「在哪」用。
 */
export interface Anchor {
    key: string;
    x: number;
    y: number;
    block?: string;
    dx?: number;
    dy?: number;
    target?: string;
    label?: string;
    /** 发送时的编辑上下文，不能依赖发送者之后的 awareness。 */
    location?: import('../where').Where;
}

export interface Message {
    id: string;
    author: string;
    /** 作者当时的名字（成员改了名、离开了房间也看得出是谁说的） */
    name?: string;
    text: string;
    at: number;
    edited?: number;
    deleted?: boolean;
    quote?: import('./chat').MessageQuote;
}

export interface Thread {
    id: string;
    author: string;
    anchor: Anchor;
    resolved: {by: string; at: number} | null;
    at: number;
    /** 按时间排好；第一条是正文 */
    messages: Message[];
}

export const commentsRoot = (doc: Y.Doc): Y.Map<Y.Map<Any>> => doc.getMap('comments');

const newId = (): string => {
    const a = new Uint8Array(8);
    crypto.getRandomValues(a);
    return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
};

const readThread = (id: string, m: Y.Map<Any>): Thread | null => {
    const anchor = m.get('anchor') as Anchor | undefined;
    const author = m.get('author') as string | undefined;
    if (!anchor || typeof anchor.key !== 'string' || !author) {
        return null;
    }
    const msgs = m.get('messages') as Y.Map<Any> | undefined;
    const messages: Message[] = [];
    msgs?.forEach((v, mid) => {
        if (v && typeof v === 'object' && typeof v.author === 'string') {
            messages.push({id: mid, ...(v as Omit<Message, 'id'>)});
        }
    });
    // 同一毫秒的两条按 id 排：各端顺序一致
    messages.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
    return {
        id,
        author,
        anchor,
        resolved: (m.get('resolved') as Thread['resolved']) ?? null,
        at: (m.get('at') as number) ?? messages[0]?.at ?? 0,
        messages
    };
};

/** 文档里所有讨论串（结构不对的跳过） */
export const readThreads = (doc: Y.Doc): Thread[] => {
    const out: Thread[] = [];
    commentsRoot(doc).forEach((m, id) => {
        if (m instanceof Y.Map) {
            const t = readThread(id, m);
            if (t) {
                out.push(t);
            }
        }
    });
    return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
};

/** 开一个讨论串（带第一条消息）。返回讨论串 id。 */
export const openThread = (doc: Y.Doc, me: {uid: string; name: string}, anchor: Anchor, text: string, origin: unknown): string => {
    const id = newId();
    const now = Date.now();
    doc.transact(() => {
        const m = new Y.Map<Any>();
        commentsRoot(doc).set(id, m);
        m.set('author', me.uid);
        m.set('anchor', anchor);
        m.set('resolved', null);
        m.set('at', now);
        const msgs = new Y.Map<Any>();
        m.set('messages', msgs);
        msgs.set(newId(), {author: me.uid, name: me.name, text, at: now});
    }, origin);
    return id;
};

const threadMap = (doc: Y.Doc, threadId: string): Y.Map<Any> | null => {
    const m = commentsRoot(doc).get(threadId);
    return m instanceof Y.Map ? m : null;
};

export const reply = (doc: Y.Doc, threadId: string, me: {uid: string; name: string}, text: string, origin: unknown, quote?: import('./chat').MessageQuote | null): string | null => {
    const m = threadMap(doc, threadId);
    const msgs = m?.get('messages') as Y.Map<Any> | undefined;
    if (!msgs) {
        return null;
    }
    const id = newId();
    const rec: Record<string, unknown> = {author: me.uid, name: me.name, text, at: Date.now()};
    if (quote) rec.quote = {id: quote.id, author: quote.author, name: quote.name, text: quote.text.slice(0, 500)};
    doc.transact(() => msgs.set(id, rec), origin);
    return id;
};

/** 改自己的一条消息（别人的不动：服务端也会拒绝） */
export const editMessage = (doc: Y.Doc, threadId: string, msgId: string, me: {uid: string}, text: string, origin: unknown): boolean => {
    const msgs = threadMap(doc, threadId)?.get('messages') as Y.Map<Any> | undefined;
    const cur = msgs?.get(msgId);
    if (!msgs || !cur || cur.author !== me.uid || cur.deleted) {
        return false;
    }
    doc.transact(() => msgs.set(msgId, {...cur, text, edited: Date.now()}), origin);
    return true;
};

/** 删自己的一条消息：标 deleted、清空正文（不真删，见文件头） */
export const deleteMessage = (doc: Y.Doc, threadId: string, msgId: string, me: {uid: string}, origin: unknown): boolean => {
    const msgs = threadMap(doc, threadId)?.get('messages') as Y.Map<Any> | undefined;
    const cur = msgs?.get(msgId);
    if (!msgs || !cur || cur.author !== me.uid) {
        return false;
    }
    doc.transact(() => msgs.set(msgId, {author: cur.author, name: cur.name, at: cur.at, text: '', deleted: true}), origin);
    return true;
};

export const setResolved = (doc: Y.Doc, threadId: string, me: {uid: string}, resolved: boolean, origin: unknown): void => {
    const m = threadMap(doc, threadId);
    if (!m) {
        return;
    }
    doc.transact(() => m.set('resolved', resolved ? {by: me.uid, at: Date.now()} : null), origin);
};

/** 挪自己开的讨论串的图钉 */
export const moveThread = (doc: Y.Doc, threadId: string, me: {uid: string}, anchor: Anchor, origin: unknown): boolean => {
    const m = threadMap(doc, threadId);
    if (!m || m.get('author') !== me.uid) {
        return false;
    }
    doc.transact(() => m.set('anchor', anchor), origin);
    return true;
};

/** 讨论串里还看得见的消息（删掉的只留一行「已删除」，不算正文） */
export const visibleText = (t: Thread): string => t.messages.find(m => !m.deleted)?.text ?? '';

/** 消息里 @ 到的 uid（`@[名字](uid)` 的写法，见 Thread.tsx 的输入框） */
export const mentionsIn = (text: string): string[] => {
    const out: string[] = [];
    for (const m of text.matchAll(/@\[[^\]]*\]\(([^)\s]+)\)/g)) {
        out.push(m[1]);
    }
    return out;
};
