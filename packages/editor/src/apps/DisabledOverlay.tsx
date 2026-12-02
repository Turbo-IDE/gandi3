import React from 'react';
import './disabled-overlay.css';
import {t} from '@/i18n';

/**
 * 「功能未完成」的毛玻璃罩。
 *
 * 底下照常渲染正常界面（但不可交互），上面盖一层黑色半透明 + 毛玻璃模糊，正中
 * 一个禁止图标加一行「未完成」。用来把还没做完 / 要登录才能用的功能先锁住，但
 * 又让人看得见它长什么样。
 */
const DisabledOverlay: React.FC<{label?: string; children: React.ReactNode}> = ({
    label = t('功能尚未完成'),
    children
}) => (
    <div className="disabled-wrap">
        <div className="disabled-under" aria-hidden="true">
            {children}
        </div>
        <div className="disabled-veil">
            <svg width="64" height="64" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
                <line x1="5.6" y1="5.6" x2="18.4" y2="18.4" stroke="currentColor" strokeWidth="2" />
            </svg>
            <p>{label}</p>
        </div>
    </div>
);

export default DisabledOverlay;
