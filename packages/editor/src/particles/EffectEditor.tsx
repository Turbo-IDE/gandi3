import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {LuPanelLeft, LuPanelRight, LuSpline} from 'react-icons/lu';
import {useDockOptional} from '@/dock/DockContext';
import {ENGINE_EXTENSIONS} from '@/extensions/catalogue';
import {install as installExtension} from '@/extensions/library';
import {ConfirmDialog} from '@/paint2/ui/bits';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import {toast} from '@/ui/toast';
import {engine} from '@/vm/engine';
import {type Api, apiOf, speaksEffects} from './api';
import {CodeDock, type CodeKind} from './CodeDock';
import {CodeReference, type ShaderTemplate} from './CodeReference';
import {insertAtCursor} from './CodeEditor';
import {EditorProvider, type EditorApi, type Selection} from './ctx';
import {Gallery} from './Gallery';
import type {GizmoTool} from './Gizmos';
import * as history from './history';
import {Hud} from './Hud';
import {LayerInspector, ParamInspector} from './Inspector';
import {LeftCard, type LeftOps, layerMenu} from './LeftCard';
import {
    type Any, type Effect, type EffectParam, type KidWhen, type Layer, LIMITS, addKid, addLayer, clone, duplicateLayer, freeParamName, getPath, layerOf,
    patchLayer, removeLayer, removeParam, reorderLayer, same, shiftLayer, tidy, uniqueId, uniqueName
} from './model';
import {PlayRow} from './PlayBar';
import {LayerPop, type PopAt, costumeRef, withFirstFrame} from './pops';
import {PreviewCanvas} from './PreviewCanvas';
import {openSection} from './rows';
import {openParticleEditor, setCurrentParticleAsset, takeForkHook, useCurrentParticleAsset, useParticles} from './store';
import {usePreview} from './usePreview';
import '@/paint2/ui/paint2.css';
import './ped.css';
import {PARTICLE_SPLITS, useSplitters} from '@/engine/pages/splitters';
import {t} from '@/i18n';

/**
 * 粒子编辑器：装配编辑器里的「粒子效果」页（rigPage.tsx），编辑作品里的一个粒子效果。
 *
 * 一张固定的三栏，没有浮在预览上的卡片（和光与粒子页、碰撞页一样）：
 *
 *   左栏     这个效果由什么组成：效果 → 层（一棵树）→ 参数 → 放到角色上          LeftCard
 *   中间     上面一条工具栏（撤销重做、预览背景、缩放），预览，播放条              Hud、PreviewCanvas、PlayBar
 *   右栏     选中的那一层：发射 · 运动 · 外观 · 子粒子 · 高级                      Inspector、groups/*
 *
 * 写代码 / 着色器时预览上下分开，下面一大块是编辑器（CodeDock），右栏换成「参考」（CodeReference），
 * 点「完成」回到属性。
 *
 * 没有在编辑的效果时整页是第一屏（Gallery）。数据只经 model.ts（纯函数）和 api.ts（控制器）。
 *
 * 改动先落在本地草稿上（预览立刻跟上），停手 300ms 再写进控制器：每写一次效果的版本号加一，舞台上用它的
 * 发射器就按新的重建，拖一个数时每帧都写会让它们每帧都重建。
 *
 * 内置模板不用先复制：第一次改动时另存成作品里的效果、切过去接着改。
 */

const COMMIT_MS = 300;
const CODE_H_KEY = 'particles.editor.codeH2';
/** 预览四周留的边（「看全」时效果贴着的边）。 */
const INSET = 24;

const readCodeH = (): number => {
    try {
        return Math.max(160, Number(localStorage.getItem(CODE_H_KEY)) || 380);
    } catch {
        return 380;
    }
};

const remember = (key: string, value: string): void => {
    try {
        localStorage.setItem(key, value);
    } catch {
        // 只是个偏好
    }
};

/*
 * 模板第一次改动时另存、换到另存的那一份：编辑器整个重来，但人正看着的东西（选中哪一层、哪些「更多」开着）
 * 不该跟着丢。另存出来的 id → 当时的界面状态，新的那一个编辑器起来时取走。
 */
interface Carried {
    selection: Selection;
    layerId: string;
    hidden: string[];
    ui: Record<string, boolean | string | null>;
}
const handover = new Map<string, {current: Carried}>();

/* ---- 没装扩展 / 没有效果 --------------------------------------------------------- */

const InstallPrompt: React.FC = () => {
    const [busy, setBusy] = useState(false);
    const entry = ENGINE_EXTENSIONS.find(e => e.id === 'gandiParticles');
    return (
        <div className="ped-empty">
            <div className="ped-empty-title">{t('本作品尚未安装粒子扩展')}</div>
            {/* 只做了效果、还没放到哪里也没用积木的作品，再打开时扩展不会自己装上；效果存在作品里，没丢 */}
            <div className="ped-empty-note">{t('安装后即可恢复作品中保存的效果')}</div>
            {entry ? (
                <button type="button" className="ped-primary" disabled={busy} onClick={async () => {
                    setBusy(true);
                    try {
                        await installExtension(entry);
                    } catch (err) {
                        toast.error(t('安装失败：{message}', {message: (err as Error).message}));
                    } finally {
                        setBusy(false);
                    }
                }}>{busy ? t('安装中…') : t('安装粒子扩展')}</button>
            ) : null}
        </div>
    );
};

/** 删一个效果之前说清楚它用在哪。 */
const usageText = (api: Api, id: string): string => {
    const u = api.usage(id);
    const parts = [
        u.sprites.length ? t('{n} 个角色使用了该效果', {n: u.sprites.length}) : '',
        u.scene ? t('场景中放置了 {n} 处', {n: u.scene}) : '',
        u.blocks.length ? t('{n} 个角色的积木引用了该效果', {n: u.blocks.length}) : ''
    ].filter(Boolean);
    return parts.length ? t('{where}。删除后这些位置将不再发射粒子。', {where: parts.join(t('，'))}) : t('该效果未被使用。');
};

const EffectEditor: React.FC = () => {
    const snap = useParticles();
    const currentId = useCurrentParticleAsset();
    const {controller} = snap;
    const api = controller && speaksEffects(controller) ? apiOf(controller) : null;
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [deleting, setDeleting] = useState<Effect | null>(null);
    // 同一个效果没改过，控制器给的就是同一个对象
    const source = api?.get(currentId) ?? null;

    if (!controller) {
        return <div className="ped"><InstallPrompt /></div>;
    }
    if (!api) {
        return <div className="ped"><div className="ped-empty"><div className="ped-empty-title">{t('粒子扩展版本过旧，请刷新页面后重试')}</div></div></div>;
    }
    if (source) {
        return <Editor key={source.id} controller={controller} api={api} source={source} />;
    }
    const create = (from: string): void => {
        try {
            setCurrentParticleAsset(api.create(from ? {from} : {name: t('新效果')}));
        } catch (err) {
            toast.error((err as Error).message);
        }
    };
    return (
        <div className="ped">
            <Gallery api={api} controller={controller} onOpen={setCurrentParticleAsset} onCreate={create}
                menu={(at, items) => setMenu({x: at.x, y: at.y, items})} onDuplicate={create} onDelete={setDeleting} />
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
            {deleting ? (
                <ConfirmDialog title={t('删除「{name}」？', {name: deleting.name})} body={usageText(api, deleting.id)} confirmLabel={t('删除')}
                    onCancel={() => setDeleting(null)}
                    onConfirm={() => {
                        api.remove(deleting.id);
                        history.forget(deleting.id);
                        setDeleting(null);
                    }} />
            ) : null}
        </div>
    );
};

/* ---- 编辑器本体 --------------------------------------------------------------- */

/** 「放到…」那颗钮上写谁：正在装配的那个角色。 */
const editingTargetLabel = (): string => {
    const target = (engine.vm as Any)?.editingTarget;
    if (!target) {
        return '';
    }
    return target.isStage ? t('放置到场景') : t('放置到「{name}」', {name: String(target.getName?.() ?? target.sprite?.name ?? '')});
};

const Editor: React.FC<{controller: Any; api: Api; source: Effect}> = ({controller, api, source}) => {
    const dock = useDockOptional();
    const builtin = Boolean(source.builtin);
    const [carried] = useState<Carried | null>(() => handover.get(source.id)?.current ?? null);
    const [draft, setDraftState] = useState<Effect>(source);
    const [selection, setSelection] = useState<Selection>(carried?.selection ?? {kind: 'layer', id: source.main});
    const [layerId, setLayerId] = useState<string>(carried?.layerId ?? source.main);
    const [hidden, setHidden] = useState<string[]>(carried?.hidden ?? []);
    const [ui, setUiState] = useState<Record<string, boolean | string | null>>(carried?.ui ?? {});
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [tool, setTool] = useState<GizmoTool>('select');
    const [code, setCode] = useState<CodeKind | null>(null);
    const [codeH, setCodeH] = useState<number>(readCodeH);
    const [trial, setTrial] = useState<Record<string, unknown>>({});
    const [confirmDelete, setConfirmDelete] = useState(false);
    /** 画布右键「在这里加一层」：弹层贴着那一点，选了就加在那一点。 */
    const [layerPop, setLayerPop] = useState<{at: PopAt; point: {x: number; y: number}} | null>(null);
    /** 代码编辑器（右栏的参考往它的光标处插）。 */
    const codeEditor = useRef<Any>(null);
    const [who, setWho] = useState<string>(editingTargetLabel);
    const root = useRef<HTMLDivElement>(null);
    // 左右栏宽可以拖（栏间那条线），按页记在本机
    useSplitters(root, 'particles', PARTICLE_SPLITS);
    // 窄了栏自己收起，工具条两头各一颗钮放回来（和光与粒子页同一套档，见 tierOf）
    const [width, setWidth] = useState(0);
    const [leftOpen, setLeftOpen] = useState(false);
    const [rightOpen, setRightOpen] = useState(false);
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
    /*
     * 最新的草稿。只在真正换草稿的地方写（apply、撤销、别处改了），渲染时不写：改动之后、状态还没提交之前
     * 可能插进来一次同步渲染（角色列表刷新之类），那一次拿到的还是旧的 draft，要是在这里写回去，紧接着
     * 页签被切走、卸载时存的就是旧的。
     */
    const draftRef = useRef<Effect>(source);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    // 自己写进去的那个版本号：控制器带着它回来时不当成「别处改了」
    const ownRev = useRef(source.rev);
    // 模板改一下就另存：另存出来的那一个（同一次操作里连着几下改动都落到它上面）
    const forked = useRef<string | null>(null);
    // 界面状态的最新一份（事件处理里同步写）：模板另存时交给下一个编辑器
    const live = useRef<Carried>({selection, layerId, hidden, ui});
    useEffect(() => {
        handover.delete(source.id);
    }, [source.id]);

    const setDraft = (next: Effect): void => {
        draftRef.current = next;
        setDraftState(next);
    };

    const commit = useCallback((): void => {
        if (timer.current) {
            clearTimeout(timer.current);
            timer.current = null;
        }
        if (builtin) {
            return;
        }
        try {
            ownRev.current = api.update(source.id, draftRef.current);
        } catch (err) {
            toast.error((err as Error).message);
        }
    }, [api, source.id, builtin]);

    // 关页签、换效果：没写完的写掉
    useEffect(() => () => {
        if (timer.current) {
            commit();
        }
    }, [commit]);

    // 别处改了它（积木、协作、另一个窗口）：草稿换成新的。只改了名字的（改名不动版本号）把名字跟上，不然下一次存又改回去
    useEffect(() => {
        if (source.rev !== ownRev.current && !timer.current) {
            ownRev.current = source.rev;
            setDraft(source);
        } else if (source.name !== draftRef.current.name || (source.folder ?? '') !== (draftRef.current.folder ?? '')) {
            setDraft({...draftRef.current, name: source.name, folder: source.folder});
        }
    }, [source]);

    /*
     * 键盘归谁：最后一次按下鼠标是在这一页（或者它弹出来的浮层）上，快捷键才算数。积木区点一下不会把焦点
     * 带走，焦点还留在这一页上；那时候按 Delete 是想删积木，不是删层。
     */
    const mine = useRef(true);
    useEffect(() => {
        const onDown = (e: PointerEvent): void => {
            const node = e.target as Element | null;
            if (!node?.closest?.('.anchor-pop, .context-menu, .cp, .p2-select-menu')) {
                mine.current = Boolean(root.current?.contains(node));
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        return () => window.removeEventListener('pointerdown', onDown, true);
    }, []);

    // 菜单、弹层、确认框关掉之后焦点别掉到 body 上（掉了键盘就没人接）；刚打开一个效果时也一样
    const floating = Boolean(menu || layerPop || confirmDelete);
    useEffect(() => {
        if (!floating && mine.current && (!document.activeElement || document.activeElement === document.body)) {
            root.current?.focus({preventScroll: true});
        }
    }, [floating]);

    useEffect(() => {
        const vm = engine.vm as Any;
        const on = (): void => setWho(editingTargetLabel());
        vm?.on?.('targetsUpdate', on);
        return () => {
            vm?.off?.('targetsUpdate', on);
        };
    }, []);

    const schedule = (): void => {
        if (timer.current) {
            clearTimeout(timer.current);
        }
        timer.current = setTimeout(commit, COMMIT_MS);
    };

    const apply = (next: Effect, key: string | null): void => {
        if (next === draftRef.current) {
            return;
        }
        if (builtin) {
            // 模板：另存成作品里的效果，改动落在另存的那一份上，再切过去
            try {
                if (!forked.current) {
                    const id = api.create({from: source.id});
                    forked.current = id;
                    toast.info(t('已另存为「{name}」', {name: api.get(id)?.name ?? ''}));
                    handover.set(id, live);
                    // 从角色身上、光与粒子页打开的：那一件跟着改挂另存的这份
                    takeForkHook(source.id)?.(id);
                    queueMicrotask(() => setCurrentParticleAsset(id));
                }
                const id = forked.current;
                api.update(id, {...next, id, name: api.get(id)?.name ?? next.name, builtin: undefined});
                draftRef.current = next;
            } catch (err) {
                toast.error((err as Error).message);
            }
            return;
        }
        history.record(source.id, draftRef.current, key);
        setDraft(next);
        schedule();
    };

    /** 改整个效果。结构变了的（加层、加子粒子）让引擎把新东西的字段补齐，界面拿到的每一层都是完整的。 */
    const change = (fn: (effect: Effect) => Effect, opts?: {key?: string | null; structural?: boolean}): void => {
        const before = draftRef.current;
        let next = fn(before);
        if (next === before) {
            return;
        }
        try {
            next = tidy(opts?.structural ? api.normalize(tidy(next)) : next);
        } catch (err) {
            toast.error((err as Error).message);
            return;
        }
        apply(next, opts?.key ?? null);
    };

    /** 改某一层的几个字段。值没变的不算一次改动（数字框失焦时会把原来的数再交一遍）。 */
    const changeLayer = (id: string, patch: Record<string, unknown>, key: string | null): void => {
        const cur = layerOf(draftRef.current, id);
        if (!cur || Object.entries(patch).every(([path, value]) => same(getPath(cur, path), value))) {
            return;
        }
        change(e => patchLayer(e, id, patch), {key});
    };

    const layer: Layer = layerOf(draft, layerId) ?? layerOf(draft, draft.main) ?? draft.layers[0];
    const param = selection.kind === 'param' ? draft.params.find(p => p.id === selection.id) ?? null : null;

    const select = useCallback((sel: Selection): void => {
        live.current = {...live.current, selection: sel, layerId: sel.kind === 'layer' ? sel.id : live.current.layerId};
        setSelection(sel);
        if (sel.kind === 'layer') {
            setLayerId(sel.id);
        }
    }, []);

    const hide = useCallback((ids: string[]): void => {
        live.current = {...live.current, hidden: ids};
        setHidden(ids);
    }, []);

    const openMenu = useCallback((at: {x: number; y: number}, items: ContextMenuItem[]): void => setMenu({x: at.x, y: at.y, items}), []);

    const setUi = useCallback((key: string, value: boolean | string | null): void => {
        live.current = {...live.current, ui: {...live.current.ui, [key]: value}};
        setUiState(prev => (prev[key] === value ? prev : {...prev, [key]: value}));
    }, []);

    /* ---- 撤销 ---- */

    const undo = (): void => {
        const prev = history.undo(source.id, draftRef.current);
        if (prev) {
            setDraft(prev);
            schedule();
        }
    };
    const redo = (): void => {
        const next = history.redo(source.id, draftRef.current);
        if (next) {
            setDraft(next);
            schedule();
        }
    };

    /* ---- 层 ---- */

    const addLayerFrom = (from: string | null, at?: {x: number; y: number}): void => {
        const cur = draftRef.current;
        if (cur.layers.length >= LIMITS.layers) {
            toast.warn(t('每个效果最多 {n} 个图层', {n: LIMITS.layers}));
            return;
        }
        const tpl = from ? api.get(from) : null;
        const tplLayer = tpl ? layerOf(tpl, tpl.main) ?? tpl.layers[0] : null;
        let base: Record<string, unknown>;
        if (tpl && tplLayer) {
            // 模板拿它定位的那一层；它指着模板里别的层、参数、代码的东西带不过来
            const {id: _id, name: _name, ...rest} = clone(tplLayer);
            base = {...rest, events: [], bind: {}, script: {id: '', on: false}, ...(tpl.params.length ? {exprs: {}} : {})};
        } else {
            base = api.blankLayer();
            // 效果是「放一次」的（爆炸：每层都是爆发），新加的空白层也跟着是爆发，不然它一加进来就一直喷
            if (api.endsByItself(cur)) {
                base = {...base, rate: 0, burst: 20};
            }
        }
        const id = uniqueId(tpl ? tpl.id : 'layer', cur.layers.map(l => l.id));
        const name = uniqueName(tpl ? tpl.name : t('图层 {n}', {n: cur.layers.length + 1}), cur.layers.map(l => l.name));
        change(e => addLayer(e, {...base, id, name, ...(at ? {x: Math.round(at.x), y: Math.round(at.y)} : {})} as Layer), {structural: true});
        select({kind: 'layer', id});
    };

    const duplicateLayerOf = (id: string): void => {
        const cur = draftRef.current;
        const src = layerOf(cur, id);
        const made = src ? duplicateLayer(cur, id, uniqueName(t('{name} 副本', {name: src.name}), cur.layers.map(l => l.name))) : null;
        if (!made) {
            return;
        }
        change(() => made.effect, {structural: true});
        select({kind: 'layer', id: made.id});
    };

    const removeLayerOf = (id: string): void => {
        const cur = draftRef.current;
        if (cur.layers.length <= 1) {
            return;
        }
        change(e => removeLayer(e, id), {structural: true});
        if (layerId === id) {
            const next = draftRef.current;
            select({kind: 'layer', id: layerOf(next, next.main)?.id ?? next.layers[0].id});
        }
    };

    const addKidTo = (parentId: string, when: KidWhen): void => {
        const cur = draftRef.current;
        const parent = layerOf(cur, parentId);
        if (!parent) {
            return;
        }
        const made = addKid(cur, parentId, when, {layer: uniqueName(t('子粒子'), cur.layers.map(l => l.name))}, api.blankLayer());
        if (!made) {
            toast.warn(when === 'life' && cur.layers.length < LIMITS.layers ? t('每个图层只能有一条「转换为」规则') : t('每个效果最多 {n} 个图层', {n: LIMITS.layers}));
            return;
        }
        change(() => made.effect, {structural: true});
        // 留在父层上：刚加的那一条在「子粒子」里展开着，要改子粒子长什么样再点左边那一层
        select({kind: 'layer', id: parentId});
        openSection('kids');
        setUi('open:kids', made.kidId);
    };

    /* ---- 参数 ---- */

    const addParam = (): void => {
        const cur = draftRef.current;
        if (cur.params.length >= LIMITS.params) {
            return;
        }
        const id = uniqueId(`p${cur.params.length + 1}`, cur.params.map(p => p.id));
        const fresh: EffectParam = {id, name: freeParamName(cur, t('强度')), type: 'number', default: 1, min: 0, max: 2, step: 0.01};
        change(e => ({...e, params: [...e.params, fresh]}));
        select({kind: 'param', id});
    };

    const removeParamOf = (id: string): void => {
        change(e => removeParam(e, id));
        if (selection.kind === 'param' && selection.id === id) {
            select({kind: 'layer', id: layer.id});
        }
    };

    /* ---- 代码 / 着色器 ---- */

    const look = (layer.appearance ?? {}) as Any;
    const script = (layer.script ?? {}) as Any;
    const kinds: CodeKind[] = [...(look.shader?.on ? ['shader' as const] : []), ...(script.id && script.on !== false ? ['code' as const] : [])];
    const shownCode = code && kinds.includes(code) ? code : null;

    const saveCode = (id: string, kind: CodeKind, text: string): void => {
        if (kind === 'shader') {
            changeLayer(id, {'appearance.shader.code': text}, `${id}:shader`);
            return;
        }
        const codeId = String((layerOf(draftRef.current, id)?.script as Any)?.id ?? '');
        if (!codeId || draftRef.current.code?.[codeId]?.code === text) {
            return;
        }
        change(e => ({...e, code: {...e.code, [codeId]: {name: e.code?.[codeId]?.name ?? codeId, code: text}}}), {key: `code:${codeId}`});
    };

    /*
     * 「画一张」：在正在编辑的角色上加一张造型（先画一颗白色圆点，免得预览空着），这一层的贴图指着它，
     * 再把造型页签打开、选中它 —— 画完回来粒子就是新画的样子（贴图跟着造型走，改了就变）。
     */
    const paintTexture = async (): Promise<void> => {
        const vm = engine.vm as Any, target = vm?.editingTarget;
        if (!target || target.isStage) {
            toast.warn(t('请先在角色列表中选择一个角色，贴图将绘制在其造型中'));
            return;
        }
        try {
            const svg = '<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="64" height="64">' +
                '<defs><radialGradient id="g"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>' +
                '<circle cx="32" cy="32" r="30" fill="url(#g)"/></svg>';
            const storage = (engine as Any).storage;
            const costume = {
                name: t('粒子·{name}', {name: draftRef.current.name}), dataFormat: 'svg', rotationCenterX: 32, rotationCenterY: 32,
                asset: storage.createAsset(storage.AssetType.ImageVector, 'svg', new TextEncoder().encode(svg), null, true)
            } as Any;
            costume.assetId = costume.asset.assetId;
            costume.md5 = `${costume.assetId}.svg`;
            await vm.addCostume(costume.md5, costume, target.id);
            const list = target.getCostumes();
            const made = list[list.length - 1];
            const ref = costumeRef(target, made);
            changeLayer(layer.id, {'appearance.source': ref, 'appearance.sources': [], ...withFirstFrame((layer.appearance ?? {}) as Any, ref)}, null);
            // 马上存：下面一换造型、页签切到造型页，这个编辑器就要收起来了
            commit();
            target.setCostume(list.length - 1);
            vm.emitTargetsUpdate?.();
            (window as Any).__gandi3OpenBeside?.('costumes', 'blocks', {activate: true});
            toast.info(t('在造型编辑器中绘制「{name}」，粒子将同步更新', {name: made.name}));
        } catch (err) {
            toast.error((err as Error).message);
        }
    };

    const insets = useMemo(() => ({left: INSET, right: INSET, bottom: INSET}), []);
    const trialValues = useMemo(() => (Object.keys(trial).length ? trial : null), [trial]);
    const preview = usePreview(controller, api, draft, {hidden, params: trialValues as Record<string, Any> | null, insets});

    // 代码区一开一合，露出来的画面差一大截：重新框一次，效果别躲在编辑器后面
    const codeOpen = Boolean(shownCode);
    const codeWas = useRef(codeOpen);
    useEffect(() => {
        if (codeWas.current !== codeOpen) {
            codeWas.current = codeOpen;
            preview.fitEffect();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [codeOpen]);

    /* ---- 给右卡片每一行用的 ---- */

    const ed: EditorApi = {
        effect: draft,
        layer,
        api,
        controller,
        readOnly: false,
        set: (path, value) => changeLayer(layer.id, {[path]: value}, `${layer.id}:${path}`),
        patch: (patch, key) => changeLayer(layer.id, patch, key ?? null),
        replace: (next, key) => {
            if (!same(layerOf(draftRef.current, next.id), next)) {
                change(e => ({...e, layers: e.layers.map(l => (l.id === next.id ? next : l))}), {key: key ?? null});
            }
        },
        change,
        select,
        menu: openMenu,
        openCode: setCode,
        drawPath: () => setTool('path'),
        paintTexture: () => void paintTexture(),
        ui,
        setUi
    };

    /* ---- 给左卡片用的 ---- */

    const place = (window as Any).__gandi3Fx?.placeEffect ? (): void => {
        commit();
        (window as Any).__gandi3Fx.placeEffect(forked.current ?? source.id);
    } : null;

    const ops: LeftOps = {
        select,
        setHidden: hide,
        addLayer: from => addLayerFrom(from),
        duplicateLayer: duplicateLayerOf,
        removeLayer: removeLayerOf,
        renameLayer: (id, name) => {
            const clean = name.trim().slice(0, 40);
            if (clean) {
                changeLayer(id, {name: clean}, null);
            }
        },
        reorderLayer: (id, before) => change(e => reorderLayer(e, id, before)),
        shiftLayer: (id, by) => change(e => shiftLayer(e, id, by)),
        setMain: id => change(e => (e.main === id ? e : {...e, main: id})),
        addKid: addKidTo,
        addParam,
        removeParam: removeParamOf,
        openEffect: id => {
            commit();
            setCurrentParticleAsset(id);
        },
        renameEffect: name => {
            const clean = name.trim();
            if (clean && clean !== draftRef.current.name && !builtin) {
                api.rename(source.id, clean);
            }
        },
        duplicateEffect: () => {
            commit();
            try {
                openParticleEditor(api.create({from: source.id}), dock);
            } catch (err) {
                toast.error((err as Error).message);
            }
        },
        deleteEffect: () => setConfirmDelete(true),
        place,
        placeLabel: who || t('放置到角色'),
        menu: openMenu
    };

    /* ---- 键盘 ---- */

    /** 这一下按键是不是这一页的快捷键；是就做掉。 */
    const shortcut = (e: React.KeyboardEvent): boolean => {
        const target = e.target as HTMLElement;
        if (!mine.current || target.closest('input, textarea, [contenteditable="true"], .monaco-editor')) {
            return false;
        }
        const key = e.key.toLowerCase();
        if (e.ctrlKey || e.metaKey) {
            if (key === 'z' && !e.shiftKey) {
                undo();
            } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
                redo();
            } else if (key === 'd' && selection.kind === 'layer') {
                duplicateLayerOf(layer.id);
            } else {
                return false;
            }
            return true;
        }
        if (e.altKey) {
            return false;
        }
        // 焦点在一颗钮上时，空格和回车是按它，方向键、Delete 也归它
        const onControl = Boolean(target.closest('button, [role="button"], [role="option"], a, select'));
        if (key === 'escape') {
            if (tool === 'path') {
                setTool('select');
            } else if (code) {
                setCode(null);
            } else {
                return false;
            }
        } else if (key === 'r') {
            preview.restart();
        } else if (key === 'f') {
            preview.fitEffect();
        } else if (key === '0') {
            preview.fitStage();
        } else if (onControl) {
            return false;
        } else if (key === ' ') {
            preview.toggle();
        } else if (key === 'delete' || key === 'backspace') {
            if (selection.kind === 'param') {
                removeParamOf(selection.id);
            } else {
                removeLayerOf(layer.id);
            }
        } else if (key.startsWith('arrow')) {
            // 方向键挪选中的层：1 单位，Shift 10
            const step = e.shiftKey ? 10 : 1;
            const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
            const dy = key === 'arrowup' ? step : key === 'arrowdown' ? -step : 0;
            changeLayer(layer.id, {x: (Number(layer.x) || 0) + dx, y: (Number(layer.y) || 0) + dy}, `${layer.id}:nudge`);
        } else {
            return false;
        }
        return true;
    };

    const onKeyDown = (e: React.KeyboardEvent): void => {
        if (shortcut(e)) {
            // 做掉了就到此为止：积木区在 document 上也听键盘，别让同一下 Delete 再删一块积木
            e.preventDefault();
            e.stopPropagation();
        }
    };

    const physicsOn = draft.layers.some(l => (l.physics as Any)?.on);
    const tier = tierOf(width);
    const leftFolds = tier === 'narrow' || tier === 'tiny';
    const rightFolds = tier === 'tiny';

    return (
        <EditorProvider value={ed}>
            <div ref={root} tabIndex={-1} data-effect={source.id} onKeyDown={onKeyDown}
                className={`ped${shownCode ? ' is-coding' : ''}${leftFolds && !leftOpen ? ' no-left' : ''}${rightFolds && !rightOpen ? ' no-right' : ''}`}
                data-w={tier}
                style={shownCode ? {['--ped-code-h' as string]: `${codeH}px`} : undefined}
                onPointerDownCapture={e => {
                    // 点在画布、栏的空白处也要能接着用键盘（方向键挪层、空格暂停）
                    if (!(e.target as HTMLElement).closest('input, textarea, select, button, [contenteditable="true"], .monaco-editor')) {
                        root.current?.focus({preventScroll: true});
                    }
                }}>
                <aside className="ped-left">
                    <LeftCard api={api} controller={controller} effect={draft} signature={String(source.rev)} selection={param ? selection : {kind: 'layer', id: layer.id}}
                        layerId={layer.id} hidden={hidden} readOnly={false} ops={ops} />
                </aside>
                <div className="ped-bar">
                    {leftFolds ? (
                        <button type="button" className={`ped-fold${leftOpen ? ' is-on' : ''}`} aria-pressed={leftOpen} title={t('显示左栏')}
                            onClick={() => setLeftOpen(!leftOpen)}><LuPanelLeft size={16} /></button>
                    ) : null}
                    {tool === 'path' ? (
                        <div className="ped-pathbar" data-pathbar="">
                            <LuSpline size={15} />
                            <span>{t('在预览中单击添加路径点，拖动可调整位置')}</span>
                            <button type="button" className="p2-text-button" onClick={() => setTool('select')}>{t('完成')}</button>
                        </div>
                    ) : null}
                    <span className="ped-bar-gap" />
                    <Hud preview={preview} history={builtin ? null : {canUndo: history.canUndo(source.id), canRedo: history.canRedo(source.id), undo, redo}} />
                    {rightFolds ? (
                        <button type="button" className={`ped-fold${rightOpen ? ' is-on' : ''}`} aria-pressed={rightOpen} title={t('显示右栏')}
                            onClick={() => setRightOpen(!rightOpen)}><LuPanelRight size={16} /></button>
                    ) : null}
                </div>
                <div className="ped-stage">
                    <PreviewCanvas
                        preview={preview}
                        effect={draft}
                        hidden={hidden}
                        selectedId={layer.id}
                        readOnly={false}
                        tool={tool}
                        onSelect={id => select({kind: 'layer', id})}
                        onEdit={changeLayer}
                        onPathPoint={(x, y) => {
                            // 画路径：点一下加一个点（发射口本地坐标，和形状一样跟着发射口转）
                            const cur = layerOf(draftRef.current, layer.id) as Any;
                            if (!cur) {
                                return;
                            }
                            const a = (Number(cur.angle) || 0) * Math.PI / 180, dx = x - cur.x, dy = y - cur.y;
                            const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
                            changeLayer(cur.id, {'shape.points': [...(cur.shape?.points ?? []), [Math.round(lx), Math.round(ly)]]}, null);
                        }}
                        onContext={(at, id, client) => {
                            const pop = {at: {anchor: {left: client.x, top: client.y, right: client.x, bottom: client.y}, beside: null, opener: null}, point: at};
                            if (!id) {
                                setLayerPop(pop);
                                return;
                            }
                            select({kind: 'layer', id});
                            // 「重命名」在左栏那一行上原地改，画布上这份菜单不带它
                            openMenu(client, [...layerMenu(draftRef.current, id, ops, () => undefined).slice(1),
                                {label: t('在此处添加图层…'), border: true, onClick: () => setLayerPop(pop)}]);
                        }}
                    />
                    <div className="ped-status" aria-live="polite">
                        {preview.error ? <span className="p2-chip is-error" title={preview.error}>{preview.error}</span> : null}
                        {physicsOn ? <span className="p2-chip">{t('物理效果仅在舞台上生效')}</span> : null}
                    </div>
                </div>
                <div className="ped-play">
                    <PlayRow preview={preview} menu={openMenu} />
                </div>
                {shownCode ? (
                    <div className="ped-code-cell">
                        <CodeDock kind={shownCode} kinds={kinds} onKind={setCode} layer={layer} controller={controller} readOnly={false}
                            value={shownCode === 'shader' ? String(look.shader?.code ?? '') : String(draft.code?.[script.id]?.code ?? '')}
                            height={codeH}
                            onHeight={h => {
                                setCodeH(h);
                                remember(CODE_H_KEY, String(Math.round(h)));
                            }}
                            onSave={saveCode}
                            onClose={() => setCode(null)}
                            onEditor={editor => {
                                codeEditor.current = editor;
                            }} />
                    </div>
                ) : null}
                <aside className="ped-right">
                    {shownCode ? (
                        <>
                            <div className="ped-right-head">
                                <span className="ped-right-title">{t('参考')}</span>
                                <span className="ped-right-sub">{shownCode === 'shader' ? t('GLSL 着色器') : t('JavaScript')}</span>
                            </div>
                            <CodeReference kind={shownCode} readOnly={false}
                                templates={shownCode === 'shader' ? ((controller?.shaderTemplates?.() ?? []) as ShaderTemplate[]) : []}
                                onTemplate={tp => changeLayer(layer.id, {'appearance.shader.code': tp.code, 'appearance.shader.on': true, ...(tp.blend ? {'appearance.blend': tp.blend} : {})}, null)}
                                onInsert={text => insertAtCursor(codeEditor.current, text)} />
                        </>
                    ) : param ? (
                        <ParamInspector key={param.id} param={param} trial={trial} onTrial={setTrial}
                            onChange={patch => change(e => ({...e, params: e.params.map(p => (p.id === param.id ? {...p, ...patch} : p))}), {key: `param:${param.id}:${Object.keys(patch).join(',')}`})}
                            onGoto={id => select({kind: 'layer', id})} />
                    ) : (
                        <LayerInspector key={layer.id} onRename={name => ops.renameLayer(layer.id, name)} />
                    )}
                </aside>
                {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
                {layerPop ? (
                    <LayerPop at={layerPop.at} api={api} controller={controller} onClose={() => setLayerPop(null)} onPick={from => addLayerFrom(from, layerPop.point)} />
                ) : null}
                {confirmDelete ? (
                    <ConfirmDialog title={t('删除「{name}」？', {name: draft.name})} body={usageText(api, source.id)} confirmLabel={t('删除')}
                        onCancel={() => setConfirmDelete(false)}
                        onConfirm={() => {
                            setConfirmDelete(false);
                            if (timer.current) {
                                clearTimeout(timer.current);
                                timer.current = null;
                            }
                            api.remove(source.id);
                            history.forget(source.id);
                            setCurrentParticleAsset(null);
                        }} />
                ) : null}
            </div>
        </EditorProvider>
    );
};

export default EffectEditor;

/** 页宽分档（和光与粒子页、碰撞页同一套数）：mid 两栏变窄，narrow 左栏收起，tiny 右栏也收起。 */
const tierOf = (w: number): 'full' | 'mid' | 'narrow' | 'tiny' =>
    (w === 0 || w >= 1000 ? 'full' : w >= 820 ? 'mid' : w >= 600 ? 'narrow' : 'tiny');
