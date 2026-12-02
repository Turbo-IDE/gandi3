import React, {useEffect, useRef} from 'react';
import {engine} from '@/vm/engine';
import * as reg from './registry';
import {RigEditor} from './RigEditor';
import {t} from '@/i18n';

/**
 * 扩展注册的编辑器（registerEditor）在面板里长出来的样子。
 *
 * 三种走法：
 * - `scope: 'sprite'` 且没说 `chrome: false`：用装配编辑器的骨架，按 `chrome` 裁掉不要的
 *   几块，扩展的 draw / onDrag / render 长在骨架上；
 * - `chrome: false`：一块空地，扩展自己画（render 或 component）；
 * - 资源作用域也是一块空地，对象 id 原样交给扩展。
 */
const EngineEditorHost: React.FC<{editorId: string; subjectId: string | null}> = ({editorId, subjectId}) => {
    reg.useEngine();
    const def = reg.getEditor(editorId);
    const host = useRef<HTMLDivElement>(null);
    const bare = !!def && (def.chrome === false || def.scope !== 'sprite');
    const target = subjectId ? engine.vm?.runtime?.getTargetById?.(subjectId) ?? null : null;

    useEffect(() => {
        const el = host.current;
        if (!el || !def || !bare || !def.render || def.component) {
            return undefined;
        }
        let off: (() => void) | void;
        try {
            off = def.render(el, {subjectId, target, vm: engine.vm});
        } catch (err) {
            console.error('[engine] 编辑器出错', editorId, err);
            el.textContent = t('编辑器出错：{message}', {message: (err as Error).message});
            return undefined;
        }
        return () => {
            try {
                off?.();
            } catch {
                // 它自己收尾出错，节点照样清
            }
            el.replaceChildren();
        };
    }, [def, editorId, subjectId, bare, target]);

    if (!def) {
        return <div className="rig rig-empty">{t('该编辑器所属扩展已不存在。')}</div>;
    }
    if (!bare) {
        if (!subjectId) {
            return <div className="rig rig-empty">{t('选一个角色')}</div>;
        }
        return <RigEditor targetId={subjectId} editor={def} />;
    }
    if (def.component) {
        const C = def.component;
        return <C subjectId={subjectId} target={target} vm={engine.vm} />;
    }
    return <div className="pp-host" ref={host} />;
};

export default EngineEditorHost;
