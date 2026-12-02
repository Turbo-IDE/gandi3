import {createTaskYield} from './yieldTask';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
export const hasPendingSkins = (vm: Any, renderer: Any): boolean => vm.runtime.targets.some((target: Any) => {
    const skin = (target.visible || target.isStage) && renderer._allDrawables?.[target.drawableID]?.skin;
    return skin && '_svgImageLoaded' in skin && !skin._svgImageLoaded;
});
/** 后台预热不等浏览器给不可见 iframe 发 rAF；每个任务最多启动两张SVG，保留大作品分批策略。 */
export const waitForSkins = async (vm: Any, renderer: Any, limitMs = 3000,
    progress: (pending: number) => void = () => {}): Promise<boolean> => {
    const deadline = performance.now() + limitMs;
    const tasks = createTaskYield();
    let previous = -1;
    try {
        for (;;) {
            const skins = [...new Set<Any>(vm.runtime.targets.filter((target: Any) => target.visible || target.isStage)
                .map((target: Any) => renderer._allDrawables?.[target.drawableID]?.skin).filter(Boolean))];
            let started = 0;
            for (const skin of skins) {
                if (started < 2 && skin._pending && !skin._imageRequested && typeof skin._startImage === 'function') {
                    skin._startImage();
                    started++;
                }
            }
            renderer.dirty = true;
            renderer.draw();
            const pending = skins.filter(skin => '_svgImageLoaded' in skin && !skin._svgImageLoaded).length;
            if (pending !== previous) { progress(pending); previous = pending; }
            if (!pending) return true;
            if (performance.now() >= deadline) return false;
            await tasks.next();
        }
    } finally { tasks.dispose(); }
};
