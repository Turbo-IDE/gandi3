import React, {useCallback, useEffect, useState} from 'react';
import {engine} from '@/vm/engine';
import {toast} from '@/ui/toast';
import {useTargets} from '@/vm/useTargets';
import DisabledOverlay from './DisabledOverlay';
import CloudBackpack from './backpack/CloudBackpack';
import {cloudBackpack} from './backpack/service';
import './apps.css';
import {t as i18nT} from '@/i18n';
import {allowTakeOut} from '@/client/sourcePolicy';

/**
 * 背包。
 *
 * 把角色存起来，在作品之间搬。2.0 的「云背包」是存在服务器上的，这里存在浏览
 * 器里 —— 没有服务器就把这件事做成本地的，而不是留一个要登录才能用的空壳。
 *
 * 存的是 .sprite3 的字节。这是 Scratch 自己的角色打包格式，VM 两头都认（
 * exportSprite / addSprite），所以背包里的东西和「导出角色到文件」是同一种东
 * 西 —— 拖到别的编辑器里也能用，不是这个编辑器私有的格式。
 */

const KEY = 'gandi3.backpack';

interface Item {
    id: string;
    name: string;
    /** .sprite3 的内容，base64。 */
    data: string;
    /** 缩略图，data URI；没有就不显示。 */
    thumb: string | null;
    at: number;
    size: number;
}

const read = (): Item[] => {
    try {
        return JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    } catch {
        return [];
    }
};

const write = (items: Item[]): void => {
    try {
        window.localStorage.setItem(KEY, JSON.stringify(items));
    } catch {
        /*
         * localStorage 满了。
         *
         * 一个角色带几张造型就能有好几兆，而 localStorage 通常只有 5 到 10
         * 兆 —— 这不是异常情况，是这个功能的正常边界，所以要说清楚而不是静默
         * 失败。
         */
        toast.warn('背包放不下了，先删掉几个再存');
    }
};

const bytesOf = (base64: string): number => Math.floor(base64.length * 0.75);

const sizeText = (bytes: number): string => (bytes < 1024 * 1024
    ? `${Math.round(bytes / 1024)} KB`
    : `${(bytes / 1048576).toFixed(1)} MB`);

const BackpackInner: React.FC = () => {
    const [items, setItems] = useState<Item[]>(() => read());
    const {targets, editingTargetId} = useTargets();
    const current = targets.find(t => t.id === editingTargetId && !t.isStage);

    useEffect(() => {
        write(items);
    }, [items]);

    const put = useCallback(async () => {
        if (!allowTakeOut()) {
            return;
        }
        if (!current) {
            toast.warn('先选一个角色');
            return;
        }
        try {
            const blob: Blob = await engine.vm.exportSprite(current.id);
            const buffer = await blob.arrayBuffer();
            // 一次转完；分块拼 base64 在几兆的角色上比一次转还慢。
            const bytes = new Uint8Array(buffer);
            let binary = '';
            for (let i = 0; i < bytes.length; i += 8192) {
                binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
            }
            const data = window.btoa(binary);
            // 缩略图直接用角色列表已经算好的那张，别再解一次资源。
            setItems(now => [{
                id: `${Date.now()}`,
                name: current.name,
                data,
                thumb: current.costumeUrl ?? null,
                at: Date.now(),
                size: bytesOf(data)
            }, ...now]);
            toast.info(`「${current.name}」放进背包了`);
        } catch (err) {
            toast.warn(`放不进去：${(err as Error).message}`);
        }
    }, [current]);

    const take = useCallback(async (item: Item) => {
        try {
            const binary = window.atob(item.data);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            await engine.vm.addSprite(bytes.buffer);
            toast.info(`「${item.name}」加进来了`);
        } catch (err) {
            toast.warn(`加不进来：${(err as Error).message}`);
        }
    }, []);

    const total = items.reduce((n, item) => n + item.size, 0);

    return (
        <div className="app-panel">
            <header className="app-head">
                <div>
                    <h2>{i18nT('背包')}</h2>
                    <p>
                        {items.length
                            ? i18nT('保存在本机 · 共 {size}', {size: sizeText(total)})
                            : i18nT('保存在本机')}
                    </p>
                </div>
                <button
                    type="button"
                    className="app-button"
                    disabled={!current}
                    title={current ? i18nT('将「{name}」添加到背包', {name: current.name}) : i18nT('请先选择角色')}
                    onClick={put}
                >{i18nT('放当前角色进去')}</button>
            </header>

            <div className="app-scroll">
                {items.length === 0 ? (
                    <div className="app-empty">
                        <span className="app-empty-icon">🎒</span>
                        <p>{i18nT('背包为空。')}</p>
                        <p className="app-empty-hint">
                            {i18nT('将角色放入背包后，可在其他作品中取出使用。 背包中保存的是标准 .sprite3 文件，其他 Scratch 编辑器也可读取。')}
                        </p>
                    </div>
                ) : (
                    <div className="bp-grid">
                        {items.map(item => (
                            <div key={item.id} className="bp-item">
                                <button
                                    type="button"
                                    className="bp-thumb"
                                    title={i18nT('将「{name}」添加到当前作品', {name: item.name})}
                                    onClick={() => take(item)}
                                >
                                    {item.thumb ? (
                                        <img src={item.thumb} alt="" />
                                    ) : (
                                        <span className="bp-noimg">🎭</span>
                                    )}
                                </button>
                                <span className="bp-name" title={item.name}>
                                    {item.name}
                                </span>
                                <span className="bp-size">{sizeText(item.size)}</span>
                                <button
                                    type="button"
                                    className="bp-remove"
                                    title={i18nT('从背包中移除')}
                                    onClick={() => {
                                        setItems(now => now.filter(i => i.id !== item.id));
                                    }}
                                >×</button>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
};

/** 宿主给了云背包就用它（跟着账号走）；没给就是本机的背包，眼下还罩着「开发中」。 */
const BackpackPanel: React.FC = () => {
    const host = cloudBackpack();
    if (host) {
        return <CloudBackpack host={host} />;
    }
    return (
        <DisabledOverlay label={i18nT('云背包开发中')}>
            <BackpackInner />
        </DisabledOverlay>
    );
};

export default BackpackPanel;
