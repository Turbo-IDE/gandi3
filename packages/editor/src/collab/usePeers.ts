import {useEffect, useState, useSyncExternalStore} from 'react';
import {collabActive, onCollabActive} from './surfaces';
import {collabPresence, getCollabState, onCollabState} from './session';
import type {Peer} from './presence';

/**
 * 房间里别的人（不含自己）和他们的位置。没进协作时恒为空数组。
 *
 * 在线状态是进房间最后一步才建好的，所以要跟着「协作就绪」重新订阅。
 * 每次别人动一下都会通知，调用方要用 `useMemo` 把自己关心的那一小块算出来，
 * 别拿整个数组当依赖去画一整棵树。
 */
export const usePeers = (): Peer[] => {
    const state = useSyncExternalStore(onCollabState, getCollabState);
    const active = useSyncExternalStore(onCollabActive, collabActive);
    const [peers, setPeers] = useState<Peer[]>([]);
    useEffect(() => {
        // 进房间、作品还在整份换成协作里那一份的时候，位置对不上，等就绪了再订阅。
        const p = state.joining ? null : collabPresence();
        if (!p) {
            setPeers([]);
            return undefined;
        }
        setPeers(p.getPeers());
        return p.onChange(() => setPeers(p.getPeers()));
    }, [state.room, state.status, state.joining, active]);
    return peers;
};
