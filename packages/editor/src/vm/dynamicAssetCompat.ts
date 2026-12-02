import {costumeKey} from './displayName';

/* Legacy async-asset extensions use Gandi 2's CDN and folder-in-name protocol.
 * Adapt their boundary only: live costume names/folders and saved project data stay unchanged. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const installed = new WeakSet<object>();
const adapted = new WeakSet<object>();

// Gandi 2 的扩展认 `文件夹//名字`：和引擎存档的造型全名是同一个写法，走同一个函数（老造型 `A//1` 不会拼成 `A//A//1`）
export const legacyCostumeName = (costume: {name: string; folder?: string}): string => costumeKey(costume);

/** Patch an enhanced instance, never the target's global getCostumes/name lookup. */
export const adaptDynamicAssetExtension = (extension: Any, changed: () => void): void => {
    if (!extension || extension.NS !== 'GandiAsyncAssetManager' || adapted.has(extension) ||
        typeof extension.packCostumesAsJson !== 'function' || typeof extension.initInfoFromJson !== 'function') return;
    adapted.add(extension);
    const pack = extension.packCostumesAsJson;
    extension.packCostumesAsJson = function (costumes: Any[]): string {
        return pack.call(this, costumes.map(costume => ({...costume, name: legacyCostumeName(costume)})));
    };
    if (typeof extension.buildCostumeMenu === 'function') {
        extension.buildCostumeMenu = function (): string[] {
            const target = this.runtime._editingTarget;
            return target ? target.getCostumes().map(legacyCostumeName) : ['-'];
        };
    }
    if (typeof extension.getCostumeJson === 'function') {
        extension.getCostumeJson = function ({NAME, COPY}: Any, util: Any): string {
            const name = String(NAME);
            const costumes = util.target.getCostumes();
            const costume = costumes.find((one: Any) => legacyCostumeName(one) === name) ??
                costumes.find((one: Any) => one.name === name);
            if (!costume) return '';
            const result = this.packCostumesAsJson([costume]);
            if (COPY === '1') void navigator.clipboard?.writeText(result);
            return result;
        };
    }
    if (typeof extension.setCostumeToAsset === 'function') {
        const set = extension.setCostumeToAsset;
        extension.setCostumeToAsset = function (args: Any, util: Any): Any {
            const name = String(args.IMG);
            const at = util.target.getCostumes().findIndex((costume: Any) => legacyCostumeName(costume) === name);
            if (at !== -1) { util.target.setCostume(at); return; }
            return set.call(this, args, util);
        };
    }
    if (typeof extension._sortAsyncAssets === 'function') {
        extension._sortAsyncAssets = function (target: Any, names: string[]): void {
            const ordered: Any[] = [];
            const rest = target.getCostumes().filter((costume: Any) => {
                const at = names.indexOf(legacyCostumeName(costume));
                const index = at === -1 ? names.indexOf(costume.name) : at;
                if (index === -1) return true;
                ordered[index] = costume;
                return false;
            });
            // Keep original objects, IDs and skin references; this is runtime ordering, not an editor move.
            target.sprite.costumes_ = [...rest, ...ordered.filter(Boolean)];
            changed();
        };
    }
    for (const name of ['clearAsyncCostume', 'clearAsyncCostumeByURL', 'clearAsyncCostumeByTarget']) {
        if (typeof extension[name] !== 'function') continue;
        const original = extension[name];
        extension[name] = function (...args: Any[]): Any {
            try { return original.apply(this, args); } finally { changed(); }
        };
    }
};

/** Install before extension registration. Existing VM methods remain the source of truth. */
export const installDynamicAssetCompat = (vm: Any, storage: Any, options: {
    assetHost: string; onChanged?: () => void;
}): void => {
    if (installed.has(vm)) return;
    installed.add(vm);
    if (!storage.projectAssetCDNHost && options.assetHost) {
        storage.projectAssetCDNHost = options.assetHost.replace(/\/+$/, '');
    }
    const changed = (): void => { vm.emitTargetsUpdate?.(); options.onChanged?.(); };
    const runtime = vm.runtime;
    if (typeof runtime.getGandiAssetsFileList === 'function') {
        const list = runtime.getGandiAssetsFileList;
        runtime.getGandiAssetsFileList = function (...args: Any[]): Any[] {
            return list.apply(this, args).map((file: Any) => ({...file, fullName: file.path || file.fullName}));
        };
    }
    if (typeof runtime.addAsyncCostumeToTarget === 'function') {
        const add = runtime.addAsyncCostumeToTarget;
        runtime.addAsyncCostumeToTarget = function (...args: Any[]): Promise<Any> {
            return Promise.resolve(add.apply(this, args)).then(result => { changed(); return result; });
        };
    }
    const manager = vm.extensionManager;
    if (typeof manager?._registerInternalExtension === 'function') {
        const register = manager._registerInternalExtension;
        manager._registerInternalExtension = function (object: Any, guard?: () => void): Any {
            // Run the caller's security/staleness guard before touching the supplied instance.
            guard?.();
            adaptDynamicAssetExtension(object, changed);
            return register.call(this, object, guard);
        };
        for (const extension of manager._ownedExtensionServices?.values?.() ?? []) {
            adaptDynamicAssetExtension(extension, changed);
        }
    }
};
