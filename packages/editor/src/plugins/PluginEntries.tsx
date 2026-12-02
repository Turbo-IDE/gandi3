import React, {useEffect, useRef, useState} from 'react';
import {useDock} from '@/dock/DockContext';
import {panelsIn} from '@/dock/model';
import {listEntries, onRegistryChanged} from './registry';
import {installDevBridge, restorePlugins, restoreHostPlugins} from './loader';
import './entries.css';
import {mountEngineHook} from '@/engine/hook';
import {engine} from '@/vm/engine';
import {hookRuntime} from '@/engine/objects';
import {mountExtensionHost} from '@/extensions/hostEvents';
import {mountUndoNotice} from '@/blocks/undoNotice';
import {bindPluginHost, notifyPluginLayout} from './host';

/**
 * 顶栏的第三个分区：插件注册进来的入口。
 *
 * 一个插件能注册好几个入口，装几个插件就更不好说了，所以这一格宽度封顶、内部横向
 * 滚动。滚轮直接横着滚，不用按 Shift —— 这一条窄带子里竖着滚没有任何意义，把
 * deltaY 转成横向反而是唯一说得通的做法。
 *
 * 一个入口都没有时整块不画，免得顶栏上多一条空白的分隔线。
 */
const PluginEntries: React.FC = () => {
    const [, bump] = useState(0);
    const strip = useRef<HTMLDivElement>(null);
    const dock = useDock();

    useEffect(() => onRegistryChanged(() => bump(n => n + 1)), []);

    /*
     * 插件要打开自己的面板，得有人替它跟 dock 说话。
     *
     * 加载器在 React 之外（一个 script 标签），拿不到 dock 的 context，所以在这儿
     * 留一个口子给它。挂在这个组件上是因为它就在 DockProvider 里面，而且顶栏一直
     * 在场 —— 不会出现「插件想开面板但没人接」的时候。
     */
    const openRef = useRef(dock);
    openRef.current = dock;
    useEffect(() => bindPluginHost(() => openRef.current), []);
    useEffect(() => notifyPluginLayout(), [dock.layout, dock.panels, dock.followLocked]);
    useEffect(() => {
        const w = window as unknown as {
            __gandi3OpenPluginPanel?: (panel: string, floating: boolean) => void;
        };
        /*
         * 关掉插件的面板 —— 卸载时用。
         *
         * 面板 id 留在布局里而插件已经走了，dock 那边会画一句「这个插件不在了」。
         * 那是给「上次装过这次没装上」准备的；主动卸载时该把它一并收走。
         */
        (w as unknown as {__gandi3ClosePluginPanels?: (prefix: string) => void})
            .__gandi3ClosePluginPanels = prefix => {
                for (const id of panelsIn(openRef.current.layout)) {
                    if (id.startsWith(prefix)) {
                        openRef.current.close(id);
                    }
                }
            };
        // 引擎扩展要「停在造型旁边」这种落位，走 dock 的 openBeside
        (w as unknown as {__gandi3OpenBeside?: (panel: string, beside: string, opts?: {activate?: boolean}) => void})
            .__gandi3OpenBeside = (panel, beside, opts) => openRef.current.openBeside(panel, beside, opts);
        // 地图积木栏的「打开地图编辑器」按钮（scratch-vm 的 gandi_tilemap 发的事件）
        const openTilemap = (): void => openRef.current.openBeside('tilemap', 'blocks', {activate: true});
        engine.vm.runtime.on('GANDI_TILEMAP_OPEN', openTilemap);
        const unhookEngine = mountEngineHook();
        // 扩展按钮要宿主干的活（开终端、TrackMaster 的轨迹编辑器）
        const unhookExtensionHost = mountExtensionHost(() => openRef.current);
        // 撤销改到视野外时的提示，「定位」要借 dock 开面板
        const unhookUndoNotice = mountUndoNotice(() => openRef.current);
        hookRuntime();
        w.__gandi3OpenPluginPanel = (panel, floating) => {
            if (floating) {
                const width = 360;
                const height = 420;
                openRef.current.float(panel, {
                    x: Math.max(24, Math.round((window.innerWidth - width) / 2)),
                    y: 120,
                    width,
                    height
                });
            } else {
                openRef.current.open(panel);
            }
        };
        return () => {
            engine.vm.runtime.off('GANDI_TILEMAP_OPEN', openTilemap);
            unhookEngine();
            unhookExtensionHost();
            unhookUndoNotice();
            delete (w as unknown as {__gandi3OpenBeside?: unknown}).__gandi3OpenBeside;
            delete w.__gandi3OpenPluginPanel;
            delete (w as unknown as {__gandi3ClosePluginPanels?: unknown})
                .__gandi3ClosePluginPanels;
        };
    }, []);

    /*
     * 上次装过的插件，开编辑器时装回来。
     *
     * 放在这里而不是 App：这个口子（上面那个）得先备好，插件 setup 里立刻要开面板
     * 也不会扑空。
     */
    useEffect(() => {
        void restorePlugins();
    }, []);

    // 宿主管的插件另走一条：不进本机记录，宿主列表变了整批重装。
    useEffect(() => restoreHostPlugins(), []);

    // 插件仓库的调试台靠它把正在写的插件送进来，见 loader 里的说明。
    useEffect(() => installDevBridge(), []);

    useEffect(() => {
        const el = strip.current;
        if (!el) {
            return;
        }
        /*
         * 竖着滚也当横着滚。
         *
         * 非 passive 才能 preventDefault —— 不拦的话页面会跟着滚一下。React 的
         * onWheel 挂上去是 passive 的，所以这里自己 addEventListener。
         */
        const onWheel = (e: WheelEvent): void => {
            const by = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
            if (!by) {
                return;
            }
            // 已经滚到头了就把事件让出去，别把外面的滚动也一起吃掉。
            const max = el.scrollWidth - el.clientWidth;
            if (max <= 0) {
                return;
            }
            const next = el.scrollLeft + by;
            if ((by < 0 && el.scrollLeft <= 0) || (by > 0 && el.scrollLeft >= max)) {
                return;
            }
            e.preventDefault();
            el.scrollLeft = next;
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
    }, []);

    const entries = listEntries();
    if (entries.length === 0) {
        return null;
    }

    return (
        <>
            <span className="pb-divider" />
            <div className="pb-plugins" ref={strip}>
                {entries.map(entry => (
                    <button
                        key={`${entry.pluginId}/${entry.id}`}
                        type="button"
                        className="pb-item"
                        title={entry.label}
                        aria-label={entry.label}
                        onClick={() => {
                            try {
                                entry.onClick();
                            } catch (err) {
                                // 插件自己点崩了，不该把顶栏一起带走。
                                console.error('[plugins] 入口出错', entry.label, err);
                            }
                        }}
                    >
                        {entry.icon
                            ? <span
                                className="pb-plugin-icon"
                                // 图标是插件给的一段 SVG。它跟插件代码本来就同源 ——
                                // 那段代码已经在页面里随便跑了，图标不是新的攻击面。
                                dangerouslySetInnerHTML={{__html: entry.icon}}
                            />
                            : <span className="pb-plugin-text">
                                {entry.label.slice(0, 1)}
                            </span>}
                    </button>
                ))}
            </div>
        </>
    );
};

export default PluginEntries;
