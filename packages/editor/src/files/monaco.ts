/**
 * Monaco，按需加载。
 *
 * 它有五兆多，而大部分人一次都不会打开文件编辑器 —— 所以整包都在一个动态
 * import 后面，面板第一次打开时才去取，之后复用同一个 Promise。
 *
 * Worker 用 Vite 的 `?worker` 语法各自单独打包。不配这个的话 Monaco 会去
 * 一个写死的 CDN 路径找 worker，本地和内网都拿不到，编辑器会退化成没有语法高
 * 亮、没有补全的纯文本框，而且控制台里只有一句看不懂的报错。
 */

import {detectEol, detectIndent, fromLf, toLf, type Eol} from './textDiff';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Monaco = typeof import('monaco-editor');

let loading: Promise<Monaco> | null = null;

export const loadMonaco = (): Promise<Monaco> => {
    if (loading) {
        return loading;
    }
    loading = (async () => {
        const [monaco, EditorWorker, JsonWorker, TsWorker, CssWorker, HtmlWorker, glsl] = await Promise.all([
            import('monaco-editor'),
            import('monaco-editor/esm/vs/editor/editor.worker?worker'),
            import('monaco-editor/esm/vs/language/json/json.worker?worker'),
            import('monaco-editor/esm/vs/language/typescript/ts.worker?worker'),
            import('monaco-editor/esm/vs/language/css/css.worker?worker'),
            import('monaco-editor/esm/vs/language/html/html.worker?worker'),
            import('./editor/glsl')
        ]);
        (self as unknown as {MonacoEnvironment: unknown}).MonacoEnvironment = {
            getWorker(_id: string, label: string) {
                if (label === 'json') {
                    return new JsonWorker.default();
                }
                if (label === 'css' || label === 'scss' || label === 'less') {
                    return new CssWorker.default();
                }
                if (label === 'html' || label === 'handlebars' || label === 'razor') {
                    return new HtmlWorker.default();
                }
                if (label === 'javascript' || label === 'typescript') {
                    return new TsWorker.default();
                }
                return new EditorWorker.default();
            }
        };
        glsl.registerGlsl(monaco);
        configureServices(monaco);
        swallowCancellations();
        return monaco;
    })();
    // 失败了不能把这个被拒绝的 Promise 留着：之后每次打开都拿到同一个失败，界面永远停在「加载中」
    loading.catch(() => {
        loading = null;
    });
    return loading;
};

/**
 * Monaco 换 model、关编辑器时会取消还在路上的语言服务请求，取消的那个 Promise 被拒绝（CancellationError）
 * 却没有人接 —— 控制台里是一条 Uncaught (in promise) Canceled，对用户和对我们都没有信息。只吞这一种。
 */
const swallowCancellations = (): void => {
    window.addEventListener('unhandledrejection', event => {
        const reason = event.reason as {name?: string; message?: string} | undefined;
        if (reason?.name === 'Canceled' || reason?.message === 'Canceled' || reason?.message === 'Canceled: Canceled') {
            event.preventDefault();
        }
    });
};

/**
 * 语言服务的设置。
 *
 * 作品里的 JS 文件不是一个有 tsconfig 的工程：关掉语义诊断（否则每个没声明的全局都标红，
 * 比不提示还糟），只留语法错误；补全、悬停、签名提示这些不受影响。浏览器环境：lib 带 DOM。
 * JSON 的 schema 校验用不上，但语法错误和格式化要留着；注释和尾逗号在 .json 里不报（作品里的配置文件常这么写）。
 */
const configureServices = (monaco: Monaco): void => {
    const ts = monaco.languages.typescript;
    ts.javascriptDefaults.setCompilerOptions({
        target: ts.ScriptTarget.ES2020,
        allowNonTsExtensions: true,
        allowJs: true,
        checkJs: false,
        lib: ['es2020', 'dom', 'dom.iterable'],
        moduleResolution: ts.ModuleResolutionKind.NodeJs
    });
    ts.javascriptDefaults.setDiagnosticsOptions({
        noSemanticValidation: true,
        noSyntaxValidation: false,
        noSuggestionDiagnostics: true
    });
    ts.javascriptDefaults.setEagerModelSync(true);
    monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
        validate: true,
        allowComments: true,
        trailingCommas: 'ignore',
        enableSchemaRequest: false
    });
};

/*
 * Gandi / Scratch 扩展接口的声明，加进 JS 服务。
 *
 * 第一次打开 JS 文件时才取（声明文本是单独的 chunk），取到之前补全里只是暂时没有 `Scratch.`。
 */
let typesLoaded: Promise<void> | null = null;
export const ensureScratchTypes = (monaco: Monaco): void => {
    if (typesLoaded) {
        return;
    }
    typesLoaded = import('./editor/scratchTypes').then(mod => {
        monaco.languages.typescript.javascriptDefaults.addExtraLib(
            mod.SCRATCH_TYPES, `file:///${mod.SCRATCH_TYPES_PATH}`
        );
    }).catch(() => {
        typesLoaded = null;
    });
};

/*
 * 常用后缀对应的 Monaco 语言 id：Monaco 自己的后缀表认不全或者认错的补在这里。
 * 其余的交给 Monaco 注册的语言表按后缀查（见 languageFor）。
 */
const EXTRA_LANGUAGES: Record<string, string> = {
    py: 'python', pyw: 'python', json: 'json', jsonc: 'json', json5: 'json',
    glsl: 'glsl', vert: 'glsl', frag: 'glsl',
    js: 'javascript', mjs: 'javascript', cjs: 'javascript',
    cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', h: 'cpp',
    vue: 'html', svelte: 'html', svg: 'xml',
    yml: 'yaml', md: 'markdown', txt: 'plaintext'
};

/**
 * 一个后缀用哪种语言高亮。先查上面补的表，再查 Monaco 自己注册的语言（它认几十种：C++、HTML、
 * Markdown、Rust、Go ……），都不认就当纯文本：把一个 .lua 按 JavaScript 高亮会满屏标红，比不高亮更糟。
 *
 * 要传 Monaco 实例：语言表在它里面，而它是按需加载的。
 */
export const languageFor = (dataFormat: string, monaco?: Monaco): string => {
    const ext = dataFormat.toLowerCase();
    const known = EXTRA_LANGUAGES[ext];
    if (known) {
        return known;
    }
    const hit = monaco?.languages.getLanguages().find(l => l.extensions?.includes(`.${ext}`));
    return hit?.id ?? 'plaintext';
};

/** 状态栏上显示的语言名。 */
export const languageLabel = (monaco: Monaco, id: string): string => {
    if (id === 'plaintext') {
        return 'Plain Text';
    }
    const hit = monaco.languages.getLanguages().find(l => l.id === id);
    return hit?.aliases?.[0] ?? id;
};

export interface ModelInit {
    id: string;
    /** 带后缀的文件名，只用来做 model 的 uri。 */
    fileName: string;
    dataFormat: string;
    /** 文件的原文（VM 里那份，换行符是什么样都行）。 */
    text: string;
    /** 空文件和猜不出缩进时用的 Tab 宽度。 */
    defaultTabSize: number;
}

export interface CreatedModel {
    model: import('monaco-editor').editor.ITextModel;
    eol: Eol;
}

/**
 * 一个文件的 model 路径：`/<id 的十六进制>/<文件名>`。
 *
 * 文件 id 是一串随机字符，里面有 `/`、`#`、`%` 这类字符；直接拼进地址的话，id 末尾的 `/` 会和后面的分隔符
 * 连成 `//`，TS 语言服务的 worker 把它规整成 `/`，之后就报 Could not find source file。转成十六进制就没有这个问题。
 */
export const modelPathFor = (id: string, fileName: string): string => {
    const hex = Array.from(new TextEncoder().encode(id)).map(b => b.toString(16).padStart(2, '0')).join('');
    return `/${hex}/${fileName}`;
};

/** 一个文件的 model 地址：用 path 不用 authority，后者会被 URI 转小写。 */
const uriFor = (monaco: Monaco, id: string, fileName: string): import('monaco-editor').Uri =>
    monaco.Uri.from({scheme: 'gandi-file', path: modelPathFor(id, fileName)});

/**
 * 给一个文件建 model。
 *
 * model 一律用 LF（原文的换行符另记在返回值里，写回时转回去），缩进按内容猜，猜不出来用设置里的默认值。
 * 同一个文件已有 model（上一轮没清干净）就复用它，而不是建第二个同 uri 的 —— Monaco 对此是抛错的。
 */
export const createModelFor = (monaco: Monaco, init: ModelInit): CreatedModel => {
    const language = languageFor(init.dataFormat, monaco);
    if (language === 'javascript') {
        ensureScratchTypes(monaco);
    }
    const eol = detectEol(init.text);
    const lf = toLf(init.text);
    const uri = uriFor(monaco, init.id, init.fileName);
    const old = monaco.editor.getModel(uri);
    old?.dispose();
    const model = monaco.editor.createModel(lf, language, uri);
    // 空文件 / 单行文件 Monaco 会按平台挑 CRLF（Windows）或 LF（其它）：不同平台的协作者之间会对不上。
    model.setEOL(monaco.editor.EndOfLineSequence.LF);
    const indent = detectIndent(lf);
    model.updateOptions({
        insertSpaces: indent?.insertSpaces ?? true,
        tabSize: indent?.tabSize ?? init.defaultTabSize,
        indentSize: indent?.insertSpaces === false ? 'tabSize' : (indent?.tabSize ?? init.defaultTabSize),
        trimAutoWhitespace: true
    });
    return {model, eol};
};

/** model 里的内容按这个文件原来的换行符还原成要写回 VM 的文本。 */
export const modelTextFor = (model: Any, eol: Eol): string => fromLf(model.getValue(), eol);
