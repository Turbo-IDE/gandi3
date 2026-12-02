/**
 * 修改自制积木的定义：同一时间只让一个人改。
 *
 * 自制积木的签名（名字、参数、类型、返回值、C 口）是定义块和每一块调用块共同的一件事。两个人同时改，
 * 合并后可能一部分调用块是 A 的签名、一部分是 B 的 —— 这是合并算法保证不了的约束，所以这里加一把
 * 软锁：打开「编辑积木」时占住，别人照常能用这块积木，只是打不开编辑。
 * 见 docs/collaboration/block-legality-design.md §3.3。
 *
 * 锁放在在线状态（awareness）里，不进文档，断线或离开房间自然释放。两人几乎同时打开（谁都还没看到
 * 对方）时，按 (开始时刻, clientId) 较小的那个算数，另一个人的对话框收到通知后关掉。
 */
import {collabActive, currentProcEdit, livePeers, onLivePeers, reportProcEdit, selfClient, type ProcEdit} from './surfaces';

/** 自制积木的锁名：定义所在的角色 + 名字（proccode 在一个角色里唯一，全局积木在整个作品里唯一）。 */
export const procKey = (targetId: string, proccode: string): string => `${targetId}\u0000${proccode}`;

const earlier = (a: ProcEdit, aClient: number, b: ProcEdit, bClient: number): boolean =>
    a.at < b.at || (a.at === b.at && aClient < bClient);

/** 别人里正在编辑这一个、而且比我先的那个人的名字；没有就是 null。 */
const holderBefore = (key: string, mine: ProcEdit | null): string | null => {
    for (const p of livePeers()) {
        if (p.procEdit?.key !== key) {
            continue;
        }
        if (!mine || earlier(p.procEdit, p.clientId, mine, selfClient())) {
            return p.name;
        }
    }
    return null;
};

/**
 * 要开始编辑。不在协作里总是成功。已经有人在编辑就返回他的名字（这时不要打开对话框）。
 */
export const claimProcedureEdit = (key: string): {ok: true} | {ok: false; by: string} => {
    if (!collabActive()) {
        return {ok: true};
    }
    const by = holderBefore(key, null);
    if (by) {
        return {ok: false, by};
    }
    reportProcEdit({key, at: Date.now()});
    return {ok: true};
};

/** 编辑结束（确定或取消）。 */
export const releaseProcedureEdit = (): void => {
    reportProcEdit(null);
};

/**
 * 我正编辑着的时候，发现别人比我先（两人几乎同时打开）：通知一次，拿到对方名字。返回退订函数。
 */
export const onProcedureEditLost = (fn: (by: string) => void): (() => void) => onLivePeers(() => {
    const mine = currentProcEdit();
    if (!mine) {
        return;
    }
    const by = holderBefore(mine.key, mine);
    if (by) {
        reportProcEdit(null);
        fn(by);
    }
});
