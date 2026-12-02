/**
 * 面板问「我现在是怎么被画出来的」。
 *
 * 舞台缩成小窗的时候不该再画那排绿旗 / 暂停 / 停止 —— 288px 宽塞不下，而且小窗
 * 的意思就是「只看画面」。面板自己没法知道外面是普通窗、小窗还是停靠着，这个
 * context 由浮窗组件提供，停靠的面板拿到的是默认值。
 */
import {createContext, useContext} from 'react';

export type PanelPresentation = 'docked' | 'normal' | 'mini';

export const FloatModeContext = createContext<PanelPresentation>('docked');

export const useFloatMode = (): PanelPresentation => useContext(FloatModeContext);
