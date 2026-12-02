import {clientBridge} from './mode';

// 宿主负责文件来源及协议转换；编辑器只接收标准 File。
export const onClientProjectImport = (load: (file: File) => Promise<void> | void): (() => void) =>
    clientBridge()?.onProjectReceived?.(load) || (() => undefined);
