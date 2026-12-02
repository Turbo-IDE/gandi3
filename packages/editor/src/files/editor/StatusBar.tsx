import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {t} from '@/i18n';
import type {Eol} from '../textDiff';
import type {SaveState} from '../fileSession';

/**
 * 编辑器底下的状态栏：行:列、选中字数、语言、缩进、编码、换行符、保存状态、谁也在这个文件里。
 *
 * 缩进、编码、换行符、语言点开是一张小卡片：编码和换行符只是说明（编码固定 UTF-8，换行符是文件
 * 原来的，协作里全员共用，不能改）；缩进和语言可以改，只影响这个文件在本次会话里的显示和之后输入，
 * 不动文件内容。颜色只读 `--g-*`，一行、紧凑，窄了就从左往右省略，不换行。
 */

export interface StatusInfo {
    line: number;
    column: number;
    /** 选中的字符数；没选是 0。 */
    selected: number;
    /** 选中跨了几行；没选或只在一行里是 0。 */
    selectedLines: number;
    language: string;
    /** Monaco 语言 id，语言卡片里标出当前这一个。 */
    languageId: string;
    insertSpaces: boolean;
    tabSize: number;
    eol: Eol;
    save: SaveState;
    saveError: string;
    readOnly: boolean;
    peers: {name: string; colour: string}[];
}

export interface StatusActions {
    setIndent: (insertSpaces: boolean, tabSize: number) => void;
    setLanguage: (id: string) => void;
    listLanguages: () => {id: string; label: string}[];
}

type PopKind = 'indent' | 'encoding' | 'eol' | 'language';

/** 在状态栏按钮上方弹出的小卡片：点外面、按 Esc 收起。 */
const Pop: React.FC<{anchor: HTMLElement; onClose: () => void; children: React.ReactNode}> = ({anchor, onClose, children}) => {
    const box = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{left: number; bottom: number} | null>(null);
    useEffect(() => {
        const rect = anchor.getBoundingClientRect();
        const width = box.current?.offsetWidth ?? 220;
        setPos({
            left: Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width)),
            bottom: window.innerHeight - rect.top + 6
        });
        const down = (e: PointerEvent): void => {
            const el = e.target as Node;
            if (!box.current?.contains(el) && !anchor.contains(el)) {
                onClose();
            }
        };
        const key = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                onClose();
            }
        };
        document.addEventListener('pointerdown', down, true);
        document.addEventListener('keydown', key, true);
        return () => {
            document.removeEventListener('pointerdown', down, true);
            document.removeEventListener('keydown', key, true);
        };
    }, [anchor]);
    return createPortal(
        <div
            ref={box}
            className="fe-pop"
            role="dialog"
            style={pos ? {left: pos.left, bottom: pos.bottom} : {visibility: 'hidden'}}
        >{children}</div>,
        document.body
    );
};

const WIDTHS = [2, 3, 4, 8];

const LanguageList: React.FC<{
    current: string;
    actions: StatusActions;
    onPick: (id: string) => void;
}> = ({current, actions, onPick}) => {
    const [filter, setFilter] = useState('');
    const all = useRef(actions.listLanguages()).current;
    const shown = all.filter(l => !filter || `${l.label} ${l.id}`.toLowerCase().includes(filter.toLowerCase()));
    return (
        <>
            <input
                className="fe-pop-input"
                autoFocus
                value={filter}
                placeholder={t('输入语言名')}
                onChange={e => setFilter(e.target.value)}
                onKeyDown={e => {
                    if (e.key === 'Enter' && shown[0]) {
                        onPick(shown[0].id);
                    }
                }}
            />
            <div className="fe-pop-list">
                {shown.map(l => (
                    <button
                        type="button"
                        key={l.id}
                        className={`fe-pop-item${l.id === current ? ' is-on' : ''}`}
                        onClick={() => onPick(l.id)}
                    >{l.label}</button>
                ))}
                {shown.length === 0 ? <span className="fe-pop-note">{t('无此语言')}</span> : null}
            </div>
        </>
    );
};

const StatusBar: React.FC<{
    info: StatusInfo;
    actions?: StatusActions;
    /** 预览（图片 / 音频 / 视频 / 信息卡）时只画这几项，别的没意义。 */
    media?: string[];
}> = ({info, actions, media}) => {
    const [pop, setPop] = useState<{kind: PopKind; anchor: HTMLElement} | null>(null);
    const toggle = (kind: PopKind) => (e: React.MouseEvent<HTMLButtonElement>): void => {
        const anchor = e.currentTarget;
        setPop(now => (now?.kind === kind ? null : {kind, anchor}));
    };
    const close = (): void => setPop(null);

    if (media) {
        return (
            <div className="fe-status" role="status">
                {media.map((item, i) => <span key={`${i}:${item}`} className="fe-status-item">{item}</span>)}
            </div>
        );
    }

    const saveText = info.save === 'saving' ? t('保存中…') : info.save === 'error' ? t('未保存') : t('已保存');
    const indentText = info.insertSpaces ? t('空格 {n}', {n: info.tabSize}) : t('制表符 {n}', {n: info.tabSize});
    return (
        <div className="fe-status" role="status">
            <span
                className={`fe-status-item fe-save is-${info.save}`}
                aria-label={saveText}
                title={info.save === 'error' ? info.saveError || saveText : saveText}
            >
                <i className="fe-save-dot" />
                {info.save === 'saved' ? null : <span className="fe-save-text">{saveText}</span>}
            </span>
            {info.peers.length > 0 ? (
                <span className="fe-status-item fe-peers" title={info.peers.map(p => p.name).join('、')}>
                    {info.peers.slice(0, 4).map((p, i) => (
                        <i key={`${i}:${p.name}`} className="fe-peer" style={{background: p.colour}}>
                            {p.name.slice(0, 1)}
                        </i>
                    ))}
                    {info.peers.length > 4 ? <span className="fe-peers-more">+{info.peers.length - 4}</span> : null}
                </span>
            ) : null}
            {info.readOnly ? <span className="fe-status-item is-warn">{t('只读')}</span> : null}
            <span className="fe-status-fill" />
            {info.selected > 0 ? (
                <span className="fe-status-item fe-status-selection">
                    {info.selectedLines > 0
                        ? t('选中 {n} 字，{lines} 行', {n: info.selected, lines: info.selectedLines + 1})
                        : t('选中 {n} 字', {n: info.selected})}
                </span>
            ) : null}
            <span className="fe-status-item fe-status-pos" title={t('行:列')}>{info.line}:{info.column}</span>
            <button type="button" className="fe-status-item fe-status-btn" data-pop="indent" title={t('缩进')} onClick={toggle('indent')}>
                {indentText}
            </button>
            <button type="button" className="fe-status-item fe-status-btn" data-pop="encoding" title={t('编码')} onClick={toggle('encoding')}>
                UTF-8
            </button>
            <button type="button" className="fe-status-item fe-status-btn" data-pop="eol" title={t('换行符')} onClick={toggle('eol')}>
                {info.eol}
            </button>
            <button type="button" className="fe-status-item fe-status-btn" data-pop="language" title={t('语言')} onClick={toggle('language')}>
                {info.language}
            </button>
            {pop ? (
                <Pop anchor={pop.anchor} onClose={close}>
                    {pop.kind === 'encoding' ? (
                        <span className="fe-pop-note">{t('文件一律按 UTF-8 读写。')}</span>
                    ) : null}
                    {pop.kind === 'eol' ? (
                        <span className="fe-pop-note">
                            {t('此文件使用 {eol} 换行符，保存时保持不变。协作中所有人共用同一份，无法修改。', {eol: info.eol})}
                        </span>
                    ) : null}
                    {pop.kind === 'indent' && actions ? (
                        <>
                            <div className="fe-pop-row">
                                <button
                                    type="button"
                                    className={`fe-pop-item${info.insertSpaces ? ' is-on' : ''}`}
                                    onClick={() => actions.setIndent(true, info.tabSize)}
                                >{t('用空格缩进')}</button>
                                <button
                                    type="button"
                                    className={`fe-pop-item${info.insertSpaces ? '' : ' is-on'}`}
                                    onClick={() => actions.setIndent(false, info.tabSize)}
                                >{t('用制表符缩进')}</button>
                            </div>
                            <div className="fe-pop-row">
                                {WIDTHS.map(n => (
                                    <button
                                        type="button"
                                        key={n}
                                        className={`fe-pop-item is-width${info.tabSize === n ? ' is-on' : ''}`}
                                        onClick={() => actions.setIndent(info.insertSpaces, n)}
                                    >{n}</button>
                                ))}
                            </div>
                            <span className="fe-pop-note">{t('仅影响之后的输入，不修改文件内容。')}</span>
                        </>
                    ) : null}
                    {pop.kind === 'language' && actions ? (
                        <LanguageList
                            current={info.languageId}
                            actions={actions}
                            onPick={id => {
                                actions.setLanguage(id);
                                close();
                            }}
                        />
                    ) : null}
                </Pop>
            ) : null}
        </div>
    );
};

export default StatusBar;
