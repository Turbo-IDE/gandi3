import {createContext, useContext} from 'react';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import type {Api} from './api';
import type {Any, Effect, Layer} from './model';

/**
 * 右卡片里每一行都要用的那几样：正在编辑的效果和层，和改它们的几种办法。
 * 行只管「改哪个字段成什么」，草稿、撤销、什么时候写进控制器都在编辑器壳里（EffectEditor）。
 */

export type Selection = {kind: 'layer'; id: string} | {kind: 'param'; id: string};

export interface EditorApi {
    effect: Effect;
    layer: Layer;
    api: Api;
    controller: Any;
    readOnly: boolean;
    /** 改这一层的一个字段。同一个字段连着改（拖数字、拖曲线）合成一步撤销。 */
    set: (path: string, value: unknown) => void;
    /** 一次改这一层的几个字段，算一步。key 相同的连续改动合成一步。 */
    patch: (patch: Record<string, unknown>, key?: string | null) => void;
    /** 把这一层整个换掉（换来源这种不止一个字段的事）。 */
    replace: (next: Layer, key?: string | null) => void;
    /** 改整个效果（加层、加子粒子、参数、粒子变量）。结构变了的传 structural，引擎会把新东西的字段补齐。 */
    change: (fn: (effect: Effect) => Effect, opts?: {key?: string | null; structural?: boolean}) => void;
    select: (sel: Selection) => void;
    /** 右键菜单：整个编辑器共用一个。 */
    menu: (at: {x: number; y: number}, items: ContextMenuItem[]) => void;
    /** 底下那条往上长出编辑器。 */
    openCode: (kind: 'code' | 'shader') => void;
    /** 进入「画路径」。 */
    drawPath: () => void;
    /** 在正在编辑的角色上新建一张造型当贴图，打开造型页签去画。 */
    paintTexture: () => void;
    /** 「更多」开没开、子粒子哪一项展开着：编辑器记着，换层不丢。 */
    ui: Record<string, boolean | string | null>;
    setUi: (key: string, value: boolean | string | null) => void;
}

const Ctx = createContext<EditorApi | null>(null);
export const EditorProvider = Ctx.Provider;

export const useEditor = (): EditorApi => {
    const api = useContext(Ctx);
    if (!api) {
        throw new Error('useEditor outside the particle editor');
    }
    return api;
};
