/*
 * 视野：站在一格上，周围哪些格子看得见。
 *
 * 用的是对称的阴影投射（symmetric shadowcasting）：把周围分成四个象限，每个象限一排一排往外扫，
 * 被墙挡住的那一段角度后面的格子就看不见。「对称」是说：甲看得见乙，乙就一定看得见甲，躲在墙角
 * 的人不会出现「我看得见他、他看不见我」。墙本身看得见（不然迷雾里墙是黑的，房间没有边）。
 *
 * 纯函数，不知道地图：只认 `blocks(c, r)`（这一格挡不挡视线）和 `mark(c, r)`（这一格看得见）。
 */

/**
 * @param {number} cx 站在哪一列。
 * @param {number} cy 站在哪一行。
 * @param {number} radius 看多远，格。
 * @param {function(number, number): boolean} blocks 这一格挡不挡视线。
 * @param {function(number, number): void} mark 这一格看得见（同一格可能叫不止一次）。
 */
const fieldOfView = (cx, cy, radius, blocks, mark) => {
    mark(cx, cy);
    const limit = Math.max(0, Math.floor(radius));
    const r2 = (radius + 0.5) * (radius + 0.5);
    for (let quadrant = 0; quadrant < 4; quadrant++) {
        // 象限里的 (深度, 横向) → 地图上的格子
        const toCell = (depth, col) => {
            if (quadrant === 0) return [cx + col, cy - depth];
            if (quadrant === 1) return [cx + depth, cy + col];
            if (quadrant === 2) return [cx + col, cy + depth];
            return [cx - depth, cy + col];
        };
        const scan = (depth, startSlope, endSlope) => {
            if (depth > limit) return;
            let previous = null;
            const from = Math.floor((depth * startSlope) + 0.5);
            const to = Math.ceil((depth * endSlope) - 0.5);
            for (let col = from; col <= to; col++) {
                const [c, r] = toCell(depth, col);
                const wall = blocks(c, r);
                const symmetric = col >= depth * startSlope && col <= depth * endSlope;
                if ((wall || symmetric) && ((col * col) + (depth * depth)) <= r2) mark(c, r);
                if (previous === true && !wall) startSlope = ((2 * col) - 1) / (2 * depth);
                if (previous === false && wall) scan(depth + 1, startSlope, ((2 * col) - 1) / (2 * depth));
                previous = wall;
            }
            if (previous === false) scan(depth + 1, startSlope, endSlope);
        };
        scan(1, -1, 1);
    }
};

module.exports = {fieldOfView};
