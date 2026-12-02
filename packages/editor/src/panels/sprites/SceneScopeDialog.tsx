import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {SceneScope} from '@/vm/sprites';
import '@/ui/name-dialog.css';
import './sprites.css';
import {t} from '@/i18n';

/**
 * 「这个角色在哪些场景里出现」。
 *
 * 三种答案对着数据模型的三态：顶上的开关 = `'*'`（以后新建的场景也算），逐个勾
 * = 一串场景 id，底下那个键 = `null`，也就是变回只待在当前场景的普通角色。
 *
 * 和 NameDialog / ConfirmDialog 一副骨架，同样 portal 到 body —— 留在角色面板的
 * 子树里，`position: fixed` 会被祖先的 `container-type` 关进那个面板的盒子里。
 */

export interface SceneChoice {
    id: string;
    name: string;
    isEntry?: boolean;
    isCurrent?: boolean;
}

const SceneScopeDialog: React.FC<{
    /** 角色名，只用来提醒改的是谁。 */
    spriteName: string;
    scenes: SceneChoice[];
    currentSceneId: string | null;
    /** 现在的名单。 */
    value: SceneScope;
    onOk: (spec: SceneScope) => void;
    onCancel: () => void;
}> = ({spriteName, scenes, currentSceneId, value, onOk, onCancel}) => {
    const [all, setAll] = useState(value === '*');
    const [picked, setPicked] = useState<Set<string>>(() => {
        const live = new Set(scenes.map(s => s.id));
        if (value === '*') {
            return live;
        }
        if (Array.isArray(value)) {
            // 名单里可能留着已经删掉的场景 id，勾不出来的就别算数。
            return new Set(value.filter(id => live.has(id)));
        }
        // 单场景角色：它此刻就在当前场景里，勾选框从那儿起步。
        return new Set(currentSceneId && live.has(currentSceneId) ? [currentSceneId] : []);
    });
    const answered = useRef(false);
    /** 一个场景都不选 = 这个角色哪儿都不在，做不到。 */
    const blocked = !all && picked.size === 0;

    const finish = (spec: SceneScope): void => {
        if (answered.current) {
            return;
        }
        answered.current = true;
        onOk(spec);
    };

    const confirm = (): void => {
        if (blocked) {
            return;
        }
        if (all) {
            finish('*');
            return;
        }
        // 只勾了当前场景 = 普通角色，别为此在 shared 里占一格。
        if (picked.size === 1 && currentSceneId && picked.has(currentSceneId)) {
            finish(null);
            return;
        }
        finish(scenes.filter(s => picked.has(s.id)).map(s => s.id));
    };

    const cancel = (): void => {
        if (answered.current) {
            return;
        }
        answered.current = true;
        onCancel();
    };

    const toggle = (id: string): void => {
        setPicked(was => {
            const next = new Set(was);
            if (!next.delete(id)) {
                next.add(id);
            }
            return next;
        });
    };

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                cancel();
            } else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
                // 焦点在按钮上时让浏览器自己触发 click，免得一次 Enter 算两次。
                e.preventDefault();
                confirm();
            }
        };
        // 捕获阶段：先于 DockRoot 的「Esc 退出最大化」和画板的全局键。
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [all, picked, blocked]);

    return createPortal(
        <div className="name-dialog-backdrop" onMouseDown={cancel}>
            <div
                className="name-dialog ss-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={t('在哪些场景出现')}
                onMouseDown={e => e.stopPropagation()}
            >
                <div className="name-dialog-head">{t('在哪些场景出现')}</div>
                <div className="name-dialog-label">{spriteName}</div>

                <label className={`ss-all${all ? ' is-on' : ''}`}>
                    <input
                        type="checkbox"
                        checked={all}
                        onChange={e => setAll(e.target.checked)}
                    />
                    <span className="ss-name">{t('所有场景')}</span>
                    <span className="ss-hint">{t('包含之后新建的场景')}</span>
                </label>

                <div className="ss-list">
                    {scenes.map(scene => (
                        <label
                            key={scene.id}
                            className={`ss-row${all || picked.has(scene.id) ? ' is-on' : ''}${
                                all ? ' is-locked' : ''}`}
                        >
                            <input
                                type="checkbox"
                                disabled={all}
                                checked={all || picked.has(scene.id)}
                                onChange={() => toggle(scene.id)}
                            />
                            <span className="ss-name">{scene.name}</span>
                            {scene.isCurrent ? <span className="ss-tag">{t('当前')}</span> : null}
                            {scene.isEntry ? <span className="ss-tag">{t('入口')}</span> : null}
                        </label>
                    ))}
                    {scenes.length === 0 ? <div className="ss-empty">{t('尚无场景')}</div> : null}
                </div>

                <div className="name-dialog-foot ss-foot">
                    <button
                        type="button"
                        className="is-ghost ss-only"
                        disabled={value === null}
                        onClick={() => finish(null)}
                    >{t('只在当前场景')}</button>
                    <button type="button" className="is-ghost" onClick={cancel}>{t('取消')}</button>
                    <button
                        type="button"
                        className="is-primary"
                        disabled={blocked}
                        onClick={confirm}
                    >{t('确定')}</button>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default SceneScopeDialog;
