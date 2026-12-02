import React, {useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState} from 'react';
import {
    LuChevronDown, LuChevronRight, LuCircleDashed, LuEye, LuImage, LuLightbulb, LuMaximize, LuMinus, LuPanelLeft, LuPanelRight, LuPlus, LuRedo2, LuScan,
    LuSparkles, LuSquareSplitHorizontal, LuUndo2, LuUser, LuX
} from 'react-icons/lu';
import {Segmented} from '@/paint2/ui/bits';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import {popRect, type PopRect} from '@/ui/AnchorPop';
import {engine} from '@/vm/engine';
import {costumeKey} from '@/vm/tree';
import {canEdit} from '@/collab/session';
import * as objects from '@/engine/objects';
import CostumeTree from '@/engine/CostumeTree';
import {registerRigCommands} from '@/engine/keys';
import {useParticles} from '@/particles/store';
import type {RigPageApi} from '@/engine/types';
import {t} from '@/i18n';
import * as m from './data';
import {Canvas, HOME, clampZoom, type CanvasHandle, type ViewState} from './Canvas';
import {ListCard, type ListRow} from './ListCard';
import {Dock} from './Dock';
import {FrameBar} from './FrameBar';
import {LightPanel} from './LightPanel';
import {EmitterPanel, openEffect} from './EmitterPanel';
import {SelfPanel, layerOptions} from './SelfPanel';
import {ScenePanel} from './ScenePanel';
import {EffectPicker, LightPicker, type LightChoice} from './Picker';
import './page.css';
import {FX_SPLITS, useSplitters} from '../splitters';

/**
 * 装配编辑器的「光与粒子」页。
 *
 * 这一页跟着「装配（谁）」走：选着角色，调的是它身上的灯、粒子和它怎么受光挡光；选着舞台，调的是整个场景。
 * 和碰撞页一样是一张固定的三栏：左边选造型、中间是真实的舞台、右边调参数，没有浮在画布上的卡片。
 *
 * **按造型配。** Scratch 的一个角色里常常装着好几样东西（宝箱、金币、木牌，靠克隆体各穿各的），所以灯、粒子、
 * 受光挡光都挂在造型上，不挂在角色上：左栏的造型树选中哪一层 ——「所有造型」、一个文件夹（一组动画）、
 * 一张造型 —— 新加的就放在哪一层，右栏「自己」改的也是那一层。进页默认选着当前这张造型。
 *
 * **帧动画。** 一组（文件夹）共用的灯，看着组里某一帧时默认只改这一帧（拖它、改强度、关掉），存在件自己的
 * `frames[造型全名]` 上；右栏「整组 / 只这一帧」可以切。底下的帧条能播放这一组。
 *
 * 光照和粒子两个扩展谁装了就有谁的那一半。
 */

type Any = m.Any;

const useLocal = (key: string, initial: boolean): [boolean, (v: boolean) => void] => {
    const full = `gandi3.fx.${key}`;
    const [value, setValue] = useState<boolean>(() => {
        try {
            const raw = localStorage.getItem(full);
            return raw === null ? initial : raw === '1';
        } catch {
            return initial;
        }
    });
    const set = useCallback((v: boolean) => {
        setValue(v);
        try {
            localStorage.setItem(full, v ? '1' : '0');
        } catch {
            // 存不了就不记
        }
    }, [full]);
    return [value, set];
};

const typing = (el: EventTarget | null): boolean =>
    Boolean((el as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"], [data-editing="true"]'));

const fullCostume = (target: Any): string => {
    const c = m.costumeOf(target);
    return c ? costumeKey(c) : '';
};

/** 画布这一格四边留多少（舞台「适应」时贴着的边）。 */
const LANE = {l: 20, r: 20, t: 20, b: 20};
/** 帧条播放的速度。 */
const FRAME_MS = 125;

interface Picking {
    kind: 'light' | 'emitter';
    /** 换预设 / 换效果的那一件；加新的是 null。 */
    swap: m.ItemRef | null;
    anchor: PopRect;
    beside: PopRect | null;
    opener: Element;
}

export const FxRoot: React.FC<{api: RigPageApi}> = ({api}) => {
    const [, tick] = useReducer((x: number) => x + 1, 0);
    useEffect(() => objects.onChange(null, () => tick()), []);
    useEffect(() => api.on(() => tick()), [api]);
    // 开着这一页时才装上光照：句柄是扩展构造时挂到 runtime 上的，没人通知就一直按「没装」画
    useEffect(() => {
        const rt = engine.vm.runtime;
        const onAdded = (): void => tick();
        rt.on('EXTENSION_ADDED', onAdded);
        return () => {
            rt.off('EXTENSION_ADDED', onAdded);
        };
    }, []);
    const snap = useParticles();
    const lighting = Boolean(m.lightingModel());
    const particlesOn = Boolean(snap.controller);
    const readOnly = !canEdit('edit.sprites');

    /* ---- 这一页是谁的 ---- */
    const target: Any = api.target;
    const owner: Any | null = target && !target.isStage ? target : null;
    const ownerId: string | null = owner?.id ?? null;
    const costume = owner ? (api.costume || fullCostume(owner)) : '';

    /*
     * 左栏选中的那一层。选着一张造型时它就是舞台上穿着的那张（造型换了它跟着换），所以只记「选着的是不是
     * 一个文件夹」；选着文件夹时舞台上穿的是组里的某一帧。
     */
    const [group, setGroup] = useState<string | null>(null);
    const scope: m.Scope = group !== null ? {kind: 'group', id: group} : {kind: 'costume', id: costume};
    const scopeRow = m.scopeRow(scope);
    /** 一层的正式叫法：全部造型 / 组：走路 / 造型：走2。 */
    const layerLabel = (row: string): string => {
        if (row === '') {
            return t('全部造型');
        }
        const name = m.rowName(row, '');
        return objects.isCostumeScope(row) ? t('造型：{name}', {name}) : t('组：{name}', {name});
    };
    const scopeLabel = m.rowName(scopeRow, t('全部造型'));

    const [sel, setSel] = useState<m.Sel>({kind: 'self'});
    const [view, setViewRaw] = useState<ViewState>(HOME);
    const [showRanges, setShowRanges] = useLocal('ranges', false);
    const [showShapes, setShowShapes] = useLocal('shapes', false);
    const [showGizmos, setShowGizmos] = useLocal('gizmos', true);
    const [compare, setCompare] = useState(false);
    const [picking, setPicking] = useState<Picking | null>(null);
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [renaming, setRenaming] = useState<m.ItemRef | null>(null);
    const [lost, setLost] = useState(false);
    const [leaseTick, bumpLease] = useReducer((x: number) => x + 1, 0);
    const [glareOff, setGlareOff] = useState(false);
    const [shadowOff, setShadowOff] = useState(false);
    const [width, setWidth] = useState(0);
    // 窄了栏自己收起，工具条两头各一颗钮把它放回来（仍是停靠的一栏，把舞台挤窄，不盖在舞台上）
    const [leftOpen, setLeftOpen] = useState(false);
    const [rightOpen, setRightOpen] = useState(false);
    /** 改上层的件时改整组（默认只改看着的这一帧）。 */
    const [wholeGroup, setWholeGroup] = useState(false);
    const [playing, setPlaying] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const canvas = useRef<CanvasHandle>(null);
    /** 作者自己缩放 / 平移过：之后不再自动对焦，直到按 F 或换了主人。 */
    const touched = useRef(false);
    /** 换到另一个角色之后要选中的那一件（从场景里点了它身上的灯再进去）。 */
    const pending = useRef<m.ItemRef | null>(null);
    const now = useRef({sel, owner, costume, view, readOnly});
    now.current = {sel, owner, costume, view, readOnly};

    const setView = useCallback((v: ViewState, user?: boolean): void => {
        if (user) {
            touched.current = true;
        }
        setViewRaw(v);
    }, []);

    useLayoutEffect(() => {
        const el = root.current;
        if (!el) {
            return undefined;
        }
        const ro = new ResizeObserver(() => setWidth(el.clientWidth));
        ro.observe(el);
        setWidth(el.clientWidth);
        return () => ro.disconnect();
    }, []);

    /* ---- 换了主人：回到它自己，选着当前这张造型 ---- */
    useEffect(() => {
        touched.current = false;
        const want = pending.current;
        pending.current = null;
        setSel(want && want.spriteId === ownerId ? want : {kind: 'self'});
        setGroup(null);
        setPicking(null);
        setRenaming(null);
        setPlaying(false);
    }, [ownerId]);
    useEffect(() => {
        // 等这一轮排版完再对焦
        const id = window.setTimeout(() => {
            if (touched.current) {
                return;
            }
            if (now.current.owner) {
                frameOwner(now.current.owner);
            } else {
                setViewRaw(HOME);
            }
        }, 80);
        return () => window.clearTimeout(id);
    }, [ownerId, width > 0]);

    /* ---- 选着的造型，舞台上的它就穿哪张（挂件在这张造型上的位置才对得上） ---- */
    useEffect(() => {
        if (!owner || !costume) {
            return;
        }
        const at = api.costumes.find(c => c.name === costume)?.index ?? -1;
        if (at >= 0 && owner.currentCostume !== at) {
            owner.setCostume(at);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ownerId, costume]);

    /* ---- 选中的东西没了（删了、撤销了、换了作品）：回到主人自己 ---- */
    const exists = (s: m.Sel): boolean => {
        if (s.kind === 'light') {
            return Boolean(m.findLight(s)) && (!owner || s.spriteId === ownerId);
        }
        if (s.kind === 'emitter') {
            return Boolean(m.findEmitter(s)) && (!owner || s.spriteId === ownerId);
        }
        if (s.kind === 'sprite') {
            return !owner && Boolean(m.spriteById(s.spriteId));
        }
        return true;
    };
    const current: m.Sel = exists(sel) ? sel : {kind: 'self'};

    /* ---- 改的是整组还是只这一帧 ---- */
    const selRow = owner && m.isItem(current) ? m.rowOfRef(current, costume) : null;
    /** 选中的这一件是上层（文件夹）的，而左栏选着的是一张造型：可以只改这一帧。 */
    const canFrame = scope.kind === 'costume' && selRow !== null && !objects.isCostumeScope(selRow);
    const frame = canFrame && !wholeGroup ? costume : null;
    // 画布、数值框都走 data.ts 的 setItem，由它看这个决定写到件上还是这一帧上
    m.setFrameEdit(frame);

    /* ---- 编辑器开着的时候，粒子在舞台上照常喷（不运行作品也看得见） ---- */
    useEffect(() => {
        const c = snap.controller;
        if (!c?.setEditorPreview) {
            return undefined;
        }
        c.setEditorPreview(true);
        return () => {
            c.setEditorPreview(false);
        };
    }, [snap.controller]);

    /* ---- 离开这一页：悬停预览都收掉，逐帧状态清掉 ---- */
    useEffect(() => () => {
        m.previewLight(null);
        m.previewScene(null);
        m.previewEffect(null);
        m.setFrameEdit(null);
    }, []);

    /* ---- 按住「对比」：临时关掉光照看原样，松手恢复（不改存档） ---- */
    useEffect(() => {
        if (!compare) {
            return undefined;
        }
        const p = m.lightingHandle()?.lighting?.pipeline;
        p?.setEnabled?.(false);
        const stop = (): void => setCompare(false);
        window.addEventListener('pointerup', stop);
        window.addEventListener('blur', stop);
        return () => {
            window.removeEventListener('pointerup', stop);
            window.removeEventListener('blur', stop);
            p?.setEnabled?.(m.sceneSettings().on !== false);
        };
    }, [compare]);

    /* ---- 帧条：选着的那一组 ---- */
    const frameFolder = owner ? (scope.kind === 'group' ? scope.id : m.folderOfCostume(costume)) : '';
    const frames = owner && frameFolder ? api.costumes.filter(c => m.folderOfCostume(c.name) === frameFolder) : [];
    const showFrames = frames.length > 1;
    useEffect(() => {
        if (!playing || !showFrames) {
            return undefined;
        }
        const id = window.setInterval(() => {
            const list = frames.map(f => f.name);
            const at = list.indexOf(now.current.costume);
            api.setCostume(list[(at + 1) % list.length]);
        }, FRAME_MS);
        return () => window.clearInterval(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playing, showFrames, frameFolder]);

    /* ---- 左栏选一层 ---- */
    /** 左栏点一层：右栏换成这一层自己（帧条上换帧时 `keep`，选着的那盏灯不丢）。 */
    const pickCostume = (name: string, keep?: boolean): void => {
        setGroup(null);
        setPlaying(false);
        if (!keep) {
            setSel({kind: 'self'});
        }
        if (name !== costume) {
            api.setCostume(name);
        }
    };
    const pickGroup = (folder: string): void => {
        setGroup(folder);
        setSel({kind: 'self'});
        // 舞台上穿的要是这一组里的：不在组里就换到组里第一帧
        const inside = folder === '' || costume.startsWith(`${folder}//`);
        if (!inside) {
            const first = api.costumes.find(c => c.name.startsWith(`${folder}//`));
            if (first) {
                api.setCostume(first.name);
            }
        }
    };

    /* ---- 加东西：落在主人身上（角色的身子正中 / 场景的画面中间），放进左栏选着的那一层 ---- */
    const dropPoint = (): m.Pt => {
        if (!owner) {
            return canvas.current?.centre() ?? {x: 0, y: 0};
        }
        const box = m.boundsOf(owner);
        return box ? {x: Math.round((box.left + box.right) / 2), y: Math.round((box.top + box.bottom) / 2)} : {x: owner.x, y: owner.y};
    };

    const addLight = (choice: LightChoice): void => {
        if (readOnly) {
            return;
        }
        let made: m.LightRef | null = null;
        const at = dropPoint();
        const seed = m.lightSeed(!owner, choice.preset, choice.type);
        const box = owner ? m.boundsOf(owner) : null;
        if (owner && box && m.viewOf() === 'oblique') {
            /*
             * 斜俯视里灯的「高度」是灯罩到它照的那块地的距离。灯落在角色身子正中，照的地该是它脚下：
             * 高度取「身子正中到脚底」，不然默认的 80 会把光打到它脚下很远的地方。
             */
            const scale = Math.abs(Number(owner.size) || 100) / 100 || 1;
            seed.height = Math.max(1, Math.round((at.y - box.bottom) / scale));
        }
        objects.transaction(t('添加光源'), () => {
            made = m.addLight(at, owner, seed, choice.name, undefined, owner ? scopeRow : undefined);
        });
        if (made) {
            setSel(made);
            setWholeGroup(false);
            setGlareOff(false);
            if (owner && !touched.current) {
                window.setTimeout(() => {
                    if (!touched.current && now.current.owner) {
                        frameOwner(now.current.owner);
                    }
                }, 60);
            }
        }
    };
    const addEmitter = (effect: string, name: string): m.EmitterRef | null => {
        if (readOnly) {
            return null;
        }
        let made: m.EmitterRef | null = null;
        objects.transaction(t('添加粒子发射器'), () => {
            made = m.addEmitter(dropPoint(), owner, m.emitterSeed(!owner, effect), name, undefined, owner ? scopeRow : undefined);
        });
        if (made) {
            setSel(made);
            setWholeGroup(false);
        }
        return made;
    };
    const blankEffect = (swap: m.ItemRef | null): void => {
        const c = snap.controller;
        const id = c?.createEffect?.({}) ?? c?.createAsset?.({});
        if (!id) {
            return;
        }
        const name = m.effectInfo(String(id))?.name ?? t('新效果');
        const ref = swap ?? addEmitter(String(id), name);
        if (swap) {
            m.setItem(swap, {effect: id}, {label: t('更换效果')});
        }
        if (ref) {
            openEffect(String(id), next => m.setItem(ref, {effect: next}, {label: t('更换效果')}));
        }
    };

    // 粒子编辑器的「放到角色上」：加到当前这一层并选中
    const addEmitterNow = useRef(addEmitter);
    addEmitterNow.current = addEmitter;
    useEffect(() => {
        const take = (id: string | null): void => {
            if (id) {
                addEmitterNow.current(id, m.effectInfo(id)?.name ?? t('粒子发射器'));
            }
        };
        take(m.takePlaceRequest());
        const onPlace = (e: Event): void => {
            m.takePlaceRequest();
            take((e as CustomEvent<string>).detail);
        };
        window.addEventListener(m.FX_PLACE_EVENT, onPlace);
        return () => window.removeEventListener(m.FX_PLACE_EVENT, onPlace);
    }, []);

    const openPicker = (kind: 'light' | 'emitter', opener: Element, swap: m.ItemRef | null): void => {
        /*
         * 卡片弹层贴着按钮所在的那一栏朝画布那一侧开：左栏的往右，右栏的往左，顶上那条的往下。
         * AnchorPop 是看两边哪边地方够来挑的，把「旁边」那个框朝外的一侧拉到屏幕边上，它就只剩朝里那一侧可去。
         */
        const col = opener.closest('.fx-left, .fx-right');
        const box = col ? popRect(col) : null;
        const beside = box ? (col?.classList.contains('fx-right') ? {...box, right: window.innerWidth} : {...box, left: 0}) : null;
        setPicking(p => (p && p.opener === opener ? null : {kind, swap, anchor: popRect(opener), beside, opener}));
    };
    const refocus = (): void => {
        window.setTimeout(() => {
            if (!typing(document.activeElement) && !root.current?.contains(document.activeElement)) {
                root.current?.focus({preventScroll: true});
            }
        }, 0);
    };
    const closePicker = (): void => {
        setPicking(null);
        refocus();
    };
    /** 工具条上那颗「添加」：两个扩展都装了就先问加哪一种，只装了一个就直接开它的卡片。 */
    const openAddMenu = (btn: HTMLElement): void => {
        const kinds: Array<'light' | 'emitter'> = [...(lighting ? ['light' as const] : []), ...(particlesOn ? ['emitter' as const] : [])];
        if (kinds.length === 1) {
            openPicker(kinds[0], btn, null);
            return;
        }
        const r = btn.getBoundingClientRect();
        setMenu({x: r.left, y: r.bottom + 4, items: [
            {label: t('光源…'), hint: 'L', onClick: () => openPicker('light', btn, null)},
            {label: t('粒子发射器…'), hint: 'E', onClick: () => openPicker('emitter', btn, null)}
        ]});
    };
    const openAdd = (kind: 'light' | 'emitter'): void => {
        const btn = root.current?.querySelector(`[data-add="${kind}"]`);
        if (btn && !readOnly) {
            openPicker(kind, btn, null);
        }
    };

    /* ---- 对一件做的事 ---- */
    const mineRef = (ref: m.ItemRef): boolean => (ref.spriteId ?? null) === ownerId;
    const toggle = (ref: m.ItemRef): void => {
        const d = (ref.kind === 'light' ? m.findLight(ref) : m.findEmitter(ref))?.d;
        if (d && !readOnly) {
            m.setItem(ref, {on: d.on === false}, {label: d.on === false ? t('启用') : t('禁用')});
        }
    };
    const remove = (ref: m.ItemRef): void => {
        if (!readOnly) {
            m.setFrameEdit(null);
            objects.transaction(t('删除'), () => m.removeItem(ref));
            setSel({kind: 'self'});
        }
    };
    const duplicate = (ref: m.ItemRef): void => {
        if (!readOnly && mineRef(ref)) {
            const copy = m.duplicateItem(ref, t('复制'));
            if (copy) {
                setSel(copy);
            }
        }
    };
    /** 「属于」能选的几层：所有造型 → 看着的这张往上的各级文件夹 → 只这张。 */
    const rowChoices = (ref: m.ItemRef): Array<{value: string; label: string}> => {
        const folders = m.folderOfCostume(costume).split('//').filter(Boolean);
        const out = [{value: '', label: t('全部造型')}];
        folders.forEach((_, i) => {
            const id = folders.slice(0, i + 1).join('//');
            out.push({value: id, label: layerLabel(id)});
        });
        out.push({value: objects.costumeScope(costume), label: layerLabel(objects.costumeScope(costume))});
        const at = m.rowOfRef(ref, costume);
        if (at !== null && !out.some(o => o.value === at)) {
            out.unshift({value: at, label: layerLabel(at)});
        }
        return out;
    };
    const moveRow = (ref: m.ItemRef, to: string): void => {
        if (readOnly) {
            return;
        }
        const next = m.moveToRow(ref, costume, to, t('移动到{where}', {where: layerLabel(to)}));
        setSel(next);
    };
    /**
     * 镜头对着一个角色，连它身上的灯照到的范围一起框进来。
     *
     * 只按角色的大小对焦的话，小角色会被放大好几倍，刚加的灯的范围圈整个在画面外面。
     */
    const frameOwner = (who: Any): void => {
        const box = m.boundsOf(who);
        const lights = lighting ? m.listLights().filter(l => l.owner && l.owner.id === who.id) : [];
        if (!box || !lights.length) {
            canvas.current?.frame(who);
            return;
        }
        const all = {...box};
        for (const l of lights) {
            const r = Math.max(24, Number(l.radius) || 0);
            all.left = Math.min(all.left, l.x - r);
            all.right = Math.max(all.right, l.x + r);
            all.bottom = Math.min(all.bottom, l.y - r);
            all.top = Math.max(all.top, l.y + r);
        }
        canvas.current?.frameBox(box, all);
    };
    const enter = (spriteId: string, then?: m.ItemRef): void => {
        pending.current = then ?? null;
        engine.setEditingTarget(spriteId);
    };
    const up = (): void => {
        const stage = m.stageTarget();
        if (stage) {
            engine.setEditingTarget(stage.id);
        }
    };
    const frameSel = (): void => {
        const s = now.current.sel;
        const placed = s.kind === 'light' ? m.findLight(s) : s.kind === 'emitter' ? m.findEmitter(s) : null;
        touched.current = true;
        if (placed) {
            const r = Math.max(24, s.kind === 'light' ? (placed as m.PlacedLight).radius : 40);
            canvas.current?.frameBox({left: placed.x - r, right: placed.x + r, top: placed.y + r, bottom: placed.y - r});
        } else {
            const who = s.kind === 'sprite' ? m.spriteById(s.spriteId) : now.current.owner;
            if (who) {
                canvas.current?.frame(who);
            } else {
                setViewRaw(HOME);
            }
        }
    };
    /** 「不受光」一下到位（界面、文字这类角色）：写在最外面那一层。 */
    const unlit = (who: Any): {on: boolean; flip: () => void} => {
        const layers = m.materialLayers(who, fullCostume(who));
        const outer = layers[0] ?? '';
        const on = Number(m.resolveMaterial(who, outer).data.receive) === 0;
        return {on, flip: () => m.setMaterial(who, outer, {receive: on ? 100 : 0}, {label: on ? t('恢复光照') : t('忽略光照')})};
    };

    /* ---- 右键 ---- */
    const menuFor = (s: m.Sel | null): ContextMenuItem[] => {
        const adds: ContextMenuItem[] = [
            ...(lighting ? [{label: t('添加光源'), hint: 'L', disabled: readOnly, onClick: () => openAdd('light')}] : []),
            ...(particlesOn ? [{label: t('添加粒子发射器'), hint: 'E', disabled: readOnly, onClick: () => openAdd('emitter')}] : [])
        ];
        if (s && m.isItem(s)) {
            const placed = s.kind === 'light' ? m.findLight(s) : m.findEmitter(s);
            const mine = mineRef(s);
            const items: ContextMenuItem[] = [
                {label: t('复制'), hint: 'Ctrl+D', disabled: readOnly || !mine, onClick: () => duplicate(s)},
                {label: placed?.d.on === false ? t('启用') : t('禁用'), hint: 'H', disabled: readOnly, onClick: () => toggle(s)},
                {label: t('重命名'), hint: 'F2', disabled: readOnly || !mine, onClick: () => setRenaming(s)}
            ];
            if (placed?.owner && mine) {
                const at = m.rowOfRef(s, costume);
                rowChoices(s).filter(o => o.value !== at).forEach((o, i) => items.push({
                    label: t('移动到{where}', {where: o.label}), border: i === 0, disabled: readOnly, onClick: () => moveRow(s, o.value)
                }));
            }
            if (placed?.owner) {
                items.push({label: t('移动到场景'), border: true, disabled: readOnly, onClick: () => {
                    m.reattach(s, null, t('移动到场景'));
                    setSel({kind: 'self'});
                }});
                if (!mine) {
                    items.push({label: t('编辑「{name}」', {name: m.nameOf(placed.owner)}), border: true, onClick: () => enter(placed.owner.id, s)});
                }
            }
            if (s.kind === 'emitter') {
                const id = String(placed?.d.effect ?? '');
                items.push({label: t('编辑效果'), border: true, disabled: !m.effectInfo(id),
                    onClick: () => openEffect(id, next => m.setItem(s, {effect: next}, {label: t('更换效果')}))});
            }
            items.push({label: t('删除'), hint: 'Delete', dangerous: true, disabled: readOnly, onClick: () => remove(s)});
            return items;
        }
        if (s?.kind === 'sprite') {
            const who = m.spriteById(s.spriteId);
            if (!who) {
                return adds;
            }
            const u = lighting ? unlit(who) : null;
            return [
                {label: t('编辑「{name}」', {name: m.nameOf(who)}), onClick: () => enter(who.id)},
                ...(u ? [{label: u.on ? t('恢复光照') : t('忽略光照'), disabled: readOnly, onClick: u.flip}] : [])
            ];
        }
        if (owner) {
            return [...adds, {label: t('返回场景'), border: true, onClick: up}];
        }
        return [...adds, {label: t('适合窗口'), hint: 'Shift+F', border: true, onClick: () => setView(HOME, true)}];
    };

    /* ---- 键盘 ---- */
    const nudge = (dx: number, dy: number): boolean => {
        const s = now.current.sel;
        if (!m.isItem(s) || now.current.readOnly || (s.spriteId ?? null) !== (now.current.owner?.id ?? null)) {
            return false;
        }
        const placed = s.kind === 'light' ? m.findLight(s) : m.findEmitter(s);
        if (!placed) {
            return false;
        }
        m.moveItemTo(s, {x: placed.x + dx, y: placed.y + dy}, {key: `fx:nudge:${s.id}`, label: t('移动')});
        return true;
    };
    /*
     * 命令表每次渲染换一份新的、注册只做一次（处理器按键时才取表）：处理器里用到的 remove / duplicate
     * 都看当下的只读、当下的主人，不是注册那一刻的。
     */
    const commands = useRef<Record<string, (e: KeyboardEvent) => void | boolean>>({});
    commands.current = {
        'engine.delete': () => {
            const s = now.current.sel;
            if (!m.isItem(s)) {
                return false;
            }
            remove(s);
            return undefined;
        },
        'engine.duplicate': () => {
            const s = now.current.sel;
            if (!m.isItem(s)) {
                return false;
            }
            duplicate(s);
            return undefined;
        },
        'engine.escape': () => setSel({kind: 'self'}),
        'engine.undo': () => {
            if (!now.current.readOnly) {
                objects.undoEngine();
            }
        },
        'engine.redo': () => {
            if (!now.current.readOnly) {
                objects.redoEngine();
            }
        },
        'engine.fitAll': () => setView(HOME, true),
        'engine.focus': () => frameSel(),
        'engine.nudgeLeft': e => nudge(e.shiftKey ? -10 : -1, 0),
        'engine.nudgeRight': e => nudge(e.shiftKey ? 10 : 1, 0),
        'engine.nudgeUp': e => nudge(0, e.shiftKey ? 10 : 1),
        'engine.nudgeDown': e => nudge(0, e.shiftKey ? -10 : -1),
        // 这一页没有这些：别让外层拿着它自己的空选择去做
        'engine.selectAll': () => undefined,
        'engine.copy': () => undefined,
        'engine.paste': () => undefined,
        'engine.pasteInPlace': () => undefined,
        'engine.enter': () => undefined,
        'engine.tool.select': () => undefined,
        'engine.tool.anchor': () => undefined,
        'engine.toggleSnap': () => undefined,
        'engine.toggleOnion': () => undefined,
        'engine.toggleDim': () => undefined
    };
    const mounted = lighting || particlesOn;
    useEffect(() => registerRigCommands(root.current, () => commands.current), [mounted]);
    // 左右栏宽可以拖（栏间那条线），按页记在本机；没装扩展时页根还没出来，装上后再装把手
    useSplitters(root, 'fx', FX_SPLITS, [mounted]);
    /*
     * 这一页自己的几个键：L 加灯、E 加粒子、F2 改名、H 关掉 / 打开、[ ] 上一件 / 下一件。
     *
     * 挂在 window 的捕获阶段：装配的键盘是在 document 的捕获阶段按键位表派发的，别的扩展给自己的工具
     * 登记的字母键会被它先拿走、交给外壳；window 比 document 还早一步。只管焦点在这一页里、没在打字的时候。
     */
    const pageKeys = useRef<(e: KeyboardEvent) => boolean>(() => false);
    pageKeys.current = (e: KeyboardEvent): boolean => {
        if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) {
            return false;
        }
        const key = e.key.toLowerCase();
        const s = now.current.sel;
        if (key === 'l' && lighting) {
            openAdd('light');
        } else if (key === 'e' && particlesOn) {
            openAdd('emitter');
        } else if (key === 'f2' && m.isItem(s) && mineRef(s) && !readOnly) {
            setRenaming(s);
        } else if (key === 'h' && m.isItem(s)) {
            toggle(s);
        } else if (key === '[' || key === ']') {
            const order = [...lightRows, ...emitterRows, ...(inheritedRows ?? [])].map(r => r.ref);
            if (order.length) {
                const at = order.findIndex(r => m.sameSel(r, s));
                setSel(order[(at + (key === ']' ? 1 : order.length - 1) + (at < 0 && key === '[' ? 1 : 0)) % order.length]);
            }
        } else {
            return false;
        }
        return true;
    };
    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            const el = e.target as Node | null;
            if (!el || !root.current?.contains(el)) {
                return;
            }
            if (pageKeys.current(e)) {
                e.preventDefault();
                e.stopPropagation();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, []);

    /* ---- 左栏的行 ---- */
    const lightRow = (ref: m.LightRef, d: m.Dict, extra?: Partial<ListRow>): ListRow => ({
        ref, name: String(d.name || '') || (d.type === 'spot' ? t('聚光灯') : t('点光源')), colour: String(d.color ?? '#ffffff'), on: d.on !== false, ...extra
    });
    const emitterRow = (ref: m.EmitterRef, d: m.Dict, extra?: Partial<ListRow>): ListRow => {
        const info = m.effectInfo(String(d.effect));
        return {ref, name: String(d.name || '') || info?.name || t('粒子发射器'), effect: String(d.effect), on: d.on !== false, missing: !info, ...extra};
    };
    let lightRows: ListRow[] = [];
    let emitterRows: ListRow[] = [];
    let inheritedRows: ListRow[] | undefined;
    let carried: ListRow[] | undefined;
    if (owner) {
        const ls = lighting ? m.scopeItems(owner, 'light', scope) : [];
        const es = particlesOn ? m.scopeItems(owner, 'emitter', scope) : [];
        const extra = (it: m.ScopeItem): Partial<ListRow> =>
            (it.own ? {framed: it.framed} : {inherited: true, framed: it.framed, sub: layerLabel(it.row)});
        lightRows = ls.filter(x => x.own).map(x => lightRow(x.ref as m.LightRef, x.d, extra(x)));
        emitterRows = es.filter(x => x.own).map(x => emitterRow(x.ref as m.EmitterRef, x.d, extra(x)));
        inheritedRows = [
            ...ls.filter(x => !x.own).map(x => lightRow(x.ref as m.LightRef, x.d, extra(x))),
            ...es.filter(x => !x.own).map(x => emitterRow(x.ref as m.EmitterRef, x.d, extra(x)))
        ];
    } else {
        const lights = m.listLights();
        const emitters = m.listEmitters();
        lightRows = lights.filter(l => !l.owner).map(l => lightRow(l.ref, l.d));
        emitterRows = emitters.filter(e => !e.owner).map(e => emitterRow(e.ref, e.d));
        carried = [
            ...lights.filter(l => l.owner).map(l => lightRow(l.ref, l.d, {sub: m.nameOf(l.owner)})),
            ...emitters.filter(e => e.owner).map(e => emitterRow(e.ref, e.d, {sub: m.nameOf(e.owner)}))
        ];
    }
    const selectRow = (s: m.Sel): void => {
        setSel(s);
        setWholeGroup(false);
    };

    /* ---- 造型树 ---- */
    const badge = (ref: {kind: 'folder' | 'costume'; name: string}): React.ReactNode => {
        if (!owner) {
            return null;
        }
        const n = m.ownCounts(owner, ref.kind === 'costume' ? objects.costumeScope(ref.name) : ref.name);
        if (!n.lights && !n.emitters) {
            return null;
        }
        return (
            // 一件一颗点（最多三颗），不写数：树行尾那一栏已经是造型的序号
            <span className="fx-badges" title={t('{a} 个光源，{b} 个粒子发射器', {a: n.lights, b: n.emitters})}>
                {Array.from({length: Math.min(3, n.lights)}, (_, i) => <span key={`l${i}`} className="fx-badge-dot is-light" />)}
                {Array.from({length: Math.min(3, n.emitters)}, (_, i) => <span key={`e${i}`} className="fx-badge-dot is-emitter" />)}
            </span>
        );
    };
    const tree = owner ? (
        <CostumeTree
            targetId={owner.id}
            costumes={api.costumes as never}
            selected={scope.kind === 'costume' ? api.costumes.findIndex(c => c.name === costume) : -1}
            onSelect={index => {
                const c = api.costumes[index] ?? api.costumes.find(x => x.index === index);
                if (c) {
                    pickCostume(c.name);
                }
            }}
            marks={objects.marksOf(owner.id)}
            onMark={(folder, on) => objects.markFolder(owner.id, folder, on)}
            badge={badge}
            selectedFolder={scope.kind === 'group' ? scope.id : null}
            onSelectFolder={pickGroup}
            rootLabel={t('全部造型')}
            showMark={false}
        />
    ) : null;

    /* ---- 画布上方那一句提醒：同一时刻最多一条 ---- */
    const scene = lighting ? m.sceneSettings() : null;
    const lightCount = lighting ? m.listLights().length : 0;
    const glare = ((): boolean => {
        if (!scene || lightCount === 0 || scene.on === false) {
            return false;
        }
        const hex = /^#?([0-9a-f]{6})$/i.exec(String(scene.ambientColor ?? '#ffffff'));
        const n = hex ? parseInt(hex[1], 16) : 0xffffff;
        const lum = ((0.2126 * ((n >> 16) & 255)) + (0.7152 * ((n >> 8) & 255)) + (0.0722 * (n & 255))) / 255;
        return lum * (Number(scene.ambientIntensity ?? 100) / 100) >= 0.8;
    })();
    const shadowQuota = lighting ? m.shadowQuotaFull() : 0;
    let tip: React.ReactNode = null;
    if (lost) {
        tip = (
            <div className="fx-tip">
                <span>{t('舞台正被其他面板使用')}</span>
                <button type="button" className="fx-btn" onClick={() => bumpLease()}>{t('收回')}</button>
            </div>
        );
    } else if (scene && scene.on === false) {
        tip = (
            <div className="fx-tip">
                <span>{t('光照已关闭')}</span>
                <button type="button" className="fx-btn" disabled={readOnly} onClick={() => m.setScene({on: true}, {label: t('打开光照')})}>{t('启用')}</button>
            </div>
        );
    } else if (glare && !glareOff) {
        tip = (
            <div className="fx-tip">
                <span>{t('环境光强度已满，光源效果不可见')}</span>
                <button type="button" className="fx-btn" disabled={readOnly}
                    onClick={() => m.setScene({ambientIntensity: 35, style: 'custom'}, {label: t('降低环境光')})}>{t('降低环境光')}</button>
                <button type="button" className="fx-icon fx-tip-x" title={t('关闭')} aria-label={t('关闭')} onClick={() => setGlareOff(true)}><LuX size={13} /></button>
            </div>
        );
    } else if (shadowQuota > 0 && !shadowOff) {
        tip = (
            <div className="fx-tip">
                <span>{t('投射阴影的光源超过 {n} 个，部分光源不产生阴影', {n: shadowQuota})}</span>
                <button type="button" className="fx-icon fx-tip-x" title={t('关闭')} aria-label={t('关闭')} onClick={() => setShadowOff(true)}><LuX size={13} /></button>
            </div>
        );
    }

    if (!lighting && !particlesOn) {
        return <div className="fx-none">{t('需要安装光照或粒子扩展')}</div>;
    }

    /* ---- 右栏 ---- */
    const shortName = (name: string): string => name.split('//').pop() ?? name;
    /** 上层的件：「整组 / 只这一帧」，以及只这一帧时的两颗钮。 */
    const frameBar = (ref: m.ItemRef): React.ReactNode => {
        if (!canFrame || selRow === null) {
            return null;
        }
        const others = frames.map(f => f.name).filter(n => n !== costume);
        const own = m.frameKeys(ref, costume).length > 0;
        return (
            <>
                <div className="fx-scope-row">
                    <span className="fx-scope-label">{t('编辑范围')}</span>
                    <Segmented
                        value={frame ? 'frame' : 'group'}
                        options={[{value: 'group', label: t('整组')}, {value: 'frame', label: t('当前帧')}]}
                        onChange={v => setWholeGroup(v === 'group')}
                        disabled={readOnly}
                    />
                </div>
                {frame && own ? (
                    <div className="fx-scope-btns">
                        {others.length ? (
                            <button type="button" className="fx-btn" disabled={readOnly}
                                onClick={() => m.spreadFrame(ref, costume, others, t('应用到组内其他帧'))}>{t('应用到组内其他帧')}</button>
                        ) : null}
                        <button type="button" className="fx-btn" disabled={readOnly}
                            onClick={() => m.clearFrame(ref, costume, null, t('清除帧覆盖'))}>{t('清除帧覆盖')}</button>
                    </div>
                ) : null}
            </>
        );
    };
    let dock: React.ReactNode = null;
    if (current.kind === 'light') {
        const placed = m.findLight(current);
        const d = placed?.d;
        dock = placed && d ? (
            <Dock icon={<LuLightbulb size={15} />} title={String(d.name || '') || (d.type === 'spot' ? t('聚光灯') : t('点光源'))}
                sub={placed.owner ? `${d.type === 'spot' ? t('聚光灯') : t('点光源')} · ${layerLabel(m.rowOfRef(current, costume) ?? '')}` : t('场景')}
                tint={String(d.color ?? '')}
                right={placed.owner && !owner ? (
                    <button type="button" className="fx-scope" title={t('编辑该角色')} onClick={() => enter(placed.owner.id, current)}>
                        {m.nameOf(placed.owner)}<LuChevronRight size={11} />
                    </button>
                ) : null}
                bar={owner ? frameBar(current) : null}>
                <LightPanel refv={current} frame={frame} rows={placed.owner ? rowChoices(current) : []} row={m.rowOfRef(current, costume)}
                    onMove={to => moveRow(current, to)} readOnly={readOnly || (!mineRef(current) && Boolean(owner))}
                    onPreset={el => openPicker('light', el, current)} />
            </Dock>
        ) : null;
    } else if (current.kind === 'emitter') {
        const placed = m.findEmitter(current);
        const info = placed ? m.effectInfo(String(placed.d.effect)) : null;
        dock = placed ? (
            <Dock icon={<LuSparkles size={15} />} title={String(placed.d.name || '') || info?.name || t('粒子发射器')}
                sub={placed.owner ? `${t('粒子发射器')} · ${layerLabel(m.rowOfRef(current, costume) ?? '')}` : t('场景')}
                right={placed.owner && !owner ? (
                    <button type="button" className="fx-scope" title={t('编辑该角色')} onClick={() => enter(placed.owner.id, current)}>
                        {m.nameOf(placed.owner)}<LuChevronRight size={11} />
                    </button>
                ) : null}
                bar={owner ? frameBar(current) : null}>
                <EmitterPanel refv={current} frame={frame} rows={placed.owner ? rowChoices(current) : []} row={m.rowOfRef(current, costume)}
                    onMove={to => moveRow(current, to)} readOnly={readOnly}
                    onSwap={el => openPicker('emitter', el, current)} />
            </Dock>
        ) : null;
    } else if (owner) {
        const n = frames.length;
        dock = (
            <Dock icon={<LuUser size={15} />} title={scopeLabel}
                sub={scope.kind === 'costume' ? t('造型 · {who}', {who: m.nameOf(owner)}) :
                    scope.id === '' ? t('全部造型 · {who}', {who: m.nameOf(owner)}) : t('组 · {n} 个造型', {n})}>
                <SelfPanel target={owner} costume={costume} layerId={scopeRow} readOnly={readOnly} />
            </Dock>
        );
    } else if (current.kind === 'sprite') {
        const who = m.spriteById(current.spriteId);
        if (who) {
            const whose = fullCostume(who);
            const options = lighting ? layerOptions(who, whose) : [];
            dock = (
                <Dock icon={<LuUser size={15} />} title={m.nameOf(who)} sub={t('当前造型：{name}', {name: shortName(whose)})}
                    right={(
                        <button type="button" className="fx-scope" title={t('编辑该角色')} onClick={() => enter(who.id)}>
                            {t('编辑')}<LuChevronRight size={11} />
                        </button>
                    )}>
                    <SelfPanel target={who} costume={whose} layerId={options[0]?.value ?? ''} readOnly={readOnly} />
                </Dock>
            );
        }
    } else {
        dock = (
            <Dock icon={<LuImage size={15} />} title={t('场景')} sub={t('场景设置')}>
                <ScenePanel readOnly={readOnly} lighting={lighting} particles={particlesOn}
                    onMenu={(at, items) => setMenu({x: at.x, y: at.y, items})} />
            </Dock>
        );
    }

    const stage = m.stageTarget();
    const pickAt = dropPoint();
    const styleName = scene ? (m.styles().find(s => s.id === scene.style)?.label ?? m.savedStyles().find(s => s.id === scene.style)?.name ?? '') : '';
    const canUndo = objects.undoDepth() > 0;
    const canRedo = objects.redoDepth() > 0;
    const marked = new Set(m.isItem(current) && owner ? m.framedCostumes(current) : []);
    const tier = tierOf(width);
    const leftFolds = tier === 'narrow' || tier === 'tiny';
    const rightFolds = tier === 'tiny';

    return (
        <div
            className={`fx${readOnly ? ' is-readonly' : ''}${showFrames ? ' has-frames' : ''}${leftFolds && !leftOpen ? ' no-left' : ''}${rightFolds && !rightOpen ? ' no-right' : ''}`}
            data-w={tier}
            ref={root}
            tabIndex={-1}
            onPointerDownCapture={e => {
                // 在这一页里按一下，键盘就归这一页（装配外壳只把焦点放到它自己身上，那样按键落不到这一页的表里）
                if (!typing(e.target) && !root.current?.contains(document.activeElement)) {
                    root.current?.focus({preventScroll: true});
                }
            }}
        >
            <ListCard
                owner={owner}
                title={owner ? m.nameOf(owner) : t('场景')}
                thumb={owner ? m.costumeUrl(owner) : (stage ? m.costumeUrl(stage) : '')}
                sub={owner ? (owner.visible === false ? t('已隐藏') : '') : (scene?.on === false ? t('关') : (styleName ? t(styleName) : ''))}
                sceneOn={!owner && scene ? scene.on !== false : null}
                onSceneToggle={() => m.setScene({on: scene?.on === false}, {label: scene?.on === false ? t('打开光照') : t('关闭光照')})}
                tree={tree}
                listTitle={owner ? layerLabel(scopeRow) : t('场景')}
                lighting={lighting}
                particles={particlesOn}
                lights={lightRows}
                emitters={emitterRows}
                inherited={inheritedRows}
                carried={carried}
                sel={current}
                readOnly={readOnly}
                renaming={renaming}
                onRenaming={ref => {
                    setRenaming(ref);
                    if (!ref) {
                        refocus();
                    }
                }}
                onSelect={selectRow}
                onUp={up}
                onEnter={enter}
                onAdd={(kind, el) => openPicker(kind, el, null)}
                onToggle={row => toggle(row.ref)}
                onRename={(ref, name) => m.setItem(ref, {name}, {label: t('重命名')})}
                onMenu={(at, s) => setMenu({x: at.x, y: at.y, items: menuFor(s)})}
            />
            <div className="fx-bar">
                {leftFolds ? (
                    <button type="button" className={`fx-icon${leftOpen ? ' is-on' : ''}`} aria-pressed={leftOpen} title={t('显示左栏')}
                        onClick={() => setLeftOpen(!leftOpen)}><LuPanelLeft size={16} /></button>
                ) : null}
                <button type="button" className="fx-add" disabled={readOnly} aria-haspopup="menu" onClick={e => openAddMenu(e.currentTarget)}>
                    <LuPlus size={14} />{t('添加')}<LuChevronDown size={12} className="fx-add-chev" />
                </button>
                <span className="fx-into">{t('目标')}<b>{owner ? layerLabel(scopeRow) : t('场景')}</b></span>
                <span className="fx-bar-gap" />
                {lighting ? (
                    <button type="button" className={`fx-icon${showRanges ? ' is-on' : ''}`} aria-pressed={showRanges} title={t('显示光源范围')}
                        onClick={() => setShowRanges(!showRanges)}><LuCircleDashed size={16} /></button>
                ) : null}
                {lighting ? (
                    <button type="button" className={`fx-icon${showShapes ? ' is-on' : ''}`} aria-pressed={showShapes} title={t('显示阴影投射形状')}
                        onClick={() => setShowShapes(!showShapes)}><LuScan size={16} /></button>
                ) : null}
                <button type="button" className={`fx-icon${showGizmos ? ' is-on' : ''}`} aria-pressed={showGizmos} title={t('显示控制柄')}
                    onClick={() => setShowGizmos(!showGizmos)}><LuEye size={16} /></button>
                {lighting ? (
                    <button type="button" className="fx-icon" title={t('按住可对比无光照效果')} onPointerDown={e => {
                        e.preventDefault();
                        setCompare(true);
                    }}><LuSquareSplitHorizontal size={16} /></button>
                ) : null}
                <span className="fx-bar-sep" />
                <button type="button" className="fx-icon" title={t('撤销  Ctrl+Z')} disabled={!canUndo || readOnly} onClick={() => objects.undoEngine()}><LuUndo2 size={16} /></button>
                <button type="button" className="fx-icon" title={t('重做  Ctrl+Shift+Z')} disabled={!canRedo || readOnly} onClick={() => objects.redoEngine()}><LuRedo2 size={16} /></button>
                <span className="fx-bar-sep" />
                <button type="button" className="fx-icon fx-zoom-step" title={t('缩小')} onClick={() => setView({...view, zoom: clampZoom(view.zoom / 1.25)}, true)}><LuMinus size={16} /></button>
                <button type="button" className="fx-zoom-pct" title={t('适合窗口')} onClick={() => setView(HOME, true)}>{Math.round(view.zoom * 100)}%</button>
                <button type="button" className="fx-icon fx-zoom-step" title={t('放大')} onClick={() => setView({...view, zoom: clampZoom(view.zoom * 1.25)}, true)}><LuPlus size={16} /></button>
                <button type="button" className="fx-icon fx-zoom-step" title={t('适合窗口  Shift+F')} onClick={() => setView(HOME, true)}><LuMaximize size={16} /></button>
                {rightFolds ? (
                    <button type="button" className={`fx-icon${rightOpen ? ' is-on' : ''}`} aria-pressed={rightOpen} title={t('显示右栏')}
                        onClick={() => setRightOpen(!rightOpen)}><LuPanelRight size={16} /></button>
                ) : null}
            </div>
            <div className="fx-stage-cell">
                <Canvas
                    ref={canvas}
                    owner={owner}
                    sel={current}
                    onSelect={selectRow}
                    onEnter={id => enter(id)}
                    onMenu={(at, hit) => setMenu({x: at.x, y: at.y, items: menuFor(hit)})}
                    view={view}
                    onView={setView}
                    lane={LANE}
                    shift={0}
                    showRanges={showRanges}
                    showShapes={showShapes}
                    showGizmos={showGizmos}
                    readOnly={readOnly}
                    onLost={setLost}
                    leaseTick={leaseTick}
                />
                {tip}
            </div>
            {showFrames ? (
                <FrameBar
                    folder={frameFolder}
                    frames={frames}
                    current={costume}
                    marked={marked}
                    playing={playing}
                    onPlay={() => setPlaying(!playing)}
                    onPick={name => {
                        setPlaying(false);
                        if (scope.kind === 'costume') {
                            pickCostume(name, true);
                        } else {
                            api.setCostume(name);
                        }
                    }}
                />
            ) : null}
            {dock}
            {picking && picking.kind === 'light' ? (
                <LightPicker
                    anchor={picking.anchor}
                    beside={picking.beside}
                    opener={picking.opener}
                    swapping={Boolean(picking.swap)}
                    current={picking.swap ? m.presets().find(p => {
                        const d = m.findLight(picking.swap)?.d ?? {};
                        return Object.entries(p.patch).every(([k, v]) => d[k] === v);
                    })?.id ?? null : null}
                    onHover={choice => {
                        // 换预设时不预览（那盏灯本身就在那儿，叠一盏上去看到的不是换完的样子）
                        if (!picking.swap) {
                            m.previewLight(choice ? {...m.lightDefaults(!owner), ...choice.patch, x: pickAt.x, y: pickAt.y, on: true} : null);
                        }
                    }}
                    onPick={choice => {
                        if (picking.swap) {
                            m.setItem(picking.swap, {...choice.patch}, {label: t('套用「{name}」', {name: choice.name})});
                        } else {
                            addLight(choice);
                        }
                        closePicker();
                    }}
                    onClose={() => {
                        m.previewLight(null);
                        closePicker();
                    }}
                />
            ) : null}
            {picking && picking.kind === 'emitter' ? (
                <EffectPicker
                    anchor={picking.anchor}
                    beside={picking.beside}
                    opener={picking.opener}
                    swapping={Boolean(picking.swap)}
                    current={picking.swap ? String(m.findEmitter(picking.swap)?.d.effect ?? '') : null}
                    onHover={id => m.previewEffect(picking.swap ? null : id, pickAt)}
                    onPick={(id, name) => {
                        m.previewEffect(null);
                        if (picking.swap) {
                            m.setItem(picking.swap, {effect: id}, {label: t('更换效果')});
                        } else {
                            addEmitter(id, name);
                        }
                        closePicker();
                    }}
                    onBlank={() => {
                        blankEffect(picking.swap);
                        setPicking(null);
                    }}
                    onClose={() => {
                        m.previewEffect(null);
                        closePicker();
                    }}
                />
            ) : null}
            {menu ? <ContextMenu menu={menu} onClose={() => {
                setMenu(null);
                refocus();
            }} /> : null}
        </div>
    );
};

export default FxRoot;

/** 页宽分档（和碰撞页的 data-w 同一套数）：mid 两栏变窄，narrow 左栏收起，tiny 右栏也收起。 */
const tierOf = (w: number): 'full' | 'mid' | 'narrow' | 'tiny' =>
    (w === 0 || w >= 1000 ? 'full' : w >= 820 ? 'mid' : w >= 600 ? 'narrow' : 'tiny');
