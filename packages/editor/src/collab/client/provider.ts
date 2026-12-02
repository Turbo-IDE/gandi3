/**
 * 与协作服务的 WebSocket 连接：标准 y-protocols 同步 + 在线状态，外加三条自定义
 * 消息（鉴权、欢迎、权限变更），见 docs/collaboration/design.md §6。
 *
 * 断线自动重连（指数退避）。服务端用关闭码表达"不要重连，要重新加载"：
 *  - 4401 被移出房间 / 未授权
 *  - 4403 越权写入（服务端已撤销那次改动）
 *  - 4410 作品被整体替换（导入、回退）
 * 这几种交给上层处理（多半是整页重新进入），不在这里重连。
 */
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import {api, collabBase} from './api';

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MSG_AUTH = 100;
const MSG_WELCOME = 101;
const MSG_PERMS = 102;
/** 房间的成员、组、邀请、名字变了（服务端推），面板重新要一份房间信息 */
const MSG_ROSTER = 103;

export const CLOSE_UNAUTHORIZED = 4401;
export const CLOSE_FORBIDDEN_WRITE = 4403;
export const CLOSE_FULL = 4409;
export const CLOSE_NEW_GENERATION = 4410;
const FATAL = new Set([CLOSE_UNAUTHORIZED, CLOSE_FORBIDDEN_WRITE, CLOSE_FULL, CLOSE_NEW_GENERATION]);

export interface Welcome {
    uid: string;
    name: string;
    perms: string[];
    generation: number;
    initialized: boolean;
    room: string;
}

export type Status = 'connecting' | 'syncing' | 'synced' | 'offline' | 'closed';

type Listener<T> = (value: T) => void;

export class CollabProvider {
    readonly doc: Y.Doc;
    readonly awareness: awarenessProtocol.Awareness;
    status: Status = 'connecting';
    welcome: Welcome | null = null;
    perms: string[] = [];
    fatal: {code: number; reason: string} | null = null;
    /** 本地改动还没被服务端确认（以最后一次连上之后是否收到过对方的 step2 为准）。 */
    private ws: WebSocket | null = null;
    private retry = 0;
    private retryTimer = 0;
    private destroyed = false;
    private statusListeners = new Set<Listener<Status>>();
    private permListeners = new Set<Listener<string[]>>();
    private rosterListeners = new Set<() => void>();
    private fatalListeners = new Set<Listener<{code: number; reason: string}>>();
    private syncedOnce: Promise<void>;
    private resolveSynced!: () => void;
    /*
     * 先有字节、再有记录：本地写进文档的造型、声音、代码文件，字节传上服务器之前，引用它们的那次改动
     * （以及之后的本地改动，次序不能乱）先压在这里。别人收到记录时，字节一定已经在服务器上了。
     * 重连时服务端发来的 SyncStep1 也等一等：回它的 SyncStep2 是整份差量，会把压着的改动一起带出去。
     */
    private holds = new Set<Promise<unknown>>();
    private held: Uint8Array[] = [];
    private heldIncoming: Uint8Array[] = [];

    constructor (readonly room: string, doc: Y.Doc) {
        this.doc = doc;
        this.awareness = new awarenessProtocol.Awareness(doc);
        this.syncedOnce = new Promise(resolve => {
            this.resolveSynced = resolve;
        });
        doc.on('update', this.onDocUpdate);
        this.awareness.on('update', this.onAwarenessUpdate);
        window.addEventListener('beforeunload', this.onUnload);
        void this.connect();
    }

    whenSynced (): Promise<void> {
        return this.syncedOnce;
    }

    /** 这次（以及之后的）本地改动等 p 落定再发出去。p 失败也照样放行，失败由调用方提示。 */
    holdUntil (p: Promise<unknown>): void {
        if (this.holds.has(p)) {
            return;
        }
        this.holds.add(p);
        const done = (): void => {
            this.holds.delete(p);
            if (!this.holds.size) {
                this.release();
            }
        };
        p.then(done, done);
    }

    /** 还有本地改动压着没发（等素材上传）。 */
    holding (): boolean {
        return this.holds.size > 0;
    }

    private release (): void {
        if (this.destroyed) {
            return;
        }
        if (this.held.length) {
            const update = Y.mergeUpdates(this.held);
            this.held = [];
            this.sendUpdate(update);
        }
        const incoming = this.heldIncoming;
        this.heldIncoming = [];
        incoming.forEach(buf => this.onMessage(buf));
    }

    canEdit (perm: string): boolean {
        return this.perms.includes(perm);
    }

    onStatus (fn: Listener<Status>): () => void {
        this.statusListeners.add(fn);
        return () => this.statusListeners.delete(fn);
    }

    /** 房间信息（成员、组、邀请、名字）在服务端变了 */
    onRoster (fn: () => void): () => void {
        this.rosterListeners.add(fn);
        return () => this.rosterListeners.delete(fn);
    }

    onPerms (fn: Listener<string[]>): () => void {
        this.permListeners.add(fn);
        return () => this.permListeners.delete(fn);
    }

    onFatal (fn: Listener<{code: number; reason: string}>): () => void {
        this.fatalListeners.add(fn);
        return () => this.fatalListeners.delete(fn);
    }

    private setStatus (s: Status): void {
        if (this.status === s) {
            return;
        }
        this.status = s;
        this.statusListeners.forEach(fn => fn(s));
    }

    private async connect (): Promise<void> {
        if (this.destroyed) {
            return;
        }
        this.setStatus('connecting');
        let ticket: string;
        try {
            ticket = await api.ticket(this.room);
        } catch (e) {
            const status = (e as {status?: number}).status;
            if (status === 401 || status === 403 || status === 404) {
                this.fail(CLOSE_UNAUTHORIZED, (e as Error).message);
                return;
            }
            this.scheduleReconnect();
            return;
        }
        if (this.destroyed) {
            return;
        }
        const ws = new WebSocket(`${collabBase().replace(/^http/, 'ws')}/ws/${this.room}`);
        ws.binaryType = 'arraybuffer';
        this.ws = ws;
        ws.onopen = () => {
            const e = encoding.createEncoder();
            encoding.writeVarUint(e, MSG_AUTH);
            encoding.writeVarString(e, ticket);
            ws.send(encoding.toUint8Array(e));
            this.setStatus('syncing');
        };
        ws.onmessage = ev => this.onMessage(new Uint8Array(ev.data as ArrayBuffer));
        ws.onclose = ev => {
            if (this.ws !== ws) {
                return;
            }
            this.ws = null;
            // 别人看到我离开
            awarenessProtocol.removeAwarenessStates(
                this.awareness,
                [...this.awareness.getStates().keys()].filter(id => id !== this.doc.clientID),
                this
            );
            if (FATAL.has(ev.code)) {
                this.fail(ev.code, ev.reason);
                return;
            }
            this.scheduleReconnect();
        };
    }

    private fail (code: number, reason: string): void {
        this.fatal = {code, reason};
        this.setStatus('closed');
        this.fatalListeners.forEach(fn => fn({code, reason}));
    }

    private scheduleReconnect (): void {
        if (this.destroyed) {
            return;
        }
        this.setStatus('offline');
        const delay = Math.min(15000, 500 * 2 ** this.retry) + Math.random() * 300;
        this.retry = Math.min(this.retry + 1, 8);
        window.clearTimeout(this.retryTimer);
        this.retryTimer = window.setTimeout(() => void this.connect(), delay);
    }

    private send (buf: Uint8Array): void {
        if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(buf);
        }
    }

    private onMessage (buf: Uint8Array): void {
        const d = decoding.createDecoder(buf);
        const type = decoding.readVarUint(d);
        switch (type) {
        case MSG_SYNC: {
            if (this.holds.size && decoding.peekVarUint(d) === syncProtocol.messageYjsSyncStep1) {
                this.heldIncoming.push(buf);
                break;
            }
            const e = encoding.createEncoder();
            encoding.writeVarUint(e, MSG_SYNC);
            const kind = syncProtocol.readSyncMessage(d, e, this.doc, this);
            if (kind === syncProtocol.messageYjsSyncStep1) {
                this.send(encoding.toUint8Array(e));
                const e2 = encoding.createEncoder();
                encoding.writeVarUint(e2, MSG_SYNC);
                syncProtocol.writeSyncStep1(e2, this.doc);
                this.send(encoding.toUint8Array(e2));
            } else if (kind === syncProtocol.messageYjsSyncStep2) {
                this.retry = 0;
                this.setStatus('synced');
                this.resolveSynced();
                // 上线后把自己的在线状态补发一次
                if (this.awareness.getLocalState()) {
                    this.onAwarenessUpdate({added: [this.doc.clientID], updated: [], removed: []}, null);
                }
            }
            break;
        }
        case MSG_AWARENESS:
            awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(d), this);
            break;
        case MSG_WELCOME:
            this.welcome = JSON.parse(decoding.readVarString(d)) as Welcome;
            this.setPerms(this.welcome.perms);
            break;
        case MSG_ROSTER:
            this.rosterListeners.forEach(fn => fn());
            break;
        case MSG_PERMS:
            this.setPerms((JSON.parse(decoding.readVarString(d)) as {perms: string[]}).perms);
            break;
        default:
            break;
        }
    }

    private setPerms (perms: string[]): void {
        this.perms = perms;
        this.permListeners.forEach(fn => fn(perms));
    }

    private onDocUpdate = (update: Uint8Array, origin: unknown): void => {
        if (origin === this) {
            return;
        }
        if (this.holds.size) {
            this.held.push(update);
            return;
        }
        this.sendUpdate(update);
    };

    private sendUpdate (update: Uint8Array): void {
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, MSG_SYNC);
        syncProtocol.writeUpdate(e, update);
        this.send(encoding.toUint8Array(e));
    }

    private onAwarenessUpdate = (
        {added, updated, removed}: {added: number[]; updated: number[]; removed: number[]},
        origin: unknown
    ): void => {
        if (origin === this) {
            return;
        }
        const changed = added.concat(updated, removed);
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, MSG_AWARENESS);
        encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
        this.send(encoding.toUint8Array(e));
    };

    private onUnload = (): void => {
        awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'unload');
    };

    destroy (): void {
        this.destroyed = true;
        window.clearTimeout(this.retryTimer);
        window.removeEventListener('beforeunload', this.onUnload);
        this.doc.off('update', this.onDocUpdate);
        awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'destroy');
        this.awareness.off('update', this.onAwarenessUpdate);
        this.awareness.destroy();
        this.ws?.close();
        this.ws = null;
        this.statusListeners.clear();
        this.permListeners.clear();
        this.rosterListeners.clear();
        this.fatalListeners.clear();
    }
}
