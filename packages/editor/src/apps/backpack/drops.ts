/**
 * 从云背包拖出去，落在编辑器的哪儿就放进哪儿。
 *
 * 角色栏、造型条、声音列表、舞台、工作区各自的拖放处理都认不得背包的载荷（它们收的是引用或系统文件），
 * 与其在五个面板里各加一条分支，这里在捕获阶段先看一眼：拖的是背包里的东西，就按指针底下是哪个面板
 * 决定能不能放、放给谁，自己接下（stopPropagation），面板原来的处理一行不动。
 *
 * 认面板靠它们已经画在 DOM 上的标记：停靠区每个面板的 `.dock-body[data-panel-id]`（id 里带着角色，
 * 见 panels/registry 的 panelId），角色栏每一行的 `data-share-target`，工作区登记在 dragBridge 里的那份。
 *
 *   角色栏   角色 → 新角色；造型、声音、脚本 → 落在哪一行就给那个角色（空白处给正在编辑的）
 *   造型     造型 → 这个面板的角色
 *   声音     声音 → 这个面板的角色
 *   舞台     角色 → 新角色；造型 → 正在编辑的角色
 *   工作区   脚本 → 这个工作区的角色，放在松手的位置
 */
import type {BackpackKind} from '@/client/mode';
import {parsePanelId} from '@/panels/registry';
import {dropWorkspaceAt} from '@/blocks/dragBridge';
import {toWorkspace} from '@/quickadd/build';
import {backpackDragInFlight, hasBackpackType} from './dnd';
import {editingTargetId} from './payloads';
import {takeBackpackDrop} from './service';

interface Spot {
    /** 亮起来的那块（面板或角色那一行）。 */
    el: HTMLElement;
    targetId: string | null;
    at?: {x: number; y: number};
    /** 落在钉了某一页的工作区上时是那一页。 */
    page?: string | null;
}

const ACCEPTS: Record<string, BackpackKind[]> = {
    sprites: ['sprite', 'costume', 'sound', 'script'],
    costumes: ['costume'],
    sounds: ['sound'],
    stage: ['sprite', 'costume'],
    blocks: ['script']
};

const spotAt = (x: number, y: number, kind: BackpackKind): Spot | null => {
    const hit = document.elementFromPoint(x, y) as HTMLElement | null;
    // 背包自己身上不算（那是挪进文件夹，归面板管）
    if (!hit || hit.closest('[data-backpack-drop]')) {
        return null;
    }
    const body = hit.closest<HTMLElement>('.dock-body[data-panel-id]');
    const ref = body ? parsePanelId(body.dataset.panelId ?? '') : null;
    if (!body || !ref || !ACCEPTS[ref.kind]?.includes(kind)) {
        return null;
    }
    const panelTarget = ref.targetId ?? editingTargetId();
    if (ref.kind === 'sprites') {
        const row = hit.closest<HTMLElement>('[data-share-target]');
        if (row && kind !== 'sprite') {
            return {el: row, targetId: row.dataset.shareTarget ?? null};
        }
        return {el: body, targetId: kind === 'sprite' ? null : editingTargetId()};
    }
    if (ref.kind === 'blocks') {
        const reg = dropWorkspaceAt(x, y);
        if (!reg) {
            return null;
        }
        return {el: body, targetId: reg.targetId, at: toWorkspace(reg.workspace, x, y), page: ref.fileId};
    }
    if (ref.kind === 'stage') {
        return {el: body, targetId: kind === 'sprite' ? null : editingTargetId()};
    }
    return {el: body, targetId: panelTarget};
};

let lit: HTMLElement | null = null;
const light = (el: HTMLElement | null): void => {
    if (lit === el) {
        return;
    }
    lit?.removeAttribute('data-backpack-over');
    lit = el;
    lit?.setAttribute('data-backpack-over', '');
};

const kindInFlight = (): BackpackKind | null => {
    const entry = backpackDragInFlight();
    return entry && entry.kind !== 'folder' ? entry.kind : null;
};

const onDragOver = (e: DragEvent): void => {
    if (!hasBackpackType(e)) {
        return;
    }
    const kind = kindInFlight();
    const spot = kind ? spotAt(e.clientX, e.clientY, kind) : null;
    if (!spot) {
        light(null);
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
    }
    light(spot.el);
};

const onDrop = (e: DragEvent): void => {
    if (!hasBackpackType(e)) {
        return;
    }
    light(null);
    const kind = kindInFlight();
    const spot = kind ? spotAt(e.clientX, e.clientY, kind) : null;
    if (!spot) {
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    takeBackpackDrop(e, {targetId: spot.targetId, at: spot.at, page: spot.page});
};

const onEnd = (): void => light(null);

let users = 0;
/** 背包面板开着时装上（拖出来的源就是它）；返回卸载函数。几个背包面板同时开着也只装一份。 */
export const installBackpackDrops = (): (() => void) => {
    users += 1;
    if (users === 1) {
        window.addEventListener('dragover', onDragOver, true);
        window.addEventListener('drop', onDrop, true);
        window.addEventListener('dragend', onEnd, true);
    }
    return () => {
        users -= 1;
        if (users === 0) {
            window.removeEventListener('dragover', onDragOver, true);
            window.removeEventListener('drop', onDrop, true);
            window.removeEventListener('dragend', onEnd, true);
            light(null);
        }
    };
};
