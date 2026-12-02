import React, {useEffect, useRef} from 'react';
import {clientBridge, type HostPanelKind} from '@/client/mode';
import {useThemeRevision} from '@/theme';
import {currentTheme} from '@/themes/store';
import {useLocale} from '@/i18n';
import './apps.css';

/**
 * 宿主画的应用面板（成就、排行榜、数据管理）。
 *
 * 这几样要接站点自己的账号和后端（CCW 的成就、排行榜、云数据库），编辑器里不写任何站点的业务：
 * 宿主给了 hostPanels 里对应的那一项，就给它一块铺满面板的地方，由它往里画；没给就显示 children
 * （编辑器自己的「不可用」样子）。主题深浅、语言变了先卸载再重新挂，宿主那边按新的画。
 */
const HostPanel: React.FC<{kind: HostPanelKind; children: React.ReactNode}> = ({kind, children}) => {
    const mount = clientBridge()?.hostPanels?.[kind];
    const ref = useRef<HTMLDivElement>(null);
    useThemeRevision();
    const locale = useLocale();
    const theme = currentTheme().base;

    useEffect(() => {
        const el = ref.current;
        if (!mount || !el) return undefined;
        let unmount: (() => void) | undefined;
        try {
            unmount = mount(el, {theme, locale});
        } catch (err) {
            // 宿主那边出错不能把整个面板区带垮
            console.warn(`[宿主面板] ${kind} 挂不上：`, err);
        }
        return () => {
            try {
                unmount?.();
            } catch {
                // 卸载失败也不影响编辑器
            }
        };
    }, [mount, kind, theme, locale]);

    if (!mount) return <>{children}</>;
    return <div ref={ref} className="host-panel" data-host-panel={kind} />;
};

export default HostPanel;
