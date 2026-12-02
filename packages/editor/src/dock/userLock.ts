import type {DockApi} from './DockContext';
import {rememberLock} from './layouts';
import {PRESETS} from './presets';

/**
 * 用户自己的布局锁：锁 / 解锁这一套，并记回存档。
 *
 * 和 dock/layoutLock（协作「跟随」时的临时锁）是两回事：
 *
 * - 跟随锁不属于任何一套布局，拒绝一切改布局的操作，跟随结束就没了；
 * - 这把锁是布局自己的一项（`DockLayout.locked`），跟着布局存、切、导出导入。锁着时
 *   只拦改摆法的手势（拖标签、分栏、浮出、挪浮窗、改浮窗大小），外观收紧；切页签、
 *   开关面板、拖分隔条照常。
 *
 * 跟随中两层叠在一起时跟随锁说了算：这里改不了（DockApi.setLocked 返回 false）。
 *
 * 三个入口（顶栏的锁、布局菜单那一项、快捷键）都走这里，写回存档只有这一处。
 * @param dock 停靠区。
 * @param locked 要锁还是要解；不给就是切换。
 * @return 改成了就是 true。
 */
export const setUserLock = (dock: DockApi, locked: boolean = !dock.locked): boolean => {
    if (!dock.setLocked(locked)) {
        return false;
    }
    rememberLock(locked, PRESETS[0].id);
    return true;
};
