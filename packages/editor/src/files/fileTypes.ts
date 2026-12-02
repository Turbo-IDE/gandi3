/**
 * 文件的类型怎么分。
 *
 * 这一份不依赖 React、VM 和界面，协作同步层（决定哪些文件要建逐字协作的正文）也用它，
 * 它的无头测试不能背上整个编辑器。
 */

/**
 * 前五种是运行时有各自用途的文件，按后缀分；其余所有后缀（.cpp .html .md .png .mp4 ……）
 * 统一叫 `File`：一份字节加一个名字，后缀是用户自己起的。
 */
export type FileKind = 'JavaScript' | 'Python' | 'Json' | 'GLSL' | 'Extension' | 'File';

/** 有运行时用途的四种后缀 -> 类型。`.js` 一律当普通脚本，扩展要靠名字 `extension`。 */
export const KIND_BY_EXT: Record<string, FileKind> = {
    js: 'JavaScript', py: 'Python', json: 'Json', glsl: 'GLSL'
};

/** 一个后缀对应哪种类型：那四种之外一律是通用文件。 */
export const kindForExt = (ext: string): FileKind => KIND_BY_EXT[ext.toLowerCase()] ?? 'File';

/**
 * 上传的大小规则（所有上传入口共用）：单个文件超过 WARN 先问一句，超过 MAX 直接拒绝；
 * 一次选多个时按先后顺序累计，累计超过 MAX 的那个及之后的拒绝。
 * 服务端单个资源上限是 64 MB，所以 50 MB 在协作里也传得上去。
 * 任何后缀都允许上传：文件只当字节存进作品，不会被执行。
 */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const WARN_FILE_BYTES = 5 * 1024 * 1024;

export interface SizePlan<T> {
    /** 5 MB 以内、直接传的。 */
    small: T[];
    /** 超过 5 MB、要问一句的。 */
    big: T[];
    /** 超过上限被拒绝的（单个超 50 MB，或累计超 50 MB）。 */
    rejected: T[];
}

/** 把一批文件按大小分成三堆。纯函数，不碰界面。 */
export const planBySize = <T extends {size: number}>(files: T[]): SizePlan<T> => {
    const plan: SizePlan<T> = {small: [], big: [], rejected: []};
    let total = 0;
    let over = false;
    for (const f of files) {
        if (!over && f.size <= MAX_FILE_BYTES && total + f.size > MAX_FILE_BYTES) {
            over = true;
        }
        if (over || f.size > MAX_FILE_BYTES) {
            plan.rejected.push(f);
            continue;
        }
        total += f.size;
        (f.size > WARN_FILE_BYTES ? plan.big : plan.small).push(f);
    }
    return plan;
};

/**
 * 能在文件编辑器里当文本打开的后缀。
 *
 * 白名单而不是「看内容像不像文本」：图片、音频、视频、字体、Office 文档的字节有时恰好是合法 UTF-8，
 * 按内容判会把它们当文本打开，改一个字就写坏。
 */
const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
    'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'json', 'jsonc', 'json5', 'py', 'pyw', 'glsl', 'vert', 'frag', 'wgsl',
    'html', 'htm', 'css', 'scss', 'sass', 'less', 'xml', 'svg', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
    'md', 'markdown', 'txt', 'text', 'csv', 'tsv', 'log', 'env', 'gitignore',
    'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx', 'cs', 'java', 'kt', 'kts', 'swift', 'go', 'rs', 'rb', 'php',
    'lua', 'pl', 'r', 'dart', 'scala', 'sql', 'vue', 'svelte', 'sol', 'zig', 'nim', 'ex', 'exs', 'erl', 'hs',
    'cmake', 'make', 'mk', 'gradle', 'proto', 'graphql', 'gql', 'tex', 'srt', 'vtt', 'atlas', 'mtl',
    'lang', 'properties', 'rc'
]);

/** 这个后缀能不能在文件编辑器里当文本打开。 */
export const isTextExtension = (ext: string): boolean => TEXT_EXTENSIONS.has(ext.toLowerCase());

/**
 * 把「main.cpp」拆成名字和后缀。最后一个点之后是后缀（转小写），名字保持原样。
 * 没有点、点在开头（`.gitignore`）、点在末尾的，都当没有后缀；点在末尾时点本身丢掉。
 */
export const splitFileName = (full: string): {name: string; ext: string} => {
    const trimmed = full.trim();
    const dot = trimmed.lastIndexOf('.');
    if (dot <= 0) {
        return {name: trimmed, ext: ''};
    }
    if (dot === trimmed.length - 1) {
        return {name: trimmed.slice(0, dot), ext: ''};
    }
    return {name: trimmed.slice(0, dot), ext: trimmed.slice(dot + 1).toLowerCase()};
};

/**
 * 没有后缀的文件（Makefile、LICENSE）存成 `.txt`：协作服务和存档都要求资源名是 `<校验和>.<后缀>`，
 * 后缀不能为空。
 */
export const NO_EXTENSION = 'txt';

/**
 * 服务端只认 1 到 8 个字母数字的后缀（`collab-server/src/api.rs` 的 `asset_name`）。
 * 超出的文件传不上去，在建的时候就拦住，别等到协作里才失败。
 */
export const validExtension = (ext: string): boolean => /^[a-z0-9]{1,8}$/.test(ext);
