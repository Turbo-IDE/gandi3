import {clientBridge, type LeaveGuardDocument} from './mode';

// 宿主实现离开策略；编辑器只提供改动状态、保存入口和订阅清理。
export const onClientTabLeave = (document: LeaveGuardDocument): (() => void) =>
    clientBridge()?.installLeaveGuard?.(document) || (() => undefined);
