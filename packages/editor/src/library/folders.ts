/**
 * 资源库文件夹路径的纯字符串工具。
 *
 * 库里的文件夹是条目上一个独立字段，作品级，以 `//` 分隔（`关卡//子`）；根是 `''`。
 * 整个产品的文件夹分隔符统一是两个斜杠 —— 角色名（`vm/folders.ts`）、造型和声音名
 * （`files/assets.ts`）、资源库，都一样，和 Gandi 2.0 的写法一致。
 *
 * 老作品里可能存着单斜杠的路径（`关卡/子`）：没有 `//` 的路径按单个 `/` 拆，读进来就
 * 规范成 `//` 的写法，下次保存写出去的就是新写法。
 *
 * 规范化规则：trim、去首尾分隔符、折叠连续分隔符、每段 trim 后非空。
 */

export const SEP = '//';

/** 拆成一级一级：有 `//` 按 `//`，没有的老路径按单个 `/`。 */
const partsOf = (path: string): string[] => {
    const raw = String(path ?? '');
    return (raw.includes(SEP) ? raw.split(SEP) : raw.split('/'))
        .map(s => s.trim())
        .filter(Boolean);
};

export const normalizeFolder = (path: string): string => partsOf(path).join(SEP);

/** 文件夹所在的文件夹；顶层的是 `''`。 */
export const folderParent = (path: string): string => partsOf(path).slice(0, -1).join(SEP);

/** 路径最后一段：文件夹叫什么。 */
export const folderBase = (path: string): string => partsOf(path).slice(-1)[0] ?? '';

export const joinFolder = (parent: string, name: string): string =>
    normalizeFolder(parent ? `${parent}${SEP}${name}` : name);

/** 几层深：根 0，`关卡` 1，`关卡//子` 2。 */
export const folderDepth = (path: string): number => partsOf(path).length;

/** `a//b//c` → `['a', 'a//b']`，不含自己。 */
export const ancestorsOf = (path: string): string[] => {
    const parts = partsOf(path);
    const out: string[] = [];
    for (let i = 1; i < parts.length; i++) {
        out.push(parts.slice(0, i).join(SEP));
    }
    return out;
};

/**
 * `path` 是不是在 `folder` 里（含自己和所有子孙）。
 *
 * `folder` 为根时一律为真 —— 根装着一切。要「只看根上直接放着的」，调用方比较
 * `path === ''`，别用这个。
 */
export const isInside = (path: string, folder: string): boolean => {
    const p = normalizeFolder(path);
    const f = normalizeFolder(folder);
    return f === '' ? true : p === f || p.startsWith(`${f}${SEP}`);
};

/**
 * 树的顺序：逐段比较，父先于子，同级按名字（数字按数值）。
 *
 * 不能整串 localeCompare：分隔符在各家排序规则里位置不定，`a//b` 可能排到 `ab` 后面去，
 * 树就乱了。
 */
export const compareFolders = (a: string, b: string): number => {
    const pa = partsOf(a);
    const pb = partsOf(b);
    const n = Math.min(pa.length, pb.length);
    for (let i = 0; i < n; i++) {
        const c = pa[i].localeCompare(pb[i], 'zh-Hans-CN', {numeric: true, sensitivity: 'base'});
        if (c !== 0) {
            return c;
        }
    }
    return pa.length - pb.length;
};

/**
 * 树上要画的全部文件夹：条目所在的、空的、以及它们的每一级祖先，去重排好序，
 * 不含根。
 */
export const foldersFromEntries = (
    entries: readonly {folder: string}[],
    emptyFolders: Iterable<string>
): string[] => {
    const set = new Set<string>();
    const add = (raw: string): void => {
        const path = normalizeFolder(raw);
        if (!path) {
            return;
        }
        set.add(path);
        for (const ancestor of ancestorsOf(path)) {
            set.add(ancestor);
        }
    };
    for (const entry of entries) {
        add(entry.folder);
    }
    for (const folder of emptyFolders) {
        add(folder);
    }
    return [...set].sort(compareFolders);
};

/** 直接子文件夹（不含孙辈），按树序。 */
export const childrenOf = (folders: readonly string[], parent: string): string[] =>
    folders.filter(f => folderParent(f) === normalizeFolder(parent));
