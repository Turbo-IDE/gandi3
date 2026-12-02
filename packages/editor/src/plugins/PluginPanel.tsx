import React, {useEffect, useRef} from 'react';
import {getPanel} from './registry';
import {t} from '@/i18n';

/**
 * 插件注册的面板，画在 dock 里。
 *
 * 插件拿到的是一个空的 div，往里塞什么都行 —— 这样它不必依赖 React，一段
 * document.createElement 就能用。返回的函数在面板关掉时调，用来收自己的监听。
 */
const PluginPanel: React.FC<{panelId: string}> = ({panelId}) => {
    const host = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const el = host.current;
        const def = getPanel(panelId);
        if (!el || !def) {
            return;
        }
        let teardown: (() => void) | void;
        try {
            teardown = def.render(el);
        } catch (err) {
            // 插件画崩了就把话说在这块地方，不要连累整个 dock。
            console.error('[plugins] 面板出错', panelId, err);
            el.textContent = t('插件面板出错：{message}', {message: (err as Error).message});
            return;
        }
        return () => {
            try {
                teardown?.();
            } catch {
                // 它自己收尾出错，我们照样把节点清空。
            }
            el.replaceChildren();
        };
    }, [panelId]);

    const def = getPanel(panelId);
    if (!def) {
        /*
         * 面板还在布局里，插件却已经不在了。
         *
         * 卸载插件、或者上次装过这次没装上，都会这样。说清楚比留一块空白强 ——
         * 用户至少知道该去把那个插件装回来。
         */
        return (
            <div className="pp-missing">
                {t('该面板所属的插件已不存在。')}
            </div>
        );
    }
    return <div className="pp-host" ref={host} />;
};

export default PluginPanel;
