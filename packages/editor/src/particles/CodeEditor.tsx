import React, {useEffect, useRef, useState} from 'react';
import {loadMonaco} from '@/files/monaco';
import {applyMonacoTheme, MONACO_THEME} from '@/themes/editors';
import {t, tm} from '@/i18n';

/**
 * 粒子编辑器底部抽屉里的代码框：代码模块（JavaScript 子集）和外观着色器（GLSL）。
 *
 * 用文件编辑器那一份按需加载的 Monaco（files/monaco.ts，跟着主题换色）。出错的那一行画红波浪线、
 * 停上去看说明；JavaScript 那边塞一份粒子 API 的类型声明，p. / ctx. 有补全和说明。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface CodeProblem {
    line: number;
    column?: number;
    message: string;
}

/** 代码模块里 p、ctx 是什么（给补全和悬停说明）。和引擎的 script-runtime.js 对上。 */
const PARTICLE_API = `
/** 这一颗粒子。数值可读可写。 */
interface Particle {
    /** 位置（发射器坐标系） */ x: number; y: number;
    /** 速度（像素 / 秒） */ vx: number; vy: number;
    /** 大小（像素） */ size: number;
    /** 寿命、年龄（秒） */ life: number; age: number;
    /** 寿命走到哪（0..1，只读） */ readonly progress: number;
    /** 旋转、角速度（度） */ rotation: number; spin: number;
    /** 透明度 0..1 */ opacity: number;
    /** 颜色 #RRGGBB，或者分开的 red / green / blue（0..1） */ color: string; red: number; green: number; blue: number;
    /** 效果里声明的属性（粒子编辑器「属性」），按名字读写：p.热度 */ [attribute: string]: any;
    /** 自己记的数（最多 16 个名字） */ data: Record<string, number>;
    /** 让这颗粒子消失 */ kill(): void;
    /** 让这颗粒子变成另一层的粒子（层的实际 id） */ convert(emitterId: string, patch?: object): void;
}
/** 这一步的上下文。 */
interface Ctx {
    /** 这一步多长（秒） */ readonly dt: number;
    /** 发射器跑了几秒 */ readonly time: number;
    /** 代码模块的参数（const parameters = [...] 里声明的） */ readonly params: Record<string, any>;
    /** 舞台多大 */ readonly width: number; readonly height: number;
    /** 鼠标在舞台上的位置 */ readonly mouse: {x: number; y: number};
    /** 碰撞时：撞到了什么 */ readonly hit: {colliderId: string; targetId: string; x: number; y: number; normalX: number; normalY: number} | null;
    /** 死亡时：为什么（lifetime / collision / convert / recycle） */ readonly reason: string;
    /** 在同一个效果的另一层生成几颗（写层名，比如「火花」） */ emit(layer: string, count?: number, patch?: object): boolean;
    /** 按实际 id 生成（一般用 emit） */ spawn(emitterId: string, count?: number, patch?: object): boolean;
    /** 某个角色现在在哪（舞台坐标），没有这个角色是 null */ target(spriteName: string): {x: number; y: number} | null;
    /** 随机数 [min, max) */ random(min?: number, max?: number): number;
    clamp(v: number, a: number, b: number): number;
    lerp(a: number, b: number, t: number): number;
    /** 粒子在舞台上的位置 */ worldPosition(p: Particle): {x: number; y: number};
    screenPosition(p: Particle): {x: number; y: number};
}
/** 每颗粒子出生时 */ declare function onSpawn(p: Particle, ctx: Ctx): void;
/** 每颗粒子每帧 */ declare function onUpdate(p: Particle, ctx: Ctx): void;
/** 撞到碰撞体时 */ declare function onCollision(p: Particle, ctx: Ctx): void;
/** 消失时 */ declare function onDeath(p: Particle, ctx: Ctx): void;
`;

let apiInstalled = false;
let glslInstalled = false;

/** 外观着色器里能用的（给补全）：p. 后面是粒子的字段，别处是外壳给的函数和变量。和 shaders.js 对上。 */
const GLSL_FIELDS: [string, string, string][] = [
    ['uv', 'vec2', tm('方块内位置 0–1')], ['local', 'vec2', tm('以中心为原点 -1–1')], ['color', 'vec4', tm('当前颜色')],
    ['progress', 'float', tm('寿命进度 0–1')], ['age', 'float', tm('已存活时间（秒）')], ['life', 'float', tm('寿命（秒）')],
    ['seed', 'float', tm('随机数 0–1')], ['size', 'float', tm('大小（像素）')], ['velocity', 'vec2', tm('速度', '粒子')],
    ['custom', 'vec4', tm('传给着色器的粒子变量')], ['frame', 'float', tm('序列帧')]
];
const GLSL_GLOBALS: [string, string, string][] = [
    ['time', 'float', tm('秒')], ['param(0)', 'float', tm('效果参数')], ['sampleMain(p.uv)', 'vec4', tm('外观中的贴图')],
    ['behind(vec2(0.0))', 'vec4', tm('背后的画面（扭曲）')], ['distortion', 'float', tm('扭曲强度')], ['noise(p.local)', 'float', '-1..1'],
    ['fbm(p.local)', 'float', tm('分形噪声')], ['voronoi(p.local)', 'float', tm('细胞距离')], ['hsv2rgb(vec3(0.0, 1.0, 1.0))', 'vec3', ''],
    ['rgb2hsv(p.color.rgb)', 'vec3', ''], ['sdCircle(p.local, 0.5)', 'float', tm('距离场')], ['sdBox(p.local, vec2(0.5))', 'float', tm('距离场')],
    ['sdStar(p.local, 0.5)', 'float', tm('距离场')], ['smoothstep', '', ''], ['mix', '', ''], ['length', '', ''], ['clamp', '', '']
];
const installGlsl = (monaco: Any): void => {
    if (glslInstalled) {
        return;
    }
    glslInstalled = true;
    monaco.languages.registerCompletionItemProvider('glsl', {
        triggerCharacters: ['.'],
        provideCompletionItems: (model: Any, position: Any) => {
            const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
            const word = model.getWordUntilPosition(position);
            const range = {startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn};
            const kind = monaco.languages.CompletionItemKind;
            const list = /\bp\.\w*$/.test(before) ?
                GLSL_FIELDS.map(([name, type, doc]) => ({label: name, kind: kind.Field, insertText: name, detail: `${type} ${t(doc)}`, range})) :
                GLSL_GLOBALS.map(([name, type, doc]) => ({label: name.replace(/\(.*$/, ''), kind: kind.Function, insertText: name,
                    detail: `${type} ${doc ? t(doc) : ''}`.trim(), range}));
            return {suggestions: list};
        }
    });
};

export const CodeEditor: React.FC<{
    value: string;
    language: 'javascript' | 'glsl';
    onChange: (value: string) => void;
    problems: CodeProblem[];
    readOnly?: boolean;
    /** 给探针：拿到 Monaco 编辑器。 */
    onReady?: (editor: Any) => void;
}> = ({value, language, onChange, problems, readOnly, onReady}) => {
    const host = useRef<HTMLDivElement>(null);
    const editor = useRef<Any>(null);
    const monacoRef = useRef<Any>(null);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const applying = useRef(false);
    const [ready, setReady] = useState(false);
    const [failed, setFailed] = useState('');
    /** 点「重试」加一，重新走一遍加载。 */
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let dead = false;
        loadMonaco().then(monaco => {
            if (dead || !host.current) {
                return;
            }
            monacoRef.current = monaco;
            applyMonacoTheme(monaco);
            if (!apiInstalled) {
                apiInstalled = true;
                try {
                    (monaco.languages as Any).typescript?.javascriptDefaults?.addExtraLib(PARTICLE_API, 'ts:gandi-particles.d.ts');
                } catch {
                    // 没有 TS 语言服务就只有高亮
                }
            }
            if (language === 'glsl') {
                installGlsl(monaco);
            }
            const model = monaco.editor.createModel(value, language);
            editor.current = monaco.editor.create(host.current, {
                model,
                theme: MONACO_THEME,
                automaticLayout: true,
                fontSize: 12.5,
                minimap: {enabled: false},
                scrollBeyondLastLine: false,
                renderLineHighlight: 'line',
                tabSize: 4,
                padding: {top: 8},
                readOnly: Boolean(readOnly),
                lineNumbersMinChars: 3
            });
            editor.current.onDidChangeModelContent(() => {
                if (!applying.current) {
                    onChangeRef.current(editor.current.getValue());
                }
            });
            (host.current as Any).__editor = editor.current;
            onReady?.(editor.current);
            setReady(true);
        }).catch(err => {
            if (!dead) {
                console.error('[particles] 代码编辑器加载失败', err);
                setFailed(String(err?.message ?? err));
            }
        });
        return () => {
            dead = true;
            const model = editor.current?.getModel?.();
            editor.current?.dispose?.();
            model?.dispose?.();
            editor.current = null;
        };
        // 换语言要重建（着色器 ↔ 代码是两个不同的抽屉页，各自一个）
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [language, attempt]);

    // 外面改了（撤销、换层）：内容不一样才写回，免得光标跳
    useEffect(() => {
        const ed = editor.current;
        if (ed && ed.getValue() !== value) {
            applying.current = true;
            ed.setValue(value);
            applying.current = false;
        }
    }, [value, ready]);

    useEffect(() => {
        editor.current?.updateOptions?.({readOnly: Boolean(readOnly)});
    }, [readOnly, ready]);

    // 出错的行：红波浪线 + 悬停说明
    useEffect(() => {
        const monaco = monacoRef.current, model = editor.current?.getModel?.();
        if (!monaco || !model) {
            return;
        }
        monaco.editor.setModelMarkers(model, 'particles', problems.map(p => ({
            startLineNumber: Math.max(1, p.line),
            endLineNumber: Math.max(1, p.line),
            startColumn: p.column ?? 1,
            endColumn: p.column ? p.column + 1 : model.getLineMaxColumn(Math.max(1, Math.min(model.getLineCount(), p.line))),
            message: p.message,
            severity: monaco.MarkerSeverity.Error
        })));
    }, [problems, ready]);

    return (
        <div className="pe-code">
            <div className="pe-code-host" ref={host} />
            {!ready && !failed ? <div className="pe-code-loading">{t('正在加载代码编辑器…')}</div> : null}
            {failed ? (
                <div className="pe-code-loading is-error">
                    <span>{t('代码编辑器加载失败：{why}', {why: failed})}</span>
                    <button type="button" className="p2-text-button" onClick={() => {
                        setFailed('');
                        setAttempt(n => n + 1);
                    }}>{t('重试')}</button>
                </div>
            ) : null}
        </div>
    );
};

/** 在光标处插一段（片段菜单用）。 */
export const insertAtCursor = (editor: Any, text: string): void => {
    if (!editor) {
        return;
    }
    const selection = editor.getSelection();
    editor.executeEdits('particles-snippet', [{range: selection, text, forceMoveMarkers: true}]);
    editor.focus();
};
