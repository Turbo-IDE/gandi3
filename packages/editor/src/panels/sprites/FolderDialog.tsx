import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {ColourSwatch} from '@/ui/ColourPicker';
import type {FolderStyle} from '@/vm/tree';
import {t} from '@/i18n';
import {FOLDER_COLOURS, FOLDER_ICONS, FolderIconButtonGlyph, PlainFolderGlyph} from './folderIcons';
import './folder-dialog.css';

/** 新建和编辑文件夹共用：名字、图标、颜色。 */
const FolderDialog: React.FC<{
    title: string;
    label?: string;
    initialName?: string;
    initialStyle?: FolderStyle;
    okLabel: string;
    onOk: (name: string, style: FolderStyle) => void;
    onCancel: () => void;
}> = ({title, label, initialName = '', initialStyle, okLabel, onOk, onCancel}) => {
    const [name, setName] = useState(initialName);
    const [icon, setIcon] = useState(initialStyle?.icon);
    const [colour, setColour] = useState(initialStyle?.colour);
    const input = useRef<HTMLInputElement>(null);

    useEffect(() => {
        input.current?.focus();
        input.current?.select();
    }, []);

    const submit = (): void => {
        const value = name.trim();
        if (value) {
            onOk(value, {...(icon ? {icon} : {}), ...(colour ? {colour} : {})});
        }
    };

    return createPortal(
        <div className="name-dialog-backdrop" onMouseDown={onCancel}>
            <div
                className="name-dialog fd-dialog"
                onMouseDown={e => e.stopPropagation()}
                onKeyDown={e => {
                    if (e.key === 'Escape') {
                        onCancel();
                    }
                }}
            >
                <div className="name-dialog-head">{title}</div>
                {label ? <div className="name-dialog-label">{label}</div> : null}
                <input
                    ref={input}
                    value={name}
                    placeholder={t('文件夹名字')}
                    onChange={e => setName(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Enter') {
                            submit();
                        }
                    }}
                />
                <div className="name-dialog-label">{t('图标')}</div>
                <div className="fd-icons" style={colour ? {color: colour} : undefined}>
                    <button
                        type="button"
                        className={`fd-icon${icon ? '' : ' is-on'}`}
                        title={t('文件夹')}
                        aria-label={t('文件夹')}
                        onClick={() => setIcon(undefined)}
                    ><PlainFolderGlyph size={18} colour="currentColor" /></button>
                    {FOLDER_ICONS.map(one => (
                        <button
                            key={one.id}
                            type="button"
                            className={`fd-icon${icon === one.id ? ' is-on' : ''}`}
                            title={t(one.label)}
                            aria-label={t(one.label)}
                            onClick={() => setIcon(one.id)}
                        ><FolderIconButtonGlyph one={one} size={18} /></button>
                    ))}
                </div>
                <div className="name-dialog-label">{t('颜色')}</div>
                <div className="fd-colours">
                    <button
                        type="button"
                        className={`fd-colour is-none${colour ? '' : ' is-on'}`}
                        title={t('默认')}
                        aria-label={t('默认')}
                        onClick={() => setColour(undefined)}
                    />
                    {FOLDER_COLOURS.map(one => (
                        <button
                            key={one.value}
                            type="button"
                            className={`fd-colour${colour === one.value ? ' is-on' : ''}`}
                            style={{background: one.value}}
                            title={t(one.label)}
                            aria-label={t(one.label)}
                            onClick={() => setColour(one.value)}
                        />
                    ))}
                    <ColourSwatch
                        className="fd-custom"
                        value={colour ?? FOLDER_COLOURS[0].value}
                        onChange={setColour}
                        title={t('自定义颜色')}
                    />
                </div>
                <div className="name-dialog-foot">
                    <button type="button" className="is-ghost" onClick={onCancel}>{t('取消')}</button>
                    <button
                        type="button"
                        className="is-primary"
                        disabled={!name.trim()}
                        onClick={submit}
                    >{okLabel}</button>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default FolderDialog;
