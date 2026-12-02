import React, {useEffect, useState, useSyncExternalStore} from 'react';
import {collabPresence} from '../session';
import {allSurfaces, livePeers, onLivePeers, type LivePeer} from '../surfaces';
import {currentFollow, currentFollowPointer, onFollowChanged, onFollowPointer} from '../follow';

/**
 * 跟随关系里的整窗指针层，铺在编辑器主体（顶栏以下）上。
 *
 * 跟随时两边的布局一样，所以"整窗比例"在两边指着同一个面板的同一处。这一层画两种人的指针：
 *
 *  - 我在跟随的那个人：整个停靠区都画 —— 他在角色列表、积木栏、属性栏里时也看得见，不只在
 *    工作区 / 编辑器画面里；外沿再加一圈跑马灯（主题强调色），提醒"现在看的是别人的视角"。
 *  - 正在跟随我的人：他们也能编辑，被跟随的人得看得见他们在指哪。他们在工作区 / 编辑器画面上时
 *    画面自己已经画了（collab/cursors），这里只补"不在任何画面上"的那种。
 *
 * 指针停住一阵就慢慢淡掉，一动就回来：跟随时它一直压在画面上，对方在想事情、打字的时候它就是一块
 * 挡着内容的色块。整层 pointer-events: none，不挡任何操作。
 */

/** 鼠标停住多久开始淡出 */
const IDLE_MS = 2500;

interface Shown {
    id: number;
    name: string;
    colour: string;
    x: number;
    y: number;
    /** 位置签名：变了就算"动过" */
    sig: string;
    /** 他在 Ctrl+M 里正打着的字 */
    typing?: string | null;
}

/** 某个人此刻指着 .app-body 里的哪一点（没有就 null）。 */
const placeOf = (
    pointer: LivePeer['pointer'] | undefined,
    screen: LivePeer['screen'] | undefined,
    allowSurface: boolean,
    body: DOMRect,
    dock: DOMRect
): {x: number; y: number} | null => {
    if (allowSurface && pointer) {
        const s = allSurfaces().find(x => x.key === pointer.key && x.host.isConnected);
        const c = s ? s.toClient(pointer) : null;
        if (c) {
            return {x: c.x - body.left, y: c.y - body.top};
        }
    }
    if (screen) {
        return {x: dock.left - body.left + screen.x * dock.width, y: dock.top - body.top + screen.y * dock.height};
    }
    return null;
};

const Pointer: React.FC<{p: Shown}> = ({p}) => {
    const [idle, setIdle] = useState(false);
    useEffect(() => {
        setIdle(false);
        if (p.typing != null) return;
        const timer = window.setTimeout(() => setIdle(true), IDLE_MS);
        return () => window.clearTimeout(timer);
    }, [p.sig, p.typing != null]);
    return (
        <div
            className={`collab-cursor collab-follow-cursor${idle && p.typing == null ? ' is-idle' : ''}`}
            style={{transform: `translate(${p.x}px,${p.y}px)`}}
        >
            <svg className="collab-cursor-arrow" width="16" height="20" viewBox="0 0 14 18">
                <path d="M0 0L12 8L6 9L3 15Z" fill={p.colour} stroke="#fff" strokeWidth="1.2" strokeLinejoin="round" />
            </svg>
            {p.typing != null ? (
                    <span className="collab-cursor-label collab-cursor-typing" style={{background: p.colour}}><b>{p.name}</b>{p.typing}</span>
                ) : <span className="collab-cursor-label" style={{background: p.colour}}>{p.name}</span>}
        </div>
    );
};

const FollowOverlay: React.FC = () => {
    const follow = useSyncExternalStore(onFollowChanged, currentFollow);
    const fp = useSyncExternalStore(onFollowPointer, currentFollowPointer);
    const peers = useSyncExternalStore(onLivePeers, livePeers);
    const me = collabPresence()?.clientId ?? -1;
    const followers = peers.filter(p => p.following === me);
    // 自己的视口一动（滚动、缩放、窗口大小），按画面换算的位置也要跟着变
    const [, bump] = useState(0);
    const active = !!follow || followers.length > 0;
    useEffect(() => {
        if (!active) {
            return undefined;
        }
        let frame = 0;
        const again = (): void => {
            if (!frame) {
                frame = requestAnimationFrame(() => {
                    frame = 0;
                    bump(n => n + 1);
                });
            }
        };
        window.addEventListener('wheel', again, {passive: true});
        window.addEventListener('resize', again);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener('wheel', again);
            window.removeEventListener('resize', again);
        };
    }, [active]);

    if (!active) {
        return null;
    }
    const body = document.querySelector('.app-body')?.getBoundingClientRect();
    // 对方按停靠区报的比例（和布局一个框）；画在 .app-body 这一层上，差一个停靠区的偏移
    const dock = (document.querySelector('.dock-root') ?? document.querySelector('.app-body'))?.getBoundingClientRect();
    const shown: Shown[] = [];
    if (body && dock) {
        if (follow) {
            const leader = peers.find(p => p.clientId === follow.clientId);
            const at = placeOf(fp.pointer, fp.screen, true, body, dock);
            if (at) {
                shown.push({id: follow.clientId, name: follow.name, colour: leader?.colour ?? 'var(--g-accent)', typing: leader?.typing ?? null,
                    ...at, sig: JSON.stringify(fp)});
            }
        }
        for (const f of followers) {
            // 在某个画面上：那个画面已经画了他（collab/cursors），这里不重复
            const onSurface = f.pointer && allSurfaces().some(s => s.key === f.pointer!.key && s.host.isConnected);
            if (onSurface) {
                continue;
            }
            const at = placeOf(null, f.screen, false, body, dock);
            if (at) {
                shown.push({id: f.clientId, name: f.name, colour: f.colour, typing: f.typing ?? null, ...at, sig: JSON.stringify(f.screen)});
            }
        }
    }
    return (
        <div className="collab-follow-layer" aria-hidden="true">
            {follow ? <div className="collab-follow-marquee" /> : null}
            {shown.map(p => <Pointer key={p.id} p={p} />)}
        </div>
    );
};

export default FollowOverlay;
