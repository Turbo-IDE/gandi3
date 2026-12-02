import React, {useEffect, useRef, useState} from 'react';
import {
    forgetPlugin, installPlugin, installPluginFile, isBuiltinOn, isFileSource, listPlugins, onPluginsChanged,
    savedPlugins, setBuiltinOn
} from './loader';
import {BUILTIN_PLUGINS} from './builtin';
import {listSettingGroups, onRegistryChanged} from './registry';
import type {PluginSetting} from './types';
import {t} from '@/i18n';
import {workshopListURL} from '@/ui/workshop';
import {LuArrowUpRight} from 'react-icons/lu';

/**
 * 设置里的「插件」那一页。
 *
 * 上半截管装卸：填一个地址或者选一个本机的 .js 文件装进来，列出本机记着的那些（下次打开自动装）。
 * 下半截是插件自己注册的设置项 ——
 * 它们跟内置设置混在一页里没有意义（用户是按插件找的），所以按插件分组列。
 */

const settingsKey = (pluginId: string): string => `gandi3.plugin.${pluginId}`;

/** 插件设置存在自己的那份 localStorage 里，跟加载器约定一致。 */
const readValue = (pluginId: string, key: string): unknown => {
    try {
        const raw = window.localStorage.getItem(settingsKey(pluginId));
        return raw ? (JSON.parse(raw) as Record<string, unknown>)[key] : undefined;
    } catch {
        return undefined;
    }
};

const writeValue = (pluginId: string, key: string, value: unknown): void => {
    try {
        const raw = window.localStorage.getItem(settingsKey(pluginId));
        const data = raw ? JSON.parse(raw) : {};
        data[key] = value;
        window.localStorage.setItem(settingsKey(pluginId), JSON.stringify(data));
    } catch {
        // 存不下就这次生效、下次回到默认，不该拦住别的。
    }
};

const Field: React.FC<{pluginId: string; item: PluginSetting}> = ({pluginId, item}) => {
    const [value, setValue] = useState(() => {
        const saved = readValue(pluginId, item.key);
        return saved === undefined ? item.value : saved;
    });
    const change = (next: string | number | boolean): void => {
        setValue(next);
        writeValue(pluginId, item.key, next);
        try {
            item.onChange?.(next);
        } catch (err) {
            console.error('[plugins] 设置项出错', item.key, err);
        }
    };

    if (item.type === 'switch') {
        /*
         * 用设置页自己那个 .settings-toggle，别另造一个。
         *
         * 我原来写了个 .settings-switch，关着的时候底色是 --g-surface-3 —— 浅色主题
         * 下那个颜色跟白底几乎一样，看上去就是「这一行没有开关」。内置那个用的是
         * --g-line-strong，关着也看得见，而且滑块有动画。
         */
        return (
            <button
                type="button"
                className={`settings-toggle${value ? ' is-on' : ''}`}
                aria-pressed={Boolean(value)}
                onClick={() => change(!value)}
            ><span /></button>
        );
    }
    if (item.type === 'select') {
        return (
            <select
                className="settings-select"
                value={String(value ?? '')}
                onChange={e => change(e.target.value)}
            >
                {(item.options ?? []).map(o => (
                    <option key={String(o.value)} value={String(o.value)}>{o.label}</option>
                ))}
            </select>
        );
    }
    return (
        <input
            className="settings-input"
            type={item.type === 'number' ? 'number' : 'text'}
            value={String(value ?? '')}
            onChange={e => change(
                item.type === 'number' ? Number(e.target.value) : e.target.value
            )}
        />
    );
};

const PluginSettings: React.FC = () => {
    const [, bump] = useState(0);
    const [url, setUrl] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const picker = useRef<HTMLInputElement>(null);

    useEffect(() => onPluginsChanged(() => bump(n => n + 1)), []);
    useEffect(() => onRegistryChanged(() => bump(n => n + 1)), []);

    const add = async (): Promise<void> => {
        const target = url.trim();
        if (!target) {
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await installPlugin(target);
            setUrl('');
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const addFile = async (file: File | undefined): Promise<void> => {
        if (!file) {
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await installPluginFile(file);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    };

    /*
     * 「我的插件」列的是本机列表（地址装的、文件装的），每条标上这次装上没有。
     *
     * 内置的也在 listPlugins 里，但上面已经单独列过，也不该有「移除」；宿主给的插件归宿主管；
     * 引擎扩展（光照 / 物理 / 粒子）装的时候也借这条路登记（engine/hook.ts），它们是作品的扩展，不是插件。
     * 调试台临时送进来的那种不在本机列表里，装着的时候也列出来，好卸掉。
     */
    const live = listPlugins().filter(p => !/^(builtin|host|engine):/.test(p.url));
    const saved = savedPlugins();
    const plugins = [
        ...saved.map(entry => {
            const row = live.find(p => p.url === entry.url);
            return {
                key: entry.url,
                name: row?.name ?? entry.name ?? entry.fileName ?? entry.url,
                description: row?.description,
                source: isFileSource(entry.url) ? t('本机文件 · {name}', {name: entry.fileName ?? ''}) : entry.url,
                error: row ? undefined : entry.error ?? t('未安装'),
                url: entry.url
            };
        }),
        ...live.filter(p => !saved.some(entry => entry.url === p.url)).map(p => ({
            key: p.url, name: p.name, description: p.description, source: p.url, error: undefined, url: p.url
        }))
    ];

    return (
        <>
            {/*
              * 内置的排在最前面。
              *
              * 这些跟编辑器一起发版，不用填地址也不用连网，开关一下就行 —— 大部分
              * 人只会用到这一段，把「填网址装外部插件」摆在前面是本末倒置。
              */}
            <div className="settings-group">{t('内置插件')}</div>
            {BUILTIN_PLUGINS.filter(p => !p.core).map(p => (
                <div className="settings-row" key={p.id}>
                    <div className="settings-row-label">
                        {p.name}
                        {p.description
                            ? <div className="settings-row-hint">{p.description}</div>
                            : null}
                    </div>
                    <button
                        type="button"
                        className={`settings-toggle${isBuiltinOn(p.id) ? ' is-on' : ''}`}
                        aria-pressed={isBuiltinOn(p.id)}
                        onClick={() => setBuiltinOn(p.id, !isBuiltinOn(p.id))}
                    ><span /></button>
                </div>
            ))}

            <div className="settings-group">{t('安装插件')}</div>
            <div className="plugin-add">
                <input
                    className="settings-input"
                    placeholder={t('插件的网址，例如 https://…/my-plugin.js')}
                    value={url}
                    onChange={e => setUrl(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Enter') {
                            void add();
                        }
                    }}
                />
                <button
                    type="button"
                    className="settings-button"
                    disabled={busy || !url.trim()}
                    onClick={() => void add()}
                >{busy ? t('正在加载…') : t('安装')}</button>
                <button
                    type="button"
                    className="settings-button is-quiet"
                    disabled={busy}
                    onClick={() => picker.current?.click()}
                >{t('选择文件…')}</button>
                <input
                    ref={picker}
                    type="file"
                    accept=".js,.mjs,text/javascript"
                    hidden
                    onChange={e => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        void addFile(file);
                    }}
                />
            </div>
            {error ? <p className="plugin-error">{error}</p> : null}
            <p className="settings-hint">
                {t('插件是在编辑器中运行的代码，安装前请确认来源可信。已安装的插件将保存在本机，下次打开编辑器时自动加载。')}
            </p>
            <a className="plugin-more" href={workshopListURL('plugin')} target="_blank" rel="noopener noreferrer">
                {t('获取更多插件')}
                <LuArrowUpRight aria-hidden="true" />
            </a>

            <div className="settings-group">{t('我的插件（{length}）', {length: plugins.length})}</div>
            {plugins.length === 0
                ? <p className="settings-hint">{t('尚未安装插件。')}</p>
                : plugins.map(p => (
                    <div className={`plugin-row${p.error ? ' is-failed' : ''}`} key={p.key}>
                        <div className="plugin-row-main">
                            <div className="plugin-row-name">{p.name}</div>
                            {p.description
                                ? <div className="plugin-row-desc">{p.description}</div>
                                : null}
                            <div className="plugin-row-url" title={p.source}>{p.source}</div>
                            {p.error ? <div className="plugin-row-error">{p.error}</div> : null}
                        </div>
                        <button
                            type="button"
                            className="settings-button is-quiet"
                            onClick={() => forgetPlugin(p.url)}
                        >{p.error ? t('移除') : t('卸载')}</button>
                    </div>
                ))}

        </>
    );
};

/** 设置左栏「插件」下面的一项：一个注册了设置的插件一页（照 Gandi 2）。 */
export interface PluginPage {
    id: `plugin:${string}`;
    pluginId: string;
    label: string;
}

/**
 * 注册了设置的插件，一个一页，按注册的先后。插件关掉、卸掉，它的那一页跟着没。
 *
 * 跟「插件」那页分开：那页管的是「装不装、开不开」，这些页管的是「装上之后怎么调」；
 * 名字取插件自己的名字，用户是按插件找的。
 */
export const usePluginPages = (): PluginPage[] => {
    const [, bump] = useState(0);
    useEffect(() => onRegistryChanged(() => bump(n => n + 1)), []);
    useEffect(() => onPluginsChanged(() => bump(n => n + 1)), []);
    const names = new Map(listPlugins().map(plugin => [plugin.id, plugin.name]));
    const pages: PluginPage[] = [];
    for (const group of listSettingGroups()) {
        if (pages.some(page => page.pluginId === group.pluginId)) continue;
        // 引擎扩展这类不在插件表里的，用它注册时给的组名
        pages.push({id: `plugin:${group.pluginId}`, pluginId: group.pluginId,
            label: names.get(group.pluginId) ?? group.title});
    }
    return pages;
};

/** 一个插件（不给就是全部）注册的设置项。 */
export const PluginOptions: React.FC<{pluginId?: string}> = ({pluginId}) => {
    const [, bump] = useState(0);
    useEffect(() => onRegistryChanged(() => bump(n => n + 1)), []);
    useEffect(() => onPluginsChanged(() => bump(n => n + 1)), []);

    const groups = listSettingGroups().filter(group => !pluginId || group.pluginId === pluginId);
    if (groups.length === 0) {
        return (
            <p className="settings-empty">
                {t('暂无可调选项。')}<br />
                {t('插件安装并启用后，其设置将显示在这里。')}
            </p>
        );
    }
    return (
        <>
            {groups.map(group => (
                <React.Fragment key={`${group.pluginId}/${group.title}`}>
                    <div className="settings-group">{group.title}</div>
                    {group.settings.map(item => (
                        <div className="settings-row" key={item.key}>
                            <div className="settings-row-label">
                                {/* 插件自己的设置项名在它的顶层表里（tm 标记过），在这里翻。 */}
                                {t(item.label)}
                                {item.hint
                                    ? <div className="settings-row-hint">{item.hint}</div>
                                    : null}
                            </div>
                            <Field pluginId={group.pluginId} item={item} />
                        </div>
                    ))}
                </React.Fragment>
            ))}
        </>
    );
};

export default PluginSettings;
