import {useEffect, useState} from 'react';
import {livePeers, onLivePeers} from './surfaces';

/**
 * 订阅某个画面上别人的实时状态（指针、拖动）。返回一个版本号，拿它当 useMemo 的依赖：
 * 只有在这个画面上有人在动时才变，别的画面上的动静不会让这里重画。
 */
export const useLiveCollab = (key: string | null): number => {
    const [rev, setRev] = useState(0);
    useEffect(() => {
        if (!key) {
            return undefined;
        }
        let last = '';
        const sig = (): string => JSON.stringify(livePeers()
            .filter(p => p.drag?.key === key)
            .map(p => [p.clientId, p.drag!.data]));
        return onLivePeers(() => {
            const now = sig();
            if (now !== last) {
                last = now;
                setRev(v => v + 1);
            }
        });
    }, [key]);
    return rev;
};
