import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import './name-dialog.css';
import {t} from '@/i18n';

/**
 * 「确定要这样吗」，可以带一张清单和一个勾选。
 *
 * 仓库里删东西原来一律 `window.confirm`；资源库删一个被共用的条目要把用到它的角色
 * 列出来、再问要不要一并从它们身上移除，浏览器的框做不到。和 NameDialog 一副骨架。
 *
 * 挂到 body 上：留在调用方子树里 `position: fixed` 会被祖先的 `container-type: size`
 * 关进面板的盒子里。
 */

export interface ConfirmRow {
    label: string;
    /** 右端的淡字：场景名、数量。 */
    hint?: string;
}

const ConfirmDialog: React.FC<{
    title: string;
    body?: React.ReactNode;
    list?: ConfirmRow[];
    /** `required`：不勾就不能确定 —— 删一个还在用的条目，不同时从角色移除是做不到的。 */
    check?: {label: string; defaultChecked: boolean; required?: boolean};
    okLabel: string;
    /** 确定键画成危险色：删除。 */
    danger?: boolean;
    onOk: (checked: boolean) => void;
    onCancel: () => void;
}> = ({title, body, list, check, okLabel, danger, onOk, onCancel}) => {
    const [checked, setChecked] = useState(check?.defaultChecked ?? false);
    const ok = useRef<HTMLButtonElement>(null);
    const answered = useRef(false);
    const blocked = Boolean(check?.required && !checked);

    const confirm = (): void => {
        if (answered.current || blocked) {
            return;
        }
        answered.current = true;
        onOk(checked);
    };

    const cancel = (): void => {
        if (answered.current) {
            return;
        }
        answered.current = true;
        onCancel();
    };

    useEffect(() => {
        ok.current?.focus();
    }, []);

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                cancel();
            } else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
                // 焦点在按钮上时让浏览器自己触发 click，免得一次 Enter 算两次。
                e.preventDefault();
                confirm();
            }
        };
        // 捕获阶段：先于 DockRoot 的「Esc 退出最大化」和画板的全局键。
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [checked]);

    return createPortal(
        <div className="name-dialog-backdrop" onMouseDown={cancel}>
            <div
                className="name-dialog"
                role="alertdialog"
                aria-modal="true"
                aria-label={title}
                style={{width: 'min(360px, 90vw)'}}
                onMouseDown={e => e.stopPropagation()}
            >
                <div className="name-dialog-head">{title}</div>
                {body ? (
                    <div
                        className="name-dialog-label"
                        style={{fontSize: 12.5, lineHeight: '18px'}}
                    >{body}</div>
                ) : null}
                {list && list.length ? (
                    <div
                        style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 2,
                            maxHeight: 216,
                            overflow: 'auto',
                            padding: 4,
                            background: 'var(--g-page)',
                            border: '1px solid var(--g-line)',
                            borderRadius: 'calc(8px * var(--g-radius))'
                        }}
                    >
                        {list.map((row, n) => (
                            <div
                                key={`${n}:${row.label}`}
                                style={{
                                    display: 'flex',
                                    gap: 8,
                                    alignItems: 'center',
                                    height: 24,
                                    padding: '0 6px',
                                    fontSize: 12,
                                    color: 'var(--g-text)'
                                }}
                            >
                                <span
                                    style={{
                                        minWidth: 0,
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap'
                                    }}
                                >{row.label}</span>
                                {row.hint ? (
                                    <span
                                        style={{
                                            marginLeft: 'auto',
                                            flex: 'none',
                                            fontSize: 10.5,
                                            color: 'var(--g-text-dim)'
                                        }}
                                    >{row.hint}</span>
                                ) : null}
                            </div>
                        ))}
                    </div>
                ) : null}
                {check ? (
                    <label
                        style={{
                            display: 'flex',
                            gap: 8,
                            alignItems: 'center',
                            fontSize: 12.5,
                            cursor: 'pointer'
                        }}
                    >
                        <input
                            type="checkbox"
                            checked={checked}
                            onChange={e => setChecked(e.target.checked)}
                            style={{margin: 0, accentColor: 'var(--g-accent)'}}
                        />
                        {check.label}
                    </label>
                ) : null}
                <div className="name-dialog-foot">
                    <button type="button" className="is-ghost" onClick={cancel}>{t('取消')}</button>
                    <button
                        ref={ok}
                        type="button"
                        className="is-primary"
                        style={danger ? {background: 'var(--g-danger)'} : undefined}
                        disabled={blocked}
                        onClick={confirm}
                    >{okLabel}</button>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default ConfirmDialog;
