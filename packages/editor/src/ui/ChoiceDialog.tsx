import React, {useEffect, useRef} from 'react';
import {createPortal} from 'react-dom';
import './name-dialog.css';

/**
 * 几选一，没有「取消」。
 *
 * 用在「这张图还有 N 处在用」这种问题上：问的时候文档已经改过了，「取消」等于回滚，
 * 语义说不清，所以只给几个都能往前走的选项；Esc 走 `escapeKey` 指定的那个（通常是
 * 最保守的「只改这个角色」）。
 *
 * 和 NameDialog 一副骨架（name-dialog.css），窄一点：340px。挂到 body 上 —— 留在调用
 * 方子树里的话 `position: fixed` 会被祖先的 `container-type: size` 关进面板的盒子里。
 */

export interface DialogChoice {
    key: string;
    label: string;
    /** Optional consequence of this choice (e.g. overwrites original or keeps it). */
    detail?: string;
    /** Show an unavailable choice and explain why without allowing keyboard activation. */
    disabled?: boolean;
    /** 高亮、默认焦点、Enter 触发。 */
    primary?: boolean;
}

const ChoiceDialog: React.FC<{
    title: string;
    body: React.ReactNode;
    choices: DialogChoice[];
    onChoose: (key: string) => void;
    /** 按 Esc 等于选了哪个。 */
    escapeKey: string;
}> = ({title, body, choices, onChoose, escapeKey}) => {
    const primary = useRef<HTMLButtonElement>(null);
    const chosen = useRef(false);

    /** 只回答一次：连按两下 Enter 不能算两次。 */
    const choose = (key: string): void => {
        if (chosen.current || choices.find(c => c.key === key)?.disabled) {
            return;
        }
        chosen.current = true;
        onChoose(key);
    };

    useEffect(() => {
        primary.current?.focus();
    }, []);

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                choose(escapeKey);
            } else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
                // 焦点在按钮上时让浏览器自己触发 click，免得一次 Enter 算两次。
                const main = choices.find(c => c.primary && !c.disabled) ?? choices.find(c => !c.disabled);
                if (main) {
                    e.preventDefault();
                    choose(main.key);
                }
            }
        };
        // 捕获阶段：先于 DockRoot 的「Esc 退出最大化」和画板的全局键。
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [choices, escapeKey]);

    return createPortal(
        <div className="name-dialog-backdrop" role="presentation">
            <div
                className="name-dialog"
                role="alertdialog"
                aria-modal="true"
                aria-label={title}
                style={{width: choices.some(c => c.detail) ? 'min(460px, 92vw)' : 'min(340px, 90vw)'}}
                onMouseDown={e => e.stopPropagation()}
            >
                <div className="name-dialog-head">{title}</div>
                <div
                    className="name-dialog-label"
                    style={{fontSize: 12.5, lineHeight: '18px', color: 'var(--g-text-dim)'}}
                >{body}</div>
                <div className={`name-dialog-foot${choices.some(c => c.detail) ? ' is-detailed' : ''}`}>
                    {choices.map(c => (
                        <button
                            key={c.key}
                            type="button"
                            ref={c.primary && !c.disabled ? primary : undefined}
                            disabled={c.disabled}
                            className={c.primary ? 'is-primary' : 'is-ghost'}
                            onClick={() => choose(c.key)}
                        ><span>{c.label}</span>{c.detail ? <small>{c.detail}</small> : null}</button>
                    ))}
                </div>
            </div>
        </div>,
        document.body
    );
};

export default ChoiceDialog;
