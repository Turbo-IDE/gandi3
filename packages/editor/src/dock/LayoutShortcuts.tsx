import React, {useEffect} from 'react';
import {useDock} from './DockContext';
import {registerCommand} from '@/ui/keymap';
import {setUserLock} from './userLock';
import {LayoutHud, stepLayout} from './layoutSwitch';

/**
 * 用键盘切布局，默认 Ctrl+← / Ctrl+→。
 *
 * 把命令认领下来，外加切布局时屏幕中间那张提示卡（layoutSwitch 的 LayoutHud）。放在 DockProvider
 * 里面是因为要用 useDock；独立成一个组件而不是塞进 App，是为了让 App 的 return 里那一行就能说清它是干嘛的。
 *
 * 「布局」菜单是「看着选」，这里是「盲切」，都走同一份 layouts 存档，谁先谁后都对得上。
 */
const LayoutShortcuts: React.FC = () => {
    const dock = useDock();

    useEffect(() => {
        const step = (delta: number): void => {
            stepLayout(dock, delta);
        };

        const undo = [
            registerCommand('layout.prev', () => step(-1)),
            registerCommand('layout.next', () => step(1)),
            // 锁 / 解锁这一套，见 userLock.ts
            registerCommand('layout.lock', () => {
                setUserLock(dock);
            })
        ];
        return () => {
            for (const fn of undo) {
                fn();
            }
        };
    }, [dock]);

    return <LayoutHud />;
};

export default LayoutShortcuts;
