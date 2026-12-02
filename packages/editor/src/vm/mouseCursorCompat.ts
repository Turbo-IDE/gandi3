/* WitCatMouse's legacy cursor implementation assumes Gandi 2's DOM and labels
 * a PNG canvas export as ICO. Keep this fix at the extension instance boundary. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const installed = new WeakSet<object>();
const adapted = new WeakSet<object>();
const bounded = (value: number, max: number): number => Math.min(max, Math.max(0, Math.round(value)));

const surface = (extension: Any): HTMLCanvasElement | null => extension.runtime?.renderer?.canvas ?? null;
const applyCursor = (extension: Any, value: string): void => {
    const canvas = surface(extension);
    if (!canvas?.style) return;
    canvas.style.cursor = value;
    // Include stage overlays, but never the toolbar, dock or entire editor.
    const stack = canvas.closest<HTMLElement>('.stage-stack');
    if (stack) stack.style.cursor = value;
};

/** Only adapt the real advanced-mouse extension; do not change costumes or global DOM APIs. */
export const adaptMouseCursorExtension = (extension: Any): void => {
    if (!extension || adapted.has(extension) || typeof extension.cursorStyle !== 'function' ||
        extension.getInfo?.().id !== 'WitCatMouse') return;
    adapted.add(extension);
    let generation = 0;
    extension.cursor = function ({cursor}: Any): void {
        generation++;
        applyCursor(this, String(cursor));
    };
    extension.cursorurl = function ({text, x, y}: Any): void {
        generation++;
        const horizontal = Number(x), vertical = Number(y);
        if (!Number.isFinite(horizontal) || !Number.isFinite(vertical)) return;
        const url = String(text).replace(/"/g, '%22').replace(/\n/g, '%0A')
            .replace(/\r/g, '%0D').replace(/\0/g, '%00').replace(/\\/g, '%5C');
        applyCursor(this, `url("${url}") ${bounded(horizontal, 127)} ${bounded(vertical, 127)}, auto`);
    };
    extension.cursorStyle = async function ({s, shape, size, x, y}: Any): Promise<void> {
        const current = ++generation;
        const canvas = surface(this);
        const requested = Number(size), index = Number(shape) - 1;
        const horizontal = Number(x), vertical = Number(y);
        if (!canvas?.style || !Number.isFinite(requested) || requested <= 0 ||
            !Number.isInteger(index) || index < 0 || !Number.isFinite(horizontal) || !Number.isFinite(vertical)) return;
        const target = this.runtime.targets.find((one: Any) => one.isOriginal !== false &&
            (one.getName?.() ?? one.sprite?.name) === String(s));
        const costume = target?.getCostumes?.()[index] ?? target?.sprite?.costumes_?.[index];
        if (!costume?.asset) return;
        const extent = Math.max(1, Math.min(128, Math.round(requested)));
        let objectUrl: string | undefined;
        try {
            const asset = costume.asset;
            let source: string;
            const format = String(costume.dataFormat ?? asset.dataFormat ?? '').toLowerCase();
            const mime = format === 'svg' ? 'image/svg+xml' : format === 'jpg' || format === 'jpeg' ? 'image/jpeg' :
                format === 'png' ? 'image/png' : asset.assetType?.contentType;
            if (typeof asset.encodeDataURI === 'function') {
                source = asset.encodeDataURI(mime);
                // Older asset facades ignore the MIME override. Keep their encoded bytes intact.
                if (mime) source = source.replace(/^data:[^;,]*(?=[;,])/, `data:${mime}`);
            } else {
                if (!mime || !asset.data) return;
                objectUrl = URL.createObjectURL(new Blob([asset.data], {type: mime}));
                source = objectUrl;
            }
            const image = await new Promise<HTMLImageElement>((resolve, reject) => {
                const image = new Image();
                image.onload = () => resolve(image);
                image.onerror = () => reject(new Error('Cannot decode cursor costume'));
                image.src = source;
            });
            // A later native/URL/custom cursor must win over a slow image decode.
            if (current !== generation || surface(this) !== canvas || !this.runtime.targets.includes(target) ||
                (target?.getCostumes?.()[index] ?? target?.sprite?.costumes_?.[index]) !== costume) return;
            const width = image.naturalWidth, height = image.naturalHeight;
            if (!(width > 0 && height > 0)) return;
            const output = document.createElement('canvas');
            output.width = extent;
            output.height = extent;
            const context = output.getContext('2d');
            if (!context) return;
            const scale = extent / Math.max(width, height);
            context.drawImage(image, 0, 0, width * scale, height * scale);
            const png = output.toDataURL('image/png');
            applyCursor(this, `url("${png}") ${bounded(horizontal, extent - 1)} ${bounded(vertical, extent - 1)}, auto`);
        } catch (error) {
            if (current === generation) console.warn('Cannot create costume mouse cursor:', error);
        } finally {
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        }
    };
};

/** Chain with other instance adapters while keeping registration guards and service ownership. */
export const installMouseCursorCompat = (vm: Any): void => {
    if (installed.has(vm)) return;
    installed.add(vm);
    const manager = vm.extensionManager;
    if (typeof manager?._registerInternalExtension !== 'function') return;
    const register = manager._registerInternalExtension;
    manager._registerInternalExtension = function (extension: Any, guard?: () => void): Any {
        guard?.();
        adaptMouseCursorExtension(extension);
        return register.call(this, extension, guard);
    };
    for (const extension of manager._ownedExtensionServices?.values?.() ?? []) adaptMouseCursorExtension(extension);
};
