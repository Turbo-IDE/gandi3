import React, {useEffect, useRef, useSyncExternalStore} from 'react';
import BlocksPanel from './BlocksPanel';
import FileEditor from '@/files/FileEditor';
import {currentFileOf, onCurrentFileChanged} from '@/files/currentFile';
import {noteFileFocus, useFollowView} from '@/files/followView';
import CodeModeHost from '@/codemode/CodeModeHost';
import {dismissBlocklyChaff} from '@/ui/blocklyChaff';
import {useViewMode, workspacePanelId} from '@/codemode/viewMode';
import './workspace-host.css';

/**
 * 工作区面板的外壳：积木视图、（跟随窗口里单击了文件时的）文件视图、（实验功能「代码模式」切过去的）代码视图，三选一显示。
 *
 * 积木视图**一直挂着**，另外两种盖在它上面，积木那层只是 `visibility: hidden`：
 * `display: none` 会让工作区被量成 0×0，视口剔除就把整个角色的积木从文档里摘光，
 * 变回来要重新装一遍（BlocksPanel 的 ResizeObserver 为这个躲过的就是同一个坑）。
 * `visibility: hidden` 不改布局，尺寸照旧，所以变回积木是原样、视口和滚动都还在。
 *
 * 只有跟随窗口（`blocks`，没钉角色）受文件视图影响；钉在某个角色 / 积木页上的工作区
 * （`blocks@t`、`blocks#f@t`）不会变成文件 —— 钉住就是为了不被单击换掉。
 *
 * 积木 / 代码每个窗口各自切（`codemode/viewMode`，按面板 id 记）；文件视图在的时候它说了算，文件一关回到原来那种。
 */
const WorkspaceHost: React.FC<{
    targetId: string | null;
    fileId: string | null;
    /** 这是不是跟随窗口（面板 id 没带角色）。 */
    following: boolean;
}> = ({targetId, fileId, following}) => {
    const view = useFollowView();
    const showFile = following && !fileId && view.kind === 'file';
    const panelId = workspacePanelId(targetId, fileId, following);
    const showCode = useViewMode(panelId) === 'code' && !showFile && Boolean(targetId);
    // 没钉页的窗口跟着这个角色当前打开的那一页（和 BlocksPanel 里是同一个来源）
    const followedPage = useSyncExternalStore(onCurrentFileChanged, () => (targetId ? currentFileOf(targetId) : ''));
    const host = useRef<HTMLDivElement>(null);
    const blocks = useRef<HTMLDivElement>(null);
    const covered = showFile || showCode;
    /*
     * 积木视图被文件 / 代码视图盖住时，它上面开着的输入框、下拉、候选积木、拾色器要收掉。
     * 积木那层只是 visibility: hidden，尺寸没变，BlocksPanel 的「面板被量成 0」那条收起
     * 路径不会触发；它们又挂在 document 上，会一直浮在代码编辑器上面。
     */
    useEffect(() => {
        if (covered) {
            dismissBlocklyChaff();
        }
    }, [covered]);
    return (
        <div className="ws-host" ref={host}>
            <div className={`ws-blocks${covered ? ' is-covered' : ''}`} aria-hidden={covered || undefined} ref={blocks}>
                <BlocksPanel targetId={targetId} fileId={fileId} covered={covered} />
            </div>
            <CodeModeHost
                panelId={panelId}
                targetId={targetId}
                pageId={fileId ?? followedPage}
                covered={showFile}
                host={host}
                blocks={blocks}
            />
            {showFile && view.kind === 'file' ? (
                <div className="ws-file">
                    {/* 不加 key：换文件是换 model，视图和 Monaco 都留着。 */}
                    <FileEditor
                        fileId={view.fileId}
                        preview
                        onFocusEditor={() => noteFileFocus(view.fileId, 'follow')}
                    />
                </div>
            ) : null}
        </div>
    );
};

export default WorkspaceHost;
