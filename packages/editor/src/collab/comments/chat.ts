/**
 * 协作的全局聊天：协作文档里 `chat` 这个根，一条消息一个键。
 *
 *   chat/<msgId>  {author, name, text, at, where?}
 *
 * `where` 是发消息那一刻发送者在哪（画面 key + 文档坐标，和评论图钉同一套），以后点这条消息的「跳过去」
 * 就回到那个位置。和评论消息同一套规则：只能以自己的名义发、只能改自己的、不能删（服务端逐条核对）——
 * 所以「删除」和评论一样是标 `deleted`、清空正文。
 */
import * as Y from 'yjs';
import type {Anchor} from './model';
import {locationFor} from './location';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface MessageQuote {
    id: string;
    author: string;
    name: string;
    text: string;
}

export interface ChatMessage {
    id: string;
    author: string;
    name?: string;
    text: string;
    at: number;
    where?: Anchor | null;
    quote?: MessageQuote;
    edited?: number;
    deleted?: boolean;
}

export const chatRoot = (doc: Y.Doc): Y.Map<Any> => doc.getMap('chat');

const newId = (): string => {
    const a = new Uint8Array(8);
    crypto.getRandomValues(a);
    return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
};

export const readChat = (doc: Y.Doc): ChatMessage[] => {
    const out: ChatMessage[] = [];
    chatRoot(doc).forEach((v, id) => {
        if (v && typeof v === 'object' && typeof v.author === 'string' && typeof v.text === 'string') {
            const quote = v.quote;
            const validQuote = quote && typeof quote.id === 'string' && typeof quote.author === 'string' &&
                typeof quote.name === 'string' && typeof quote.text === 'string';
            out.push({...v, id, quote: validQuote ? quote : undefined} as ChatMessage);
        }
    });
    return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
};

export const sendChat = (doc: Y.Doc, me: {uid: string; name: string}, text: string, where: Anchor | null, origin: unknown, quote?: MessageQuote | null): string => {
    const id = newId();
    const rec: Record<string, unknown> = {author: me.uid, name: me.name, text, at: Date.now()};
    if (quote) rec.quote = {id: quote.id, author: quote.author, name: quote.name, text: quote.text.slice(0, 500)};
    // 只有画面上的快捷消息主动传入位置，聊天面板里直接发的不隐式绑定编辑目标。
    if (where) rec.where = JSON.parse(JSON.stringify({...where, location: locationFor(where)}));
    doc.transact(() => chatRoot(doc).set(id, rec), origin);
    return id;
};

/** 改自己的一条聊天（别人的不动：服务端也会拒绝） */
export const editChat = (doc: Y.Doc, msgId: string, me: {uid: string}, text: string, origin: unknown): boolean => {
    const cur = chatRoot(doc).get(msgId);
    if (!cur || cur.author !== me.uid || cur.deleted) {
        return false;
    }
    doc.transact(() => chatRoot(doc).set(msgId, {...cur, text, edited: Date.now()}), origin);
    return true;
};

/** 删自己的一条聊天：标 deleted、清空正文和引用，位置留着没意义也一并去掉 */
export const deleteChat = (doc: Y.Doc, msgId: string, me: {uid: string}, origin: unknown): boolean => {
    const cur = chatRoot(doc).get(msgId);
    if (!cur || cur.author !== me.uid) {
        return false;
    }
    doc.transact(() => chatRoot(doc).set(msgId, {author: cur.author, name: cur.name, at: cur.at, text: '', deleted: true}), origin);
    return true;
};
