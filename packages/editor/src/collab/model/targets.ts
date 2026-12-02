/**
 * 角色层面的协作记录：属性、注释、代码框、变量、造型、声音、代码文件、扩展存储。
 *
 * 每一项都有一对函数：从 VM 读出**编辑态**（`read…`）、把记录写回 VM（在 sync/apply
 * 里）。"编辑态"是评审意见 2.1 的要求 —— 运行时角色跑来跑去、变量值变来变去都不进
 * 文档，只有编辑器里显式改的才算。所以这里读属性时**不从 VM 读位置/造型/变量值**，
 * 这些由同步引擎在"显式编辑"时单独记（见 sync/engine 的 noteEdit）。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 角色的编辑态属性。 */
export interface PropsRecord {
    name: string;
    isStage: boolean;
    /** 在角色列表里的先后 */
    fi?: string;
    x?: number;
    y?: number;
    size?: number;
    direction?: number;
    visible?: boolean;
    draggable?: boolean;
    rotationStyle?: string;
    currentCostume?: string | null;
    volume?: number;
    tempo?: number;
    videoTransparency?: number;
    videoState?: string;
    textToSpeechLanguage?: string | null;
    layerOrder?: number;
    stretch?: [number, number];
    rotationCenterOffset?: [number, number];
    bubbleStyle?: Any;
    interpolationMode?: string;
    interpolationTolerance?: number;
    /** 场景归属：`'*'`、场景 id 数组，或所在场景 id */
    scene?: Any;
    /** 角色在舞台级命名空间里的文件夹（路径用 / 分隔）；名字是纯名字，不带前缀 */
    folder?: string;
    /** 这个角色（舞台）自己的文件夹清单，含空文件夹；舞台的同时是放角色的那些文件夹 */
    folders?: string[];
    /** 还没建出来、等第一次用到再建的默认文件夹（'costume' / 'sound'）；没有这个键就是不自动建 */
    autoFolders?: string[];
    /** 每一层的手动顺序（`{文件夹路径: [子项 key]}`）；没有这个键就是全按默认规则排 */
    order?: Record<string, string[]>;
    /** 文件夹的图标和颜色（`{文件夹路径: {icon, colour}}`）；没设过就没有这个键 */
    folderStyles?: Record<string, {icon?: string; colour?: string}>;
}

export interface CommentRecord {
    blockId: string | null;
    x: number | null;
    y: number | null;
    width: number;
    height: number;
    minimized: boolean;
    text: string;
}

export interface VariableRecord {
    name: string;
    type: string;
    isCloud?: boolean;
    value: Any;
}

export interface CostumeRecord {
    name: string;
    fi: string;
    assetId: string;
    md5ext: string;
    dataFormat: string;
    bitmapResolution?: number;
    rotationCenterX?: number;
    rotationCenterY?: number;
    libraryId?: string;
    /** 在所属角色里的文件夹（路径用 / 分隔），不在文件夹里就没有这个键 */
    folder?: string;
}

export interface SoundRecord {
    name: string;
    fi: string;
    assetId: string;
    md5ext: string;
    dataFormat: string;
    format?: string;
    rate?: number;
    sampleCount?: number;
    libraryId?: string;
    folder?: string;
}

const round = (n: unknown): number | undefined =>
    typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 1000) / 1000 : undefined;

/** 编辑态属性里那些"只在显式编辑时写"的键。 */
export const MOTION_KEYS = [
    'x', 'y', 'size', 'direction', 'visible', 'currentCostume', 'volume', 'layerOrder'
] as const;

/**
 * 角色属于哪个场景：场景 id；跨场景角色是 `'*'` 或场景 id 数组；单场景作品（还没有场景
 * 记录）不写。
 */
export const sceneOf = (t: Any): Any => {
    const s = t.runtime?.scenes;
    if (!s?.scenes?.length) {
        return undefined;
    }
    const set = s.sceneSetOf?.(t);
    if (set) {
        return set;
    }
    return t.sceneId ?? undefined;
};

/** 从 VM 读角色属性；`motion` 为 false 时不读 MOTION_KEYS（运行时会变的那些）。 */
export const readProps = (t: Any, motion: boolean): PropsRecord => {
    const p: PropsRecord = {name: t.isStage ? 'Stage' : t.getName(), isStage: !!t.isStage};
    const scene = sceneOf(t);
    if (scene !== undefined) {
        p.scene = scene;
    }
    // 文件夹：独立字段，名字里不再带前缀。清单整份同步（顺序就是显示顺序）
    if (!t.isStage && typeof t.folder === 'string' && t.folder) {
        p.folder = t.folder;
    }
    if (Array.isArray(t.folders) && t.folders.length) {
        p.folders = t.folders.slice();
    }
    // 和清单一起走：对面要知道哪个默认文件夹还没建过，才不会把别人删掉的又建出来
    if (Array.isArray(t.autoFolders) && t.autoFolders.length) {
        p.autoFolders = t.autoFolders.slice();
    }
    if (t.order && Object.keys(t.order).length) {
        p.order = JSON.parse(JSON.stringify(t.order));
    }
    if (t.folderStyles && Object.keys(t.folderStyles).length) {
        p.folderStyles = JSON.parse(JSON.stringify(t.folderStyles));
    }
    if (!t.isStage) {
        p.draggable = !!t.draggable;
        p.rotationStyle = t.rotationStyle;
        if (Array.isArray(t.stretch) && (t.stretch[0] !== 100 || t.stretch[1] !== 100)) {
            p.stretch = [t.stretch[0], t.stretch[1]];
        }
        if (Array.isArray(t.rotationCenterOffset) &&
            (t.rotationCenterOffset[0] !== 0 || t.rotationCenterOffset[1] !== 0)) {
            p.rotationCenterOffset = [t.rotationCenterOffset[0], t.rotationCenterOffset[1]];
        }
        if (t.bubbleStyle) {
            p.bubbleStyle = {...t.bubbleStyle};
        }
        if (t.interpolationSetting) {
            p.interpolationMode = t.interpolationSetting;
        }
        if (typeof t.interpolationToleranceSetting === 'number') {
            p.interpolationTolerance = t.interpolationToleranceSetting;
        }
    } else {
        if (typeof t.tempo === 'number') {
            p.tempo = t.tempo;
        }
        if (typeof t.videoTransparency === 'number') {
            p.videoTransparency = t.videoTransparency;
        }
        if (typeof t.videoState === 'string') {
            p.videoState = t.videoState;
        }
        if (t.textToSpeechLanguage !== undefined) {
            p.textToSpeechLanguage = t.textToSpeechLanguage ?? null;
        }
    }
    if (motion) {
        Object.assign(p, readMotion(t));
    }
    return p;
};

export const readMotion = (t: Any): Partial<PropsRecord> => {
    const m: Partial<PropsRecord> = {};
    if (!t.isStage) {
        m.x = round(t.x);
        m.y = round(t.y);
        m.size = round(t.size);
        m.direction = round(t.direction);
        m.visible = !!t.visible;
    }
    const costumes = t.getCostumes?.() ?? [];
    m.currentCostume = costumes[t.currentCostume]?.id ?? null;
    m.volume = round(t.volume);
    return m;
};

export const readComments = (t: Any): Record<string, CommentRecord> => {
    const out: Record<string, CommentRecord> = {};
    for (const id in t.comments || {}) {
        const c = t.comments[id];
        out[id] = {
            blockId: c.blockId ?? null,
            x: typeof c.x === 'number' ? round(c.x)! : null,
            y: typeof c.y === 'number' ? round(c.y)! : null,
            width: round(c.width) ?? 200,
            height: round(c.height) ?? 200,
            minimized: !!c.minimized,
            text: String(c.text ?? '')
        };
    }
    return out;
};

export const readFrames = (t: Any): Record<string, Any> => {
    const out: Record<string, Any> = {};
    const frames = t.frames?._frames || {};
    for (const id in frames) {
        const f = frames[id];
        // 没有这个框（问的是一个还不存在的 id）：没有记录可读
        if (!f) {
            continue;
        }
        out[id] = {
            title: f.title,
            color: f.color,
            locked: !!f.locked,
            collapsed: !!f.collapsed,
            blocks: Array.isArray(f.blocks) ? f.blocks.slice() : [],
            x: round(f.x) ?? 0,
            y: round(f.y) ?? 0,
            width: round(f.width) ?? 0,
            height: round(f.height) ?? 0
        };
    }
    return out;
};

/**
 * 变量：结构（名字、类型、云变量）随时读；值只在 `withValues` 时读。
 *
 * 场景幽灵（别的场景有这个 id 的占位）不算。
 */
export const readVariables = (t: Any, withValues: boolean): Record<string, VariableRecord> => {
    const out: Record<string, VariableRecord> = {};
    for (const id in t.variables || {}) {
        const v = t.variables[id];
        if (!v || v.isSceneGhost || v.sceneGhost) {
            continue;
        }
        const rec: VariableRecord = {name: v.name, type: v.type || '', value: null};
        if (v.isCloud) {
            rec.isCloud = true;
        }
        if (withValues) {
            rec.value = Array.isArray(v.value) ? v.value.slice() : v.value;
        }
        out[id] = rec;
    }
    return out;
};

export const readCostumes = (t: Any, fis: string[]): Record<string, CostumeRecord> => {
    const out: Record<string, CostumeRecord> = {};
    const costumes = t.getCostumes?.() ?? [];
    costumes.forEach((c: Any, i: number) => {
        if (c.isRuntimeAsyncLoad) {
            return;
        }
        const src = c.broken || c;
        const rec: CostumeRecord = {
            name: c.name,
            fi: fis[i],
            assetId: src.assetId,
            md5ext: src.md5 || `${src.assetId}.${src.dataFormat}`,
            dataFormat: String(src.dataFormat || '').toLowerCase()
        };
        if (src.bitmapResolution !== undefined) {
            rec.bitmapResolution = src.bitmapResolution;
        }
        if (c.libraryId) {
            rec.libraryId = c.libraryId;
        }
        if (c.folder) {
            rec.folder = c.folder;
        }
        if (typeof src.rotationCenterX === 'number') {
            rec.rotationCenterX = round(src.rotationCenterX);
        }
        if (typeof src.rotationCenterY === 'number') {
            rec.rotationCenterY = round(src.rotationCenterY);
        }
        out[c.id] = rec;
    });
    return out;
};

export const readSounds = (t: Any, fis: string[]): Record<string, SoundRecord> => {
    const out: Record<string, SoundRecord> = {};
    const sounds = t.getSounds?.() ?? t.sprite?.sounds ?? [];
    sounds.forEach((s: Any, i: number) => {
        if (s.isRuntimeAsyncLoad) {
            return;
        }
        const src = s.broken || s;
        const rec: SoundRecord = {
            name: s.name,
            fi: fis[i],
            assetId: src.assetId,
            md5ext: src.md5 || `${src.assetId}.${src.dataFormat}`,
            dataFormat: String(src.dataFormat || '').toLowerCase()
        };
        if (src.format !== undefined) {
            rec.format = src.format;
        }
        if (typeof src.rate === 'number') {
            rec.rate = src.rate;
        }
        if (typeof src.sampleCount === 'number') {
            rec.sampleCount = src.sampleCount;
        }
        /*
         * 资源库条目的身份跟着走。不带的话，别人那边每换一次音频（声音编辑器自动存回、换了一份
         * md5），装进来的声音都没有 libraryId，资源库只能按新 md5 新建一个条目，旧的那个留下来变成
         * "未使用" —— 协作一会儿资源库里就堆出几十条同名的"乐曲"。
         */
        if (s.libraryId) {
            rec.libraryId = s.libraryId;
        }
        if (s.folder) {
            rec.folder = s.folder;
        }
        out[s.id] = rec;
    });
    return out;
};

export const readCodeFiles = (t: Any): Any =>
    (t.codeFiles && t.codeFiles.files && t.codeFiles.files.length) ? JSON.parse(JSON.stringify(t.codeFiles)) : null;

export const readExtensionStorage = (t: Any): Any => {
    const s = t.extensionStorage;
    if (!s || typeof s !== 'object' || Object.keys(s).length === 0) {
        return null;
    }
    return JSON.parse(JSON.stringify(s));
};
