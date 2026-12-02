import React, {useEffect, useRef, useState} from 'react';
import type {TargetSummary} from '@/vm/useTargets';
import {t} from '@/i18n';
import Inspector from './Inspector';

const KEY = 'gandi3.spriteInspectorHidden';

/**
 * 角色属性栏加一条能收起它的细条（#577：小屏上属性栏占掉列表的一截，找角色碍事）。
 * 新旧两版角色栏共用；状态记在本机，默认展开。
 */
const CollapsibleInspector: React.FC<{target: TargetSummary | undefined}> = ({target}) => {
    const [hidden, setHidden] = useState(() => {
        try {
            return window.localStorage.getItem(KEY) === '1';
        } catch {
            return false;
        }
    });
    const bodyRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        // 收起时阻止键盘焦点落入不可见的输入框，同时保留 DOM 以支持平滑展开/收起过渡。
        bodyRef.current?.toggleAttribute('inert', hidden);
    }, [hidden]);

    const toggle = (): void => {
        setHidden(prev => {
            try {
                window.localStorage.setItem(KEY, prev ? '0' : '1');
            } catch { /* 存不上就只在这次有效 */ }
            return !prev;
        });
    };
    return (
        <>
            <button
                type="button"
                className="sx-inspector-toggle"
                aria-expanded={!hidden}
                title={hidden ? t('展开角色属性') : t('收起角色属性')}
                onClick={toggle}
            >
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                    <path
                        d="M3 5l4 4 4-4"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                </svg>
            </button>
            <div
                ref={bodyRef}
                className={`sx-inspector-body${hidden ? ' is-collapsed' : ''}`}
                aria-hidden={hidden}
            >
                <div className="sx-inspector-inner">
                    <Inspector target={target} />
                </div>
            </div>
        </>
    );
};

export default CollapsibleInspector;
