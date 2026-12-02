import React from 'react';
import {createRoot} from 'react-dom/client';
import ChoiceDialog, {DialogChoice} from './ChoiceDialog';

/**
 * 在 React 树外面问一个几选一的问题。
 *
 * 给 `src/vm/upload.ts` 这种没有组件、只有一个 async 函数的地方用：挂一棵一次性的
 * 小树到 body 上，选完就拆掉、把 key 交回来。同一时刻只会有一个（上传是逐个文件
 * 排队处理的），所以不用排队。
 */
export const askChoice = (
    title: string,
    body: React.ReactNode,
    choices: DialogChoice[],
    escapeKey: string
): Promise<string> => new Promise(resolve => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (key: string): void => {
        // 先让这次点击的事件跑完再拆树，React 会抱怨在渲染中卸载。
        setTimeout(() => {
            root.unmount();
            host.remove();
        }, 0);
        resolve(key);
    };
    root.render(
        <ChoiceDialog
            title={title}
            body={body}
            choices={choices}
            onChoose={done}
            escapeKey={escapeKey}
        />
    );
});
