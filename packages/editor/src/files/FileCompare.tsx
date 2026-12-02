import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {t} from '@/i18n';
import {useThemeRevision} from '@/theme';
import {getFileById, readFileById} from './gandiFiles';
import {getModel} from './fileSession';
import {languageFor, loadMonaco} from './monaco';
import {toLf} from './textDiff';
import {baseOptions} from './editor/options';
import {useEditMenu} from './editor/editMenu';
import {applyFileTheme, MONACO_THEME} from './editor/theme';
import {closeCompare} from './compare';
import './file-compare.css';

/**
 * 两个文件的只读对比（Monaco diffEditor）。整个文件按需加载：不比较的人不会为它多下一个字节。
 * 内容取编辑器里正在改的那一份（还没写回 VM 的字也算），两边各建一个临时 model，关窗时释放。
 */

const textOf = (id: string): string => getModel(id)?.getValue() ?? toLf(readFileById(id));

const FileCompare: React.FC<{left: string; right: string}> = ({left, right}) => {
    const host = useRef<HTMLDivElement>(null);
    const rev = useThemeRevision();
    const [inline, setInline] = useState(false);
    const [ready, setReady] = useState(false);
    const editorRef = useRef<import('monaco-editor').editor.IStandaloneDiffEditor | null>(null);
    const monacoRef = useRef<typeof import('monaco-editor') | null>(null);
    /*
     * 右键菜单要的那份：ref 换了不会重画，菜单的 hook 就拿不到新建的编辑器。
     * 两侧各一张；都是只读的，剪切 / 粘贴由菜单自己按 readOnly 置灰。
     */
    const [diff, setDiff] = useState<import('monaco-editor').editor.IStandaloneDiffEditor | null>(null);
    const leftMenu = useEditMenu(diff?.getOriginalEditor() ?? null);
    const rightMenu = useEditMenu(diff?.getModifiedEditor() ?? null);
    const menuOpen = useRef(false);
    menuOpen.current = Boolean(leftMenu || rightMenu);
    const a = getFileById(left);
    const b = getFileById(right);

    useEffect(() => {
        let dead = false;
        const cleanup: (() => void)[] = [];
        loadMonaco().then(monaco => {
            const fa = getFileById(left);
            const fb = getFileById(right);
            if (dead || !host.current || !fa || !fb) {
                return;
            }
            monacoRef.current = monaco;
            applyFileTheme(monaco);
            const original = monaco.editor.createModel(textOf(left), languageFor(fa.dataFormat, monaco));
            const modified = monaco.editor.createModel(textOf(right), languageFor(fb.dataFormat, monaco));
            const editor = monaco.editor.createDiffEditor(host.current, {
                ...baseOptions(),
                theme: MONACO_THEME,
                readOnly: true,
                originalEditable: false,
                renderSideBySide: true,
                automaticLayout: true,
                renderOverviewRuler: false,
                // 右键 / 长按出的是我们自己的菜单（useEditMenu），Monaco 那张关掉
                contextmenu: false
            });
            editor.setModel({original, modified});
            editorRef.current = editor;
            setDiff(editor);
            cleanup.push(() => {
                setDiff(null);
                editor.setModel(null);
                editor.dispose();
                original.dispose();
                modified.dispose();
            });
            setReady(true);
        });
        return () => {
            dead = true;
            cleanup.forEach(fn => fn());
            editorRef.current = null;
            monacoRef.current = null;
        };
    }, [left, right]);

    useEffect(() => {
        if (monacoRef.current) {
            applyFileTheme(monacoRef.current);
        }
    }, [rev, ready]);
    useEffect(() => {
        editorRef.current?.updateOptions({renderSideBySide: !inline});
    }, [inline, ready]);

    useEffect(() => {
        const key = (e: KeyboardEvent): void => {
            // 右键菜单开着时这一下是关菜单的，别连对比窗一起关掉。
            if (e.key === 'Escape' && !menuOpen.current) {
                e.stopPropagation();
                closeCompare();
            }
        };
        window.addEventListener('keydown', key, true);
        return () => window.removeEventListener('keydown', key, true);
    }, []);

    return createPortal(
        <div className="fcmp-backdrop" onMouseDown={closeCompare}>
            <div className="fcmp" role="dialog" aria-label={t('比较')} onMouseDown={e => e.stopPropagation()}>
                <div className="fcmp-head">
                    <span className="fcmp-name" title={a?.path}>{a?.path ?? ''}</span>
                    <span className="fcmp-sep" aria-hidden>↔</span>
                    <span className="fcmp-name" title={b?.path}>{b?.path ?? ''}</span>
                    <span className="fcmp-fill" />
                    <button type="button" className={`fcmp-btn${inline ? '' : ' is-on'}`} onClick={() => setInline(false)}>
                        {t('并排')}
                    </button>
                    <button type="button" className={`fcmp-btn${inline ? ' is-on' : ''}`} onClick={() => setInline(true)}>
                        {t('内联')}
                    </button>
                    <button type="button" className="fcmp-btn" title={t('关闭')} onClick={closeCompare}>×</button>
                </div>
                <div className="fcmp-body" ref={host} />
                {!ready ? <div className="fcmp-loading">{t('正在加载编辑器…')}</div> : null}
                {leftMenu}
                {rightMenu}
            </div>
        </div>,
        document.body
    );
};

export default FileCompare;
