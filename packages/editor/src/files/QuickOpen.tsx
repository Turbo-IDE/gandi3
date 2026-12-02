import React, {useEffect, useState} from 'react';
import FilePicker, {allCodeFiles, allFiles, PickItem} from './FilePicker';
import {setCurrentFile} from './currentFile';
import {openPinnedFile} from './followView';
import {getFileById} from './gandiFiles';
import {noteOpened, readRecent} from './recentFiles';
import {engine} from '@/vm/engine';
import {registerCommand} from '@/ui/keymap';
import {t} from '@/i18n';

/**
 * Go to a file, from anywhere: Ctrl+P.
 *
 * The list is every file of the project -- the sprites' block pages and the code
 * files (JSON, scripts, shaders…) -- most recently opened first, filtered as you
 * type.  Picking a block page opens its workspace, which is the same panel the
 * sprite tree would have opened; picking a code file opens it as a tab of its own
 * (Enter is "open for real", the way a code editor's quick open is), or just
 * brings it forward if it is already open.
 */

// 别处（角色树、搜索跳转）从这里取 noteOpened，位置换了也不用改它们。
export {noteOpened};

const QuickOpen: React.FC = () => {
    const [open, setOpen] = useState(false);

    // 键位归设置里那张表管（出厂是 Ctrl + P）；浏览器自己的打印对话框不是这里想要的，
    // 拦截在 installKeymap 里一并做了。
    useEffect(() => registerCommand('files.quickOpen', () => setOpen(current => !current)), []);

    if (!open) {
        return null;
    }

    const recent = readRecent();
    const rank = (item: PickItem): number => {
        // 代码文件记「最近」时用的是它所属的角色（根目录是空串），列表项里的 targetId 一律是空的：按文件自己的 owner 对。
        const owner = item.kind === 'code' ? (getFileById(item.fileId)?.owner ?? '') : item.targetId;
        const at = recent.indexOf(`${owner} ${item.fileId}`);
        return at === -1 ? recent.length : at;
    };
    // 同样「最近」的（都没打开过）积木页在前、代码文件在后；排序是稳定的。
    const items = [...allFiles(), ...allCodeFiles()].sort((a, b) => rank(a) - rank(b));

    return (
        <FilePicker
            title={t('转到文件')}
            items={items}
            empty={t('没有匹配的文件')}
            onPick={item => {
                setOpen(false);
                if (item.kind === 'code') {
                    openPinnedFile(item.fileId);
                    return;
                }
                // Switches the workspace over rather than opening another one,
                // the same as picking the file in the explorer.
                noteOpened(item.targetId, item.fileId);
                setCurrentFile(item.targetId, item.fileId);
                engine.setEditingTarget(item.targetId);
            }}
            onCancel={() => setOpen(false)}
        />
    );
};

export default QuickOpen;
