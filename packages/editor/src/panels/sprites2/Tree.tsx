import React from 'react';
import {defaultFoldersOf, folderStyleOf, hiddenRootPageOf, listTree, type TreeFolder, type TreeItem} from '@/vm/tree';
import {isModuleName} from '@/vm/sprites';
import type {TargetSummary} from '@/vm/useTargets';
import {t} from '@/i18n';
import Row, {gapSpotOf, type RowNode} from './Row';
import type {Explorer} from './useExplorer';

/**
 * 舞台根下面的整棵树：`listTree` 合并出来的文件夹树，一层一层画成同一种行。
 *
 * 每一层的顺序：正在新建的那一行，然后是 listTree 排好的 `children` —— 手动排过的层照手动的顺序
 * （文件夹、角色、积木页、造型、声音、代码文件自由混排），没排过的按默认规则：子文件夹（清单里的先后）
 * → 角色 → 积木页 → 造型 → 声音 → 代码文件 → 默认文件夹（角色根上的「造型」「声音」、舞台根上的「背景」「声音」）。
 * 舞台根层在角色后面接着模块、「跨场景」组（里面是跨场景角色和此刻休眠的那几个）。
 *
 * 角色 / 舞台自己的那一页（主积木页）不画（`hiddenRootPageOf`）：它和角色是一体的，点容器行就是打开它。
 *
 * 每个展开的容器（角色、文件夹、「跨场景」组）是一个真实的块 `.sp2-block`：容器行 + `.sp2-kids`。
 * 容器行在块里 `position: sticky`，滚动时自己吸在上面；`.sp2-kids` 画这一层的引导线。
 * 角色的块同时是拖放的兜底落点（子行没认领的拖动落进这个角色），所以带着 treeDnd 认的 `sx-branch`。
 */

interface LevelOpts {
    /** 舞台根：这一层有角色，角色后面接模块和「跨场景」组。 */
    stage?: boolean;
    /** 模块只放代码：不画造型和声音。 */
    skipAssets?: boolean;
}

/** 一个容器行和它展开出来的子行。 */
const Block: React.FC<{
    row: React.ReactNode;
    depth: number;
    open: boolean;
    /** 角色的块：拖放兜底要的 owner 和两个处理函数。 */
    owner?: {id: string; over: (e: React.DragEvent) => void; drop: (e: React.DragEvent) => void};
    /**
     * 子树末尾的那条缝：落在这里 = 排在这个容器之后（和它同级）。展开着的容器行的下边缘是「里面的第一个」，
     * 最后一个子项的下半是「里面的最后一个」，所以「容器之后」要有自己的地方。
     */
    gap?: {over: (e: React.DragEvent) => void; drop: (e: React.DragEvent) => void};
    /** 文件夹自选的颜色：整块（文件夹行和里面的东西）铺一层浅一档的底色。 */
    hue?: string;
    children?: React.ReactNode;
}> = ({row, depth, open, owner, gap, hue, children}) => (
    <div
        className={`sp2-block${owner ? ' sx-branch' : ''}${hue ? ' is-hued' : ''}`}
        style={hue ? {'--sp2-hue': hue} as React.CSSProperties : undefined}
        data-owner={owner?.id}
        onDragOver={owner?.over}
        onDrop={owner?.drop}
    >
        {row}
        {open ? (
            <div className="sp2-kids" role="group" style={{'--sp2-d': depth} as React.CSSProperties}>
                {children}
            </div>
        ) : null}
        {open && gap ? (
            <div
                className="sp2-gap"
                style={{'--sp2-d': depth} as React.CSSProperties}
                onDragOver={gap.over}
                onDrop={gap.drop}
            />
        ) : null}
    </div>
);

const Tree: React.FC<{x: Explorer}> = ({x}) => {
    const {search, adding, dnd} = x;

    const itemHits = (item: TreeItem, opts: LevelOpts): boolean => {
        if (opts.skipAssets && (item.kind === 'costume' || item.kind === 'sound')) {
            return false;
        }
        // 不单独占一行的根页：搜索也不该把它当成命中（它显示的名字「积木页」每个角色都有）。
        if (item.kind === 'page' && item.isRoot && hiddenRootPageOf(item.containerId) === item.id) {
            return false;
        }
        if (!search || item.kind === 'sprite') {
            // 角色留不留由角色自己那一套判断（名字或里面的东西命中），见 spriteNode。
            return true;
        }
        return x.itemText(item).toLowerCase().includes(search);
    };

    /** 文件夹要不要画：搜索时，名字命中或里面有东西命中。 */
    const folderHits = (node: TreeFolder, opts: LevelOpts): boolean =>
        !search || node.name.toLowerCase().includes(search) ||
        node.items.some(item => (item.kind === 'sprite' ? spriteShown(item.id) : itemHits(item, opts))) ||
        node.folders.some(sub => folderHits(sub, opts));

    const targetOf = (id: string): TargetSummary | undefined => x.targets.find(one => one.id === id);

    /** 舞台这棵树里画不画这个角色：跨场景角色和模块另有去处，搜索没命中的不画。 */
    const spriteShown = (id: string): boolean => {
        const target = targetOf(id);
        return Boolean(target) && !x.isShared(target as TargetSummary) &&
            !isModuleName((target as TargetSummary).name) && x.hits(target as TargetSummary);
    };

    /** 一个展开容器子树末尾的缝；不归树里自己的拖动管的（资源库、系统文件）不认领，照旧冒到外面。 */
    const gapOf = (node: RowNode): {over: (e: React.DragEvent) => void; drop: (e: React.DragEvent) => void} | undefined => {
        const spot = gapSpotOf(x, node);
        return spot ? {
            over: e => {
                dnd.flightOver(e, spot);
            },
            drop: e => {
                dnd.flightDrop(e, spot);
            }
        } : undefined;
    };

    const spriteNode = (target: TargetSummary, depth: number): React.ReactNode => {
        const open = x.isSpriteOpen(target.id);
        return (
            <Block
                key={`s:${target.id}`}
                depth={depth}
                open={open}
                gap={gapOf({kind: 'sprite', target, depth, open})}
                owner={{
                    id: target.id,
                    // 落在展开区里没有行认领的地方 = 放进这个角色的根
                    over: e => {
                        if (!dnd.flightOver(e, {holds: {containerId: target.id, folder: ''}, sortable: false, block: true})) {
                            dnd.branchOver(e, target.id);
                        }
                    },
                    drop: e => {
                        if (!dnd.flightDrop(e, {holds: {containerId: target.id, folder: ''}, sortable: false, block: true})) {
                            dnd.branchDrop(e, target.id);
                        }
                    }
                }}
                row={<Row x={x} node={{kind: 'sprite', target, depth, open}} />}
            >
                {open ? level(target.id, listTree(target.id), depth + 1, {skipAssets: isModuleName(target.name)}) : null}
            </Block>
        );
    };

    const folderNode = (containerId: string, sub: TreeFolder, depth: number, opts: LevelOpts): React.ReactNode => {
        const open = x.isFolderOpen(containerId, sub.path);
        const colour = folderStyleOf(containerId, sub.path)?.colour;
        return (
            <Block
                key={`d:${sub.path}`}
                depth={depth}
                open={open}
                hue={/^#[0-9a-f]{6}$/i.test(colour ?? '') ? colour : undefined}
                gap={gapOf({kind: 'folder', containerId, folder: sub, depth, open})}
                row={<Row x={x} node={{kind: 'folder', containerId, folder: sub, depth, open}} />}
            >
                {open ? level(containerId, sub, depth + 1, opts) : null}
            </Block>
        );
    };

    /** 舞台根层接在角色后面的东西：模块、「跨场景」组。 */
    const afterSprites = (depth: number): React.ReactNode[] => {
        const out: React.ReactNode[] = x.modules.map(target => spriteNode(target, depth));
        const count = x.shared.length + x.absentShared.length;
        // 多场景作品里这一组空着也画：它是「设为跨场景」的拖放落点。空着时画得淡。
        if (count > 0 || x.scenes.length > 1) {
            const open = x.sharedOpen();
            out.push(
                <Block
                    key="shared"
                    depth={depth}
                    open={open && count > 0}
                    row={<Row
                        x={x}
                        node={{
                            kind: 'group', depth, open, empty: count === 0,
                            inside: [...new Set(x.shared.flatMap(target => x.presence.get(`t:${target.id}`) ?? []))]
                        }}
                    />}
                >
                    {x.shared.map(target => spriteNode(target, depth + 1))}
                    {x.absentShared.map(target => (
                        <Row key={`absent:${target.id}`} x={x} node={{kind: 'absent', target, depth: depth + 1}} />
                    ))}
                </Block>
            );
        }
        return out;
    };

    const level = (containerId: string, node: TreeFolder, depth: number, opts: LevelOpts): React.ReactNode[] => {
        const out: React.ReactNode[] = [];
        const atRoot = node.path === '';
        // 正在新建的那一行放在它所在文件夹的最前面，和资源管理器一样。
        if (adding && adding.containerId === containerId && adding.folder === node.path) {
            out.push(<Row key="adding" x={x} node={{kind: 'adding', adding, depth}} />);
        }
        /*
         * 这一层的顺序是 listTree 排好的（手动排过就照手动的，否则默认规则，见 vm/tree 的 arrange）。
         * 舞台根层的模块和「跨场景」组不在这份顺序里：接在最后一个角色后面；这一层没有角色时，
         * 接在开头那几个普通文件夹后面（默认规则里角色本来在的位置）。
         */
        const defaults = atRoot ? defaultFoldersOf(containerId) : [];
        const kids = node.children;
        let injectAfter = -2;
        if (Boolean(opts.stage) && atRoot) {
            injectAfter = -1;
            kids.forEach((child, i) => {
                if (child.type === 'item' && child.item.kind === 'sprite') {
                    injectAfter = i;
                }
            });
            if (injectAfter === -1) {
                while (injectAfter + 1 < kids.length && kids[injectAfter + 1].type === 'folder' &&
                    !defaults.includes((kids[injectAfter + 1] as {folder: TreeFolder}).folder.path)) {
                    injectAfter += 1;
                }
            }
            if (injectAfter === -1) {
                out.push(...afterSprites(depth));
            }
        }
        kids.forEach((child, i) => {
            if (child.type === 'folder') {
                if (folderHits(child.folder, opts)) {
                    out.push(folderNode(containerId, child.folder, depth, opts));
                }
            } else if (child.item.kind === 'sprite') {
                const target = targetOf(child.item.id);
                if (target && spriteShown(child.item.id)) {
                    out.push(spriteNode(target, depth));
                }
            } else if (itemHits(child.item, opts)) {
                const item = child.item;
                out.push(
                    <Row
                        key={`${item.kind}:${item.id}`}
                        x={x}
                        node={{
                            kind: item.kind === 'page' ? 'page' : item.kind === 'file' ? 'code' : 'asset',
                            item, depth
                        }}
                    />
                );
            }
            if (i === injectAfter) {
                out.push(...afterSprites(depth));
            }
        });
        return out;
    };

    const rows = x.stage ? level(x.stage.id, listTree(x.stage.id), 0, {stage: true}) : afterSprites(0);
    // 数一数真画出来了什么：片段里夹着的 null 不算。
    const any = React.Children.toArray(rows).length > 0;
    return (
        <div className="sp2-tree" role="group">
            {rows}
            {search && !any ? <div className="sp2-none">{t('没有匹配的内容')}</div> : null}
            {!search && x.sprites.length === 0 ? <div className="sp2-none">{t('尚无角色')}</div> : null}
            {/* 拖到列表下方的空白处 = 排到舞台根的最后：那条插入线画在这里（最后一行的下方），见 treeDnd */}
            <div className="sp2-end" />
        </div>
    );
};

export default Tree;
