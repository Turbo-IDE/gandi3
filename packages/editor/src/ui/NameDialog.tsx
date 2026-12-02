import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import './name-dialog.css';
import {t} from '@/i18n';

/**
 * Ask for one name.
 *
 * window.prompt would do the job, but it is a browser chrome dialog in the
 * middle of an editor that is otherwise entirely its own -- and it cannot say
 * why a name was refused.  This can, and it is small enough to be worth having
 * for the several places that ask for one.
 */
const NameDialog: React.FC<{
    title: string;
    label?: string;
    placeholder?: string;
    initial?: string;
    okLabel?: string;
    onOk: (name: string) => void;
    onCancel: () => void;
}> = ({title, label, placeholder, initial = '', okLabel = t('确定'), onOk, onCancel}) => {
    const [value, setValue] = useState(initial);
    const input = useRef<HTMLInputElement>(null);

    useEffect(() => {
        input.current?.focus();
        input.current?.select();
    }, []);

    const submit = (): void => {
        const name = value.trim();
        if (name) {
            onOk(name);
        }
    };

    // 挂到 body 上，跟 ContextMenu 一样。留在调用方的子树里的话，position: fixed
    // 会被祖先的容器查询（container-type: size 自带布局隔离）关进那个面板的盒子
    // 里 —— 场景条只有 67px 高，对话框就挤在里面被裁掉，遮罩也盖不住编辑器。
    return createPortal(
        <div className="name-dialog-backdrop" onMouseDown={onCancel}>
            <div className="name-dialog" onMouseDown={e => e.stopPropagation()}>
                <div className="name-dialog-head">{title}</div>
                {label ? <div className="name-dialog-label">{label}</div> : null}
                <input
                    ref={input}
                    value={value}
                    placeholder={placeholder}
                    onChange={e => setValue(e.target.value)}
                    onKeyDown={e => {
                        // 输入法选词的那一下回车不是确认。
                        if (e.nativeEvent.isComposing || e.keyCode === 229) {
                            return;
                        }
                        if (e.key === 'Enter') {
                            submit();
                        } else if (e.key === 'Escape') {
                            onCancel();
                        }
                    }}
                />
                <div className="name-dialog-foot">
                    <button type="button" className="is-ghost" onClick={onCancel}>{t('取消')}</button>
                    <button
                        type="button"
                        className="is-primary"
                        disabled={value.trim().length === 0}
                        onClick={submit}
                    >{okLabel}</button>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default NameDialog;
