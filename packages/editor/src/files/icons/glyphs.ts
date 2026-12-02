import type {FileKind} from '@/files/gandiFiles';
import {tm} from '@/i18n';

/**
 * 文件图标库：文件树里出现的每一种东西（文件夹、积木页、声音、各类文件）叫一个「图标位」，
 * 每个图标位只画一遍骨架，「线描」「实心」两套预设都从这一份生成，所以它们永远是同一套形状。
 * 第三套预设 Material 是 sprite.ts 里那份现成的彩色图标，见 FileIcon。
 *
 * 规矩：24 格、线宽 2、圆头圆角，显示 16px，和编辑器里到处在用的 Lucide 同一支笔；大部分路径就是
 * Lucide 的（ISC），积木页和几个字母是照同样的规矩画的。不放品牌 Logo，JS、Python 用字母写。
 *
 * 颜色只按家族（family）分，不按文件类型分：形状负责分辨是什么，颜色负责分组。
 * 家族色在 file-icon.css 里，全部取主题已有的变量，换主题跟着变。
 */

export type IconFamily = 'plain' | 'block' | 'sound' | 'media' | 'code' | 'ext';

export interface Glyph {
    fam: IconFamily;
    /** 主题工作室里显示的名字。 */
    name: string;
    /** 线描画什么（全部描边）。 */
    line: string;
    /** 闭合的外形：实心时铺满。 */
    fill?: string;
    /** 实心时在外形上挖掉的线。 */
    knock?: string;
    /** 实心时留在外形之外、继续描边的线。字母这类没有外形的图标只有它，实心时加粗。 */
    keep?: string;
}

const P = (d: string): string => `<path d="${d}"/>`;

const FOLDER = 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z';
const FLAP = 'm6 14 1.5-2.9A2 2 0 0 1 9.24 10H20';
const BOX = 'M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z';
const BOX_EDGES = P('m3.3 7 8.7 5 8.7-5') + P('M12 22V12');
const LAYER = 'm12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z';
const LAYERS_BELOW = P('m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65') + P('m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65');
const FILE = 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z';
const FOLD = 'M14 2v4a2 2 0 0 0 2 2h4';
const SPEAKER = 'M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z';
const WAVES = P('M16 9a5 5 0 0 1 0 6') + P('M19.364 18.364a9 9 0 0 0 0-12.728');
const BARS = ['M2 10v3', 'M6 6v11', 'M10 3v18', 'M14 8v7', 'M18 5v13', 'M22 10v3'].map(P).join('');
const NOTE_HEADS = '<circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>';
const NOTE_STEM = P('M9 18V5l12-2v13');
const KEYBOARD = '<rect x="2" y="4" width="20" height="16" rx="2"/>';
const KEYS = P('M2 12h20') + P('M7 12v8') + P('M12 12v8') + P('M17 12v8');
const RECT18 = '<rect x="3" y="3" width="18" height="18" rx="2"/>';
const PICTURE = '<circle cx="9" cy="9" r="2"/>' + P('m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21');
const PLAY = 'M10 8.5v7l5.5-3.5Z';
const CUBE = 'm21.12 6.4-6.05-4.06a2 2 0 0 0-2.17-.05L2.95 8.41a2 2 0 0 0-.95 1.7v5.82a2 2 0 0 0 .88 1.66l6.05 4.07a2 2 0 0 0 2.17.05l9.95-6.12a2 2 0 0 0 .95-1.7V8.06a2 2 0 0 0-.88-1.66Z';
const CUBE_EDGES = P('M10 22v-8L2.25 9.15') + P('m10 14 11.77-6.87');
const PUZZLE = 'M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z';
const GHOST = 'M12 2a8 8 0 0 0-8 8v12l3-3 2.5 2.5L12 19l2.5 2.5L17 19l3 3V10a8 8 0 0 0-8-8z';
const SHACKLE = P('M7 11V7a5 5 0 0 1 10 0v4');
const LOCK_BODY = '<rect x="3" y="11" width="18" height="11" rx="2"/>';
const LID = '<rect x="2" y="3" width="20" height="5" rx="1"/>';
const SLIDERS = P('M20 7h-9') + P('M14 17H5');
const KNOBS = '<circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>';
const BALL = '<circle cx="12" cy="12" r="9.5"/>';
const SHINE = P('M7 11a5 5 0 0 1 4-4');
const BRACES = P('M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1') +
    P('M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1');
const ANGLES = P('m18 16 4-4-4-4') + P('m6 8-4 4 4 4') + P('m14.5 4-5 16');
const HASH = P('M4 9h16') + P('M4 15h16') + P('M10 3 8 21') + P('M16 3l-2 18');
const GRID_LINES = P('M12 3v18') + P('M3 9h18') + P('M3 15h18');
const TEXT_LINES = P('M16 13H8') + P('M16 17H8');
const TYPE_T = P('M4 7V4h16v3') + P('M9 20h6') + P('M12 4v16');

/* 积木页：叠起来的两块积木，第二块短一点。16px 下积木的凹口只会糊成一团，帽子积木又和文件夹的标签太像。 */
const BLOCKS = '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="12" height="6" rx="2"/>';
/* 角色自己的第一页：第二块再短一点，右下角一个点。 */
const BLOCKS_ROOT = '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="11" height="6" rx="2"/>';
const ROOT_DOT = '<circle cx="19" cy="17" r="2.2" fill="currentColor" stroke="none"/>';

/* 字母：和别的图标同一支笔写，不用字体，任何机器上都一样。 */
const LETTER_J = P('M10 4v11.2a3.8 3.8 0 0 1-7.2 1.6');
const LETTER_S = P('M21 7.2C20.3 5.2 18.7 4 16.8 4c-2.3 0-3.9 1.5-3.9 3.5 0 4.9 8.6 3.6 8.6 8.8 0 2.2-1.9 3.7-4.4 3.7-2.2 0-3.9-1.2-4.6-3.2');
const LETTER_T = P('M2.5 4.5H11M6.75 4.5V20');
const LETTERS_PY = P('M3.5 20V4H9a4.5 4.5 0 0 1 0 9H3.5') + P('M14.5 9l3.7 7.5M22 9l-5.8 12.5');
const LETTERS_MD = P('M2.5 18V6l5 6.5 5-6.5v12') + P('M18 6v12M14.5 14.5 18 18l3.5-3.5');

export const GLYPHS = {
    /* 结构 */
    folder: {fam: 'plain', name: tm('文件夹'), line: P(FOLDER), fill: P(FOLDER)},
    folderOpen: {
        fam: 'plain', name: tm('打开的文件夹'),
        line: P('m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2'),
        fill: P('M4 20h14.45a2 2 0 0 0 1.95-1.5l1.54-6A2 2 0 0 0 20 10V8a2 2 0 0 0-2-2h-5.93a2 2 0 0 1-1.67-.9l-.81-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'),
        knock: P(FLAP)
    },
    module: {fam: 'plain', name: tm('模块'), line: P(BOX) + BOX_EDGES, fill: P(BOX), knock: BOX_EDGES},
    scenes: {fam: 'plain', name: tm('跨场景'), line: P(LAYER) + LAYERS_BELOW, fill: P(LAYER), keep: LAYERS_BELOW},

    /* 作品里的东西 */
    page: {fam: 'block', name: tm('积木页'), line: BLOCKS, fill: BLOCKS},
    pageRoot: {fam: 'block', name: tm('角色的第一页'), line: BLOCKS_ROOT + ROOT_DOT, fill: BLOCKS_ROOT, keep: ROOT_DOT},
    sound: {fam: 'sound', name: tm('声音'), line: P(SPEAKER) + WAVES, fill: P(SPEAKER), keep: WAVES},

    /* 代码和数据 */
    js: {fam: 'code', name: 'JavaScript', line: LETTER_J + LETTER_S, keep: LETTER_J + LETTER_S},
    ts: {fam: 'code', name: 'TypeScript', line: LETTER_T + LETTER_S, keep: LETTER_T + LETTER_S},
    py: {fam: 'code', name: 'Python', line: LETTERS_PY, keep: LETTERS_PY},
    json: {fam: 'code', name: 'JSON', line: BRACES, keep: BRACES},
    shader: {fam: 'code', name: tm('着色器'), line: BALL + SHINE, fill: BALL, knock: SHINE},
    code: {fam: 'code', name: tm('其他代码'), line: ANGLES, keep: ANGLES},
    css: {fam: 'code', name: tm('样式表'), line: HASH, keep: HASH},
    table: {fam: 'code', name: tm('表格'), line: RECT18 + GRID_LINES, fill: RECT18, knock: GRID_LINES},
    db: {
        fam: 'code', name: tm('数据库'),
        line: '<ellipse cx="12" cy="5" rx="9" ry="3"/>' + P('M3 5V19A9 3 0 0 0 21 19V5') + P('M3 12A9 3 0 0 0 21 12'),
        fill: P('M3 5V19A9 3 0 0 0 21 19V5A9 3 0 0 0 3 5Z'),
        knock: P('M3 5A9 3 0 0 0 21 5') + P('M3 12A9 3 0 0 0 21 12')
    },
    ext: {fam: 'ext', name: tm('扩展'), line: P(PUZZLE), fill: P(PUZZLE)},

    /* 图片和视频 */
    image: {fam: 'media', name: tm('图片'), line: RECT18 + PICTURE, fill: RECT18, knock: PICTURE},
    video: {fam: 'media', name: tm('视频'), line: RECT18 + P(PLAY), fill: RECT18, knock: `<path d="${PLAY}" fill="#000"/>`},
    cube: {fam: 'media', name: tm('3D 模型'), line: P(CUBE) + CUBE_EDGES, fill: P(CUBE), knock: CUBE_EDGES},

    /* 声音文件 */
    audio: {fam: 'sound', name: tm('音频文件'), line: BARS, keep: BARS},
    score: {fam: 'sound', name: tm('乐曲'), line: NOTE_STEM + NOTE_HEADS, fill: NOTE_HEADS, keep: NOTE_STEM},
    instrument: {fam: 'sound', name: tm('音色'), line: KEYBOARD + KEYS, fill: KEYBOARD, knock: KEYS},

    /* 普通文件 */
    md: {fam: 'plain', name: 'Markdown', line: LETTERS_MD, keep: LETTERS_MD},
    text: {fam: 'plain', name: tm('文本'), line: P(FILE) + P(FOLD) + P('M10 9H8') + TEXT_LINES, fill: P(FILE), knock: P(FOLD) + TEXT_LINES},
    file: {fam: 'plain', name: tm('其他文件'), line: P(FILE) + P(FOLD), fill: P(FILE), knock: P(FOLD)},
    config: {fam: 'plain', name: tm('配置'), line: SLIDERS + KNOBS, fill: KNOBS, keep: SLIDERS},
    font: {fam: 'plain', name: tm('字体'), line: TYPE_T, keep: TYPE_T},
    zip: {
        fam: 'plain', name: tm('压缩包'),
        line: LID + P('M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8') + P('M10 12h4'),
        fill: LID + P('M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z'),
        knock: P('M10 12h4')
    },
    lock: {fam: 'plain', name: tm('锁定文件'), line: LOCK_BODY + SHACKLE, fill: LOCK_BODY, keep: SHACKLE},

    /* 作品文件 */
    sb3: {
        fam: 'block', name: tm('作品文件'),
        line: '<rect x="14" y="3" width="7" height="7" rx="1"/>' + P('M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3'),
        fill: '<rect x="14" y="3" width="7" height="7" rx="1"/>' + P('M3 8a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v6h6a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z'),
        knock: P('M10 21v-7H3')
    },
    sprite: {
        fam: 'block', name: tm('角色文件'),
        line: P('M9 10h.01') + P('M15 10h.01') + P(GHOST),
        fill: P(GHOST),
        knock: '<circle cx="9" cy="10" r="1" fill="#000" stroke="none"/><circle cx="15" cy="10" r="1" fill="#000" stroke="none"/>'
    }
} satisfies Record<string, Glyph>;

export type IconSlot = keyof typeof GLYPHS;

export const ICON_SLOTS = Object.keys(GLYPHS) as IconSlot[];

export const glyphOf = (slot: IconSlot): Glyph => GLYPHS[slot];

/* 文件 → 图标位 ------------------------------------------------------------------- */

const EXT_GROUPS: Array<[IconSlot, string]> = [
    ['js', 'js cjs mjs jsx'],
    ['ts', 'ts tsx'],
    ['py', 'py pyw'],
    ['json', 'json json5 jsonc'],
    ['shader', 'glsl frag vert wgsl'],
    ['css', 'css sass scss less'],
    ['table', 'csv tsv xls xlsx'],
    ['db', 'sql'],
    ['code', 'c cc cpp cs cxx dart erl ex exs go gql graphql h hh hpp hs htm html hxx java kt kts lua nim php pl proto r rb rs scala sol svelte swift vue wasm xml zig'],
    ['md', 'md markdown'],
    ['text', 'txt text log pdf doc docx ppt pptx srt vtt tex'],
    ['config', 'cfg conf env ini properties toml yaml yml lang rc make mk cmake gradle'],
    ['font', 'eot otf ttf woff woff2'],
    ['zip', '7z bz2 gz rar tar tgz xz zip'],
    ['lock', 'lock'],
    ['image', 'ai avif bmp gif ico jpeg jpg png psd svg tif tiff webp'],
    ['video', 'avi mkv mov mp4 webm'],
    ['audio', 'aac flac m4a mp3 ogg wav'],
    ['score', 'mid midi'],
    ['cube', 'fbx glb gltf obj'],
    ['sb3', 'sb3'],
    ['sprite', 'sprite2 sprite3']
];

const EXT_SLOT = new Map<string, IconSlot>(
    EXT_GROUPS.flatMap(([slot, exts]) => exts.split(' ').map(ext => [ext, slot] as [string, IconSlot]))
);

/** 没有后缀、靠整个文件名认的。 */
const NAME_SLOT = new Map<string, IconSlot>([
    ...['.babelrc', '.editorconfig', '.env', '.env.local', '.eslintrc', '.gitattributes', '.gitignore', '.prettierrc', 'dockerfile', 'makefile']
        .map(name => [name, 'config'] as [string, IconSlot]),
    ...['licence', 'license', 'readme'].map(name => [name, 'text'] as [string, IconSlot])
]);

const KIND_SLOT: Partial<Record<FileKind, IconSlot>> = {
    JavaScript: 'js',
    Python: 'py',
    Json: 'json',
    GLSL: 'shader'
};

/** 一个文件用哪个图标位：特殊文件名 > 后缀 > 类型 > 兜底，和 Material 那套的顺序一样。 */
export const slotOfFile = ({ext, fileName, kind}: {ext?: string; fileName?: string; kind?: FileKind}): IconSlot => {
    if (kind === 'Extension') {
        return 'ext';
    }
    const base = (fileName ?? '').split('/').pop()!.trim().toLowerCase();
    const named = base ? NAME_SLOT.get(base) : undefined;
    if (named) {
        return named;
    }
    let suffix = (ext ?? '').toLowerCase();
    if (!suffix && base) {
        const dot = base.lastIndexOf('.');
        suffix = dot > 0 ? base.slice(dot + 1) : '';
    }
    return EXT_SLOT.get(suffix) ?? (kind ? KIND_SLOT[kind] : undefined) ?? 'file';
};

/* 生成 sprite --------------------------------------------------------------------- */

const OUTLINE = 'fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"';

const lineSymbol = (slot: IconSlot): string =>
    `<symbol id="gi-line-${slot}" viewBox="0 0 24 24"><g ${OUTLINE} stroke-width="2">${glyphOf(slot).line}</g></symbol>`;

const solidSymbol = (slot: IconSlot): string => {
    const {fill, knock, keep} = glyphOf(slot);
    // 外形再描 1 的边：实心的角才和线描一样圆，分量也对得上。
    const painted = fill ? `fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"` : '';
    let body = '';
    if (fill && knock) {
        const mask = `gi-knock-${slot}`;
        body = `<mask id="${mask}" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/>` +
            `<g fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${knock}</g></mask>` +
            `<g mask="url(#${mask})" ${painted}>${fill}</g>`;
    } else if (fill) {
        body = `<g ${painted}>${fill}</g>`;
    }
    const rest = keep ? `<g ${OUTLINE} stroke-width="${fill ? 2.2 : 2.8}">${keep}</g>` : '';
    return `<symbol id="gi-solid-${slot}" viewBox="0 0 24 24">${body}${rest}</symbol>`;
};

/** 线描、实心两套预设的全部 symbol。 */
export const glyphSymbols = (): string => ICON_SLOTS.map(slot => lineSymbol(slot) + solidSymbol(slot)).join('');
