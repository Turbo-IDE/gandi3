/**
 * 面板里「录一个键」。作者改的是作品的默认绑定，不走 VM 的 listen（那条路改的是玩家自己的键位）。
 *
 * 键盘：窗口捕获阶段拿键，拿到的键不再往下传（不进作品、不触发编辑器快捷键）。Esc 是取消；
 * 要把 Esc 绑给「取消」「暂停」这类动作，点录键条上的「Esc」（`data-rec-esc`），和「鼠标左键」一个办法。
 * 按住修饰键再按主键录成组合键；只按修饰键再松开，录的是修饰键本身。鼠标中键、右键、滚轮也认。
 * 手柄：逐帧读 getGamepads，按下的新键就是（扳机按到底也是）；推摇杆录成那一个方向（「左摇杆 ↑」），
 * 要先回中再推过去才算（开始时正推着的不算）。一次只录一个键：动作只有按键一种。
 */
import {inputRuntime, type Binding, type Device} from './model';

export interface RecordJob {
    device: Device;
    onDone: (b: Binding) => void;
    onCancel: () => void;
}

/** 开始录；返回停止函数（不回调）。 */
export const record = (job: RecordJob): (() => void) => {
    const rt = inputRuntime();
    if (!rt) {
        job.onCancel();
        return () => {};
    }
    const lib = rt.lib;
    const held = new Set<string>();
    let lonely: string | null = null;
    let stopped = false;
    const cleanups: (() => void)[] = [];
    const stop = (): void => {
        if (stopped) return;
        stopped = true;
        for (const fn of cleanups.splice(0)) fn();
    };
    const done = (b: Binding): void => {
        stop();
        job.onDone(b);
    };
    const cancel = (): void => {
        stop();
        job.onCancel();
    };
    const take = (source: string, mods: string[]): void => {
        done(mods.length ? {input: source, with: mods} : {input: source});
    };

    if (job.device === 'key') {
        const swallow = (e: Event): void => {
            e.preventDefault();
            e.stopImmediatePropagation();
        };
        const onKeyDown = (e: KeyboardEvent): void => {
            swallow(e);
            if (e.repeat) return;
            const s = lib.keySourceOf({code: e.code, key: e.key});
            if (!s) return;
            if (s === 'key:escape' && !held.size) {
                cancel();
                return;
            }
            if (lib.MODIFIERS.has(s)) {
                held.add(s);
                lonely = s;
                return;
            }
            lonely = null;
            take(s, Array.from(held));
        };
        const onKeyUp = (e: KeyboardEvent): void => {
            swallow(e);
            const s = lib.keySourceOf({code: e.code, key: e.key});
            held.delete(s);
            if (s && s === lonely) {
                lonely = null;
                take(s, []);
            }
        };
        const onPointerDown = (e: PointerEvent): void => {
            const target = e.target as Element | null;
            // 录制条里的「鼠标左键」按钮：显式录成鼠标左键，支持按住修饰键组合（#643）
            if (target?.closest?.('[data-rec-left]')) {
                swallow(e);
                take('mouse:left', Array.from(held));
                return;
            }
            if (target?.closest?.('[data-rec-esc]')) {
                swallow(e);
                take('key:escape', Array.from(held));
                return;
            }
            // 面板上的「取消」照常能点；左键点别处也算取消，免得作者点哪都录成鼠标左键
            if (target?.closest?.('[data-rec-keep]')) return;
            if (e.button === 0) {
                cancel();
                return;
            }
            swallow(e);
            take(lib.mouseSourceOf(e.button), Array.from(held));
        };
        const onContext = (e: Event): void => e.preventDefault();
        const onWheel = (e: WheelEvent): void => {
            if (!e.deltaY) return;
            swallow(e);
            take(e.deltaY < 0 ? 'mouse:wheelUp' : 'mouse:wheelDown', Array.from(held));
        };
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('keyup', onKeyUp, true);
        window.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('contextmenu', onContext, true);
        window.addEventListener('wheel', onWheel, {capture: true, passive: false});
        cleanups.push(() => {
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('keyup', onKeyUp, true);
            window.removeEventListener('pointerdown', onPointerDown, true);
            // 右键菜单晚一拍才来：等这一拍过了再放开
            setTimeout(() => window.removeEventListener('contextmenu', onContext, true), 0);
            window.removeEventListener('wheel', onWheel, true);
        });
        return stop;
    }

    if (job.device === 'pad') {
        const read = (): {buttons: number[]; sticks: [number, number][]} | null => {
            const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
            const buttons = new Array(17).fill(0);
            const axes = [0, 0, 0, 0];
            let any = false;
            for (const p of pads) {
                if (!p || !p.connected) continue;
                any = true;
                p.buttons.forEach((b, i) => {
                    if (i < 17) buttons[i] = Math.max(buttons[i], b.value || (b.pressed ? 1 : 0));
                });
                p.axes.slice(0, 4).forEach((a, i) => {
                    if (Math.abs(a) > Math.abs(axes[i])) axes[i] = a;
                });
            }
            return any ? {buttons, sticks: [[axes[0], -axes[1]], [axes[2], -axes[3]]]} : null;
        };
        const first = read();
        const was = first ? first.buttons.map(v => v >= 0.5) : new Array(17).fill(false);
        const armed = [false, false];
        let raf = 0;
        const tick = (): void => {
            const now = read();
            if (now) {
                for (let i = 0; i < lib.PAD_BUTTONS.length; i++) {
                    const down = now.buttons[i] >= 0.5;
                    if (down && !was[i]) {
                        const name = lib.PAD_BUTTONS[i];
                        if (name === 'select') {
                            cancel();
                            return;
                        }
                        return done({input: `pad:${name}`});
                    }
                    was[i] = down;
                }
                // 摇杆：分量最大的那个方向
                for (let k = 0; k < 2; k++) {
                    const [x, y] = now.sticks[k];
                    const m = Math.hypot(x, y);
                    if (m < 0.3) {
                        armed[k] = true;
                    } else if (m >= 0.6 && armed[k]) {
                        const dir = Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : (y > 0 ? 'up' : 'down');
                        return done({input: `${k === 0 ? 'pad:leftStick' : 'pad:rightStick'}.${dir}`});
                    }
                }
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        const onKeyDown = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopImmediatePropagation();
                cancel();
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        cleanups.push(() => {
            cancelAnimationFrame(raf);
            window.removeEventListener('keydown', onKeyDown, true);
        });
        return stop;
    }

    // 触屏控件是摆出来的，不是按出来的：从列表里选
    job.onCancel();
    return stop;
};
