/**
 * Folders in the sprite list: colours and the flat grouping the list is drawn with.
 *
 * 角色的文件夹是它自己的 `folder` 字段（见 vm/tree.ts，那里是唯一改文件夹的地方），名字是纯名字。
 * 以前这里还有按名字里的 `/`、`//` 切前缀的函数，数据层重构之后全部拆掉了；老作品里的前缀由 VM
 * 载入时一次性转成字段（scratch-vm 的 `util/folder-tree`）。
 */

/**
 * A colour for each folder, so two folders next to each other are told apart
 * at a glance.  The same name always gets the same colour, which matters
 * because the list is rebuilt on every change.
 */
/* 积木类别色的令牌（theme.css）：主题换了类别色，文件夹跟着换。只进 CSS，所以能是 var()。 */
const COLOURS = [
    'var(--g-cat-motion)', 'var(--g-cat-looks)', 'var(--g-cat-sounds)', 'var(--g-cat-data)',
    'var(--g-cat-sensing)', 'var(--g-cat-pen)', 'var(--g-cat-more)'
];

export const folderColour = (folder: string): string => {
    let hash = 0;
    for (let i = 0; i < folder.length; i++) {
        hash = ((hash << 5) - hash + folder.charCodeAt(i)) | 0;
    }
    return COLOURS[Math.abs(hash) % COLOURS.length];
};

export interface Row<T> {
    kind: 'folder' | 'sprite';
    /** The folder's name, or the folder a sprite is in. */
    folder: string | null;
    /** Present on sprite rows. */
    target?: T;
    /** How many sprites the folder holds; present on folder rows. */
    count?: number;
}

/**
 * Lay the sprites out as rows: each folder once, in the place its first sprite
 * appears, followed by its sprites when it is open.
 */
export const foldRows = <T extends {folder?: string}>(
    targets: T[],
    open: Set<string>
): Row<T>[] => {
    const rows: Row<T>[] = [];
    const counted = new Map<string, number>();
    for (const target of targets) {
        const folder = target.folder;
        if (folder) {
            counted.set(folder, (counted.get(folder) ?? 0) + 1);
        }
    }
    const shown = new Set<string>();
    for (const target of targets) {
        const folder = target.folder;
        if (!folder) {
            rows.push({kind: 'sprite', folder: null, target});
            continue;
        }
        if (!shown.has(folder)) {
            shown.add(folder);
            rows.push({kind: 'folder', folder, count: counted.get(folder) ?? 0});
        }
        if (open.has(folder)) {
            rows.push({kind: 'sprite', folder, target});
        }
    }
    return rows;
};
