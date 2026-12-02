import React, {useEffect, useState} from 'react';
import {engine} from '@/vm/engine';
import {t} from '@/i18n';

/** 复用真实调试器，状态栏不另建暂停状态或断点表。 */
export const CodeDebugControls = ({active}: {active: boolean}): React.ReactElement | null => {
    const runtime = engine.vm.runtime;
    const [paused, setPaused] = useState(false);
    const [canStep, setCanStep] = useState(false);
    useEffect(() => {
        if (!active) return;
        const update = (): void => {
            setPaused(Boolean(runtime.debugger?.pausedAt));
            setCanStep(Boolean(runtime.debugger?.pausedAt?.blockId));
        };
        const events = ['DEBUGGER_PAUSED', 'DEBUGGER_RESUMED', 'DEBUGGER_STEPPING'];
        update();
        for (const event of events) runtime.on(event, update);
        engine.vm.on('PROJECT_STOP_ALL', update);
        return () => {
            for (const event of events) runtime.off(event, update);
            engine.vm.off('PROJECT_STOP_ALL', update);
        };
    }, [active, runtime]);
    if (!active || !paused) return null;
    return <>
        <button type="button" className="fe-status-item cm-debug-control" title={t('继续（F8）')}
            onClick={() => runtime.debugger?.resume()}>{t('继续')}</button>
        <button type="button" className="fe-status-item cm-debug-control" title={t('单步：执行一个积木（F9）')} disabled={!canStep}
            onClick={() => runtime.debugger?.step('into')}>{t('单步')}</button>
        <button type="button" className="fe-status-item cm-debug-control" title={t('跳过：整体跳过过程调用（F10）')} disabled={!canStep}
            onClick={() => runtime.debugger?.step('over')}>{t('跳过')}</button>
    </>;
};
