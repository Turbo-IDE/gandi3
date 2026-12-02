// GandiKamera keeps logical target coordinates unchanged. Its per-drawable
// projection selects scene versus fixed-screen coordinates.
export function targetSpace(runtime, target) {
    const drawable = runtime.renderer?._allDrawables?.[target.drawableID];
    return drawable?.customizedProjection ? 'screen' : 'world';
}
export const cameraMismatch = (runtime, entry) => {
    if (!entry.target || entry.cameraPending) return '';
    const actual = targetSpace(runtime, entry.target),
        expected = entry.world.config.space;
    return actual === expected
        ? ''
        : `“${entry.record.config.name}”${actual === 'screen' ? '不跟随 G 相机，需要屏幕物理世界' : '跟随 G 相机，需要场景物理世界'}；当前世界为${expected === 'screen' ? '屏幕' : '场景'}坐标`;
};
