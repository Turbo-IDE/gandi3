import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Icon} from './icons';
import TextRow from './TextRow';
import {t} from '@/i18n';
import './outliner.css';

/**
 * 装配编辑器左栏的「大纲」：这个物体上装了什么。
 *
 * 一棵两级的树 —— 分节是枝，挂件和挂点是叶。视觉上和旁边的造型树（CostumeTree）是同一
 * 套东西：一样的行高、一样的 hover 底色、一样的选中竖条，两块并排看不出是两拨人写的。
 *
 * 它**不认识数据层**：行、分组、选中全从 props 来，动作全是回调。接线的人爱怎么组装都
 * 行（那边还要拼 undo、多选、右键菜单），这里只负责画和报事件；也因此单独喂假数据就能测。
 */

/** 折叠状态放哪。按 ns 存，换物体、换作品都不重来 —— 收起过的分节就该一直是收起的。 */
const FOLD_KEY = 'gandi3.engine.outliner';

/** 超过这么多行才给过滤框：十来行用眼睛找比打字快。 */
const FILTER_AT = 8;

/** 拖动排序用的 MIME。带前缀是为了不和造型树的拖动串台。 */
const MIME = 'application/x-gandi-rig-outliner';

export interface OutlinerRow {
    kind: 'anchor' | 'item';
    /** item 行是分节 id（ns），anchor 行是 'anchors' */
    ns: string;
    id: string;
    name: string;
    /** 收起时右边那行小字，来自 SectionDef.summary */
    summary?: string;
    tint?: string;
    /** 工具图标名（RigToolDef.icon）；挂点行给 'anchor' */
    icon?: string;
    on: boolean;
    locked: boolean;
    /** 这一件在哪一层：不给或 object 是整套造型共用，costume 是只属于当前这一张。 */
    layer?: 'object' | 'costume';
}

export interface OutlinerProps {
    /** 当前物体上的全部行，已按分节分好组（顺序即显示顺序） */
    rows: readonly OutlinerRow[];
    /** 分组头：ns → 标题与色点；'anchors' 组由组件自己写「挂点」 */
    groups: ReadonlyArray<{ns: string; title: string; tint?: string}>;
    /** 选中的行，key 是 `${ns}:${id}` */
    selected: readonly string[];
    /** 物体名字（根行）和它的造型数 */
    objectName: string;
    costumeCount: number;
    /** 存档里有、但扩展没装的分节：{ns, count} */
    missing?: ReadonlyArray<{ns: string; count: number}>;
    onSelect: (key: string, mode: 'set' | 'toggle' | 'range') => void;
    onRename: (ns: string, id: string, name: string) => void;
    onToggleOn: (ns: string, id: string, on: boolean) => void;
    onLock: (ns: string, id: string, locked: boolean) => void;
    onReorder: (ns: string, id: string, toIndex: number) => void;
    onDelete: (ns: string, id: string) => void;
    onMenu: (ns: string, id: string, at: {x: number; y: number}) => void;
    /** 哪几组现在是「这张造型单独配」（ns 名单）；不给就不显示这个开关。 */
    ownScopes?: readonly string[];
    /** 切换某一组是跟着物体还是这张造型单独配。 */
    onScope?: (ns: string, own: boolean) => void;
    onOpenExtensions?: () => void;
}

const keyOf = (row: {ns: string; id: string}): string => `${row.ns}:${row.id}`;

const readFolded = (): string[] => {
    try {
        const raw = window.localStorage.getItem(FOLD_KEY);
        const had: unknown = raw ? JSON.parse(raw) : null;
        return Array.isArray(had) ? had.filter((n: unknown): n is string => typeof n === 'string') : [];
    } catch {
        // 存储被禁掉、或者上一版写的格式对不上：当成一个都没收起。
        return [];
    }
};

/** 拖到哪儿了：哪一行、上边还是下边。插入线就画在这一行上。 */
interface DropAt {
    ns: string;
    index: number;
    after: boolean;
}

const OutlinerView: React.FC<OutlinerProps> = ({
    rows, groups, selected, objectName, costumeCount, missing, ownScopes, onScope,
    onSelect, onRename, onToggleOn, onLock, onReorder, onDelete, onMenu, onOpenExtensions
}) => {
    const [folded, setFolded] = useState<string[]>(readFolded);
    const [filter, setFilter] = useState('');
    const [renaming, setRenaming] = useState<string | null>(null);
    const [drop, setDrop] = useState<DropAt | null>(null);
    /*
     * 正在拖的那一行。dragover 里读不到 dataTransfer 的内容（浏览器只在 drop 那一下才
     * 给），而插入线得在 dragover 时就画出来，所以自己记一份。
     */
    const carried = useRef<{ns: string; id: string; index: number} | null>(null);

    useEffect(() => {
        try {
            window.localStorage.setItem(FOLD_KEY, JSON.stringify(folded));
        } catch {
            // 无痕窗口之类：收起状态这次就不留了，不值得为它报错。
        }
    }, [folded]);

    const chosen = useMemo(() => new Set(selected), [selected]);

    /* 每组的行，带上它在这一组里的真实下标 —— 过滤之后下标还得是原来的，不然拖动会排错。 */
    const byGroup = useMemo(() => {
        const map = new Map<string, Array<{row: OutlinerRow; index: number}>>();
        for (const row of rows) {
            const list = map.get(row.ns) ?? [];
            list.push({row, index: list.length});
            map.set(row.ns, list);
        }
        return map;
    }, [rows]);

    const needle = filter.trim().toLowerCase();
    const hit = (row: OutlinerRow): boolean => !needle || row.name.toLowerCase().includes(needle);

    const toggleFold = (ns: string): void => setFolded(was => (
        was.includes(ns) ? was.filter(n => n !== ns) : [...was, ns]
    ));

    const clickRow = (row: OutlinerRow, e: React.MouseEvent): void => {
        // Shift 先判：Shift 和 Ctrl 一起按下去的时候，人想的是「连到这里」。
        const mode = e.shiftKey ? 'range' : ((e.ctrlKey || e.metaKey) ? 'toggle' : 'set');
        onSelect(keyOf(row), mode);
    };

    const keyRow = (row: OutlinerRow, e: React.KeyboardEvent): void => {
        if (e.key === 'Delete') {
            e.preventDefault();
            onDelete(row.ns, row.id);
        } else if (e.key === 'F2') {
            e.preventDefault();
            setRenaming(keyOf(row));
        }
    };

    /* ---- 同一组内拖动排序 ---- */

    const dragProps = (row: OutlinerRow, index: number): React.HTMLAttributes<HTMLDivElement> => ({
        onDragStart: e => {
            carried.current = {ns: row.ns, id: row.id, index};
            e.dataTransfer.setData(MIME, keyOf(row));
            e.dataTransfer.effectAllowed = 'move';
        },
        onDragEnd: () => {
            carried.current = null;
            setDrop(null);
        },
        onDragOver: e => {
            const from = carried.current;
            // 跨组不接：一件东西换分节是另一回事，不是排序。
            if (!from || from.ns !== row.ns || from.id === row.id) {
                return;
            }
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const box = e.currentTarget.getBoundingClientRect();
            setDrop({ns: row.ns, index, after: e.clientY > box.top + (box.height / 2)});
        },
        onDrop: e => {
            const from = carried.current;
            const at = drop;
            carried.current = null;
            setDrop(null);
            if (!from || !at || from.ns !== at.ns) {
                return;
            }
            e.preventDefault();
            // 先把自己从队里拿走：落点在它后面的，都得往前挪一格。
            let to = at.index + (at.after ? 1 : 0);
            if (from.index < to) {
                to -= 1;
            }
            if (to !== from.index) {
                onReorder(from.ns, from.id, to);
            }
        }
    });

    const renderRow = (row: OutlinerRow, index: number): React.ReactNode => {
        const key = keyOf(row);
        const isRenaming = renaming === key;
        const line = drop && drop.ns === row.ns && drop.index === index ?
            (drop.after ? ' is-drop-after' : ' is-drop-before') :
            '';
        return (
            <div
                key={key}
                className={`p2-layer rig-outliner-row${chosen.has(key) ? ' is-on' : ''}${row.on ? '' : ' is-off'}${row.locked ? ' is-locked' : ''}${line}`}
                data-key={key}
                role="button"
                tabIndex={0}
                draggable={!isRenaming}
                onClick={e => clickRow(row, e)}
                onDoubleClick={() => setRenaming(key)}
                onKeyDown={e => keyRow(row, e)}
                onContextMenu={e => {
                    e.preventDefault();
                    onMenu(row.ns, row.id, {x: e.clientX, y: e.clientY});
                }}
                {...dragProps(row, index)}
            >
                <span className="p2-layer-icon rig-outliner-ico" style={{color: row.tint}}>
                    <Icon icon={row.icon ?? (row.kind === 'anchor' ? 'anchor' : undefined)} fallback={row.name} />
                </span>
                {isRenaming ? (
                    <span
                        className="rig-outliner-rename"
                        onBlur={() => setRenaming(null)}
                        /*
                         * 回车和 Esc 得在捕获阶段收：TextRow 自己把这两个键吃掉了
                         * （stopPropagation），冒泡阶段这里一个也看不到。收起编辑框要等
                         * 这一轮事件跑完，所以 TextRow 那边的提交照常发生。
                         */
                        onKeyDownCapture={e => {
                            if (e.key === 'Enter' || e.key === 'Escape') {
                                setRenaming(null);
                            }
                        }}
                    >
                        <TextRow
                            value={row.name}
                            onCommit={name => onRename(row.ns, row.id, name)}
                            ariaLabel={t('名字')}
                            autoFocus
                            selectOnFocus
                        />
                    </span>
                ) : (
                    <>
                        <span className="p2-layer-name">{row.name}</span>
                        {row.layer === 'costume' ? <span className="rig-row-layer" title={t('仅当前造型有这一件')}>{t('本帧')}</span> : null}
                        {row.summary ? <span className="rig-outliner-sum">{row.summary}</span> : null}
                    </>
                )}
                <button
                    type="button"
                    className={`p2-layer-btn rig-outliner-eye${row.on ? '' : ' is-active'}`}
                    title={row.on ? t('停用') : t('打开')}
                    aria-label={row.on ? t('停用') : t('打开')}
                    onClick={e => {
                        e.stopPropagation();
                        onToggleOn(row.ns, row.id, !row.on);
                    }}
                ><Icon icon={row.on ? 'eye' : 'eyeOff'} /></button>
                <button
                    type="button"
                    className={`p2-layer-btn rig-outliner-lock${row.locked ? ' is-active' : ''}`}
                    title={row.locked ? t('解锁') : t('锁定')}
                    aria-label={row.locked ? t('解锁') : t('锁定')}
                    onClick={e => {
                        e.stopPropagation();
                        onLock(row.ns, row.id, !row.locked);
                    }}
                ><Icon icon={row.locked ? 'lock' : 'unlock'} /></button>
            </div>
        );
    };

    const renderGroup = (group: {ns: string; title: string; tint?: string}): React.ReactNode => {
        const all = byGroup.get(group.ns) ?? [];
        const shown = all.filter(entry => hit(entry.row));
        // 过滤时把一行都没命中的组整个收走：空组头只是噪音。
        if (needle && !shown.length) {
            return null;
        }
        const open = !folded.includes(group.ns);
        const title = group.ns === 'anchors' ? t('挂点') : t(group.title);
        // 挂点是整个物体共用的，只有一列的那些能按造型单独配
        const scoped = Boolean(onScope) && group.ns !== 'anchors';
        const own = (ownScopes ?? []).includes(group.ns);
        return (
            <div className="rig-outliner-group" key={group.ns}>
                <div className="rig-outliner-headrow">
                    <button
                        type="button"
                        className="rig-outliner-head"
                        data-ns={group.ns}
                        aria-expanded={open}
                        onClick={() => toggleFold(group.ns)}
                    >
                        <span className={`p2-caret${open ? ' is-open' : ''}`}><Icon icon="chevron" /></span>
                        <span className="eng-dot" style={{background: group.tint ?? 'var(--g-text-dim)'}} />
                        <span className="rig-outliner-title">{title}</span>
                        <span className="eng-chip">{shown.length}</span>
                    </button>
                    {scoped ? (
                        <button
                            type="button"
                            className={`rig-outliner-scope${own ? ' is-own' : ''}`}
                            data-ns={group.ns}
                            data-own={own ? '1' : '0'}
                            title={own ? t('该分组仅属于当前造型，单击可恢复为整个物体共用') : t('该分组由整个物体共用，单击可为当前造型单独配置')}
                            onClick={() => onScope?.(group.ns, !own)}
                        >{own ? t('仅当前造型') : t('全部造型')}</button>
                    ) : null}
                </div>
                {open ? (
                    <div className="rig-outliner-rows">
                        {shown.map(entry => renderRow(entry.row, entry.index))}
                    </div>
                ) : null}
            </div>
        );
    };

    const gone = missing ?? [];

    return (
        <div className="rig-outliner">
            <div className="rig-outliner-object" title={objectName}>
                <span className="p2-layer-icon rig-outliner-ico"><Icon icon="objectSolid" /></span>
                <span className="p2-layer-name">{objectName}</span>
                <span className="eng-chip" title={t('造型数')}>{costumeCount}</span>
            </div>

            {rows.length > FILTER_AT ? (
                <input
                    type="text"
                    className="eng-text rig-outliner-filter"
                    value={filter}
                    placeholder={t('过滤')}
                    aria-label={t('过滤')}
                    spellCheck={false}
                    onChange={e => setFilter(e.target.value)}
                />
            ) : null}

            <div className="rig-outliner-list">
                {groups.map(renderGroup)}

                {gone.map(one => (
                    <div className="rig-outliner-missing" key={one.ns}>
                        <span className="p2-layer-name">{t('{name} ×{n} · 扩展未安装', {name: one.ns, n: one.count})}</span>
                        {onOpenExtensions ? (
                            <button type="button" className="eng-btn rig-outliner-get" onClick={onOpenExtensions}>
                                {t('安装扩展')}
                            </button>
                        ) : null}
                    </div>
                ))}

                {!rows.length && !gone.length ? (
                    <div className="rig-outliner-empty">{t('尚未配置任何项目')}</div>
                ) : null}
            </div>
        </div>
    );
};

/*
 * 包一层 memo：大纲一行不动的时候，画布那边每拖一下手柄都会让整个面板重渲染，
 * 而这棵树是左栏里最长的一块。
 */
export const Outliner: React.FC<OutlinerProps> = React.memo(OutlinerView);

export default Outliner;
