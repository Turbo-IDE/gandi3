import React, {useMemo, useState} from 'react';
import {createPortal} from 'react-dom';
import {useExtensionLibrary} from '@/extensions/library';
import {setSetting, useSettings} from '@/settings';
import {t} from '@/i18n';

/**
 * 设置里「新作品预装扩展」那一项：一颗按钮显示选了几个，点开选择框。
 *
 * 列表直接用扩展库的数据（extensions/library），所以官方扩展、已从网址装过的社区扩展都能选；
 * 官方扩展要等服务表拉回来，拉不回来时列表只有内置的，已选的 id 仍然保留并单列出来。
 * 只存 id：装的时候由 engine.installPreinstalledExtensions 去扩展库里按 id 找。
 */
const Picker: React.FC<{onClose: () => void}> = ({onClose}) => {
    const settings = useSettings();
    const library = useExtensionLibrary();
    const [query, setQuery] = useState('');
    const chosen = new Set(settings.newProjectExtensions);

    // 当前作品里已经装了的排在前面（创作者多半是在自己的作品里设这一项），其余保持扩展库的顺序。
    const entries = useMemo(() => {
        const all = library.entries.filter(e => !e.promptForUrl && e.id);
        return [...all.filter(e => library.loaded.has(e.id)), ...all.filter(e => !library.loaded.has(e.id))];
    }, [library.entries, library.loaded]);
    const known = new Set(entries.map(e => e.id));
    const missing = settings.newProjectExtensions.filter(id => !known.has(id));
    const q = query.trim().toLowerCase();
    const shown = q ? entries.filter(e =>
        t(e.name).toLowerCase().includes(q) || e.id.toLowerCase().includes(q)) : entries;

    const toggle = (id: string): void => {
        setSetting('newProjectExtensions', chosen.has(id) ?
            settings.newProjectExtensions.filter(x => x !== id) :
            [...settings.newProjectExtensions, id]);
    };

    return createPortal(
        <div className="preinstall-backdrop" onMouseDown={onClose}>
            <div
                className="preinstall"
                role="dialog"
                aria-label={t('新作品预装扩展')}
                onMouseDown={e => e.stopPropagation()}
                onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}
            >
                <div className="preinstall-head">{t('新作品预装扩展')}</div>
                <div className="preinstall-note">{t('仅在新建作品时安装，打开已有作品不受影响')}</div>
                <input
                    className="preinstall-search"
                    value={query}
                    placeholder={t('搜索扩展')}
                    aria-label={t('搜索扩展')}
                    onChange={e => setQuery(e.target.value)}
                    // eslint-disable-next-line jsx-a11y/no-autofocus
                    autoFocus
                />
                <div className="preinstall-list">
                    {missing.map(id => (
                        <label key={id} className="preinstall-item is-missing">
                            <input type="checkbox" checked onChange={() => toggle(id)} />
                            <span className="preinstall-name">{id}</span>
                            <span className="preinstall-tag">{t('扩展库中暂未找到')}</span>
                        </label>
                    ))}
                    {shown.map(e => (
                        <label key={e.id} className="preinstall-item">
                            <input type="checkbox" checked={chosen.has(e.id)} onChange={() => toggle(e.id)} />
                            <img src={e.insetIconURL ?? e.iconURL} alt="" className="preinstall-icon" />
                            <span className="preinstall-name">{t(e.name)}</span>
                        </label>
                    ))}
                    {!shown.length && <div className="preinstall-empty">{t('没有匹配的扩展')}</div>}
                </div>
                <div className="preinstall-foot">
                    <button type="button" className="settings-select" onClick={onClose}>{t('完成')}</button>
                </div>
            </div>
        </div>,
        document.body
    );
};

const PreinstallExtensions: React.FC = () => {
    const settings = useSettings();
    const [open, setOpen] = useState(false);
    const n = settings.newProjectExtensions.length;
    return (
        <>
            <button type="button" className="settings-select" onClick={() => setOpen(true)}>
                <span className="settings-select-value">{n ? t('已选 {n} 个', {n}) : t('未选择')}</span>
                <span className="settings-select-caret" aria-hidden>›</span>
            </button>
            {open && <Picker onClose={() => setOpen(false)} />}
        </>
    );
};

export default PreinstallExtensions;
