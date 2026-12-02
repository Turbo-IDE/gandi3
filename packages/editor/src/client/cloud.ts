import {clientBridge, type HostCloudSession} from './mode';

/*
 * 云变量接到宿主上。
 *
 * 编辑器只管 VM 那一头：作品里有云变量时向宿主要一个会话，VM 改变量就交给会话，宿主推来的新值
 * 写回 VM。连哪台服务器、用什么协议、谁能连（账号、作品归属），都是宿主的事；宿主不给就不连。
 */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface CloudVm {
    runtime: {hasCloudData: () => boolean; on: (e: string, f: (...a: Any[]) => void) => void;
        off: (e: string, f: (...a: Any[]) => void) => void};
    setCloudProvider: (provider: Any) => void;
    postIOData: (device: string, data: Any) => void;
}

export const connectHostCloud = (vm: CloudVm, host = clientBridge()): (() => void) => {
    if (!host?.cloudVariables) return () => undefined;
    let session: HostCloudSession | null = null;
    let pending = false;
    let disposed = false;
    /*
     * 每次要会话都换一个号。换作品时旧的请求可能比新的先回来：只有号码还是最新的那次才能挂上，
     * 否则新作品的改动会写进旧作品的频道。
     */
    let attempt = 0;

    const provider = {
        createVariable: (name: string, value: unknown) => session?.create(name, value),
        updateVariable: (name: string, value: unknown) => session?.set(name, value),
        renameVariable: (oldName: string, newName: string) => session?.rename(oldName, newName),
        deleteVariable: (name: string) => session?.remove(name),
        requestCloseConnection: () => close()
    };

    const close = (): void => {
        attempt++;
        pending = false;
        const current = session;
        session = null;
        vm.setCloudProvider(null);
        current?.close();
    };

    const open = (): void => {
        if (disposed || session || pending || !vm.runtime.hasCloudData()) return;
        const mine = ++attempt;
        pending = true;
        let granted: HostCloudSession | null = null;
        Promise.resolve(host.cloudVariables!.connect({
            // 只有当前挂着的那个会话推来的值才写回 VM；关掉的、过期的一律丢掉。
            onUpdate: (name: string, value: unknown) => {
                if (granted && session === granted && typeof name === 'string') {
                    vm.postIOData('cloud', {varUpdate: {name, value}});
                }
            }
        })).then(next => {
            if (disposed || mine !== attempt || !next) {
                next?.close();
                if (mine === attempt) pending = false;
                return;
            }
            pending = false;
            granted = next;
            session = next;
            vm.setCloudProvider(provider);
        }, error => {
            if (mine === attempt) pending = false;
            console.warn('[cloud] 宿主没有开启云变量', error);
        });
    };

    // 换作品时旧会话作废：新作品是不是有云变量、属于谁，都要重新问宿主。
    const reload = (): void => { close(); open(); };
    const changed = (has: boolean): void => { if (has) open(); else close(); };
    vm.runtime.on('PROJECT_LOADED', reload);
    vm.runtime.on('HAS_CLOUD_DATA_UPDATE', changed);
    open();
    return () => {
        disposed = true;
        vm.runtime.off('PROJECT_LOADED', reload);
        vm.runtime.off('HAS_CLOUD_DATA_UPDATE', changed);
        close();
    };
};
