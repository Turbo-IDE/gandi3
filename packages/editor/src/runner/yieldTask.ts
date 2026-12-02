/** 消息任务让出主线程：不依赖隐藏标签会暂停的 rAF，也不把每帧嵌套 timer 降到秒级。 */
export const createTaskYield = (): {next(): Promise<void>; dispose(): void} => {
    if (typeof MessageChannel === 'undefined') return {next: () => new Promise(resolve => setTimeout(resolve, 0)), dispose() {}};
    const channel = new MessageChannel();
    const waiting: Array<() => void> = [];
    channel.port1.onmessage = () => waiting.shift()?.();
    return {
        next: () => new Promise(resolve => { waiting.push(resolve); channel.port2.postMessage(null); }),
        dispose: () => { channel.port1.close(); channel.port2.close(); for (const resolve of waiting.splice(0)) resolve(); }
    };
};
