import type {Doc, NodeId, SceneNode} from './doc';
import {findNode, insertNodes, matrixTo, pathTo, updateNode, walk} from './doc';
import {compose, invert} from './geom';

/**
 * 隔离只是一道编辑边界，不是新的场景源：所有 id、局部坐标和祖先变换都沿用原文档。
 * null 明确表示未隔离；找不到的非 null id 必须关门，不能退回整张文档。
 * 输入须为符合 Doc 约定的不可变树（id 唯一）；返回值也不能原地改写。
 */
export type IsolationScope = NodeId | null;

/** 结构归属，包含隔离根本身；不代表可见、未锁定或可作为选中项。 */
export const isInIsolation = (doc: Doc, id: NodeId, scopeId: IsolationScope): boolean => {
    const chain = pathTo(doc.children, id);
    return !!chain && (scopeId === null || chain.some(node => node.id === scopeId));
};

/**
 * 选择层级：文档根的孩子、隔离组的孩子，或单对象自身。保留绘制顺序。
 * 此函数不按隐藏/锁定筛选，图层列表也需要这些 id；交互用 scopeEditableIds 再过滤。
 */
export const scopeDirectIds = (doc: Doc, scopeId: IsolationScope): NodeId[] => {
    if (scopeId === null) {
        return doc.children.map(node => node.id);
    }
    const scope = findNode(doc, scopeId);
    return !scope ? [] : scope.kind === 'group' ? scope.children.map(node => node.id) : [scope.id];
};

/**
 * 可交互的结构 id，排除隐藏/锁定节点的整棵子树，以及只作容器的隔离组根。
 * hitAnchors/hitOutline 本身不查锁，调用者必须先用本集合过滤它们的 ids 参数。
 * 不判断透明度、裁剪区域或几何退化；这些不是结构权限。
 */
export const scopeEditableIds = (doc: Doc, scopeId: IsolationScope): NodeId[] => {
    const chain = scopeId === null ? [] : pathTo(doc.children, scopeId);
    if (!chain || chain.some(node => node.hidden || node.locked)) {
        return [];
    }
    const scope = chain[chain.length - 1];
    const nodes = !scope ? doc.children : scope.kind === 'group' ? scope.children : [scope];
    const ids: NodeId[] = [];
    const visit = (children: SceneNode[]): void => {
        for (const node of children) {
            if (node.hidden || node.locked) continue;
            ids.push(node.id);
            if (node.kind === 'group') visit(node.children);
        }
    };
    visit(nodes);
    return ids;
};

/**
 * 给递归 hitTest/hitPaint 和按 id 的命中函数用的完整坐标文档视图。
 * 祖先外壳保留原 id/transform/clip/隐藏/锁定状态，绝不能把 scope.children 提到根。
 * 外部剪切遮罩必须留在第一个孩子的位置，但设 locked，避免被旧命中遍历选到。
 * 若隔离对象处在遮罩内部，遮罩的其它分支也保留几何，仅锁定命中。
 *
 * hitTest/hitPaint 使用保留的路径/位图遮罩进行裁剪判定。
 * hitBand/hitBandTouching 只测文档顶层，不能直接拿此外壳视图框选组内。
 * hit.parents 含外壳；选择父级必须另调 isolationParentTarget，不能取 parents[0]。
 * 此视图不是渲染整张场景或持久化的源，也不能把其 children 当作隔离的直接孩子。
 */
export const isolatedHitDoc = (doc: Doc, scopeId: IsolationScope): Doc => {
    if (scopeId === null) return doc;
    const chain = pathTo(doc.children, scopeId);
    if (!chain || chain.some(node => node.hidden || node.locked)) {
        return {...doc, children: []};
    }
    const branch = (depth: number, preserveGeometry: boolean): SceneNode => {
        const node = chain[depth];
        if (depth === chain.length - 1 || node.kind !== 'group') return node;
        const next = chain[depth + 1];
        const children: SceneNode[] = [];
        node.children.forEach((child, index) => {
            const isMask = !!node.clip && index === 0;
            if (child.id === next.id) {
                children.push(branch(depth + 1, preserveGeometry || isMask));
            } else if (preserveGeometry || isMask) {
                children.push(child.locked ? child : {...child, locked: true});
            }
        });
        return {...node, children};
    };
    return {...doc, children: [branch(0, false)]};
};

/**
 * 把叶子命中提升到当前选择层级，而不是提升到原文档最外层的包装组。
 * 单对象隔离返回自身；隔离组自身、外部 id、已删除 id、隐藏/锁定祖先均返回 null。
 */
export const isolationParentTarget = (
    doc: Doc, leafId: NodeId, scopeId: IsolationScope
): NodeId | null => {
    const chain = pathTo(doc.children, leafId);
    if (!chain || chain.some(node => node.hidden || node.locked)) return null;
    if (scopeId === null) return chain[0].id;
    const index = chain.findIndex(node => node.id === scopeId);
    if (index < 0) return null;
    const scope = chain[index];
    return scope.kind === 'group' ? chain[index + 1]?.id ?? null : scope.id;
};

const uniqueIds = (nodes: SceneNode[]): Set<NodeId> | null => {
    const ids = new Set<NodeId>();
    for (const node of walk(nodes)) {
        if (ids.has(node.id)) return null;
        ids.add(node.id);
    }
    return ids;
};

/**
 * 把按原局部坐标编辑的文档（可为完整文档或 isolatedHitDoc 的编辑结果）合回 before。
 * 只信任隔离子树：文档属性、外部节点、祖先属性/位置都取 before；组隔离根仅接收 children，
 * 不接收根的变换/clip/锁定等属性。单对象接收同 id、同 kind 的节点属性。
 *
 * 保守拒绝：缺失隔离根、根被改 kind/重新挂到别处、重复 id、把原外部 id 搬进隔离范围。
 * 删除 scope 根不是可推断的操作，返回 before；删除组内孩子（包括删空）则正常接收。
 * 未隔离时直接返回 after。此函数是作用域边界，不是通用命令权限系统：组内隐藏/锁定孩子
 * 的命令权限仍由调用者处理（scopeEditableIds）；隔离根或其祖先隐藏/锁定时整体拒绝。
 * 不自动收纳 after 顶层新对象：必须用 insertIntoIsolation 或显式正确的父节点插入。
 */
export const constrainIsolationEdit = (
    before: Doc, after: Doc, scopeId: IsolationScope
): Doc => {
    if (scopeId === null) return after;
    if (before === after) return before;
    const oldChain = pathTo(before.children, scopeId);
    const newChain = pathTo(after.children, scopeId);
    if (!oldChain || !newChain || oldChain.some(node => node.hidden || node.locked) ||
        oldChain.length !== newChain.length ||
        oldChain.some((node, i) => node.id !== newChain[i].id)) return before;
    const scope = oldChain[oldChain.length - 1];
    const edited = newChain[newChain.length - 1];
    if (scope.kind !== edited.kind) return before;
    const originalIds = uniqueIds(before.children);
    if (!originalIds || !uniqueIds(after.children)) return before;
    const allowedIds = uniqueIds([scope])!;
    for (const node of walk([edited])) {
        if (originalIds.has(node.id) && !allowedIds.has(node.id)) return before;
    }
    let replacement = edited;
    if (scope.kind === 'group' && edited.kind === 'group') {
        if (scope.children.length === edited.children.length &&
            scope.children.every((node, i) => node === edited.children[i])) return before;
        replacement = {...scope, children: edited.children};
    }
    return updateNode(before, scopeId, () => replacement);
};

/**
 * 插入已在文档/世界坐标摆好的新节点：仅改新节点最外层 transform，不烘焙几何或扁平化树。
 * null 插入文档根；组隔离插入组内；单对象、失效 scope、隐藏/锁定祖先、不可逆变换或 id
 * 冲突均不操作。at 是目标父节点的孩子索引（默认末尾），不是原文档的顶层索引。
 * 裁剪组不允许插在既有遮罩之前；空裁剪组也拒绝插入，避免把新图形猜成遮罩。
 */
export const insertIntoIsolation = (
    doc: Doc, nodesInWorld: SceneNode[], scopeId: IsolationScope, at?: number
): Doc => {
    if (!nodesInWorld.length || (at !== undefined && !Number.isFinite(at))) return doc;
    const existing = uniqueIds(doc.children);
    const added = uniqueIds(nodesInWorld);
    if (!existing || !added || [...added].some(id => existing.has(id))) return doc;
    if (scopeId === null) {
        return insertNodes(doc, null, Math.trunc(at ?? doc.children.length), nodesInWorld);
    }
    const chain = pathTo(doc.children, scopeId);
    if (!chain || chain.some(node => node.hidden || node.locked)) return doc;
    const scope = chain[chain.length - 1];
    if (scope.kind !== 'group' || (scope.clip && !scope.children.length)) return doc;
    const world = matrixTo(doc, scopeId);
    if (!Object.values(world).every(Number.isFinite)) return doc;
    const inverse = invert(world);
    if (!inverse || !Object.values(inverse).every(Number.isFinite)) return doc;
    const mapped = nodesInWorld.map(node => ({...node, transform: compose(inverse, node.transform)}));
    if (mapped.some(node => !Object.values(node.transform).every(Number.isFinite))) return doc;
    const index = Math.max(scope.clip ? 1 : 0, Math.trunc(at ?? scope.children.length));
    return insertNodes(doc, scopeId, index, mapped);
};
