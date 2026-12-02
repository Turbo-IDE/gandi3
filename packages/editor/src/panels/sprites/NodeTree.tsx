import React from 'react';
import {defaultFoldersOf, hiddenRootPageOf, listTree, type TreeFolder, type TreeItem} from '@/vm/tree';
import {getFileById} from '@/files/gandiFiles';
import {AddRow, AssetRow, CodeRow, FolderRow, PageRow, pageLabel, type TreeCtx, type FolderLocationMode} from './TreeRows';
import {isStageId} from './treePlace';

/**
 * 角色（和舞台）下面的整棵树：`listTree` 合并后的文件夹树，一层一层画出来。
 *
 * 每一层先是子文件夹（空的也画，按清单里的先后；根里的默认文件夹例外 —— 角色的「造型」「声音」、舞台的「背景」「声音」排在这一层最后），然后是角色（只有舞台这个根里有）、
 * 积木页、造型、声音、代码文件，**混放在同一个文件夹里**；各类里保持它们原有的顺序
 * （造型 / 声音按数组、积木页按 order、角色按角色栏、文件按名字）。
 * 造型 / 声音 / 积木页 / 文件夹不再有「分类行」，也没有各画各的两套树。
 */

export interface NodeTreeProps {
    containerId: string;
    /** 容器行自己的缩进（引导线条数）；子行比它深一层。 */
    depth: number;
    ctx?: TreeCtx;
    /** Read-only destination selection uses this same hierarchy and FolderRow, without editor actions. */
    location?: FolderLocationMode;
    /** 角色条目怎么画（只有舞台这个根里有）；返回 null 就不画（搜索过滤、跨场景角色另有去处）。 */
    renderSprite?: (item: TreeItem, depth: number) => React.ReactNode;
    /** 舞台根：紧跟在角色后面插进来的东西（模块、「跨场景」组、「还没有角色」）。 */
    afterSprites?: React.ReactNode;
    /** 搜索词是否命中一个角色（它的名字或里面任何东西）。 */
    spriteHit?: (id: string) => boolean;
    /** 模块只放代码：不画造型和声音。 */
    skipAssets?: boolean;
}

/** 这一项（不含子孙）的名字里有没有搜索词。 */
const itemName = (item: TreeItem): string => {
    if (item.kind === 'page') {
        return pageLabel(item);
    }
    return item.kind === 'file' ? (getFileById(item.id)?.fileName ?? item.name) : item.name;
};

const NodeTree: React.FC<NodeTreeProps> = ({
    containerId, depth, ctx, location, renderSprite, afterSprites, spriteHit, skipAssets
}) => {
    const query = ctx?.query ?? '';
    const root = listTree(containerId);
    const hiddenPage = hiddenRootPageOf(containerId);
    const defaults = defaultFoldersOf(containerId);

    const itemHits = (item: TreeItem): boolean => {
        if (location && item.kind !== 'sprite') return false;
        if (skipAssets && (item.kind === 'costume' || item.kind === 'sound')) {
            return false;
        }
        // 容器自己那一页没起名就不画这一行（不管有几页）：点角色 / 舞台就是打开它。
        if (item.kind === 'page' && item.id === hiddenPage) {
            return false;
        }
        if (!query) {
            return true;
        }
        if (item.kind === 'sprite') {
            return spriteHit ? spriteHit(item.id) : itemName(item).toLowerCase().includes(query);
        }
        return itemName(item).toLowerCase().includes(query);
    };

    /** 文件夹要不要画：搜索时，名字命中或里面有东西命中。 */
    const folderHits = (node: TreeFolder): boolean =>
        !query || node.name.toLowerCase().includes(query) ||
        node.items.some(itemHits) || node.folders.some(folderHits);

    const adding = ctx?.adding;
    const addingHere = (node: TreeFolder): boolean =>
        Boolean(adding && adding.containerId === containerId && adding.folder === node.path);

    const renderItem = (item: TreeItem, at: number): React.ReactNode => {
        if (!ctx && item.kind !== 'sprite') return null;
        switch (item.kind) {
        case 'sprite':
            return renderSprite ? renderSprite(item, at) : null;
        case 'page':
            return <PageRow key={`p:${item.id}`} ctx={ctx!} item={item} at={at} />;
        case 'costume':
        case 'sound':
            return <AssetRow key={`a:${item.kind}:${item.id}`} ctx={ctx!} item={item} at={at} />;
        default:
            return <CodeRow key={`c:${item.id}`} ctx={ctx!} item={item} at={at} />;
        }
    };

    const renderFolder = (node: TreeFolder, at: number): React.ReactNode[] => {
        const out: React.ReactNode[] = [];
        // 正在新建的那一行放在它所在文件夹的最前面，和资源管理器一样。
        if (adding && addingHere(node)) {
            out.push(<AddRow key={`add:${node.path}`} ctx={ctx!} adding={adding} at={at} />);
        }
        const atRoot = node.path === '';
        const renderSub = (sub: TreeFolder): void => {
            if (!folderHits(sub)) {
                return;
            }
            // 搜索时命中的文件夹自己展开：把要找的东西藏起来没道理。
            const open = (location?.isOpen(containerId, sub.path) ?? ctx?.isOpen(containerId, sub.path) ?? false) || Boolean(query);
            out.push(
                <FolderRow key={`d:${sub.path}`} ctx={ctx} location={location} containerId={containerId} node={sub} at={at} open={open} />
            );
            if (open) {
                out.push(...renderFolder(sub, at + 1));
            }
        };
        // 默认文件夹（容器根里、名字恰好是它们的：角色「造型」「声音」，舞台「背景」「声音」）排在这一层的最后；
        // 改了名或挪进别处就是普通文件夹
        const tail = atRoot ? node.folders.filter(sub => defaults.includes(sub.path)) : [];
        for (const sub of node.folders) {
            if (!tail.includes(sub)) {
                renderSub(sub);
            }
        }
        const inject = atRoot && afterSprites !== undefined && isStageId(containerId);
        let injected = false;
        for (const item of node.items) {
            if (inject && !injected && item.kind !== 'sprite') {
                out.push(<React.Fragment key="after-sprites">{afterSprites}</React.Fragment>);
                injected = true;
            }
            if (itemHits(item)) {
                out.push(renderItem(item, at));
            }
        }
        if (inject && !injected) {
            out.push(<React.Fragment key="after-sprites">{afterSprites}</React.Fragment>);
        }
        // 两个之间保持清单里的先后（node.folders 本来就是那个顺序）
        tail.forEach(renderSub);
        return out;
    };

    return <>{renderFolder(root, depth + 1)}</>;
};

export default NodeTree;
