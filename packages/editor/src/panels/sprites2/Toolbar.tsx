import React from 'react';
import {LuChevronDown, LuDices, LuLibrary, LuPlus, LuRows3, LuSearch, LuUpload, LuX} from 'react-icons/lu';
import {addRandomSprite} from '@/libraries';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import type {Explorer} from './useExplorer';

/**
 * 面板顶上的两行：搜索框；「新建」、三个加角色的小按钮，和最右边的「显示密度」。
 *
 * 「新建」打开完整的新建菜单（角色、文件、积木页、文件夹、模块都在第一层），位置按当前焦点行算，
 * 和 Alt+Shift+N 同一条规则；「上传」也按这个位置传（图片是那里的造型 / 背景，见 uploadInto）。
 * 三个小按钮只有图标，说明在 title 里。
 */
const Toolbar: React.FC<{x: Explorer}> = ({x}) => (
    <div className="sp2-bar">
        <label className="sp2-search">
            <LuSearch size={14} />
            <input
                value={x.query}
                placeholder={t('搜索角色或文件')}
                spellCheck={false}
                onChange={e => x.setQuery(e.target.value)}
                onKeyDown={e => {
                    if (e.key === 'Escape' && x.query) {
                        e.stopPropagation();
                        x.setQuery('');
                    }
                }}
            />
            {x.query ? (
                <button
                    type="button"
                    className="sp2-search-clear"
                    title={t('清除')}
                    aria-label={t('清除')}
                    onClick={() => x.setQuery('')}
                ><LuX size={13} /></button>
            ) : null}
        </label>
        <div className="sp2-tools">
            <button
                type="button"
                className="sp2-tool sp2-new"
                title={t('新建')}
                aria-haspopup="menu"
                onClick={e => x.openMenuUnder(e, x.newMenuItems())}
            ><LuPlus size={15} /><span>{t('新建')}</span><LuChevronDown size={13} /></button>
            <span className="sp2-tools-gap" />
            <button
                type="button"
                className="sp2-tool"
                title={t('从库中选择角色')}
                aria-label={t('从库中选择角色')}
                onClick={() => x.setPicking(true)}
            ><LuLibrary size={15} /></button>
            <button
                type="button"
                className="sp2-tool"
                title={t('上传')}
                aria-label={t('上传')}
                onClick={x.uploadHere}
            ><LuUpload size={15} /></button>
            <button
                type="button"
                className="sp2-tool"
                title={t('随机一个角色')}
                aria-label={t('随机一个角色')}
                onClick={() => {
                    addRandomSprite().catch((e: Error) => toast.error(e.message));
                }}
            ><LuDices size={15} /></button>
            <button
                type="button"
                className="sp2-tool"
                title={t('显示选项')}
                aria-label={t('显示选项')}
                aria-haspopup="menu"
                onClick={e => x.openMenuUnder(e, x.densityItems())}
            ><LuRows3 size={15} /></button>
        </div>
    </div>
);

export default Toolbar;
