/**
 * 手柄：每帧开头由 runtime.input 读一次 navigator.getGamepads()。浏览器不发手柄的按键事件，只能轮询。
 *
 * 第一期把所有接上的手柄合成一个（取每个按钮、每根轴绝对值最大的那个），本地多人第二期再分开。
 * 只认标准布局（W3C standard mapping）的下标；不是标准布局的手柄照样读，键位可能对不上。
 */

/** 浏览器里的 getGamepads；不支持的环境（Node、老浏览器）返回 null。 */
const browserGamepads = function () {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return null;
    try {
        return navigator.getGamepads();
    } catch (e) {
        // 权限策略（gamepad 被 Permissions-Policy 禁掉）会抛
        return null;
    }
};

/**
 * 把这一刻接着的手柄合成一份读数。
 * @param {?ArrayLike} pads getGamepads() 的结果
 * @returns {?{id: string, buttons: Array.<number>, axes: Array.<number>}} 一个都没接时 null
 */
const mergePads = function (pads) {
    if (!pads) return null;
    let id = null;
    const buttons = new Array(17).fill(0);
    const axes = [0, 0, 0, 0];
    for (let n = 0; n < pads.length; n++) {
        const p = pads[n];
        if (!p || p.connected === false) continue;
        if (id === null) id = String(p.id || '');
        const bs = p.buttons || [];
        for (let i = 0; i < 17 && i < bs.length; i++) {
            const b = bs[i];
            const v = typeof b === 'object' && b !== null ? (Number(b.value) || (b.pressed ? 1 : 0)) : (Number(b) || 0);
            if (v > buttons[i]) buttons[i] = v;
        }
        const as = p.axes || [];
        for (let i = 0; i < 4 && i < as.length; i++) {
            const a = Number(as[i]) || 0;
            if (Math.abs(a) > Math.abs(axes[i])) axes[i] = a;
        }
    }
    return id === null ? null : {id, buttons, axes};
};

/**
 * 振动：所有接着的、支持振动的手柄都振。不支持就什么都不做。
 * @param {?ArrayLike} pads getGamepads() 的结果
 * @param {number} strength 0..1
 * @param {number} seconds 秒
 */
const rumble = function (pads, strength, seconds) {
    if (!pads) return;
    const s = Math.max(0, Math.min(1, strength));
    const duration = Math.max(0, Math.min(5, seconds)) * 1000;
    if (s === 0 || duration === 0) return;
    for (let n = 0; n < pads.length; n++) {
        const p = pads[n];
        const act = p && p.vibrationActuator;
        if (!act || typeof act.playEffect !== 'function') continue;
        try {
            const done = act.playEffect('dual-rumble', {startDelay: 0, duration, strongMagnitude: s, weakMagnitude: s});
            if (done && typeof done.catch === 'function') done.catch(() => {});
        } catch (e) {
            // 有的浏览器只认 'trigger-rumble' 或干脆不支持，振不了不算错
        }
    }
};

module.exports = {browserGamepads, mergePads, rumble};
