import React, {useEffect, useRef, useState} from 'react';
import {CodeEditor, type CodeProblem} from './CodeEditor';
import type {Any, Layer} from './model';
import {t} from '@/i18n';

/**
 * 写代码的地方：预览下面的一整块（预览上下分开，代码占大半），右栏同时换成「参考」（CodeReference.tsx）。
 * 两种东西共用：
 *
 *   代码    这一层的 JavaScript：每颗粒子出生、每帧、撞到东西、消失时各跑一段。引擎在沙箱里跑，出错只停这一段。
 *   着色器  这一层的 GLSL：写一个函数 vec4 look(Particle p)，决定每颗粒子画成什么样。
 *
 * 停手 400ms 检查一次：写得通才存，写到一半（括号没配上）不去打断正在跑的那一版；出错的行标红。
 * 开关在右栏里（代码在「高级」，着色器在「外观 › 高级」），这里只管写；「完成」回到属性。
 */

export type CodeKind = 'code' | 'shader';

export const CodeDock: React.FC<{
    kind: CodeKind;
    /** 这一层两样都开着时，头上能切。 */
    kinds: CodeKind[];
    onKind: (kind: CodeKind) => void;
    layer: Layer;
    /** 现在存着的那一版。 */
    value: string;
    controller: Any;
    readOnly: boolean;
    height: number;
    onHeight: (h: number) => void;
    /** 存到哪一层说清楚：停手之前换了层，补存的还是原来那一层。 */
    onSave: (layerId: string, kind: CodeKind, text: string) => void;
    onClose: () => void;
    /** 编辑器起来了：右栏的参考要往它的光标处插东西。 */
    onEditor: (editor: Any) => void;
}> = ({kind, kinds, onKind, layer, value, controller, readOnly, height, onHeight, onSave, onClose, onEditor}) => {
    const [text, setText] = useState(value);
    const [problems, setProblems] = useState<CodeProblem[]>([]);
    // 舞台上停用了：quarantined = 上次让显卡出错、隔离在本机；fused = 太慢被熔断
    const [blocked, setBlocked] = useState<'' | 'quarantined' | 'fused'>('');
    const editorRef = useRef<Any>(null);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pending = useRef<{layerId: string; kind: CodeKind; text: string} | null>(null);
    const saveRef = useRef(onSave);
    saveRef.current = onSave;

    const check = (k: CodeKind, src: string): boolean => {
        try {
            if (k === 'shader') {
                const r = controller?.checkShader?.(src);
                setBlocked(r?.quarantined ? 'quarantined' : r?.fused ? 'fused' : '');
                if (r && !r.ok) {
                    setProblems(((r.problems as CodeProblem[]) ?? []).slice(0, 8));
                    return false;
                }
            } else {
                setBlocked('');
                const r = controller?.checkModule?.({code: src});
                if (r && r.ok === false) {
                    setProblems([{line: r.line || 1, column: r.column, message: r.error}]);
                    return false;
                }
            }
        } catch (err) {
            setProblems([{line: 1, message: (err as Error).message}]);
            return false;
        }
        setProblems([]);
        return true;
    };

    // 换了层、换了种类、撤销、换了模板：内容跟着换。正在打的那一版还没存时不冲掉。
    useEffect(() => {
        if (!timer.current) {
            setText(value);
            check(kind, value);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [layer.id, kind, value]);

    // 停手不到 400ms 就收起、换层：把还没存的那一版补存（写得通才存）
    const flush = (): void => {
        if (timer.current) {
            clearTimeout(timer.current);
            timer.current = null;
        }
        const p = pending.current;
        pending.current = null;
        if (p) {
            const ok = p.kind === 'shader' ? controller?.checkShader?.(p.text)?.ok !== false : controller?.checkModule?.({code: p.text})?.ok !== false;
            if (ok) {
                saveRef.current(p.layerId, p.kind, p.text);
            }
        }
    };
    useEffect(() => flush, [layer.id, kind]);

    const change = (next: string): void => {
        setText(next);
        if (timer.current) {
            clearTimeout(timer.current);
        }
        pending.current = {layerId: layer.id, kind, text: next};
        timer.current = setTimeout(() => {
            timer.current = null;
            pending.current = null;
            if (check(kind, next)) {
                onSave(layer.id, kind, next);
            }
        }, 400);
    };

    const status = blocked === 'quarantined' ? t('上次运行时显卡出错，已停用') : blocked === 'fused' ? t('运行过慢，舞台上已停用') :
        problems.length ? t('第 {line} 行：{msg}', {line: problems[0].line, msg: problems[0].message}) : t('无错误');

    return (
        <div className="ped-code" data-code={kind} style={{height}}>
            <div className="ped-code-grip" role="separator" aria-orientation="horizontal" title={t('拖动调整高度')}
                onPointerDown={ev => {
                    const startY = ev.clientY, startH = height, el = ev.currentTarget;
                    el.setPointerCapture(ev.pointerId);
                    const limit = (h: number): number => Math.max(160, Math.min(window.innerHeight * 0.75, h));
                    const move = (e: PointerEvent): void => onHeight(limit(startH + startY - e.clientY));
                    const up = (): void => {
                        el.removeEventListener('pointermove', move);
                        el.removeEventListener('pointerup', up);
                    };
                    el.addEventListener('pointermove', move);
                    el.addEventListener('pointerup', up);
                }} />
            <div className="ped-code-head">
                {kinds.length > 1 ? (
                    <div className="p2-seg">
                        {kinds.map(k => <button type="button" key={k} className={k === kind ? 'is-on' : ''} aria-pressed={k === kind} onClick={() => onKind(k)}>{k === 'shader' ? t('着色器') : t('代码')}</button>)}
                    </div>
                ) : <b>{kind === 'shader' ? t('着色器') : t('代码')}</b>}
                <span className="ped-code-layer">{layer.name}</span>
                <span className={`ped-code-state${problems.length || blocked ? ' is-error' : ''}`}>{status}</span>
                {blocked ? (
                    <button type="button" className="p2-text-button" onClick={() => {
                        controller?.releaseShader?.(text);
                        check(kind, text);
                    }}>{t('重试')}</button>
                ) : null}
                <span className="ped-code-sp" />
                <button type="button" className="ped-code-done" onClick={() => {
                    flush();
                    onClose();
                }}>{t('完成')}</button>
            </div>
            <div className="ped-code-body">
                <CodeEditor key={kind} value={text} language={kind === 'shader' ? 'glsl' : 'javascript'} onChange={change} problems={problems} readOnly={readOnly}
                    onReady={ed => {
                        editorRef.current = ed;
                        onEditor(ed);
                    }} />
            </div>
        </div>
    );
};
