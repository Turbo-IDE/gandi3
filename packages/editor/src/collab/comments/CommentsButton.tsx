/**
 * 评论的键盘入口（不画东西）：C 键进 / 出评论模式。
 *
 * 看得见的入口是顶栏右上角那三颗图标（CollabIcons）和左下角的聊天胶囊（ChatFloat）。
 */
import React, {useEffect, useSyncExternalStore} from 'react';
import {getCollabState, onCollabState} from '../session';
import {canComment} from './ui';
import {getComments, setPlacing} from './store';

const typing = (el: EventTarget | null): boolean => {
    const e = el as HTMLElement | null;
    return !!e && (e.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || !!e.closest?.('.monaco-editor, .xterm'));
};

const CommentsButton: React.FC = () => {
    const room = useSyncExternalStore(onCollabState, () => getCollabState().room);

    useEffect(() => {
        if (!room) {
            return;
        }
        // C：进 / 出评论模式（打字时不算）
        const onKey = (e: KeyboardEvent): void => {
            if (e.key.toLowerCase() !== 'c' || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) {
                return;
            }
            if (!canComment(getCollabState().perms)) {
                return;
            }
            e.preventDefault();
            setPlacing(!getComments().placing);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [room]);

    return null;
};

export default CommentsButton;
