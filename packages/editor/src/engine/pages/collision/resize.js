/** Local box directions: edge handles change one axis, corners change both. */
export const SIZE_HANDLES = [
    ['nw', -1, -1], ['n', 0, -1], ['ne', 1, -1], ['e', 1, 0],
    ['se', 1, 1], ['s', 0, 1], ['sw', -1, 1], ['w', -1, 0]
];

/** Keep the established centre-based resizing contract, also for rotated boxes. */
export const resizeHull = (data, direction, point) => {
    const handle = SIZE_HANDLES.find(([id]) => id === direction);
    if (!handle) return null;
    const rad = -Number(data.angle || 0) * Math.PI / 180;
    const x = point.x - Number(data.dx || 0);
    const y = point.y - Number(data.dy || 0);
    const localX = x * Math.cos(rad) - y * Math.sin(rad);
    const localY = x * Math.sin(rad) + y * Math.cos(rad);
    const size = {};
    if (handle[1]) size.width = Math.max(1, Math.round(Math.abs(localX) * 2));
    if (handle[2]) size.height = Math.max(1, Math.round(Math.abs(localY) * 2));
    return size;
};
