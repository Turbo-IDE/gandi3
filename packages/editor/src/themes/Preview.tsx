import React, {useMemo} from 'react';
import {paintedCategories, resolveColours, ThemeDoc} from './model';
import './preview.css';

/**
 * 一套主题长什么样，画成一张小样：顶栏、侧栏、工作区里四块积木、舞台。
 * 全用那套主题自己的颜色，圆角跟着它的圆角倍数。主题工作室的预设卡片和顶栏的
 * 主题菜单共用。
 */
const Preview: React.FC<{doc: ThemeDoc; className?: string}> = ({doc, className}) => {
    const c = useMemo(() => resolveColours(doc), [doc]);
    const cats = useMemo(() => paintedCategories(doc), [doc]);
    const style = {
        '--c-bg': c.bg, '--c-panel': c.panel, '--c-head': c['panel-head'], '--c-line': c.line,
        '--c-accent': c.accent, '--c-text': c.text, '--c-dim': c['text-dim'], '--c-ws': c['blocks-workspace'],
        '--c-m': cats.motion.primary, '--c-l': cats.looks.primary, '--c-k': cats.control.primary,
        '--c-e': cats.event.primary, '--c-r': `${(doc.shape.radius * 3).toFixed(1)}px`,
        // 积木配色下描边是看得出的一圈（深色配色的积木就是靠它认出来的）；标准配色不画
        ...(doc.blockPalette && doc.blockPalette !== 'default' ? {
            '--c-ms': cats.motion.tertiary, '--c-ls': cats.looks.tertiary,
            '--c-ks': cats.control.tertiary, '--c-es': cats.event.tertiary
        } : {})
    } as React.CSSProperties;
    return (
        <div className={`tp-preview${className ? ` ${className}` : ''}`} style={style} aria-hidden="true">
            <div className="tp-preview-bar"><i /><i /><b /></div>
            <div className="tp-preview-body">
                <div className="tp-preview-side"><i /><i /><i /></div>
                <div className="tp-preview-ws">
                    <span className="tp-preview-block is-e" />
                    <span className="tp-preview-block is-m" />
                    <span className="tp-preview-block is-l" />
                    <span className="tp-preview-block is-k" />
                </div>
                <div className="tp-preview-stage"><i /></div>
            </div>
        </div>
    );
};

export default Preview;
