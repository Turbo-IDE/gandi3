import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {engine} from '@/vm/engine';
import type {Api} from './api';
import type {Any, Effect} from './model';

/**
 * 预览：粒子扩展给的 ParticlePreview（自己一块 WebGL2 画布、自己一份模拟），和它的全部状态。
 *
 * 画布铺满整页，上面浮着两张卡片，所以「看全」「看整个舞台」的中心按两张卡片之间那一块算（insets）。
 *
 * 只在该播的时候播：页签看不见、窗口失焦、30 秒没碰过这个面板，都停在当前帧。自己停的，鼠标一回来就接着播；
 * 用户按了暂停的，等他自己按播放。
 */

export type Backdrop = 'dark' | 'light' | 'checker' | 'stage';

export interface Insets {
    left: number;
    right: number;
    bottom: number;
}

const IDLE_MS = 30000;
export const SPEEDS = [1, 2, 0.25, 0.5];
const BACKDROP_KEY = 'particles.editor.backdrop';
/** 只放一次的效果放完之后，隔多久（秒）自动再放。 */
const REPLAY_GAP = 0.6;

const themeBackdrop = (): Backdrop => {
    try {
        // 主题的底色是亮的就给浅底：浅色主题下深底预览配上浅色卡片太跳
        const bg = getComputedStyle(document.documentElement).getPropertyValue('--g-bg').trim();
        const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(bg);
        if (m) {
            const lum = (parseInt(m[1], 16) * 299 + parseInt(m[2], 16) * 587 + parseInt(m[3], 16) * 114) / 1000;
            return lum > 150 ? 'light' : 'dark';
        }
    } catch {
        // 读不到就当深色
    }
    return 'dark';
};

const readBackdrop = (): Backdrop => {
    try {
        const v = localStorage.getItem(BACKDROP_KEY);
        return v === 'light' || v === 'checker' || v === 'stage' || v === 'dark' ? v : themeBackdrop();
    } catch {
        return themeBackdrop();
    }
};

/** 作品舞台多大（舞台框按它画）。 */
export const stageSize = (): [number, number] => {
    const s = (engine.vm as Any)?.renderer?._nativeSize;
    return Array.isArray(s) && s[0] > 0 && s[1] > 0 ? [s[0], s[1]] : [480, 360];
};

/** 舞台此刻的样子，当「舞台」背景。 */
const stageSnapshot = (): Promise<string | null> => new Promise(resolve => {
    const r = (engine.vm as Any)?.renderer;
    if (!r?.requestSnapshot) {
        resolve(null);
        return;
    }
    try {
        r.requestSnapshot((url: string) => resolve(url));
        r.draw?.();
    } catch {
        resolve(null);
    }
});

export interface PreviewStats {
    count: number;
    capped: string;
    time: number;
}

export interface Preview {
    canvasRef: React.RefObject<HTMLCanvasElement>;
    boxRef: React.RefObject<HTMLDivElement>;
    size: {w: number; h: number};
    /** 一个舞台单位几 CSS 像素。 */
    viewZoom: number;
    center: {x: number; y: number};
    zoomPct: number;
    playing: boolean;
    speed: number;
    backdrop: Backdrop;
    stats: PreviewStats;
    /** 轨的长度（秒）。 */
    period: number;
    oneShot: boolean;
    /** 爆发落在轨上的哪几刻（0–1）。 */
    ticks: number[];
    error: string;
    /** 播放头每帧走到哪（0–1）：播放条直接改样式，不重画整个界面。 */
    onHead: (fn: (at: number, time: number) => void) => () => void;
    touch: () => void;
    toggle: () => void;
    restart: () => void;
    /** 停下来看那一刻（0–1）。 */
    seek: (at: number) => void;
    setSpeed: (speed: number) => void;
    /** 放大缩小。at 是画布里的一点（CSS 像素），那一点底下的东西不动；不给就是两张卡片之间那一块的正中。 */
    zoomBy: (factor: number, at?: {x: number; y: number}) => void;
    pan: (dx: number, dy: number) => void;
    fitEffect: () => void;
    fitStage: () => void;
    setBackdrop: (v: Backdrop) => void;
    /** 发射口自己绕圈走（引擎有这个接口才有）。 */
    motion: 'none' | 'circle' | null;
    setMotion: (v: 'none' | 'circle') => void;
}

export const usePreview = (controller: Any, api: Api, effect: Effect, opts: {
    hidden: string[];
    params: Record<string, Any> | null;
    insets: Insets;
}): Preview => {
    const {hidden, params, insets} = opts;
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const boxRef = useRef<HTMLDivElement>(null);
    const previewRef = useRef<Any>(null);
    const [error, setError] = useState('');
    const [playing, setPlaying] = useState(true);
    const [speed, setSpeedState] = useState(1);
    const [backdrop, setBackdropState] = useState<Backdrop>(readBackdrop);
    const [size, setSize] = useState({w: 0, h: 0});
    const [center, setCenterState] = useState({x: 0, y: 0});
    // 滚轮一帧里能来好几下：下一下要接着上一下算，不能等重画
    const zoomRef = useRef(1);
    const centerRef = useRef({x: 0, y: 0});
    const setView = (z: number, c: {x: number; y: number}): void => {
        zoomRef.current = z;
        centerRef.current = c;
        setZoomState(z);
        setCenterState(c);
    };
    const [stats, setStats] = useState<PreviewStats>({count: 0, capped: '', time: 0});
    const [zoom, setZoomState] = useState(1);
    const [motion, setMotionState] = useState<'none' | 'circle' | null>(null);
    const fit = useRef(1);
    // 自己停的（看不见、失焦、太久没动）：和「用户按了暂停」分开记
    const autoPaused = useRef(false);
    const lastInput = useRef(performance.now());
    const playingRef = useRef(playing);
    playingRef.current = playing;
    const insetsRef = useRef(insets);
    insetsRef.current = insets;
    const headFns = useRef(new Set<(at: number, time: number) => void>());

    const main = effect.layers.find(l => l.id === effect.main) ?? effect.layers[0];
    const oneShot = useMemo(() => api.endsByItself(effect), [api, effect]);
    const oneShotRef = useRef(oneShot);
    oneShotRef.current = oneShot;
    const maxLife = Math.max(0.2, ...effect.layers.map(l => (l.life as number[])?.[1] ?? 1));
    /*
     * 轨的长度：定位层有时长就是它（循环的话一个周期）；放一次的是最长寿命加上重播前那一小会儿；
     * 一直发的按最长寿命的两倍，够看完一颗粒子从生到死。
     */
    const period = oneShot ? maxLife + REPLAY_GAP : main && Number(main.duration) > 0 ? Number(main.duration) : Math.max(1, maxLife) * 2;
    const periodRef = useRef(period);
    periodRef.current = period;
    const loops = !main || !(Number(main.duration) > 0) || main.loop !== false;
    const loopsRef = useRef(loops);
    loopsRef.current = loops;

    const ticks = useMemo(() => {
        const out: number[] = [];
        for (const l of effect.layers) {
            if (Number(l.burst) > 0 && !l.eventOnly) {
                out.push(0);
            }
            for (const b of ((l.bursts as Any[]) ?? [])) {
                if (b.on !== false && Number(b.time) <= period) {
                    out.push(Number(b.time) / period);
                }
            }
        }
        return [...new Set(out.map(v => Math.round(v * 1000) / 1000))].slice(0, 24);
    }, [effect, period]);

    const placeHead = (time: number): void => {
        const t0 = loopsRef.current ? time % periodRef.current : Math.min(time, periodRef.current);
        const at = periodRef.current > 0 ? t0 / periodRef.current : 0;
        for (const fn of headFns.current) {
            fn(at, t0);
        }
    };

    const onHead = useCallback((fn: (at: number, time: number) => void) => {
        headFns.current.add(fn);
        return () => {
            headFns.current.delete(fn);
        };
    }, []);

    const touch = useCallback((): void => {
        lastInput.current = performance.now();
    }, []);

    /* 预览对象：跟着控制器建，换控制器（换作品、重装扩展）就重建 */
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !controller?.createPreview) {
            return undefined;
        }
        let p: Any;
        try {
            p = controller.createPreview(canvas);
        } catch (err) {
            setError((err as Error).message);
            return undefined;
        }
        previewRef.current = p;
        // 给探针：从画布拿到预览，比对预览和舞台上的配置
        (canvas as Any).__preview = p;
        setError('');
        setMotionState(typeof p.setMotion === 'function' ? 'none' : null);
        return () => {
            previewRef.current = null;
            p.dispose();
        };
    }, [controller]);

    /* 效果变了：同一个效果原地换参数（粒子不清空），换了效果从头放 */
    useEffect(() => {
        const p = previewRef.current;
        if (!p) {
            return;
        }
        try {
            p.setEffect(effect);
            placeHead(p.time);
            setError('');
        } catch (err) {
            setError((err as Error).message);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [effect, controller, api]);

    useEffect(() => {
        previewRef.current?.setHidden(hidden);
    }, [hidden, controller]);

    useEffect(() => {
        previewRef.current?.setParams?.(params);
    }, [params, controller]);

    useEffect(() => {
        if (previewRef.current) {
            previewRef.current.speed = speed;
        }
    }, [speed, controller]);

    /* 尺寸：画面装下一个舞台再留点边，滚轮在这个基础上缩放 */
    useEffect(() => {
        const box = boxRef.current;
        if (!box) {
            return undefined;
        }
        const apply = (): void => {
            const p = previewRef.current;
            const w = box.clientWidth, h = box.clientHeight;
            if (!p || !w || !h) {
                return;
            }
            const [sw, sh] = stageSize();
            const ins = insetsRef.current;
            // 舞台要装进两张卡片之间那一块，不是整页
            fit.current = Math.min(Math.max(120, w - ins.left - ins.right) / (sw + 40), Math.max(120, h - ins.bottom) / (sh + 40));
            p.resize(w, h, Math.min(2, window.devicePixelRatio || 1));
            p.view(fit.current * zoom, center.x, center.y);
            if (!p.playing) {
                p.draw?.();
            }
            setSize(prev => (prev.w === w && prev.h === h ? prev : {w, h}));
        };
        apply();
        const ro = new ResizeObserver(apply);
        ro.observe(box);
        return () => ro.disconnect();
    }, [zoom, center, controller, insets.left, insets.right, insets.bottom]);

    /* 播放循环 */
    useEffect(() => {
        let raf = 0;
        let visible = true;
        const box = boxRef.current;
        const io = box ? new IntersectionObserver(entries => {
            visible = entries.some(e => e.isIntersecting);
        }) : null;
        if (box) {
            io?.observe(box);
        }
        const onInput = (): void => {
            lastInput.current = performance.now();
        };
        window.addEventListener('pointermove', onInput, {passive: true});
        window.addEventListener('keydown', onInput);
        let statsAt = 0;
        let emptySince = -1;
        const loop = (now: number): void => {
            raf = requestAnimationFrame(loop);
            const p = previewRef.current;
            if (!p) {
                return;
            }
            const idle = now - lastInput.current > IDLE_MS;
            const canPlay = visible && document.visibilityState === 'visible' && document.hasFocus() && !idle;
            if (!canPlay) {
                if (p.playing) {
                    autoPaused.current = true;
                    p.pause();
                }
                return;
            }
            if (autoPaused.current && playingRef.current) {
                autoPaused.current = false;
                p.play();
            }
            if (!p.playing) {
                return;
            }
            p.frame(now);
            // 只放一次的效果：粒子全没了再等一小会儿，从头再放
            if (oneShotRef.current && p.time > 0.1 && p.stats.count === 0) {
                if (emptySince < 0) {
                    emptySince = p.time;
                } else if (p.time - emptySince >= REPLAY_GAP) {
                    emptySince = -1;
                    p.restart();
                }
            } else {
                emptySince = -1;
            }
            placeHead(p.time);
            if (now - statsAt > 250) {
                statsAt = now;
                const t0 = loopsRef.current ? p.time % periodRef.current : Math.min(p.time, periodRef.current);
                setStats(prev => (prev.count === p.stats.count && prev.capped === p.stats.capped && Math.abs(prev.time - t0) < 0.05 ? prev :
                    {count: p.stats.count, capped: p.stats.capped, time: t0}));
            }
        };
        raf = requestAnimationFrame(loop);
        return () => {
            cancelAnimationFrame(raf);
            io?.disconnect();
            window.removeEventListener('pointermove', onInput);
            window.removeEventListener('keydown', onInput);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [controller]);

    /* 背景画进预览自己的 GL（叠加混合才和舞台上一样亮），舞台背景是此刻舞台的一张图 */
    useEffect(() => {
        const p = previewRef.current;
        if (!p) {
            return undefined;
        }
        if (backdrop !== 'stage') {
            p.setBackdrop(backdrop);
            if (!p.playing) {
                p.draw?.();
            }
            return undefined;
        }
        let alive = true;
        p.setBackdrop('dark');
        void stageSnapshot().then(url => {
            if (!alive || !url) {
                return;
            }
            const img = new Image();
            img.onload = () => {
                if (alive) {
                    previewRef.current?.setBackdrop('stage', img);
                }
            };
            img.src = url;
        });
        return () => {
            alive = false;
        };
    }, [backdrop, controller]);

    const setBackdrop = useCallback((v: Backdrop): void => {
        setBackdropState(v);
        try {
            localStorage.setItem(BACKDROP_KEY, v);
        } catch {
            // 只是个偏好
        }
    }, []);

    const toggle = (): void => {
        const p = previewRef.current;
        if (!p) {
            return;
        }
        touch();
        autoPaused.current = false;
        if (playing) {
            p.pause();
        } else {
            p.play();
        }
        setPlaying(!playing);
    };

    const restart = (): void => {
        touch();
        previewRef.current?.restart();
        previewRef.current?.draw?.();
        placeHead(0);
    };

    const seek = (at: number): void => {
        const p = previewRef.current;
        if (!p) {
            return;
        }
        touch();
        if (playing) {
            p.pause();
            setPlaying(false);
        }
        const time = Math.min(1, Math.max(0, at)) * period;
        p.seek(time);
        placeHead(time);
        setStats({count: p.stats.count, capped: p.stats.capped, time});
    };

    /** 把舞台上的一点摆到两张卡片之间那一块的正中。 */
    const centreOn = (x: number, y: number, z: number): {x: number; y: number} => {
        const ins = insetsRef.current;
        const px = fit.current * z;
        return {x: x - (ins.left - ins.right) / (2 * px), y: y - ins.bottom / (2 * px)};
    };

    /*
     * 看全：尾焰、爆炸这种几十像素的效果按舞台原比例看只有几个点。按粒子大概能飞多远放大、以定位层为中心，
     * 最多放大 5 倍；满屏的（雨、雾）还是看整个舞台。
     */
    const fitEffect = (): void => {
        if (!main || !size.w) {
            return;
        }
        const ins = insetsRef.current;
        const reach = Math.max(24, ...effect.layers.map(l => {
            const sh = (l.shape ?? {}) as Any;
            const travel = Math.abs((l.speed as number[])?.[1] ?? 0) * Math.min((l.life as number[])?.[1] ?? 1, 1.5) * 0.8;
            return Math.max(Math.abs(Number(l.x) - Number(main.x)) + (sh.type && sh.type !== 'point' ? Math.max(sh.width ?? 0, sh.height ?? 0) / 2 : 0) + travel * 0.6,
                Math.abs(Number(l.y) - Number(main.y)) + travel, (l.size as number[])?.[1] ?? 0);
        }));
        const want = Math.min(Math.max(120, size.w - ins.left - ins.right), Math.max(120, size.h - ins.bottom)) / (reach * 2.6);
        const z = Math.min(5, Math.max(1, want / (fit.current || 1)));
        setView(z, z > 1 ? centreOn(Number(main.x) || 0, Number(main.y) || 0, z) : centreOn(0, 0, 1));
    };

    const fitStage = (): void => {
        setView(1, centreOn(0, 0, 1));
    };

    // 打开一个效果时先框住它
    const framed = useRef<string | null>(null);
    useEffect(() => {
        if (!size.w || framed.current === effect.id) {
            return;
        }
        framed.current = effect.id;
        fitEffect();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [effect.id, size.w]);

    const viewZoom = fit.current * zoom;
    return {
        canvasRef, boxRef, size, viewZoom, center, zoomPct: Math.round(viewZoom * 100), playing, speed, backdrop, stats, period, oneShot, ticks, error,
        onHead, touch, toggle, restart, seek,
        setSpeed: setSpeedState,
        zoomBy: (factor, at) => {
            touch();
            const z0 = zoomRef.current, z1 = Math.min(8, Math.max(0.125, z0 * factor));
            if (z1 === z0 || !size.w) {
                return;
            }
            const ins = insetsRef.current;
            const px = (at?.x ?? ins.left + Math.max(0, size.w - ins.left - ins.right) / 2) - size.w / 2;
            const py = (at?.y ?? Math.max(0, size.h - ins.bottom) / 2) - size.h / 2;
            const k0 = fit.current * z0, k1 = fit.current * z1, c = centerRef.current;
            // 那一点底下的舞台坐标放大前后是同一个
            setView(z1, {x: c.x + px / k0 - px / k1, y: c.y - py / k0 + py / k1});
        },
        pan: (dx, dy) => {
            const k = fit.current * zoomRef.current, c = centerRef.current;
            setView(zoomRef.current, {x: c.x - dx / k, y: c.y + dy / k});
        },
        fitEffect, fitStage, setBackdrop,
        motion,
        setMotion: v => {
            previewRef.current?.setMotion?.(v);
            setMotionState(v);
        }
    };
};
