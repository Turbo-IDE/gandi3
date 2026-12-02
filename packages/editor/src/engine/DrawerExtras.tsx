import React from 'react';
import {useDock} from '@/dock/DockContext';
import {panelsIn} from '@/dock/model';
import {navIcons, type NavIcon} from '@/ui/navIcons';
import * as reg from './registry';
import {openWithPlacement} from './context';
import {t} from '@/i18n';

/**
 * 面板的图标：扩展给的一段 SVG、内置图标名，或者一两个字。
 *
 * SVG 跟扩展代码同源 —— 那段代码已经在页面里随便跑了，图标不是新的攻击面。
 */
export const PanelIcon: React.FC<{icon?: string; title: string}> = ({icon, title}) => {
    if (icon && icon.trim().startsWith('<')) {
        return <span className="pb-plugin-icon" dangerouslySetInnerHTML={{__html: icon}} />;
    }
    if (icon && icon in navIcons) {
        return <>{navIcons[icon as NavIcon]}</>;
    }
    return <span className="pb-plugin-text">{(icon || title).slice(0, 2)}</span>;
};

/**
 * 抽屉里「扩展」那一组：扩展注册的面板，装上就有格子，卸了就没。
 *
 * 不进用户的置顶 / 收起名单 —— 那份名单是写死的内置入口，扩展来来去去，混进去
 * 会留下一堆「上次装过这次没装」的空格子。
 */
export const ExtensionDrawerItems: React.FC<{onPick: () => void}> = ({onPick}) => {
    reg.useEngine();
    const dock = useDock();
    const items = reg.listPanelExtras().filter(x => x.bar !== false);
    if (items.length === 0) {
        return null;
    }
    const open = new Set(panelsIn(dock.layout));
    return (
        <>
            <div className="pb-group">
                {t('扩展')}
                <span className="pb-group-note">{t('安装扩展后在此显示')}</span>
            </div>
            <div className="pb-grid">
                {items.map(item => {
                    const on = open.has(item.panelId);
                    return (
                        <button
                            key={item.panelId}
                            type="button"
                            className={`pb-item${on ? ' is-on' : ''}`}
                            aria-label={item.title}
                            aria-pressed={on}
                            title={item.hint}
                            onClick={() => {
                                if (on) {
                                    dock.close(item.panelId);
                                } else {
                                    openWithPlacement(item.panelId, item.placement);
                                }
                                onPick();
                            }}
                        >
                            <PanelIcon icon={item.icon} title={item.title} />
                            <span className="pb-name">{item.title}</span>
                        </button>
                    );
                })}
            </div>
        </>
    );
};
