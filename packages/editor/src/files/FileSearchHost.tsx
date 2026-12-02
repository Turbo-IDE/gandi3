import React, {Suspense, useEffect, useState} from 'react';
import {comboFor, comboOf, registerCommand} from '@/ui/keymap';
import {selectedSearchText} from './gotoRequest';

/**
 * 「在文件中搜索」的入口：认领快捷键、在需要时才去取对话框。挂在 App 里，自己不画东西。
 *
 * 全局键盘派发器在打字时让开（Monaco 里也算打字），而编辑器里正是最常按它的地方，
 * 所以对 Monaco 另接一份：按下时拿编辑器里选中的那个词预填。
 */

const FileSearchDialog = React.lazy(() => import('./FileSearchDialog'));

const COMMAND = 'files.searchInFiles';

const FileSearchHost: React.FC = () => {
    const [open, setOpen] = useState<{prefill: string; n: number} | null>(null);

    useEffect(() => {
        const show = (prefill: string): void => setOpen(now => ({prefill, n: (now?.n ?? 0) + 1}));
        const off = registerCommand(COMMAND, () => show(''));
        const onKey = (e: KeyboardEvent): void => {
            if (!(e.target as HTMLElement | null)?.closest?.('.monaco-editor')) {
                return;
            }
            const combo = comboOf(e);
            if (combo && combo === comboFor(COMMAND)) {
                e.preventDefault();
                e.stopPropagation();
                show(selectedSearchText());
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => {
            off();
            window.removeEventListener('keydown', onKey, true);
        };
    }, []);

    return open ? (
        <Suspense fallback={null}>
            <FileSearchDialog key={open.n} prefill={open.prefill} onClose={() => setOpen(null)} />
        </Suspense>
    ) : null;
};

export default FileSearchHost;
