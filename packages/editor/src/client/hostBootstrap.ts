// 公开构建没有宿主启动步骤；嵌入编辑器的宿主程序可在自己的构建里提供实现。
export const installHost = (): Promise<void> => Promise.resolve();
